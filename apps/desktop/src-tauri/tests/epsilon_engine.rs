//! Epsilon の解析（F26。下書き）の、本物のエンジンを使う試験。
//!
//! 環境変数 `JANTAMA_EPSILON_ENGINE`（インストール済みの Epsilon AI Reviewer の `resources\engine` のフォルダ）があるときだけ動く。
//! 無ければ、理由を出して通る（エンジンは、リポジトリにも試験にも入れない）。本物のエンジンの解析は、半荘 1 つで数秒かかる。
//!
//! - `one_game_*`: 固定データ（FX-4 の結果 `5b821c8a048ff791`）を、一時の半荘のフォルダに置いて解析し、結果の文書が、同じ牌譜を
//!   Python の試験の道具で解析した結果（`packages/engine/tests/fixtures/epsilon/` の写し）と同じ判断を持つことを確かめる。
//! - `seven_games_*`: 7 つの固定データの半荘を、一時の保存先の半荘として置き、「結果の無い半荘すべて」（`epsilon_analyze` が呼ぶのと
//!   同じ `plan_missing` と `run_batch`）で解析すると 7 つの結果ができ、2 回目は何も書かないことを確かめる。
//!   画面からの命令（Tauri の呼び出し）は通さず、命令が使う中身の関数を、本物のエンジンの子のプロセスで動かす。
//!
//! 設定のフォルダ・保存先は、どちらも一時のフォルダ（`JANTAMA_CONFIG_DIR` も、本物の保存先も、使わない）。

use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use std::time::Duration;

use flate2::read::GzDecoder;
use jantama_reviewer_lib::epsilon::analyze::{analyze_game, Context, POLL_INTERVAL};
use jantama_reviewer_lib::epsilon::batch::{
    check_model, plan_missing, run_batch, BatchContext, GameState,
};
use jantama_reviewer_lib::epsilon::locate::{validate_engine_dir, ModelKey, ENGINE_DIR_ENV};
use jantama_reviewer_lib::epsilon::result_file;
use jantama_reviewer_lib::epsilon::runner::{Dirs, Engine, GAME_TIMEOUT};
use jantama_reviewer_lib::store::{Store, REPORT_FILE};
use serde_json::Value;

/// 固定データの半荘（`packages/engine/tests/fixtures/reports/<名前>.json` と `epsilon/<名前>.json.gz`）。
const FIXTURE_IDS: [&str; 7] = [
    "002ca97adccc486d",
    "20261011-153540",
    "3a36dac7c7fc18ce",
    "5b821c8a048ff791",
    "be0a2a523fdd7758",
    "f738896995c33fed",
    "f9da87cbcd7af5e9",
];
const FX4: &str = "5b821c8a048ff791";

fn fixtures_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../packages/engine/tests/fixtures")
        .canonicalize()
        .expect("固定データのフォルダがある")
}

fn report_text(id: &str) -> String {
    fs::read_to_string(fixtures_dir().join("reports").join(format!("{id}.json"))).unwrap()
}

/// 参照の結果（Python の道具が同じ牌譜から作ったもの）の文書。
fn reference(id: &str) -> Value {
    let gz = fs::read(fixtures_dir().join("epsilon").join(format!("{id}.json.gz"))).unwrap();
    let mut text = String::new();
    GzDecoder::new(&gz[..]).read_to_string(&mut text).unwrap();
    serde_json::from_str(&text).unwrap()
}

/// 本物のエンジンのフォルダ。環境変数が無ければ、理由を出して `None`（試験は、そのまま通る）。
fn engine_dir() -> Option<PathBuf> {
    match std::env::var_os(ENGINE_DIR_ENV).filter(|value| !value.is_empty()) {
        Some(dir) => Some(PathBuf::from(dir)),
        None => {
            eprintln!("{ENGINE_DIR_ENV} が無いので、本物のエンジンの試験は動かしません");
            None
        }
    }
}

/// 数は、整数なら同じ値・小数なら 1e-6 以内で同じとして、2 つの JSON を比べる。違うところの道を返す。
fn differences(path: &str, a: &Value, b: &Value, out: &mut Vec<String>) {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => {
            let same = match (x.as_i64(), y.as_i64()) {
                (Some(p), Some(q)) => p == q,
                _ => (x.as_f64().unwrap() - y.as_f64().unwrap()).abs() <= 1e-6,
            };
            if !same {
                out.push(format!("{path}: {x} と {y}"));
            }
        }
        (Value::Array(x), Value::Array(y)) => {
            if x.len() != y.len() {
                out.push(format!("{path}: 長さ {} と {}", x.len(), y.len()));
                return;
            }
            for (index, (p, q)) in x.iter().zip(y).enumerate() {
                differences(&format!("{path}[{index}]"), p, q, out);
            }
        }
        (Value::Object(x), Value::Object(y)) => {
            for key in x.keys().chain(y.keys().filter(|k| !x.contains_key(*k))) {
                match (x.get(key), y.get(key)) {
                    (Some(p), Some(q)) => differences(&format!("{path}.{key}"), p, q, out),
                    _ => out.push(format!("{path}.{key}: 片方に無い")),
                }
            }
        }
        _ => {
            if a != b {
                out.push(format!("{path}: {a} と {b}"));
            }
        }
    }
}

/// 毎回変わる 2 つ（結果の id と作った時刻）を除いて、結果の文書を比べる。違いが無ければ、空。
fn compare_documents(actual: &Value, expected: &Value) -> Vec<String> {
    let strip = |doc: &Value| {
        let mut doc = doc.clone();
        if let Some(object) = doc.as_object_mut() {
            object.remove("resultId");
            object.remove("createdAt");
        }
        doc
    };
    let mut out = Vec::new();
    differences("$", &strip(actual), &strip(expected), &mut out);
    out
}

fn decision_count(doc: &Value) -> usize {
    doc["rounds"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|round| round["steps"].as_array().unwrap())
        .filter(|step| step.get("seat").is_some())
        .count()
}

#[test]
fn one_game_is_analyzed_by_the_real_engine_into_a_valid_document_equal_to_the_reference() {
    let Some(engine) = engine_dir() else {
        return;
    };
    let model = validate_engine_dir(&engine).expect("エンジンのフォルダが使える");
    let key = model.key.clone();
    let tmp = tempfile::tempdir().unwrap();
    let dirs = Dirs::under(&tmp.path().join("config"));
    let session = tmp.path().join("games").join("20261009-190953");
    fs::create_dir_all(&session).unwrap();
    fs::write(session.join(REPORT_FILE), report_text(FX4)).unwrap();

    let cancel = Arc::new(AtomicBool::new(false));
    let mut engine =
        Engine::start(&engine, &dirs, Arc::clone(&cancel)).expect("エンジンを起こせる");
    check_model(&mut engine, &key).expect("モデルが使える");
    let context = Context {
        model: &key,
        work_dir: &dirs.input,
        timeout: GAME_TIMEOUT,
        poll: POLL_INTERVAL,
        cancel: &cancel,
    };
    let saved =
        analyze_game(&mut engine, &context, "20261009-190953", &session).expect("半荘を解析できる");
    drop(engine);

    // 置いた場所と名前
    assert_eq!(
        saved,
        session
            .join("epsilon")
            .join(format!("{}@{}.json.gz", key.model_id, key.revision))
    );
    // 半荘のフォルダに足したのは、epsilon/ だけ。一時の牌譜は残らない。書きかけのファイルも無い
    let mut names: Vec<String> = fs::read_dir(&session)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    assert_eq!(names, ["epsilon", "report.json"]);
    assert_eq!(fs::read_dir(session.join("epsilon")).unwrap().count(), 1);
    assert_eq!(fs::read_dir(&dirs.input).map(|d| d.count()).unwrap_or(0), 0);

    // 結果の文書は、形 6 で、頼んだモデルのもの。判断は、参照の結果と同じ
    let stored = result_file::read(&session, Some(&key)).unwrap().unwrap();
    let doc: Value = serde_json::from_str(&stored.text).unwrap();
    assert_eq!(doc["format"], 6);
    assert_eq!(doc["model"]["modelId"], key.model_id.as_str());
    assert_eq!(doc["model"]["revision"], key.revision.as_str());
    let expected = reference(FX4);
    assert_eq!(decision_count(&doc), decision_count(&expected));
    // 文書の判断は 4 席ぶん（FX-4 は 279）。自分の判断 70 への当てはめは、エンジンの TypeScript の試験が確かめる
    assert_eq!(decision_count(&doc), 279);
    let differing = compare_documents(&doc, &expected);
    assert!(
        differing.is_empty(),
        "参照との違い（先頭の 20 件）: {:#?}",
        &differing[..differing.len().min(20)]
    );
}

#[test]
fn seven_games_are_analyzed_by_all_missing_and_a_second_call_writes_nothing() {
    let Some(engine) = engine_dir() else {
        return;
    };
    let model = validate_engine_dir(&engine).expect("エンジンのフォルダが使える");
    let key: ModelKey = model.key.clone();
    let tmp = tempfile::tempdir().unwrap();
    let dirs = Dirs::under(&tmp.path().join("config"));
    let data = tmp.path().join("data");
    let store = Store::open(&data).unwrap();
    for id in FIXTURE_IDS {
        let dir = store.session_folder(id).expect("半荘の名前として使える");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join(REPORT_FILE), report_text(id)).unwrap();
    }
    // 取り込んでいない半荘（結果が無い）が 1 つ混じっていても、数えるだけで、解析しない
    let empty = store.session_folder("20261201-000000").unwrap();
    fs::create_dir_all(&empty).unwrap();

    let sessions = || -> Vec<(String, PathBuf)> {
        store
            .local_session_ids()
            .unwrap()
            .into_iter()
            .map(|id| {
                let dir = store.session_folder(&id).unwrap();
                (id, dir)
            })
            .collect()
    };
    let cancel = Arc::new(AtomicBool::new(false));
    let context = BatchContext {
        model: &key,
        work_dir: &dirs.input,
        timeout: GAME_TIMEOUT,
        poll: POLL_INTERVAL,
        cancel: &cancel,
    };

    // 1 回目: 結果の無い半荘すべて
    let plan = plan_missing(sessions(), &key);
    assert_eq!(plan.targets.len(), 7);
    assert_eq!((plan.already_done, plan.without_report), (0, 1));
    let mut starts = 0;
    let outcomes = run_batch(
        &mut || {
            starts += 1;
            Engine::start(&engine, &dirs, Arc::clone(&cancel))
        },
        &context,
        &plan.targets,
        &mut |_| {},
    );
    assert_eq!(starts, 1, "エンジンは 1 つのプロセスを使い回す");
    let failed: Vec<_> = outcomes
        .iter()
        .filter(|o| o.state != GameState::Done)
        .collect();
    assert!(failed.is_empty(), "{failed:?}");
    assert_eq!(outcomes.len(), 7);
    let result_paths: Vec<PathBuf> = FIXTURE_IDS
        .iter()
        .map(|id| result_file::result_path(&store.session_folder(id).unwrap(), &key))
        .collect();
    for path in &result_paths {
        assert!(path.is_file(), "{}", path.display());
    }
    assert!(!empty.join("epsilon").exists());
    // どの結果も、参照と同じ判断を持つ
    for id in FIXTURE_IDS {
        let stored = result_file::read(&store.session_folder(id).unwrap(), Some(&key))
            .unwrap()
            .unwrap();
        let doc: Value = serde_json::from_str(&stored.text).unwrap();
        let differing = compare_documents(&doc, &reference(id));
        assert!(
            differing.is_empty(),
            "{id}: 参照との違い（先頭の 10 件）: {:#?}",
            &differing[..differing.len().min(10)]
        );
    }
    let written: Vec<(Vec<u8>, std::time::SystemTime)> = result_paths
        .iter()
        .map(|p| {
            (
                fs::read(p).unwrap(),
                fs::metadata(p).unwrap().modified().unwrap(),
            )
        })
        .collect();

    // 2 回目: 何も書かない（計画は空・エンジンも起こさない）
    std::thread::sleep(Duration::from_millis(50));
    let again = plan_missing(sessions(), &key);
    assert!(again.targets.is_empty());
    assert_eq!((again.already_done, again.without_report), (7, 1));
    let none = run_batch(
        &mut || -> Result<Engine, _> {
            panic!("結果がそろっているので、エンジンは起こさない")
        },
        &context,
        &again.targets,
        &mut |_| {},
    );
    assert!(none.is_empty());
    // 計画を通さず、7 つをそのまま渡しても、飛ばすだけ（エンジンを起こさず、ファイルも変えない）
    let skipped = run_batch(
        &mut || -> Result<Engine, _> {
            panic!("結果がそろっているので、エンジンは起こさない")
        },
        &context,
        &plan.targets,
        &mut |_| {},
    );
    assert_eq!(skipped.len(), 7);
    assert!(skipped.iter().all(|o| o.state == GameState::Skipped));
    for (path, (bytes, modified)) in result_paths.iter().zip(&written) {
        assert_eq!(&fs::read(path).unwrap(), bytes);
        assert_eq!(&fs::metadata(path).unwrap().modified().unwrap(), modified);
    }
    // 結果のフォルダに、書きかけ（.part）や余分なファイルが無い
    for id in FIXTURE_IDS {
        let dir = result_file::result_dir(&store.session_folder(id).unwrap());
        assert_eq!(fs::read_dir(dir).unwrap().count(), 1, "{id}");
    }
}
