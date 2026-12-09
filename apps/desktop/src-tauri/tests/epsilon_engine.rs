//! Epsilon の解析（F26）の、本物のエンジンを使う試験。
//!
//! 環境変数 `JANTAMA_EPSILON_ENGINE` があるときだけ動く。指すフォルダの形で、動く試験が決まる:
//! Windows は、インストール済みの Epsilon AI Reviewer の `resources\engine`（`one_game_*`・`seven_games_*`）、
//! macOS は、Akagi 用の Epsilon-Prism の bot（`epsilon-prism-macos-arm64.zip` を展開したフォルダ。`bridge_*`）。
//! 無い・形が違うときは、理由を出して通る（エンジンは、リポジトリにも試験にも入れない）。本物のエンジンの解析は、半荘 1 つで数秒かかる。
//!
//! - `one_game_*`: 固定データ（FX-4 の結果 `5b821c8a048ff791`）を、一時の半荘のフォルダに置いて解析し、結果の文書が、同じ牌譜を
//!   Python の試験の道具で解析した結果（`packages/engine/tests/fixtures/epsilon/` の写し）と同じ判断を持つことを確かめる。
//! - `seven_games_*`: 7 つの固定データの半荘を、一時の保存先の半荘として置き、「結果の無い半荘すべて」（`epsilon_analyze` が呼ぶのと
//!   同じ `plan_missing` と `run_batch`）で解析すると 7 つの結果ができ、2 回目は何も書かないことを確かめる。
//!   画面からの命令（Tauri の呼び出し）は通さず、命令が使う中身の関数を、本物のエンジンの子のプロセスで動かす。
//!
//! - `bridge_seven_games_*`: 7 つの固定データの半荘を、macOS の bot で「結果の無い半荘すべて」として解析し、本体が組み立てた結果の文書が、
//!   Windows の版の結果（固定データ）と同じ判断の位置・同じ合法手・同じ実際の手（`chosen`）を持ち、値もほとんど同じことを確かめる。
//!   値の違いは、固定データを作った Epsilon と、bot の Epsilon（107d297）の版の違いで、リーチの宣言牌への鳴き・ロンの判断などに出る
//!   （bot の `reference`＝Epsilon の公式の再生でも、同じ違いが出ることを確かめた）。環境変数 `JANTAMA_EPSILON_SAVE_DIR` があれば、
//!   組み立てた文書をそこに写す（画面の側の試験の固定データ `fixtures/epsilon-mac/` を作るため）。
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
use jantama_reviewer_lib::epsilon::bridge::BridgeAnalyzer;
use jantama_reviewer_lib::epsilon::locate::{
    validate_engine_dir, EpsilonEngineKind, ModelKey, ENGINE_DIR_ENV,
};
use jantama_reviewer_lib::epsilon::result_file;
use jantama_reviewer_lib::epsilon::runner::{BridgeProcess, Dirs, Engine, GAME_TIMEOUT};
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

/// 本物のエンジンのフォルダ（その形のもの）。環境変数が無い・形が違うときは、理由を出して `None`（試験は、そのまま通る）。
fn engine_dir_of(kind: EpsilonEngineKind) -> Option<PathBuf> {
    match std::env::var_os(ENGINE_DIR_ENV).filter(|value| !value.is_empty()) {
        Some(dir) => {
            let dir = PathBuf::from(dir);
            if let Err(reason) = validate_engine_dir(&dir, kind) {
                eprintln!("{ENGINE_DIR_ENV} は {kind:?} の形ではないので、この試験は動かしません（{reason}）");
                return None;
            }
            Some(dir)
        }
        None => {
            eprintln!("{ENGINE_DIR_ENV} が無いので、本物のエンジンの試験は動かしません");
            None
        }
    }
}

fn engine_dir() -> Option<PathBuf> {
    engine_dir_of(EpsilonEngineKind::Reviewer)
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
    let model = validate_engine_dir(&engine, EpsilonEngineKind::Reviewer)
        .expect("エンジンのフォルダが使える");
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
    let model = validate_engine_dir(&engine, EpsilonEngineKind::Reviewer)
        .expect("エンジンのフォルダが使える");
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

// ---- macOS: Akagi 用の Epsilon-Prism の bot ----

/// 文書の判断を (席, cause) ごとに引く表（候補は 行動 ID → 損失、実際の手は 行動 ID）。
type DecisionTable = std::collections::BTreeMap<(u64, u64), (Vec<(u64, f64)>, Option<u64>)>;

fn decision_table(doc: &Value) -> DecisionTable {
    let mut table = DecisionTable::new();
    for round in doc["rounds"].as_array().unwrap() {
        let mut position = round["firstEvent"].as_u64().unwrap();
        let mut last = position.wrapping_sub(1);
        for step in round["steps"].as_array().unwrap() {
            if step.get("event").is_some() {
                last = position;
                position += 1;
                continue;
            }
            let rows: Vec<(u64, f64)> = step["candidates"]
                .as_array()
                .unwrap()
                .iter()
                .map(|row| (row[0].as_u64().unwrap(), row[1].as_f64().unwrap()))
                .collect();
            let chosen = step
                .get("chosen")
                .and_then(Value::as_u64)
                .map(|at| rows[at as usize].0);
            let cause = step.get("cause").and_then(Value::as_u64).unwrap_or(last);
            table.insert((step["seat"].as_u64().unwrap(), cause), (rows, chosen));
        }
    }
    table
}

/// 鳴きと槓の候補の牌（(席, cause, 行動 ID) → 並べた牌）。
fn tile_table(doc: &Value) -> std::collections::BTreeMap<(u64, u64, u64), Vec<String>> {
    let mut table = std::collections::BTreeMap::new();
    for round in doc["rounds"].as_array().unwrap() {
        let mut position = round["firstEvent"].as_u64().unwrap();
        let mut last = position.wrapping_sub(1);
        for step in round["steps"].as_array().unwrap() {
            if step.get("event").is_some() {
                last = position;
                position += 1;
                continue;
            }
            let cause = step.get("cause").and_then(Value::as_u64).unwrap_or(last);
            for row in step["candidates"].as_array().unwrap() {
                if let Some(tiles) = row.get(2).and_then(Value::as_array) {
                    let mut tiles: Vec<String> = tiles
                        .iter()
                        .map(|t| t.as_str().unwrap().to_string())
                        .collect();
                    tiles.sort();
                    table.insert(
                        (
                            step["seat"].as_u64().unwrap(),
                            cause,
                            row[0].as_u64().unwrap(),
                        ),
                        tiles,
                    );
                }
            }
        }
    }
    table
}

#[test]
fn bridge_seven_games_match_the_windows_results_and_a_second_call_writes_nothing() {
    let Some(engine) = engine_dir_of(EpsilonEngineKind::Bridge) else {
        return;
    };
    let model =
        validate_engine_dir(&engine, EpsilonEngineKind::Bridge).expect("bot のフォルダが使える");
    let key: ModelKey = model.key.clone();
    // 名前は Windows の版と同じ（結果のファイル名が同じになる）
    assert_eq!(key.text(), "epsilon-prism@v760");
    let tmp = tempfile::tempdir().unwrap();
    let dirs = Dirs::under(&tmp.path().join("config"));
    let data = tmp.path().join("data");
    let store = Store::open(&data).unwrap();
    for id in FIXTURE_IDS {
        let dir = store.session_folder(id).expect("半荘の名前として使える");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join(REPORT_FILE), report_text(id)).unwrap();
    }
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
    let plan = plan_missing(sessions(), &key);
    assert_eq!(plan.targets.len(), 7);
    let mut starts = 0;
    let began = std::time::Instant::now();
    let outcomes = run_batch(
        &mut || {
            starts += 1;
            let (process, ready) = BridgeProcess::start(
                &engine,
                model.dir.as_deref().unwrap(),
                &dirs,
                Arc::clone(&cancel),
            )?;
            BridgeAnalyzer::new(process, model.clone(), &ready)
        },
        &context,
        &plan.targets,
        &mut |_| {},
    );
    eprintln!("7 半荘の解析: {:.1} 秒", began.elapsed().as_secs_f64());
    assert_eq!(starts, 1, "bot は 1 つのプロセスを使い回す");
    let failed: Vec<_> = outcomes
        .iter()
        .filter(|o| o.state != GameState::Done)
        .collect();
    assert!(failed.is_empty(), "{failed:?}");
    // 設定のフォルダの一時の牌譜の置き場には、何も残さない（bot には牌譜を標準入力で渡す）
    assert_eq!(fs::read_dir(&dirs.input).map(|d| d.count()).unwrap_or(0), 0);

    let save = std::env::var_os("JANTAMA_EPSILON_SAVE_DIR").map(PathBuf::from);
    let (mut same, mut values_differ, mut chosen_same, mut chosen_compared) = (0, 0, 0, 0);
    for id in FIXTURE_IDS {
        let session = store.session_folder(id).unwrap();
        let stored = result_file::read(&session, Some(&key)).unwrap().unwrap();
        let doc: Value = serde_json::from_str(&stored.text).unwrap();
        assert_eq!(doc["format"], 7);
        assert_eq!(doc["model"]["displayName"], "Epsilon-Prism");
        assert_eq!(doc["model"]["version"], "v760");
        assert_eq!(doc["temperature"], 0.002);
        if let Some(dir) = &save {
            fs::create_dir_all(dir).unwrap();
            fs::copy(
                result_file::result_path(&session, &key),
                dir.join(format!("{id}.json.gz")),
            )
            .unwrap();
        }
        let mine = decision_table(&doc);
        let windows = decision_table(&reference(id));
        // 鳴きと槓の候補の牌は、Windows の版の結果と同じ（鳴いた牌を含む 3 枚・槓の 4 枚）
        let my_tiles = tile_table(&doc);
        for (key, tiles) in tile_table(&reference(id)) {
            assert_eq!(my_tiles.get(&key), Some(&tiles), "{id}: {key:?} の牌");
        }
        // 判断の位置は同じ。bot に多いのは、九種九牌で流した局の、その判断だけ（Windows の固定データを作った版は書かなかった）
        for key in windows.keys() {
            assert!(mine.contains_key(key), "{id}: {key:?} の判断が無い");
        }
        for key in mine.keys().filter(|k| !windows.contains_key(k)) {
            let codes: Vec<u64> = mine[key].0.iter().map(|(code, _)| *code).collect();
            assert!(
                codes.contains(&371),
                "{id}: {key:?} は余分な判断（{codes:?}）"
            );
        }
        for (key, (rows, chosen)) in &windows {
            let (my_rows, my_chosen) = &mine[key];
            let mut a: Vec<u64> = rows.iter().map(|r| r.0).collect();
            let mut b: Vec<u64> = my_rows.iter().map(|r| r.0).collect();
            a.sort_unstable();
            b.sort_unstable();
            assert_eq!(a, b, "{id}: {key:?} の合法手");
            let worst = rows
                .iter()
                .map(|(code, loss)| {
                    let mine = my_rows.iter().find(|r| r.0 == *code).unwrap().1;
                    (mine - loss).abs()
                })
                .fold(0.0_f64, f64::max);
            if worst <= 1e-4 {
                same += 1;
            } else {
                values_differ += 1;
            }
            if let (Some(theirs), Some(ours)) = (chosen, my_chosen) {
                chosen_compared += 1;
                if theirs == ours {
                    chosen_same += 1;
                }
            }
        }
    }
    eprintln!(
        "値が同じ {same}・違う {values_differ}・実際の手が同じ {chosen_same}/{chosen_compared}"
    );
    // 7 半荘の 4946 判断のうち、値が 1e-4 を超えて違うのは 25（0.5%）だった。版の違いの分として、1% までを認める
    assert!(same > 4900, "{same}");
    assert!(
        values_differ * 100 <= same + values_differ,
        "{values_differ}"
    );
    // 実際の手（chosen）は、どちらにもある判断で、すべて同じ
    assert!(chosen_compared > 4900, "{chosen_compared}");
    assert_eq!(chosen_same, chosen_compared);

    // 2 回目: 何も書かない（計画は空・bot も起こさない）
    let again = plan_missing(sessions(), &key);
    assert!(again.targets.is_empty());
    assert_eq!(again.already_done, 7);
}
