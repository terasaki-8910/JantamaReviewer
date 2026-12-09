//! 半荘をまとめて Epsilon で解析する（F26）。エンジンのプロセスは、まとめて解析する間は 1 つを使い回す。
//!
//! 「まだ結果の無い半荘」を数える（`plan_missing`）のと、順に解析する（`run_batch`）のが、ここ。エンジンを起こす道具は、呼ぶ側が渡す
//! （`start`。`GameAnalyzer` を返せばよい。Epsilon AI Reviewer のエンジン（`Rpc`）は、そのまま `GameAnalyzer` になる。macOS の bot は `bridge`。
//! 本体では `commands.rs` が本物のエンジンを起こし、試験では偽のエンジンを渡す）。
//! 失敗の扱い: 半荘ごとの失敗（牌譜が読めない・エンジンが断った・結果が使えない）は、その半荘だけ失敗にして、次へ進む。エンジンのプロセスが使えない
//! 失敗（時間切れ・やり取りの破れ・途中で終わった）は、その半荘を失敗にして、エンジンを止め、次の半荘のときに起こし直す。起こせなければ、残りも失敗にする。
//! 取り消されたら、いま動いている半荘と残りを「取り消し」にして、エンジンを止める。

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::{json, Value};

use super::analyze::{analyze_game, Context};
use super::error::EpsilonError;
use super::locate::ModelKey;
use super::result_file::has_result;
use super::runner::Rpc;
use crate::store::REPORT_FILE;

/// エンジンを起こしてから、モデルの一覧を確かめるまでの時間。
pub const STARTUP_TIMEOUT: Duration = Duration::from_secs(60);

/// 解析する半荘。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Target {
    pub session_id: String,
    /// 半荘のフォルダ（`report.json` がある）。
    pub dir: PathBuf,
}

/// 半荘ごとの状態（画面の `epsilon-progress` の `state`）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum GameState {
    /// 待っている。
    Queued,
    /// 解析している。
    Running,
    /// 結果を置いた。
    Done,
    /// すでに結果があったので、解析しなかった。
    Skipped,
    /// 失敗した。
    Failed,
    /// 取り消された。
    Cancelled,
}

/// 半荘 1 つの結果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Outcome {
    pub session_id: String,
    pub state: GameState,
    /// 失敗の理由（日本語）。
    pub error: Option<String>,
}

/// 進み具合の知らせ。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Progress<'a> {
    pub session_id: &'a str,
    /// 終わった半荘の数（完了・飛ばした・失敗・取り消しの合計）。
    pub done: usize,
    pub total: usize,
    pub state: GameState,
    pub error: Option<&'a str>,
}

/// 「まだ結果の無い半荘」の数え上げ。
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Plan {
    /// 解析する半荘（新しい半荘が先）。
    pub targets: Vec<Target>,
    /// すでにこのモデルの結果がある半荘の数。
    pub already_done: usize,
    /// まだ結果（`report.json`）を取り込んでいない半荘の数。
    pub without_report: usize,
}

/// 半荘（名前, フォルダ）の並びから、このモデルの結果がまだ無い半荘を選ぶ。結果（`report.json`）の無い半荘は、数えるだけ。
/// 名前は日時で始まるので、名前の降順で、新しい半荘を先にする。
pub fn plan_missing(
    sessions: impl IntoIterator<Item = (String, PathBuf)>,
    model: &ModelKey,
) -> Plan {
    let mut sessions: Vec<(String, PathBuf)> = sessions.into_iter().collect();
    sessions.sort_by(|a, b| b.0.cmp(&a.0));
    let mut plan = Plan::default();
    for (session_id, dir) in sessions {
        if !dir.join(REPORT_FILE).is_file() {
            plan.without_report += 1;
        } else if has_result(&dir, model) {
            plan.already_done += 1;
        } else {
            plan.targets.push(Target { session_id, dir });
        }
    }
    plan
}

/// まとめて解析するときの決まり。
pub struct BatchContext<'a> {
    pub model: &'a ModelKey,
    /// 一時の mjai ファイルを置くフォルダ。
    pub work_dir: &'a Path,
    /// 半荘 1 つにかけてよい時間。
    pub timeout: Duration,
    /// `job` を見にいく間隔。
    pub poll: Duration,
    /// 取り消しの旗（エンジンにも同じ旗を渡しておく）。
    pub cancel: &'a AtomicBool,
}

/// 起こしたエンジンが、頼むモデルを使えるか確かめる（`models`）。
pub fn check_model(rpc: &mut dyn Rpc, model: &ModelKey) -> Result<(), EpsilonError> {
    let reply = rpc.call("models", json!({}), Instant::now() + STARTUP_TIMEOUT)?;
    let found = reply
        .response
        .get("models")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .find(|entry| {
            entry.get("modelId").and_then(Value::as_str) == Some(model.model_id.as_str())
                && entry.get("revision").and_then(Value::as_str) == Some(model.revision.as_str())
        });
    match found {
        None => Err(EpsilonError::Unavailable(format!(
            "解析エンジンのモデルの一覧に {}@{} がありません",
            model.model_id, model.revision
        ))),
        Some(entry) if entry.get("available").and_then(Value::as_bool) == Some(false) => {
            Err(EpsilonError::Unavailable(format!(
                "解析エンジンのモデル {}@{} は、いま使えません",
                model.model_id, model.revision
            )))
        }
        Some(_) => Ok(()),
    }
}

/// 半荘を 1 つずつ解析するもの（動いているエンジンのプロセス 1 つ）。
pub trait GameAnalyzer {
    /// 起こしたエンジンが、頼むモデルを使えるか確かめる。
    fn check_model(&mut self, model: &ModelKey) -> Result<(), EpsilonError>;
    /// 半荘 1 つを解析して、結果を置く。置いたファイルの場所を返す。失敗の理由が `is_fatal` なら、このエンジンはもう使えない。
    fn analyze(
        &mut self,
        ctx: &Context<'_>,
        session_id: &str,
        session_dir: &Path,
    ) -> Result<PathBuf, EpsilonError>;
}

/// Epsilon AI Reviewer のエンジン（命令と答えのやり取り）は、`models` と `analyze_game` で解析する。
impl<T: Rpc> GameAnalyzer for T {
    fn check_model(&mut self, model: &ModelKey) -> Result<(), EpsilonError> {
        check_model(self, model)
    }

    fn analyze(
        &mut self,
        ctx: &Context<'_>,
        session_id: &str,
        session_dir: &Path,
    ) -> Result<PathBuf, EpsilonError> {
        analyze_game(self, ctx, session_id, session_dir)
    }
}

/// 進み具合と結果を集める。
struct Tracker<'a> {
    done: usize,
    total: usize,
    outcomes: Vec<Outcome>,
    on_progress: &'a mut dyn FnMut(&Progress<'_>),
}

impl Tracker<'_> {
    fn notify(&mut self, target: &Target, state: GameState, error: Option<&str>) {
        (self.on_progress)(&Progress {
            session_id: &target.session_id,
            done: self.done,
            total: self.total,
            state,
            error,
        });
    }

    /// 半荘 1 つが終わった（完了・飛ばした・失敗・取り消し）。
    fn finish(&mut self, target: &Target, state: GameState, error: Option<String>) {
        self.done += 1;
        self.notify(target, state, error.as_deref());
        self.outcomes.push(Outcome {
            session_id: target.session_id.clone(),
            state,
            error,
        });
    }
}

/// 順に解析する。結果は、`targets` と同じ順の `Outcome`。進み具合は `on_progress` に知らせる（待ち → 解析中 → 終わり）。
pub fn run_batch<E: GameAnalyzer>(
    start: &mut dyn FnMut() -> Result<E, EpsilonError>,
    ctx: &BatchContext<'_>,
    targets: &[Target],
    on_progress: &mut dyn FnMut(&Progress<'_>),
) -> Vec<Outcome> {
    let mut tracker = Tracker {
        done: 0,
        total: targets.len(),
        outcomes: Vec::with_capacity(targets.len()),
        on_progress,
    };
    for target in targets {
        tracker.notify(target, GameState::Queued, None);
    }
    let mut engine: Option<E> = None;
    // 続けられなくなった理由（取り消し・エンジンを起こせない）。残りの半荘は、これで終わりにする。
    let mut halted: Option<EpsilonError> = None;
    for target in targets {
        if halted.is_none() && ctx.cancel.load(Ordering::SeqCst) {
            halted = Some(EpsilonError::Cancelled);
            engine = None;
        }
        if let Some(reason) = &halted {
            match reason {
                EpsilonError::Cancelled => tracker.finish(target, GameState::Cancelled, None),
                other => tracker.finish(target, GameState::Failed, Some(other.to_string())),
            }
            continue;
        }
        if has_result(&target.dir, ctx.model) {
            tracker.finish(target, GameState::Skipped, None);
            continue;
        }
        tracker.notify(target, GameState::Running, None);
        if engine.is_none() {
            let started = start().and_then(|mut started| {
                started.check_model(ctx.model)?;
                Ok(started)
            });
            match started {
                Ok(started) => engine = Some(started),
                Err(e) => {
                    halted = Some(e.clone());
                    if e == EpsilonError::Cancelled {
                        tracker.finish(target, GameState::Cancelled, None);
                    } else {
                        tracker.finish(target, GameState::Failed, Some(e.to_string()));
                    }
                    continue;
                }
            }
        }
        let Some(running) = engine.as_mut() else {
            continue;
        };
        let analyze = Context {
            model: ctx.model,
            work_dir: ctx.work_dir,
            timeout: ctx.timeout,
            poll: ctx.poll,
            cancel: ctx.cancel,
        };
        match running.analyze(&analyze, &target.session_id, &target.dir) {
            Ok(_) => tracker.finish(target, GameState::Done, None),
            Err(EpsilonError::Cancelled) => {
                halted = Some(EpsilonError::Cancelled);
                engine = None;
                tracker.finish(target, GameState::Cancelled, None);
            }
            Err(e) => {
                if e.is_fatal() {
                    engine = None;
                }
                tracker.finish(target, GameState::Failed, Some(e.to_string()));
            }
        }
    }
    tracker.outcomes
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::epsilon::analyze::tests::{gz_document, key, reply, Fake, REPORT};
    use crate::epsilon::result_file;
    use crate::epsilon::runner::Reply;
    use std::cell::{Cell, RefCell};
    use std::collections::VecDeque;
    use std::fs;
    use std::rc::Rc;

    fn models_answer() -> Result<Reply, EpsilonError> {
        reply(json!({"models": [
            {"modelId": "epsilon-prism", "revision": "v760", "displayName": "Epsilon-Prism", "version": "v760", "available": true}
        ]}))
    }

    /// 1 半荘分の、正常な答え。
    fn game_answers() -> Vec<Result<Reply, EpsilonError>> {
        vec![
            reply(json!({"recordId": "r"})),
            reply(json!({"jobId": "j"})),
            reply(json!({"status": "completed", "resultId": "x"})),
            Ok(Reply {
                response: Value::Null,
                body: gz_document("epsilon-prism", "v760"),
            }),
        ]
    }

    fn sessions(root: &Path, ids: &[&str], with_report: bool) -> Vec<(String, PathBuf)> {
        ids.iter()
            .map(|id| {
                let dir = root.join("games").join(id);
                fs::create_dir_all(&dir).unwrap();
                if with_report {
                    fs::write(dir.join(REPORT_FILE), REPORT).unwrap();
                }
                (id.to_string(), dir)
            })
            .collect()
    }

    fn targets(list: &[(String, PathBuf)]) -> Vec<Target> {
        list.iter()
            .map(|(id, dir)| Target {
                session_id: id.clone(),
                dir: dir.clone(),
            })
            .collect()
    }

    /// 起こすたびに、用意した偽のエンジンを 1 つ渡す。起こした回数も数える。
    struct Starter {
        engines: VecDeque<Result<Fake, EpsilonError>>,
        started: Rc<Cell<usize>>,
    }

    impl Starter {
        fn start(&mut self) -> Result<Fake, EpsilonError> {
            self.started.set(self.started.get() + 1);
            self.engines
                .pop_front()
                .unwrap_or(Err(EpsilonError::Start("もう起こせません".into())))
        }
    }

    fn context<'a>(
        model: &'a ModelKey,
        work: &'a Path,
        cancel: &'a AtomicBool,
    ) -> BatchContext<'a> {
        BatchContext {
            model,
            work_dir: work,
            timeout: Duration::from_secs(30),
            poll: Duration::from_millis(1),
            cancel,
        }
    }

    #[test]
    fn missing_games_are_listed_newest_first_and_the_rest_are_counted() {
        let tmp = tempfile::tempdir().unwrap();
        let model = key();
        let mut all = sessions(
            tmp.path(),
            &["20261001-100000", "20261003-100000", "20261002-100000"],
            true,
        );
        all.extend(sessions(tmp.path(), &["20260930-100000"], false));
        // 1 つは、結果がある
        result_file::save(&all[2].1, &model, &gz_document("epsilon-prism", "v760")).unwrap();
        let plan = plan_missing(all.clone(), &model);
        let order: Vec<&str> = plan.targets.iter().map(|t| t.session_id.as_str()).collect();
        assert_eq!(order, ["20261003-100000", "20261001-100000"]);
        assert_eq!((plan.already_done, plan.without_report), (1, 1));
        // 別のモデルの結果は、結果とは数えない
        let other = ModelKey {
            model_id: "epsilon-prism".into(),
            revision: "v800".into(),
        };
        assert_eq!(plan_missing(all, &other).targets.len(), 3);
    }

    #[test]
    fn one_engine_is_reused_for_the_whole_batch_and_progress_goes_queued_running_done() {
        let tmp = tempfile::tempdir().unwrap();
        let model = key();
        let list = sessions(tmp.path(), &["a1", "a2", "a3"], true);
        let mut answers = vec![models_answer()];
        for _ in 0..3 {
            answers.extend(game_answers());
        }
        let started = Rc::new(Cell::new(0));
        let mut starter = Starter {
            engines: VecDeque::from([Ok(Fake::new(answers))]),
            started: Rc::clone(&started),
        };
        let cancel = AtomicBool::new(false);
        let work = tmp.path().join("work");
        let events = RefCell::new(Vec::new());
        let outcomes = run_batch(
            &mut || starter.start(),
            &context(&model, &work, &cancel),
            &targets(&list),
            &mut |p| {
                events
                    .borrow_mut()
                    .push((p.session_id.to_string(), p.state, p.done, p.total))
            },
        );
        assert_eq!(started.get(), 1, "エンジンは 1 回だけ起こす");
        assert!(outcomes
            .iter()
            .all(|o| o.state == GameState::Done && o.error.is_none()));
        assert_eq!(
            outcomes
                .iter()
                .map(|o| o.session_id.as_str())
                .collect::<Vec<_>>(),
            ["a1", "a2", "a3"]
        );
        for (_, dir) in &list {
            assert!(result_file::has_result(dir, &model));
        }
        let events = events.into_inner();
        let s = |id: &str, state, done| (id.to_string(), state, done, 3usize);
        assert_eq!(
            events,
            vec![
                s("a1", GameState::Queued, 0),
                s("a2", GameState::Queued, 0),
                s("a3", GameState::Queued, 0),
                s("a1", GameState::Running, 0),
                s("a1", GameState::Done, 1),
                s("a2", GameState::Running, 1),
                s("a2", GameState::Done, 2),
                s("a3", GameState::Running, 2),
                s("a3", GameState::Done, 3),
            ]
        );
    }

    #[test]
    fn a_second_run_over_the_same_games_writes_nothing_and_never_starts_the_engine() {
        let tmp = tempfile::tempdir().unwrap();
        let model = key();
        let list = sessions(tmp.path(), &["a1", "a2"], true);
        for (_, dir) in &list {
            result_file::save(dir, &model, &gz_document("epsilon-prism", "v760")).unwrap();
        }
        let plan = plan_missing(list.clone(), &model);
        assert!(plan.targets.is_empty());
        assert_eq!(plan.already_done, 2);
        // 計画を通さず、直接渡しても、結果のある半荘は飛ばす
        let started = Rc::new(Cell::new(0));
        let mut starter = Starter {
            engines: VecDeque::new(),
            started: Rc::clone(&started),
        };
        let cancel = AtomicBool::new(false);
        let work = tmp.path().join("work");
        let outcomes = run_batch(
            &mut || starter.start(),
            &context(&model, &work, &cancel),
            &targets(&list),
            &mut |_| {},
        );
        assert_eq!(started.get(), 0);
        assert!(outcomes.iter().all(|o| o.state == GameState::Skipped));
    }

    #[test]
    fn a_refused_game_fails_alone_and_the_next_game_uses_the_same_engine() {
        let tmp = tempfile::tempdir().unwrap();
        let model = key();
        let list = sessions(tmp.path(), &["a1", "a2"], true);
        let mut answers = vec![models_answer()];
        answers.extend([
            reply(json!({"recordId": "r"})),
            reply(json!({"jobId": "j"})),
            reply(json!({"status": "failed", "error": {"code": "analysis_failed", "message": "boom"}})),
        ]);
        answers.extend(game_answers());
        let started = Rc::new(Cell::new(0));
        let mut starter = Starter {
            engines: VecDeque::from([Ok(Fake::new(answers))]),
            started: Rc::clone(&started),
        };
        let cancel = AtomicBool::new(false);
        let work = tmp.path().join("work");
        let outcomes = run_batch(
            &mut || starter.start(),
            &context(&model, &work, &cancel),
            &targets(&list),
            &mut |_| {},
        );
        assert_eq!(started.get(), 1);
        assert_eq!(outcomes[0].state, GameState::Failed);
        assert!(outcomes[0].error.as_deref().unwrap().contains("boom"));
        assert_eq!(outcomes[1].state, GameState::Done);
        assert!(!result_file::has_result(&list[0].1, &model));
        assert!(result_file::has_result(&list[1].1, &model));
    }

    #[test]
    fn a_dead_engine_fails_its_game_and_the_next_game_gets_a_fresh_engine() {
        let tmp = tempfile::tempdir().unwrap();
        let model = key();
        let list = sessions(tmp.path(), &["a1", "a2"], true);
        let first = Fake::new(vec![
            models_answer(),
            Err(EpsilonError::Engine(
                "エンジンが標準出力を閉じました".into(),
            )),
        ]);
        let mut second_answers = vec![models_answer()];
        second_answers.extend(game_answers());
        let started = Rc::new(Cell::new(0));
        let mut starter = Starter {
            engines: VecDeque::from([Ok(first), Ok(Fake::new(second_answers))]),
            started: Rc::clone(&started),
        };
        let cancel = AtomicBool::new(false);
        let work = tmp.path().join("work");
        let outcomes = run_batch(
            &mut || starter.start(),
            &context(&model, &work, &cancel),
            &targets(&list),
            &mut |_| {},
        );
        assert_eq!(started.get(), 2);
        assert_eq!(outcomes[0].state, GameState::Failed);
        assert_eq!(outcomes[1].state, GameState::Done);
    }

    #[test]
    fn an_engine_that_cannot_start_fails_every_remaining_game_with_the_reason() {
        let tmp = tempfile::tempdir().unwrap();
        let model = key();
        let list = sessions(tmp.path(), &["a1", "a2", "a3"], true);
        let started = Rc::new(Cell::new(0));
        let mut starter = Starter {
            engines: VecDeque::from([Err(EpsilonError::Start("java.exe がありません".into()))]),
            started: Rc::clone(&started),
        };
        let cancel = AtomicBool::new(false);
        let work = tmp.path().join("work");
        let outcomes = run_batch(
            &mut || starter.start(),
            &context(&model, &work, &cancel),
            &targets(&list),
            &mut |_| {},
        );
        assert_eq!(started.get(), 1, "起こせないと分かったら、もう起こさない");
        assert!(outcomes.iter().all(|o| o.state == GameState::Failed));
        assert!(outcomes
            .iter()
            .all(|o| o.error.as_deref().unwrap().contains("java.exe")));
    }

    #[test]
    fn an_engine_without_the_model_is_unavailable_and_nothing_is_analyzed() {
        let tmp = tempfile::tempdir().unwrap();
        let model = key();
        let list = sessions(tmp.path(), &["a1"], true);
        for catalog in [
            json!({"models": []}),
            json!({"models": [{"modelId": "epsilon-prism", "revision": "v999"}]}),
            json!({"models": [{"modelId": "epsilon-prism", "revision": "v760", "available": false}]}),
            json!({}),
        ] {
            let mut starter = Starter {
                engines: VecDeque::from([Ok(Fake::new(vec![reply(catalog.clone())]))]),
                started: Rc::new(Cell::new(0)),
            };
            let cancel = AtomicBool::new(false);
            let work = tmp.path().join("work");
            let outcomes = run_batch(
                &mut || starter.start(),
                &context(&model, &work, &cancel),
                &targets(&list),
                &mut |_| {},
            );
            assert_eq!(outcomes[0].state, GameState::Failed, "{catalog}");
            assert!(!result_file::has_result(&list[0].1, &model), "{catalog}");
        }
    }

    #[test]
    fn a_cancel_before_the_batch_and_a_cancel_in_the_middle_mark_the_rest_cancelled() {
        let tmp = tempfile::tempdir().unwrap();
        let model = key();
        let list = sessions(tmp.path(), &["a1", "a2", "a3"], true);
        let work = tmp.path().join("work");
        // 始める前に取り消し: エンジンを起こさない
        let started = Rc::new(Cell::new(0));
        let mut starter = Starter {
            engines: VecDeque::new(),
            started: Rc::clone(&started),
        };
        let cancel = AtomicBool::new(true);
        let outcomes = run_batch(
            &mut || starter.start(),
            &context(&model, &work, &cancel),
            &targets(&list),
            &mut |_| {},
        );
        assert_eq!(started.get(), 0);
        assert!(outcomes
            .iter()
            .all(|o| o.state == GameState::Cancelled && o.error.is_none()));
        // 2 つ目の解析の途中で取り消し: 1 つ目は完了、2 つ目と残りは取り消し
        let mut answers = vec![models_answer()];
        answers.extend(game_answers());
        answers.extend([
            reply(json!({"recordId": "r"})),
            Err(EpsilonError::Cancelled),
        ]);
        let mut starter = Starter {
            engines: VecDeque::from([Ok(Fake::new(answers))]),
            started: Rc::new(Cell::new(0)),
        };
        let cancel = AtomicBool::new(false);
        let outcomes = run_batch(
            &mut || starter.start(),
            &context(&model, &work, &cancel),
            &targets(&list),
            &mut |_| {},
        );
        let states: Vec<GameState> = outcomes.iter().map(|o| o.state).collect();
        assert_eq!(
            states,
            [GameState::Done, GameState::Cancelled, GameState::Cancelled]
        );
        assert!(result_file::has_result(&list[0].1, &model));
        assert!(!result_file::has_result(&list[1].1, &model));
    }

    #[test]
    fn game_states_serialize_as_lowercase_words_the_screen_reads() {
        for (state, word) in [
            (GameState::Queued, "queued"),
            (GameState::Running, "running"),
            (GameState::Done, "done"),
            (GameState::Skipped, "skipped"),
            (GameState::Failed, "failed"),
            (GameState::Cancelled, "cancelled"),
        ] {
            assert_eq!(serde_json::to_value(state).unwrap(), word);
        }
    }
}
