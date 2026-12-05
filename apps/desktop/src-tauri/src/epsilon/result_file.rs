//! 半荘ごとの Epsilon の解析結果の置き場（F26）: `games/<半荘>/epsilon/<モデル>@<版>.json.gz`。
//!
//! 中身は、エンジンが返した結果の文書の gzip のバイト列を、そのまま（作り直さない）。置く前に、gzip を開き・JSON として読み・形（`format` が 6 か 7）と
//! モデル（頼んだ `modelId` と `revision`）を確かめる。置くときは `.part` に書いてから名前を替える（途中で止まっても、半端なファイルが残らない）。
//! この置き場は `reads.json` と同じく、同期にも記録の書き出し・読み込みにも入れない（D-8）。半荘のフォルダに足すのは、このフォルダだけ。

use std::fs;
use std::io::{ErrorKind, Read, Write};
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use flate2::read::GzDecoder;
use serde_json::Value;

use super::error::EpsilonError;
use super::locate::ModelKey;

/// 半荘のフォルダの中の、Epsilon の結果のフォルダ名。
pub const EPSILON_DIR: &str = "epsilon";
/// 結果のファイル名の終わり。
const RESULT_SUFFIX: &str = ".json.gz";
/// 書きかけのファイルの終わり。
const PART_SUFFIX: &str = ".part";
/// 開いた結果の大きさの上限（バイト）。ふくらませた gzip で、メモリを使い果たさないため。
pub const MAX_DOCUMENT_BYTES: u64 = 256 * 1024 * 1024;
/// 読める結果の形の番号。
const SUPPORTED_FORMATS: [u64; 2] = [6, 7];

/// 結果のフォルダ。
pub fn result_dir(session_dir: &Path) -> PathBuf {
    session_dir.join(EPSILON_DIR)
}

/// 結果のファイル名（`<モデル>@<版>.json.gz`）。
pub fn result_file_name(key: &ModelKey) -> String {
    format!("{}@{}{RESULT_SUFFIX}", key.model_id, key.revision)
}

/// 結果のファイルの場所。
pub fn result_path(session_dir: &Path, key: &ModelKey) -> PathBuf {
    result_dir(session_dir).join(result_file_name(key))
}

/// この半荘に、このモデルの結果があるか（置いた結果は、置く前に確かめてあるので、空でないファイルがあればよい）。
pub fn has_result(session_dir: &Path, key: &ModelKey) -> bool {
    fs::metadata(result_path(session_dir, key)).is_ok_and(|meta| meta.is_file() && meta.len() > 0)
}

/// gzip を開いて、結果の文書の文字にする。形とモデルが合わなければ、断る。
pub fn validate(gz: &[u8], key: &ModelKey) -> Result<String, EpsilonError> {
    let text = gunzip(gz)?;
    let doc: Value = serde_json::from_str(&text)
        .map_err(|e| EpsilonError::BadResult(format!("JSON として読めません（{e}）")))?;
    let format = doc.get("format").and_then(Value::as_u64);
    if !format.is_some_and(|f| SUPPORTED_FORMATS.contains(&f)) {
        return Err(EpsilonError::BadResult(format!(
            "結果の形の番号が 6 でも 7 でもありません（{}）",
            doc.get("format")
                .map_or_else(|| "無し".to_string(), Value::to_string)
        )));
    }
    let model = doc.get("model");
    let field = |name: &str| model.and_then(|m| m.get(name)).and_then(Value::as_str);
    if field("modelId") != Some(key.model_id.as_str())
        || field("revision") != Some(key.revision.as_str())
    {
        return Err(EpsilonError::BadResult(format!(
            "頼んだモデル（{}@{}）の結果ではありません（{}@{}）",
            key.model_id,
            key.revision,
            field("modelId").unwrap_or("無し"),
            field("revision").unwrap_or("無し")
        )));
    }
    if !doc.get("rounds").is_some_and(Value::is_array) {
        return Err(EpsilonError::BadResult("rounds がありません".to_string()));
    }
    Ok(text)
}

/// gzip を開く（上限つき）。
fn gunzip(gz: &[u8]) -> Result<String, EpsilonError> {
    let mut bytes = Vec::new();
    GzDecoder::new(gz)
        .take(MAX_DOCUMENT_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| EpsilonError::BadResult(format!("gzip を開けません（{e}）")))?;
    if bytes.len() as u64 > MAX_DOCUMENT_BYTES {
        return Err(EpsilonError::BadResult("結果が大きすぎます".to_string()));
    }
    String::from_utf8(bytes)
        .map_err(|_| EpsilonError::BadResult("UTF-8 の文字ではありません".to_string()))
}

/// 結果を確かめて置く。エンジンが返した gzip のバイト列を、そのまま `.part` に書き、ディスクまで届けてから、本来の名前にする。
pub fn save(session_dir: &Path, key: &ModelKey, gz: &[u8]) -> Result<PathBuf, EpsilonError> {
    validate(gz, key)?;
    let dir = result_dir(session_dir);
    fs::create_dir_all(&dir).map_err(|e| EpsilonError::Io(format!("{}: {e}", dir.display())))?;
    let target = result_path(session_dir, key);
    let mut part = target.as_os_str().to_owned();
    part.push(PART_SUFFIX);
    let part = PathBuf::from(part);
    let written = (|| -> std::io::Result<()> {
        let mut file = fs::File::create(&part)?;
        file.write_all(gz)?;
        file.sync_data()?;
        drop(file);
        fs::rename(&part, &target)
    })();
    if let Err(e) = written {
        let _ = fs::remove_file(&part);
        return Err(EpsilonError::Io(format!("{}: {e}", target.display())));
    }
    Ok(target)
}

/// 読んだ結果（開いた文字と、ファイル名）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoredResult {
    pub file_name: String,
    pub text: String,
}

/// 半荘の結果を読む。`prefer` のモデルの結果があればそれ、なければ、いちばん新しく置いた結果。何も無ければ `None`。
/// 開けない・使えない形のファイルは、読まずに断る（画面が、解析し直す）。
pub fn read(
    session_dir: &Path,
    prefer: Option<&ModelKey>,
) -> Result<Option<StoredResult>, EpsilonError> {
    let dir = result_dir(session_dir);
    let chosen = match prefer.filter(|key| has_result(session_dir, key)) {
        Some(key) => Some(result_file_name(key)),
        None => newest_result(&dir)?,
    };
    let Some(file_name) = chosen else {
        return Ok(None);
    };
    let gz = fs::read(dir.join(&file_name))
        .map_err(|e| EpsilonError::Io(format!("{file_name}: {e}")))?;
    let text = gunzip(&gz)?;
    Ok(Some(StoredResult { file_name, text }))
}

/// 結果のフォルダの中で、いちばん新しく置いた結果のファイル名（同じ時刻なら、名前の順で後のもの）。
fn newest_result(dir: &Path) -> Result<Option<String>, EpsilonError> {
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(EpsilonError::Io(format!("{}: {e}", dir.display()))),
    };
    let mut best: Option<(SystemTime, String)> = None;
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if !name.ends_with(RESULT_SUFFIX) || !entry.file_type().is_ok_and(|t| t.is_file()) {
            continue;
        }
        let modified = entry
            .metadata()
            .and_then(|m| m.modified())
            .unwrap_or(SystemTime::UNIX_EPOCH);
        if best
            .as_ref()
            .is_none_or(|(time, current)| (modified, &name) > (*time, current))
        {
            best = Some((modified, name));
        }
    }
    Ok(best.map(|(_, name)| name))
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::write::GzEncoder;
    use flate2::Compression;

    fn key() -> ModelKey {
        ModelKey {
            model_id: "epsilon-prism".into(),
            revision: "v760".into(),
        }
    }

    fn gz(text: &str) -> Vec<u8> {
        let mut encoder = GzEncoder::new(Vec::new(), Compression::fast());
        encoder.write_all(text.as_bytes()).unwrap();
        encoder.finish().unwrap()
    }

    fn doc(format: u64, model_id: &str, revision: &str) -> String {
        format!(
            r#"{{"format":{format},"model":{{"modelId":"{model_id}","revision":"{revision}"}},"rounds":[]}}"#
        )
    }

    #[test]
    fn the_file_lives_in_the_games_epsilon_folder_named_by_model_and_revision() {
        let session = Path::new("games/20261011-153540");
        assert_eq!(result_file_name(&key()), "epsilon-prism@v760.json.gz");
        let path = result_path(session, &key());
        assert_eq!(
            path.to_string_lossy().replace('\\', "/"),
            "games/20261011-153540/epsilon/epsilon-prism@v760.json.gz"
        );
    }

    #[test]
    fn a_valid_document_is_saved_byte_for_byte_and_leaves_no_part_file() {
        let tmp = tempfile::tempdir().unwrap();
        let bytes = gz(&doc(6, "epsilon-prism", "v760"));
        let path = save(tmp.path(), &key(), &bytes).unwrap();
        assert_eq!(fs::read(&path).unwrap(), bytes);
        assert!(has_result(tmp.path(), &key()));
        let names: Vec<String> = fs::read_dir(result_dir(tmp.path()))
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(names, ["epsilon-prism@v760.json.gz"]);
        // 形 7 も置ける。同じ名前なら置き換える
        let v7 = gz(&doc(7, "epsilon-prism", "v760"));
        save(tmp.path(), &key(), &v7).unwrap();
        assert_eq!(fs::read(&path).unwrap(), v7);
    }

    #[test]
    fn a_document_with_the_wrong_format_model_or_shape_is_refused_and_nothing_is_written() {
        let tmp = tempfile::tempdir().unwrap();
        let bad: Vec<(Vec<u8>, &str)> = vec![
            (gz(&doc(5, "epsilon-prism", "v760")), "6 でも 7 でも"),
            (gz(&doc(8, "epsilon-prism", "v760")), "6 でも 7 でも"),
            (
                gz(r#"{"model":{"modelId":"epsilon-prism","revision":"v760"},"rounds":[]}"#),
                "無し",
            ),
            (gz(&doc(6, "epsilon-prism", "v761")), "頼んだモデル"),
            (gz(&doc(6, "other", "v760")), "頼んだモデル"),
            (gz(r#"{"format":6,"rounds":[]}"#), "頼んだモデル"),
            (
                gz(r#"{"format":6,"model":{"modelId":"epsilon-prism","revision":"v760"}}"#),
                "rounds",
            ),
            (gz("not json"), "JSON"),
            (gz("[]"), "6 でも 7 でも"),
            (b"plain bytes, not gzip".to_vec(), "gzip"),
            (Vec::new(), "gzip"),
        ];
        for (bytes, reason) in bad {
            let error = save(tmp.path(), &key(), &bytes).unwrap_err();
            assert!(matches!(error, EpsilonError::BadResult(_)), "{error:?}");
            assert!(error.to_string().contains(reason), "{reason}: {error}");
        }
        assert!(
            !result_dir(tmp.path()).exists(),
            "断ったら、フォルダも作らない"
        );
    }

    #[test]
    fn a_saved_result_is_read_back_and_the_preferred_model_wins() {
        let tmp = tempfile::tempdir().unwrap();
        assert_eq!(read(tmp.path(), Some(&key())).unwrap(), None);
        let first = doc(6, "epsilon-prism", "v760");
        save(tmp.path(), &key(), &gz(&first)).unwrap();
        let read_back = read(tmp.path(), Some(&key())).unwrap().unwrap();
        assert_eq!(read_back.file_name, "epsilon-prism@v760.json.gz");
        assert_eq!(read_back.text, first);
        // 別の版の結果が新しくても、いまのモデルの結果を先に返す
        let newer = ModelKey {
            model_id: "epsilon-prism".into(),
            revision: "v800".into(),
        };
        save(tmp.path(), &newer, &gz(&doc(7, "epsilon-prism", "v800"))).unwrap();
        assert_eq!(
            read(tmp.path(), Some(&key())).unwrap().unwrap().file_name,
            "epsilon-prism@v760.json.gz"
        );
        // 好みのモデルの結果が無い・好みが無いときは、いちばん新しい結果
        let other = ModelKey {
            model_id: "other".into(),
            revision: "v1".into(),
        };
        assert_eq!(
            read(tmp.path(), Some(&other)).unwrap().unwrap().file_name,
            "epsilon-prism@v800.json.gz"
        );
        assert_eq!(
            read(tmp.path(), None).unwrap().unwrap().file_name,
            "epsilon-prism@v800.json.gz"
        );
    }

    #[test]
    fn part_files_and_foreign_files_are_never_read_as_results() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = result_dir(tmp.path());
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("epsilon-prism@v760.json.gz.part"), b"half").unwrap();
        fs::write(dir.join("notes.txt"), b"x").unwrap();
        assert_eq!(read(tmp.path(), None).unwrap(), None);
        assert!(!has_result(tmp.path(), &key()));
        // 空のファイルは、結果ではない（もう一度解析する）
        fs::write(result_path(tmp.path(), &key()), b"").unwrap();
        assert!(!has_result(tmp.path(), &key()));
    }

    #[test]
    fn a_corrupt_stored_file_is_refused_when_read() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = result_dir(tmp.path());
        fs::create_dir_all(&dir).unwrap();
        fs::write(result_path(tmp.path(), &key()), b"not gzip").unwrap();
        let error = read(tmp.path(), Some(&key())).unwrap_err();
        assert!(matches!(error, EpsilonError::BadResult(_)), "{error:?}");
    }
}
