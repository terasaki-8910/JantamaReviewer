//! インストール済みの Epsilon AI Reviewer の解析エンジン（`resources\engine`）を探して、確かめる（F26）。
//!
//! エンジンは、アプリには同梱しない（GPL-3.0 の別のプログラム）。探す順は、(1) 設定 `epsilon_engine_dir`、(2) 環境変数
//! `JANTAMA_EPSILON_ENGINE`（開発と試験用）、(3) 今のユーザーへのインストール先（`%LOCALAPPDATA%\Programs\*\resources\engine`）。
//! 使えるフォルダは、`runtime\bin\java.exe`・`lib\epsilon-reviewer.jar`・`models\models.json` の 3 つが全部あるもの。
//! `models.json` の `defaultModel`（無ければ最初のモデル）が、既定のモデル。`models` に何個か並んでいるときは、設定 `epsilon_model`（`<モデル>@<版>`）で選んだものを
//! 使い、一覧に無いとき（エンジンを入れ替えたあと）は、`defaultModel` に戻して、その理由を持つ（`Located::choosing`）。
//! ここは、ファイルの有無と `models.json` を見るだけで、エンジンを動かさない（動かすのは `runner`）。

use std::ffi::OsStr;
use std::fs;
use std::path::{Path, PathBuf};

use serde::Deserialize;

/// エンジンのフォルダを指す環境変数（開発と試験用）。
pub const ENGINE_DIR_ENV: &str = "JANTAMA_EPSILON_ENGINE";

/// 使えるエンジンのフォルダに要る 3 つのファイル（フォルダからの道）。
const JAVA_PATH: [&str; 3] = ["runtime", "bin", "java.exe"];
const JAR_PATH: [&str; 2] = ["lib", "epsilon-reviewer.jar"];
const MODELS_PATH: [&str; 2] = ["models", "models.json"];

/// `models.json` の大きさの上限（バイト）。
const MODELS_FILE_LIMIT: u64 = 1024 * 1024;

/// どこで見つけたか。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Source {
    /// 設定 `epsilon_engine_dir`。
    Setting,
    /// 環境変数 `JANTAMA_EPSILON_ENGINE`。
    Env,
    /// 今のユーザーへのインストール先。
    Installed,
}

impl Source {
    /// 画面に渡す名前。
    pub fn name(self) -> &'static str {
        match self {
            Source::Setting => "setting",
            Source::Env => "env",
            Source::Installed => "installed",
        }
    }
}

/// モデルの版を指す鍵（結果のファイル名になるので、安全な文字だけ）。
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct ModelKey {
    pub model_id: String,
    pub revision: String,
}

/// `models.json` の 1 モデル。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ModelInfo {
    pub key: ModelKey,
    pub display_name: String,
    pub version: String,
    pub sha256: String,
}

impl ModelKey {
    /// 設定 `epsilon_model` に入れる書き方（`<モデル>@<版>`。結果のファイル名の頭と同じ）。
    pub fn text(&self) -> String {
        format!("{}@{}", self.model_id, self.revision)
    }
}

/// エンジンの `models.json` を読んだ結果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EngineModels {
    /// 既定のモデル（`defaultModel`。無ければ最初のモデル）。
    pub default: ModelInfo,
    /// 使えるモデルすべて（`models.json` の並び。名前に使えない文字があるものは除く）。
    pub all: Vec<ModelInfo>,
}

/// 見つけたエンジン。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Located {
    pub dir: PathBuf,
    pub source: Source,
    /// これから使うモデル。`choosing` で選ぶまでは、既定のモデル（`defaultModel`）。
    pub model: ModelInfo,
    /// エンジンの既定のモデル（`defaultModel`。`choosing` で選んでも変わらない）。
    pub default_model: ModelInfo,
    /// エンジンの一覧にある、使えるモデルすべて（`models.json` の並び）。
    pub models: Vec<ModelInfo>,
    /// 選んだモデルが一覧に無くて、既定のモデルに戻したときの理由。
    pub model_note: Option<String>,
}

impl Located {
    /// 設定 `epsilon_model` の値（`<モデル>@<版>`）で、使うモデルを選ぶ。無い・一覧にあるものなら、そのまま。
    /// 一覧に無いときは、既定のモデルのまま、その理由を `model_note` に持つ（解析も、結果の読みも、既定のモデルで動く）。
    pub fn choosing(mut self, wanted: Option<&str>) -> Located {
        let Some(wanted) = wanted.filter(|text| !text.trim().is_empty()) else {
            return self;
        };
        match self.models.iter().find(|m| m.key.text() == wanted) {
            Some(found) => self.model = found.clone(),
            None => {
                self.model_note = Some(format!(
                    "選んだモデル（{wanted}）が、このエンジンの一覧にありません。既定のモデル（{}）を使います",
                    self.model.key.text()
                ));
            }
        }
        self
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawModel {
    model_id: String,
    revision: String,
    display_name: String,
    version: String,
    #[serde(default)]
    sha256: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawKey {
    model_id: String,
    revision: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawModels {
    models: Vec<RawModel>,
    #[serde(default)]
    default_model: Option<RawKey>,
}

/// ファイル名に使ってよい部分か（英数字・`.`・`_`・`-` の 1 から 64 文字。区切りと `@` を通さない）。
pub fn is_safe_part(text: &str) -> bool {
    !text.is_empty()
        && text.len() <= 64
        && text
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

fn join(dir: &Path, parts: &[&str]) -> PathBuf {
    parts
        .iter()
        .fold(dir.to_path_buf(), |path, part| path.join(part))
}

/// エンジンの Java の実行ファイル。
pub fn java_path(dir: &Path) -> PathBuf {
    join(dir, &JAVA_PATH)
}

/// エンジンの jar。
pub fn jar_path(dir: &Path) -> PathBuf {
    join(dir, &JAR_PATH)
}

/// エンジンのモデルの一覧（`models.json`）。
pub fn models_path(dir: &Path) -> PathBuf {
    join(dir, &MODELS_PATH)
}

/// エンジンのネイティブの部品（libtorch）のフォルダ。
pub fn native_dir(dir: &Path) -> PathBuf {
    dir.join("native")
}

/// `models.json` の文字から、既定のモデルと、使えるモデルの一覧を読む。
fn read_models(text: &str) -> Result<EngineModels, String> {
    let raw: RawModels =
        serde_json::from_str(text).map_err(|e| format!("models.json を読めません（{e}）"))?;
    let chosen = match &raw.default_model {
        Some(default) => raw
            .models
            .iter()
            .find(|m| m.model_id == default.model_id && m.revision == default.revision)
            .ok_or_else(|| {
                format!(
                    "models.json の defaultModel（{}@{}）が、モデルの一覧にありません",
                    default.model_id, default.revision
                )
            })?,
        None => raw
            .models
            .first()
            .ok_or_else(|| "models.json にモデルがありません".to_string())?,
    };
    if !is_safe_part(&chosen.model_id) || !is_safe_part(&chosen.revision) {
        return Err(format!(
            "モデルの名前（{}@{}）に、使えない文字があります",
            chosen.model_id, chosen.revision
        ));
    }
    let all = raw
        .models
        .iter()
        .filter(|m| is_safe_part(&m.model_id) && is_safe_part(&m.revision))
        .map(info_of)
        .collect();
    Ok(EngineModels {
        default: info_of(chosen),
        all,
    })
}

fn info_of(raw: &RawModel) -> ModelInfo {
    ModelInfo {
        key: ModelKey {
            model_id: raw.model_id.clone(),
            revision: raw.revision.clone(),
        },
        display_name: raw.display_name.clone(),
        version: raw.version.clone(),
        sha256: raw.sha256.clone(),
    }
}

/// フォルダがエンジンとして使えるか確かめて、既定のモデルを返す。使えないときは、その理由。
pub fn validate_engine_dir(dir: &Path) -> Result<ModelInfo, String> {
    read_engine(dir).map(|engine| engine.default)
}

/// フォルダがエンジンとして使えるか確かめて、既定のモデルと使えるモデルの一覧を返す。使えないときは、その理由。
pub fn read_engine(dir: &Path) -> Result<EngineModels, String> {
    if !dir.is_dir() {
        return Err(format!("フォルダがありません: {}", dir.display()));
    }
    for (path, what) in [
        (java_path(dir), "runtime\\bin\\java.exe"),
        (jar_path(dir), "lib\\epsilon-reviewer.jar"),
        (models_path(dir), "models\\models.json"),
    ] {
        if !path.is_file() {
            return Err(format!(
                "Epsilon AI Reviewer の解析エンジンのフォルダではありません（{what} がありません）: {}",
                dir.display()
            ));
        }
    }
    let models = models_path(dir);
    let size = fs::metadata(&models)
        .map(|m| m.len())
        .map_err(|e| e.to_string())?;
    if size > MODELS_FILE_LIMIT {
        return Err("models.json が大きすぎます".to_string());
    }
    let text =
        fs::read_to_string(&models).map_err(|e| format!("models.json を読めません（{e}）"))?;
    read_models(text.trim_start_matches('\u{feff}'))
}

/// インストール先（`<Programs>\*\resources\engine`）の候補。名前の順（毎回同じ順にする）。
fn installed_candidates(programs: &Path) -> Vec<PathBuf> {
    let Ok(entries) = fs::read_dir(programs) else {
        return Vec::new();
    };
    let mut found: Vec<PathBuf> = entries
        .flatten()
        .filter(|entry| entry.file_type().is_ok_and(|t| t.is_dir()))
        .map(|entry| entry.path().join("resources").join("engine"))
        .filter(|path| path.is_dir())
        .collect();
    found.sort();
    found
}

fn located(dir: PathBuf, source: Source, engine: EngineModels) -> Located {
    Located {
        dir,
        source,
        model: engine.default.clone(),
        default_model: engine.default,
        models: engine.all,
        model_note: None,
    }
}

/// エンジンを探す。`setting` は設定の値、`env` は環境変数の値、`programs` は今のユーザーのインストール先の親（`%LOCALAPPDATA%\Programs`）。
/// 設定か環境変数が指すフォルダが使えなくても、次の探し方へ進む（見つからなければ、使えなかった理由を返す）。
pub fn locate_epsilon_engine(
    setting: Option<&Path>,
    env: Option<&OsStr>,
    programs: Option<&Path>,
) -> Result<Located, String> {
    let mut reasons: Vec<String> = Vec::new();
    let named = [
        (
            Source::Setting,
            setting.map(Path::to_path_buf),
            "設定で選んだフォルダ",
        ),
        (Source::Env, env.map(PathBuf::from), "環境変数のフォルダ"),
    ];
    for (source, path, label) in named {
        let Some(path) = path.filter(|p| !p.as_os_str().is_empty()) else {
            continue;
        };
        match read_engine(&path) {
            Ok(engine) => {
                // 相対パスで渡されても、子のプロセスの作業のフォルダを変えたあとで、同じ場所を指すように、絶対パスにする
                let dir = std::path::absolute(&path).unwrap_or(path);
                return Ok(located(dir, source, engine));
            }
            Err(reason) => reasons.push(format!("{label}は使えません: {reason}")),
        }
    }
    if let Some(programs) = programs {
        for dir in installed_candidates(programs) {
            if let Ok(engine) = read_engine(&dir) {
                return Ok(located(dir, Source::Installed, engine));
            }
        }
        reasons.push(format!(
            "Epsilon AI Reviewer が、インストール先（{}）に見つかりません",
            programs.display()
        ));
    } else {
        reasons.push("Epsilon AI Reviewer のインストール先を調べられません".to_string());
    }
    Err(reasons.join("。"))
}

#[cfg(test)]
mod tests {
    use super::*;

    const MODELS: &str = r#"{
      "models": [
        {"modelId": "epsilon-prism", "revision": "v760", "displayName": "Epsilon-Prism", "version": "v760", "sha256": "90b3"},
        {"modelId": "other", "revision": "v1", "displayName": "Other", "version": "v1", "sha256": "ffff"}
      ],
      "defaultModel": {"modelId": "epsilon-prism", "revision": "v760"}
    }"#;

    /// 3 つのファイルを持つ、偽のエンジンのフォルダ。
    fn fake_engine(dir: &Path, models: &str) {
        for path in [java_path(dir), jar_path(dir)] {
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, b"x").unwrap();
        }
        fs::create_dir_all(models_path(dir).parent().unwrap()).unwrap();
        fs::write(models_path(dir), models).unwrap();
    }

    #[test]
    fn a_folder_with_the_three_files_is_usable_and_the_default_model_is_read() {
        let tmp = tempfile::tempdir().unwrap();
        fake_engine(tmp.path(), MODELS);
        let model = validate_engine_dir(tmp.path()).unwrap();
        assert_eq!(model.key.model_id, "epsilon-prism");
        assert_eq!(model.key.revision, "v760");
        assert_eq!(model.display_name, "Epsilon-Prism");
        assert_eq!(model.version, "v760");
        assert_eq!(model.sha256, "90b3");
        // 前の方の BOM があっても読める
        fake_engine(tmp.path(), &format!("\u{feff}{MODELS}"));
        assert!(validate_engine_dir(tmp.path()).is_ok());
    }

    #[test]
    fn a_folder_missing_any_one_of_the_three_files_is_refused_and_names_it() {
        for (missing, name) in [
            (0, "runtime\\bin\\java.exe"),
            (1, "lib\\epsilon-reviewer.jar"),
            (2, "models\\models.json"),
        ] {
            let tmp = tempfile::tempdir().unwrap();
            fake_engine(tmp.path(), MODELS);
            let path = [
                java_path(tmp.path()),
                jar_path(tmp.path()),
                models_path(tmp.path()),
            ][missing]
                .clone();
            fs::remove_file(path).unwrap();
            let reason = validate_engine_dir(tmp.path()).unwrap_err();
            assert!(reason.contains(name), "{reason}");
        }
        let nowhere = Path::new("no-such-folder-for-epsilon");
        assert!(validate_engine_dir(nowhere)
            .unwrap_err()
            .contains("フォルダがありません"));
    }

    #[test]
    fn the_default_model_decides_and_a_missing_default_falls_back_to_the_first() {
        let tmp = tempfile::tempdir().unwrap();
        let second = MODELS.replace(
            r#""defaultModel": {"modelId": "epsilon-prism", "revision": "v760"}"#,
            r#""defaultModel": {"modelId": "other", "revision": "v1"}"#,
        );
        fake_engine(tmp.path(), &second);
        assert_eq!(
            validate_engine_dir(tmp.path()).unwrap().key.model_id,
            "other"
        );
        let no_default = MODELS.replace(
            r#","defaultModel": {"modelId": "epsilon-prism", "revision": "v760"}"#,
            "",
        );
        let no_default = no_default.replace(
            r#",
      "defaultModel": {"modelId": "epsilon-prism", "revision": "v760"}"#,
            "",
        );
        fake_engine(tmp.path(), &no_default);
        assert_eq!(
            validate_engine_dir(tmp.path()).unwrap().key.model_id,
            "epsilon-prism"
        );
        // 一覧に無い default・空の一覧・壊れた文は断る
        for bad in [
            r#"{"models": [], "defaultModel": null}"#,
            r#"{"models": [{"modelId": "a", "revision": "b", "displayName": "c", "version": "d"}], "defaultModel": {"modelId": "x", "revision": "y"}}"#,
            r#"{"models": []}"#,
            "{",
            "[]",
        ] {
            fake_engine(tmp.path(), bad);
            assert!(validate_engine_dir(tmp.path()).is_err(), "{bad}");
        }
    }

    #[test]
    fn every_usable_model_is_listed_in_the_order_of_the_file_and_the_default_is_one_of_them() {
        let tmp = tempfile::tempdir().unwrap();
        fake_engine(tmp.path(), MODELS);
        let engine = read_engine(tmp.path()).unwrap();
        assert_eq!(
            engine.all.iter().map(|m| m.key.text()).collect::<Vec<_>>(),
            ["epsilon-prism@v760", "other@v1"]
        );
        assert_eq!(engine.default.key.text(), "epsilon-prism@v760");
        assert!(engine.all.contains(&engine.default));
        // 1 つだけのエンジンは、一覧も 1 つ
        let one = r#"{"models": [{"modelId": "solo", "revision": "v2", "displayName": "Solo", "version": "v2"}]}"#;
        fake_engine(tmp.path(), one);
        let engine = read_engine(tmp.path()).unwrap();
        assert_eq!(engine.all.len(), 1);
        assert_eq!(engine.default.key.text(), "solo@v2");
        // 名前に使えない文字のあるモデルは、一覧に入れない（既定が使えるなら、エンジンは使える）
        let odd = MODELS.replace(r#""modelId": "other""#, r#""modelId": "o/ther""#);
        fake_engine(tmp.path(), &odd);
        let engine = read_engine(tmp.path()).unwrap();
        assert_eq!(engine.all.len(), 1);
        assert_eq!(engine.all[0].key.text(), "epsilon-prism@v760");
    }

    #[test]
    fn the_chosen_model_is_used_when_listed_and_the_default_comes_back_with_a_reason_when_not() {
        let tmp = tempfile::tempdir().unwrap();
        let programs = tmp.path().join("Programs");
        let engine_dir = programs.join("Epsilon").join("resources").join("engine");
        fake_engine(&engine_dir, MODELS);
        let found = locate_epsilon_engine(None, None, Some(&programs)).unwrap();
        // 選ばなければ、既定（defaultModel）。理由は無い
        assert_eq!(found.model.key.text(), "epsilon-prism@v760");
        assert_eq!(found.models.len(), 2);
        assert_eq!(found.model_note, None);
        for none in [None, Some(""), Some("  ")] {
            let same = found.clone().choosing(none);
            assert_eq!(same.model.key.text(), "epsilon-prism@v760", "{none:?}");
            assert_eq!(same.model_note, None, "{none:?}");
        }
        // 一覧にあるモデルを選べば、それを使う。理由は無い。一覧は変わらない
        let other = found.clone().choosing(Some("other@v1"));
        assert_eq!(other.model.key.text(), "other@v1");
        assert_eq!(other.model.display_name, "Other");
        assert_eq!(other.model_note, None);
        assert_eq!(other.models, found.models);
        // 既定を選んでも、同じ
        assert_eq!(
            found
                .clone()
                .choosing(Some("epsilon-prism@v760"))
                .model
                .key
                .text(),
            "epsilon-prism@v760"
        );
        // 一覧に無いモデル（エンジンを入れ替えたあと）・版だけ違うモデルは、既定に戻して、理由を持つ
        for missing in ["gone@v9", "other@v2", "epsilon-prism@v759"] {
            let fell_back = found.clone().choosing(Some(missing));
            assert_eq!(
                fell_back.model.key.text(),
                "epsilon-prism@v760",
                "{missing}"
            );
            let note = fell_back.model_note.expect("理由がある");
            assert!(note.contains(missing), "{note}");
            assert!(note.contains("epsilon-prism@v760"), "{note}");
        }
        // 既定が 2 番目のエンジンでは、既定はそちら
        let second = MODELS.replace(
            r#""defaultModel": {"modelId": "epsilon-prism", "revision": "v760"}"#,
            r#""defaultModel": {"modelId": "other", "revision": "v1"}"#,
        );
        fake_engine(&engine_dir, &second);
        let found = locate_epsilon_engine(None, None, Some(&programs)).unwrap();
        assert_eq!(found.model.key.text(), "other@v1");
        assert_eq!(
            found
                .clone()
                .choosing(Some("epsilon-prism@v760"))
                .model
                .key
                .text(),
            "epsilon-prism@v760"
        );
        assert_eq!(found.choosing(Some("zzz@v1")).model.key.text(), "other@v1");
    }

    #[test]
    fn a_model_name_that_cannot_be_a_file_name_is_refused() {
        for (id, revision) in [
            ("a/b", "v1"),
            ("..\\x", "v1"),
            ("a", "v@1"),
            ("a", ""),
            ("", "v1"),
            ("a b", "v1"),
            ("日本語", "v1"),
            (&"x".repeat(65), "v1"),
        ] {
            let models = format!(
                r#"{{"models": [{{"modelId": {id:?}, "revision": {revision:?}, "displayName": "n", "version": "v"}}]}}"#
            );
            let tmp = tempfile::tempdir().unwrap();
            fake_engine(tmp.path(), &models);
            let reason = validate_engine_dir(tmp.path()).unwrap_err();
            assert!(
                reason.contains("使えない文字") || reason.contains("読めません"),
                "{id}@{revision}: {reason}"
            );
        }
        assert!(is_safe_part("epsilon-prism"));
        assert!(is_safe_part("v760"));
        assert!(is_safe_part("1.2_rc-3"));
        assert!(!is_safe_part("a@b"));
    }

    #[test]
    fn the_setting_beats_the_environment_beats_the_installed_one() {
        let tmp = tempfile::tempdir().unwrap();
        let setting = tmp.path().join("setting");
        let env = tmp.path().join("env");
        let programs = tmp.path().join("Programs");
        let installed = programs
            .join("Epsilon AI Reviewer")
            .join("resources")
            .join("engine");
        for dir in [&setting, &env, &installed] {
            fake_engine(dir, MODELS);
        }
        let all =
            locate_epsilon_engine(Some(&setting), Some(env.as_os_str()), Some(&programs)).unwrap();
        assert_eq!(
            (all.source, all.dir.clone()),
            (Source::Setting, setting.clone())
        );
        let without_setting =
            locate_epsilon_engine(None, Some(env.as_os_str()), Some(&programs)).unwrap();
        assert_eq!(without_setting.source, Source::Env);
        let only_installed = locate_epsilon_engine(None, None, Some(&programs)).unwrap();
        assert_eq!(
            (only_installed.source, only_installed.dir),
            (Source::Installed, installed)
        );
        // 空の設定・空の環境変数は、無いのと同じ
        let empty =
            locate_epsilon_engine(Some(Path::new("")), Some(OsStr::new("")), Some(&programs))
                .unwrap();
        assert_eq!(empty.source, Source::Installed);
    }

    #[test]
    fn an_unusable_setting_falls_through_and_is_named_when_nothing_is_found() {
        let tmp = tempfile::tempdir().unwrap();
        let programs = tmp.path().join("Programs");
        fs::create_dir_all(&programs).unwrap();
        let broken = tmp.path().join("broken");
        fs::create_dir_all(&broken).unwrap();
        let reason = locate_epsilon_engine(Some(&broken), None, Some(&programs)).unwrap_err();
        assert!(
            reason.contains("設定で選んだフォルダは使えません"),
            "{reason}"
        );
        assert!(reason.contains("インストール先"), "{reason}");
        // インストール先が見つかれば、使えない設定は黙って飛ばす
        let installed = programs.join("Epsilon").join("resources").join("engine");
        fake_engine(&installed, MODELS);
        assert_eq!(
            locate_epsilon_engine(Some(&broken), None, Some(&programs))
                .unwrap()
                .source,
            Source::Installed
        );
        assert!(locate_epsilon_engine(None, None, None)
            .unwrap_err()
            .contains("調べられません"));
    }

    #[test]
    fn the_installed_scan_skips_folders_without_a_whole_engine_and_goes_in_name_order() {
        let tmp = tempfile::tempdir().unwrap();
        let programs = tmp.path().join("Programs");
        // ほかのアプリ（engine の無いもの・3 つが揃っていないもの）
        fs::create_dir_all(programs.join("Anki")).unwrap();
        fs::create_dir_all(
            programs
                .join("Half")
                .join("resources")
                .join("engine")
                .join("lib"),
        )
        .unwrap();
        fs::write(programs.join("a-file"), b"x").unwrap();
        // 揃った 2 つ: 名前の順で先のものを使う
        fake_engine(
            &programs.join("B-App").join("resources").join("engine"),
            MODELS,
        );
        fake_engine(
            &programs.join("A-App").join("resources").join("engine"),
            MODELS,
        );
        let found = locate_epsilon_engine(None, None, Some(&programs)).unwrap();
        assert!(
            found.dir.starts_with(programs.join("A-App")),
            "{:?}",
            found.dir
        );
    }
}
