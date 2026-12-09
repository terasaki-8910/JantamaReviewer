//! 半荘 1 つを Epsilon で解析する（F26）: `report.json` の `mjai_log` → 一時の mjai ファイル → `importFile` → `startAnalysis` →
//! `job` を待つ → `result` → 確かめて置く。エンジンのプロセスは、呼ぶ側が起こして渡す（`Rpc`）。ここはエンジンを起こさない。
//!
//! 一時の mjai ファイル（1 行に 1 つの出来事の JSON。UTF-8・LF）は、本体の作業のフォルダに書き、終わったら（失敗しても）消す。
//! 半荘のフォルダに足すのは、置いた結果（`epsilon/<モデル>@<版>.json.gz`）だけ。半荘 1 つにかけてよい時間は `ctx.timeout`（既定 5 分）。

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use super::error::EpsilonError;
use super::locate::ModelKey;
use super::result_file;
use super::runner::Rpc;
use crate::store::REPORT_FILE;

/// エンジンが読む牌譜の上限（バイト）。エンジンの決まり（16 MiB）。
pub const MAX_MJAI_BYTES: usize = 16 * 1024 * 1024;
/// `job` を見にいく間隔の既定。
pub const POLL_INTERVAL: Duration = Duration::from_millis(300);
/// 待つ間に、取り消しを見る間隔。
const SLEEP_SLICE: Duration = Duration::from_millis(50);

/// 解析の決まり。
pub struct Context<'a> {
    /// 解析するモデル。
    pub model: &'a ModelKey,
    /// 一時の mjai ファイルを置くフォルダ（本体の作業のフォルダ。無ければ作る）。
    pub work_dir: &'a Path,
    /// 半荘 1 つにかけてよい時間。
    pub timeout: Duration,
    /// `job` を見にいく間隔。
    pub poll: Duration,
    /// 取り消しの旗。
    pub cancel: &'a AtomicBool,
}

/// 一時のファイル。手放すときに消す。
struct TempFile(PathBuf);

impl Drop for TempFile {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

/// `report.json` の文字から、牌譜（`mjai_log` の出来事の並び）を取り出す。どれも JSON のオブジェクト。
pub fn mjai_events(report: &str) -> Result<Vec<Value>, EpsilonError> {
    let value: Value = serde_json::from_str(report)
        .map_err(|e| EpsilonError::BadReport(format!("JSON として読めません: {e}")))?;
    let log = match value {
        Value::Object(mut object) => object.remove("mjai_log"),
        _ => None,
    };
    let Some(Value::Array(log)) = log.filter(|log| log.as_array().is_some_and(|a| !a.is_empty()))
    else {
        return Err(EpsilonError::BadReport("mjai_log がありません".to_string()));
    };
    if log.iter().any(|event| !event.is_object()) {
        return Err(EpsilonError::BadReport(
            "mjai_log に、出来事でないものがあります".to_string(),
        ));
    }
    Ok(log)
}

/// 半荘のフォルダの `report.json` を読む。無ければ `NoReport`。
pub fn read_report(session_id: &str, session_dir: &Path) -> Result<String, EpsilonError> {
    let report_path = session_dir.join(REPORT_FILE);
    match fs::read_to_string(&report_path) {
        Ok(text) => Ok(text),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            Err(EpsilonError::NoReport(session_id.to_string()))
        }
        Err(e) => Err(EpsilonError::Io(format!("{}: {e}", report_path.display()))),
    }
}

/// `report.json` の文字から、エンジンに渡す mjai の文（1 行に 1 つの出来事）を作る。
pub fn mjai_text(report: &str) -> Result<String, EpsilonError> {
    let mut text = String::new();
    for event in mjai_events(report)? {
        // 日本語などは、そのまま（\u の形にしない）書く
        text.push_str(&event.to_string());
        text.push('\n');
    }
    if text.len() > MAX_MJAI_BYTES {
        return Err(EpsilonError::BadReport(format!(
            "牌譜が大きすぎます（{} バイト。上限は 16 MiB）",
            text.len()
        )));
    }
    Ok(text)
}

/// 取り消されていないか確かめながら、`duration` だけ待つ。時間切れの時刻を越えたら、そこで切り上げる。
fn pause(duration: Duration, deadline: Instant, cancel: &AtomicBool) -> Result<(), EpsilonError> {
    let until = Instant::now() + duration;
    loop {
        if cancel.load(Ordering::SeqCst) {
            return Err(EpsilonError::Cancelled);
        }
        let now = Instant::now();
        if now >= deadline {
            return Err(EpsilonError::Timeout);
        }
        if now >= until {
            return Ok(());
        }
        thread::sleep(SLEEP_SLICE.min(until - now));
    }
}

/// 答えの文字の欄を取り出す。
fn string_field(response: &Value, name: &str, command: &str) -> Result<String, EpsilonError> {
    response
        .get(name)
        .and_then(Value::as_str)
        .filter(|text| !text.is_empty())
        .map(str::to_string)
        .ok_or_else(|| EpsilonError::Protocol(format!("{command} の答えに {name} がありません")))
}

/// 半荘 1 つを解析して、結果を置く。置いたファイルの場所を返す。
/// 失敗の理由が `is_fatal` なら、エンジンのプロセスは使えない（呼ぶ側が止める）。そうでなければ、同じエンジンで次の半荘を解析できる。
pub fn analyze_game(
    rpc: &mut dyn Rpc,
    ctx: &Context<'_>,
    session_id: &str,
    session_dir: &Path,
) -> Result<PathBuf, EpsilonError> {
    let report = read_report(session_id, session_dir)?;
    let mjai = mjai_text(&report)?;
    fs::create_dir_all(ctx.work_dir)
        .map_err(|e| EpsilonError::Io(format!("{}: {e}", ctx.work_dir.display())))?;
    let input = ctx.work_dir.join(format!("{session_id}.mjson"));
    fs::write(&input, mjai.as_bytes())
        .map_err(|e| EpsilonError::Io(format!("{}: {e}", input.display())))?;
    let _input_guard = TempFile(input.clone());
    let input_text = input
        .to_str()
        .ok_or_else(|| EpsilonError::Io("牌譜のパスを文字にできません".to_string()))?;

    let deadline = Instant::now() + ctx.timeout;
    let imported = rpc.call("importFile", json!({ "path": input_text }), deadline)?;
    let record_id = string_field(&imported.response, "recordId", "importFile")?;
    let started = rpc.call(
        "startAnalysis",
        json!({
            "recordId": record_id,
            "modelId": ctx.model.model_id,
            "revision": ctx.model.revision,
        }),
        deadline,
    )?;
    let job_id = string_field(&started.response, "jobId", "startAnalysis")?;
    let result_id = wait_for_result(rpc, ctx, &job_id, deadline)?;
    let result = rpc.call("result", json!({ "resultId": result_id }), deadline)?;
    if result.body.is_empty() {
        return Err(EpsilonError::BadResult("結果の本文が空です".to_string()));
    }
    result_file::save(session_dir, ctx.model, &result.body)
}

/// `job` が終わるまで見にいき、できた結果の id を返す。
fn wait_for_result(
    rpc: &mut dyn Rpc,
    ctx: &Context<'_>,
    job_id: &str,
    deadline: Instant,
) -> Result<String, EpsilonError> {
    loop {
        let snapshot = rpc.call("job", json!({ "jobId": job_id }), deadline)?;
        let status = snapshot
            .response
            .get("status")
            .and_then(Value::as_str)
            .unwrap_or("");
        match status {
            "queued" | "running" | "saving" => pause(ctx.poll, deadline, ctx.cancel)?,
            "completed" => return string_field(&snapshot.response, "resultId", "job"),
            other => {
                let error = snapshot.response.get("error");
                let text = |name: &str| {
                    error
                        .and_then(|e| e.get(name))
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string()
                };
                let code = text("code");
                return Err(EpsilonError::Rejected {
                    code: if code.is_empty() {
                        other.to_string()
                    } else {
                        code
                    },
                    message: text("message"),
                });
            }
        }
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::epsilon::runner::Reply;
    use flate2::write::GzEncoder;
    use flate2::Compression;
    use std::collections::VecDeque;
    use std::io::Write;

    pub(crate) fn key() -> ModelKey {
        ModelKey {
            model_id: "epsilon-prism".into(),
            revision: "v760".into(),
        }
    }

    pub(crate) fn gz_document(model_id: &str, revision: &str) -> Vec<u8> {
        let text = format!(
            r#"{{"format":6,"model":{{"modelId":"{model_id}","revision":"{revision}"}},"rounds":[]}}"#
        );
        let mut encoder = GzEncoder::new(Vec::new(), Compression::fast());
        encoder.write_all(text.as_bytes()).unwrap();
        encoder.finish().unwrap()
    }

    pub(crate) const REPORT: &str = r#"{"player_id":0,"engine":"Mortal","mjai_log":[{"type":"start_game","names":["あ","い","う","え"]},{"type":"start_kyoku","bakaze":"E"},{"type":"end_game"}]}"#;

    /// 呼ばれた命令と、用意した答えを順に返す偽のエンジン。
    pub(crate) struct Fake {
        pub calls: Vec<(String, Value)>,
        pub answers: VecDeque<Result<Reply, EpsilonError>>,
        /// 呼ばれたときに、一時の mjai ファイルがあったか・その中身。
        pub seen_input: Option<String>,
    }

    impl Fake {
        pub fn new(answers: Vec<Result<Reply, EpsilonError>>) -> Fake {
            Fake {
                calls: Vec::new(),
                answers: answers.into(),
                seen_input: None,
            }
        }
    }

    impl Rpc for Fake {
        fn call(
            &mut self,
            command: &str,
            request: Value,
            _deadline: Instant,
        ) -> Result<Reply, EpsilonError> {
            if command == "importFile" {
                let path = request["path"].as_str().unwrap();
                self.seen_input = fs::read_to_string(path).ok();
            }
            self.calls.push((command.to_string(), request));
            self.answers
                .pop_front()
                .unwrap_or_else(|| Err(EpsilonError::Protocol("答えが足りません".into())))
        }
    }

    pub(crate) fn reply(response: Value) -> Result<Reply, EpsilonError> {
        Ok(Reply {
            response,
            body: Vec::new(),
        })
    }

    fn happy_answers(running_polls: usize) -> Vec<Result<Reply, EpsilonError>> {
        let mut answers = vec![
            reply(json!({"recordId": "rec-1", "record": {}})),
            reply(json!({"jobId": "job-1", "model": {}})),
        ];
        for _ in 0..running_polls {
            answers.push(reply(
                json!({"jobId": "job-1", "status": "running", "progress": 40}),
            ));
        }
        answers.push(reply(
            json!({"jobId": "job-1", "status": "completed", "progress": 100, "resultId": "res-1"}),
        ));
        answers.push(Ok(Reply {
            response: Value::Null,
            body: gz_document("epsilon-prism", "v760"),
        }));
        answers
    }

    fn setup(report: Option<&str>) -> (tempfile::TempDir, PathBuf, PathBuf) {
        let tmp = tempfile::tempdir().unwrap();
        let session = tmp.path().join("games").join("20261011-153540");
        fs::create_dir_all(&session).unwrap();
        if let Some(report) = report {
            fs::write(session.join(REPORT_FILE), report).unwrap();
        }
        let work = tmp.path().join("work");
        (tmp, session, work)
    }

    fn context<'a>(model: &'a ModelKey, work: &'a Path, cancel: &'a AtomicBool) -> Context<'a> {
        Context {
            model,
            work_dir: work,
            timeout: Duration::from_secs(30),
            poll: Duration::from_millis(1),
            cancel,
        }
    }

    #[test]
    fn the_mjai_text_is_one_event_per_line_in_utf8_with_lf_and_japanese_kept_as_is() {
        let text = mjai_text(REPORT).unwrap();
        let lines: Vec<&str> = text.split('\n').collect();
        assert_eq!(lines.len(), 4);
        assert_eq!(lines[3], "");
        assert!(
            lines[0].contains("あ") && !lines[0].contains("\\u"),
            "{}",
            lines[0]
        );
        assert!(!text.contains('\r'));
        for line in &lines[..3] {
            let event: Value = serde_json::from_str(line).unwrap();
            assert!(event["type"].is_string());
        }
        // 順序と中身は、mjai_log のとおり
        let types: Vec<String> = lines[..3]
            .iter()
            .map(|l| {
                serde_json::from_str::<Value>(l).unwrap()["type"]
                    .as_str()
                    .unwrap()
                    .to_string()
            })
            .collect();
        assert_eq!(types, ["start_game", "start_kyoku", "end_game"]);
    }

    #[test]
    fn a_report_without_a_usable_mjai_log_is_refused() {
        for bad in [
            "not json",
            "{}",
            r#"{"mjai_log": []}"#,
            r#"{"mjai_log": {}}"#,
            r#"{"mjai_log": [1]}"#,
            r#"{"mjai_log": ["start_game"]}"#,
        ] {
            let error = mjai_text(bad).unwrap_err();
            assert!(
                matches!(error, EpsilonError::BadReport(_)),
                "{bad}: {error:?}"
            );
            assert!(!error.is_fatal());
        }
    }

    #[test]
    fn one_game_goes_import_start_poll_result_and_the_result_is_saved_verbatim() {
        let (_tmp, session, work) = setup(Some(REPORT));
        let model = key();
        let cancel = AtomicBool::new(false);
        let mut fake = Fake::new(happy_answers(2));
        let path = analyze_game(
            &mut fake,
            &context(&model, &work, &cancel),
            "20261011-153540",
            &session,
        )
        .unwrap();
        let commands: Vec<&str> = fake.calls.iter().map(|(c, _)| c.as_str()).collect();
        assert_eq!(
            commands,
            ["importFile", "startAnalysis", "job", "job", "job", "result"]
        );
        // 要求の中身
        assert!(fake.calls[0].1["path"]
            .as_str()
            .unwrap()
            .ends_with("20261011-153540.mjson"));
        assert_eq!(
            fake.calls[1].1,
            json!({"recordId": "rec-1", "modelId": "epsilon-prism", "revision": "v760"})
        );
        assert_eq!(fake.calls[2].1, json!({"jobId": "job-1"}));
        assert_eq!(fake.calls[5].1, json!({"resultId": "res-1"}));
        // 渡した牌譜は、report.json の mjai_log そのもの
        assert_eq!(
            fake.seen_input.as_deref(),
            Some(mjai_text(REPORT).unwrap().as_str())
        );
        // 置いた結果は、エンジンが返したバイト列のまま
        assert_eq!(path, result_file::result_path(&session, &model));
        assert_eq!(
            fs::read(&path).unwrap(),
            gz_document("epsilon-prism", "v760")
        );
        // 一時の牌譜は消え、半荘のフォルダに足したのは epsilon/ だけ
        assert_eq!(fs::read_dir(&work).unwrap().count(), 0);
        let mut names: Vec<String> = fs::read_dir(&session)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        assert_eq!(names, ["epsilon", "report.json"]);
    }

    #[test]
    fn a_failed_job_is_a_per_game_refusal_with_the_engines_reason_and_leaves_nothing_behind() {
        let (_tmp, session, work) = setup(Some(REPORT));
        let model = key();
        let cancel = AtomicBool::new(false);
        let mut fake = Fake::new(vec![
            reply(json!({"recordId": "r"})),
            reply(json!({"jobId": "j"})),
            reply(json!({"jobId": "j", "status": "failed", "progress": 3,
                         "error": {"code": "analysis_failed", "message": "boom"}})),
        ]);
        let error =
            analyze_game(&mut fake, &context(&model, &work, &cancel), "g", &session).unwrap_err();
        assert_eq!(
            error,
            EpsilonError::Rejected {
                code: "analysis_failed".into(),
                message: "boom".into()
            }
        );
        assert!(!error.is_fatal());
        assert!(!session.join("epsilon").exists());
        assert_eq!(
            fs::read_dir(&work).unwrap().count(),
            0,
            "一時の牌譜も消える"
        );
        // cancelled などの状態も、断りとして返す
        let mut fake = Fake::new(vec![
            reply(json!({"recordId": "r"})),
            reply(json!({"jobId": "j"})),
            reply(json!({"jobId": "j", "status": "cancelled", "progress": 0})),
        ]);
        let error =
            analyze_game(&mut fake, &context(&model, &work, &cancel), "g", &session).unwrap_err();
        assert!(matches!(error, EpsilonError::Rejected { ref code, .. } if code == "cancelled"));
    }

    #[test]
    fn a_result_for_another_model_or_without_a_body_is_refused_and_not_saved() {
        let (_tmp, session, work) = setup(Some(REPORT));
        let model = key();
        let cancel = AtomicBool::new(false);
        let mut answers = happy_answers(0);
        let last = answers.len() - 1;
        answers[last] = Ok(Reply {
            response: Value::Null,
            body: gz_document("epsilon-prism", "v999"),
        });
        let error = analyze_game(
            &mut Fake::new(answers),
            &context(&model, &work, &cancel),
            "g",
            &session,
        )
        .unwrap_err();
        assert!(matches!(error, EpsilonError::BadResult(_)), "{error:?}");
        let mut answers = happy_answers(0);
        let last = answers.len() - 1;
        answers[last] = reply(Value::Null);
        let error = analyze_game(
            &mut Fake::new(answers),
            &context(&model, &work, &cancel),
            "g",
            &session,
        )
        .unwrap_err();
        assert!(matches!(error, EpsilonError::BadResult(_)), "{error:?}");
        assert!(!session.join("epsilon").exists());
    }

    #[test]
    fn a_game_without_a_report_is_refused_before_the_engine_is_asked_anything() {
        let (_tmp, session, work) = setup(None);
        let model = key();
        let cancel = AtomicBool::new(false);
        let mut fake = Fake::new(Vec::new());
        let error =
            analyze_game(&mut fake, &context(&model, &work, &cancel), "g", &session).unwrap_err();
        assert_eq!(error, EpsilonError::NoReport("g".into()));
        assert!(fake.calls.is_empty());
        assert!(!work.exists());
    }

    #[test]
    fn answers_missing_their_ids_are_protocol_errors() {
        let (_tmp, session, work) = setup(Some(REPORT));
        let model = key();
        let cancel = AtomicBool::new(false);
        for answers in [
            vec![reply(json!({}))],
            vec![reply(json!({"recordId": "r"})), reply(json!({"model": {}}))],
            vec![
                reply(json!({"recordId": "r"})),
                reply(json!({"jobId": "j"})),
                reply(json!({"status": "completed"})),
            ],
        ] {
            let error = analyze_game(
                &mut Fake::new(answers),
                &context(&model, &work, &cancel),
                "g",
                &session,
            )
            .unwrap_err();
            assert!(matches!(error, EpsilonError::Protocol(_)), "{error:?}");
        }
    }

    #[test]
    fn a_cancel_during_polling_and_a_timeout_stop_the_wait() {
        let (_tmp, session, work) = setup(Some(REPORT));
        let model = key();
        // 取り消し: 旗が立っていれば、待ちの途中で止まる
        let cancel = AtomicBool::new(false);
        let mut running = happy_answers(1);
        running.truncate(3);
        let mut ctx = context(&model, &work, &cancel);
        ctx.poll = Duration::from_secs(5);
        let flag = &cancel;
        let error = thread::scope(|scope| {
            scope.spawn(|| {
                thread::sleep(Duration::from_millis(100));
                flag.store(true, Ordering::SeqCst);
            });
            analyze_game(&mut Fake::new(running), &ctx, "g", &session).unwrap_err()
        });
        assert_eq!(error, EpsilonError::Cancelled);
        assert!(error.is_fatal());
        assert_eq!(fs::read_dir(&work).unwrap().count(), 0);
        // 時間切れ: いつまでも running なら、時間で止まる
        let cancel = AtomicBool::new(false);
        let mut answers = vec![
            reply(json!({"recordId": "r"})),
            reply(json!({"jobId": "j"})),
        ];
        for _ in 0..10_000 {
            answers.push(reply(json!({"status": "running"})));
        }
        let mut ctx = context(&model, &work, &cancel);
        ctx.timeout = Duration::from_millis(150);
        ctx.poll = Duration::from_millis(20);
        let started = Instant::now();
        let error = analyze_game(&mut Fake::new(answers), &ctx, "g", &session).unwrap_err();
        assert_eq!(error, EpsilonError::Timeout);
        assert!(started.elapsed() < Duration::from_secs(5));
        assert!(!session.join("epsilon").exists());
    }
}
