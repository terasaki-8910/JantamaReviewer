//! Epsilon の解析（F26）の Tauri コマンド（`apps/desktop/src/api/epsilon.ts` の窓口と、名前・引数・返り値・知らせを合わせる）。
//!
//! 呼べるのは検討画面だけ（ウィジェットの窓から呼ばれたら断る）。エンジンを探す（`locate_epsilon_engine`）のと、エンジンを起こす
//! （`Engine::start`）のと、まとめて解析する（`run_batch`）のは、このファイルだけ（`tests/safety.rs` の S-5 が確かめる）。
//! 解析は、`epsilon_analyze`（半荘の名前か、結果の無い半荘すべて）と、取り込みに成功したあと（`queue_after_import`。設定の `epsilon_auto` が入で、
//! エンジンが見つかるとき）にだけ動く。待ちに足すだけで返り、解析は裏の担当が順に行う。進み具合は `epsilon-progress` で知らせる。

use std::path::PathBuf;
use std::sync::Arc;
use std::thread;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

use super::analyze::{Context, POLL_INTERVAL};
use super::batch::{
    plan_missing, run_batch, BatchContext, GameAnalyzer, GameState, Progress, Target,
};
use super::bridge::BridgeAnalyzer;
use super::error::EpsilonError;
use super::locate::{
    locate_epsilon_engine, validate_engine_dir, EpsilonEngineKind, Located, ModelInfo, ModelKey,
    ENGINE_DIR_ENV,
};
use super::result_file;
use super::runner::{BridgeProcess, Dirs, Engine, GAME_TIMEOUT};
use super::state::EpsilonState;
use crate::commands::{set_settings_now, SharedCore};
use crate::platform;
use crate::settings::Settings;
use crate::widget_window::MAIN_LABEL;

/// 解析の進み具合を知らせるイベントの名前。
pub const EVENT_EPSILON_PROGRESS: &str = "epsilon-progress";

/// 画面に渡すモデルの情報。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EpsilonModel {
    pub id: String,
    pub revision: String,
    pub display_name: String,
    pub version: String,
}

impl From<&ModelInfo> for EpsilonModel {
    fn from(model: &ModelInfo) -> Self {
        EpsilonModel {
            id: model.key.model_id.clone(),
            revision: model.key.revision.clone(),
            display_name: model.display_name.clone(),
            version: model.version.clone(),
        }
    }
}

/// エンジンの状態（`epsilon_status` の返り値）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EpsilonStatus {
    /// この OS で使えるか（Windows と macOS）。
    pub supported: bool,
    /// 解析できる状態か（エンジンが見つかり、モデルを読めた）。
    pub available: bool,
    /// 見つけたエンジンのフォルダ。
    pub engine_dir: Option<String>,
    /// どこで見つけたか（`setting`・`env`・`installed`）。
    pub source: Option<String>,
    /// これから使うモデル（エンジンの `defaultModel`）。
    pub model: Option<EpsilonModel>,
    /// 使えない理由（使えるときは `None`）。
    pub reason: Option<String>,
    /// 取り込み後の自動解析の入切（設定 `epsilon_auto`）。
    pub auto: bool,
    /// 解析の処理が動いているか。
    pub running: bool,
    /// 解析している・待っている半荘の数。
    pub busy: usize,
}

/// `epsilon_status`・`choose_epsilon_engine_dir` の返り値: エンジンの状態（`EpsilonStatus` の項目はそのまま）に、モデルの選びの材料を足したもの。
/// 項目は `EpsilonStatus` と同じ階層に並ぶ（画面は、足した項目を、無いものとして読めるように、省いてよい項目として扱う）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EpsilonStatusView {
    #[serde(flatten)]
    pub status: EpsilonStatus,
    /// エンジンの一覧にある、使えるモデルすべて（`models.json` の並び。使えないときは空）。`status.model` は、このうちの使っている 1 つ。
    pub models: Vec<EpsilonModel>,
    /// エンジンの既定のモデル（`defaultModel`）。
    pub default_model: Option<EpsilonModel>,
    /// 設定で選んだモデルが、エンジンの一覧に無くて、既定のモデルに戻したときの理由。
    pub model_note: Option<String>,
}

/// `epsilon_analyze` の返り値: 待ちに足した結果。解析は、これから裏で動く。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EpsilonQueued {
    /// 新しく待ちに入った半荘。
    pub queued: Vec<String>,
    /// すでに待っている・解析している半荘の数。
    pub already_queued: usize,
    /// すでにこのモデルの結果がある半荘の数（「結果の無い半荘すべて」のとき）。
    pub already_done: usize,
    /// まだ結果（`report.json`）を取り込んでいない半荘の数（「結果の無い半荘すべて」のとき）。
    pub without_report: usize,
    /// 見つからなかった半荘の名前（名前を指して頼んだとき）。
    pub unknown: Vec<String>,
}

/// `read_epsilon_result` の返り値。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EpsilonResultText {
    /// 結果のファイル名（`<モデル>@<版>.json.gz`）。
    pub file_name: String,
    /// 開いた結果の文書（JSON の文字）。
    pub text: String,
}

/// `epsilon-progress` の知らせ。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EpsilonProgress {
    pub session_id: String,
    pub done: usize,
    pub total: usize,
    pub state: GameState,
    /// 失敗の理由（`state` が `failed` のとき）。
    pub error: Option<String>,
}

/// 検討画面の窓から呼ばれたか。
fn ensure_main(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == MAIN_LABEL {
        Ok(())
    } else {
        Err("Epsilon の解析は、検討画面からだけ扱えます".to_string())
    }
}

/// 待ちのある処理を、別のスレッドで動かして、結果を待つ（画面を止めない）。
async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> T + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| format!("Epsilon の処理が止まりました: {e}"))
}

/// 設定のフォルダ（環境変数 `JANTAMA_CONFIG_DIR` は、起動のときに反映済み）。
fn config_dir(app: &AppHandle) -> PathBuf {
    app.state::<SharedCore>().lock().config_dir().to_path_buf()
}

fn settings_of(app: &AppHandle) -> Settings {
    app.state::<SharedCore>().lock().settings().clone()
}

/// エンジンを探す。この OS で使えなければ、その理由。
fn locate_now(app: &AppHandle) -> Result<Located, String> {
    if !platform::EPSILON_SUPPORTED {
        return Err("Epsilon の解析は、この OS では使えません".to_string());
    }
    let settings = settings_of(app);
    let env = std::env::var_os(ENGINE_DIR_ENV);
    let programs = platform::epsilon_install_root(&config_dir(app));
    // 設定で選んだモデルに合わせる（無い・一覧に無いときは、エンジンの既定）。状態・解析・結果の読みは、どれもこの結果を使うので、同じモデルを指す
    locate_epsilon_engine(
        settings.epsilon_engine_dir.as_deref(),
        env.as_deref(),
        programs.as_deref(),
        platform::EPSILON_ENGINE,
    )
    .map(|located| located.choosing(settings.epsilon_model.as_deref()))
}

/// 動いているエンジン（OS ごとの形のどちらか）。
enum RunningEngine {
    Reviewer(Engine),
    Bridge(BridgeAnalyzer<BridgeProcess>),
}

impl GameAnalyzer for RunningEngine {
    fn check_model(&mut self, model: &ModelKey) -> Result<(), EpsilonError> {
        match self {
            RunningEngine::Reviewer(engine) => engine.check_model(model),
            RunningEngine::Bridge(engine) => engine.check_model(model),
        }
    }

    fn analyze(
        &mut self,
        ctx: &Context<'_>,
        session_id: &str,
        session_dir: &std::path::Path,
    ) -> Result<PathBuf, EpsilonError> {
        match self {
            RunningEngine::Reviewer(engine) => engine.analyze(ctx, session_id, session_dir),
            RunningEngine::Bridge(engine) => engine.analyze(ctx, session_id, session_dir),
        }
    }
}

fn status_of(app: &AppHandle) -> EpsilonStatusView {
    let settings = settings_of(app);
    let snapshot = app.state::<EpsilonState>().snapshot();
    let base = EpsilonStatus {
        supported: platform::EPSILON_SUPPORTED,
        available: false,
        engine_dir: None,
        source: None,
        model: None,
        reason: None,
        auto: settings.epsilon_auto,
        running: snapshot.running,
        busy: snapshot.busy,
    };
    view_of(base, locate_now(app))
}

/// 探した結果から、画面に渡す状態を作る（エンジンを動かさず、アプリの状態も使わないので、偽のエンジンのフォルダで確かめられる）。
fn view_of(base: EpsilonStatus, located: Result<Located, String>) -> EpsilonStatusView {
    match located {
        Ok(found) => EpsilonStatusView {
            status: EpsilonStatus {
                available: true,
                engine_dir: Some(found.dir.to_string_lossy().into_owned()),
                source: Some(found.source.name().to_string()),
                model: Some(EpsilonModel::from(&found.model)),
                ..base
            },
            models: found.models.iter().map(EpsilonModel::from).collect(),
            default_model: Some(EpsilonModel::from(&found.default_model)),
            model_note: found.model_note,
        },
        Err(reason) => EpsilonStatusView {
            status: EpsilonStatus {
                reason: Some(reason),
                ..base
            },
            models: Vec::new(),
            default_model: None,
            model_note: None,
        },
    }
}

fn emit_progress(app: &AppHandle, progress: EpsilonProgress) {
    let _ = app.emit_to(MAIN_LABEL, EVENT_EPSILON_PROGRESS, progress);
}

/// 半荘の名前から、解析する半荘のフォルダを求める（名前の形が正しく、フォルダがあるものだけ）。名前の形・フォルダが無いものは、別に返す。
fn resolve_targets(app: &AppHandle, ids: &[String]) -> (Vec<Target>, Vec<String>) {
    let shared = app.state::<SharedCore>();
    let core = shared.lock();
    let mut targets = Vec::new();
    let mut unknown = Vec::new();
    for id in ids {
        let dir = core
            .store()
            .ok()
            .and_then(|store| store.session_folder(id))
            .filter(|dir| dir.is_dir());
        match dir {
            Some(dir) => targets.push(Target {
                session_id: id.clone(),
                dir,
            }),
            None => unknown.push(id.clone()),
        }
    }
    (targets, unknown)
}

/// 半荘のフォルダ。名前の形が正しくない・フォルダが無いときは断る。
fn session_dir(app: &AppHandle, session_id: &str) -> Result<PathBuf, String> {
    resolve_targets(app, &[session_id.to_string()])
        .0
        .pop()
        .map(|target| target.dir)
        .ok_or_else(|| format!("半荘が見つかりません: {session_id}"))
}

/// 保存先にある半荘すべての（名前, フォルダ）。
fn all_sessions(app: &AppHandle) -> Result<Vec<(String, PathBuf)>, String> {
    let shared = app.state::<SharedCore>();
    let core = shared.lock();
    let store = core.store()?;
    let ids = store.local_session_ids().map_err(|e| e.to_string())?;
    Ok(ids
        .into_iter()
        .filter_map(|id| store.session_folder(&id).map(|dir| (id, dir)))
        .collect())
}

/// 待ちに足して、ワーカーが動いていなければ起こす。
fn enqueue(app: &AppHandle, ids: Vec<String>) -> super::state::Enqueued {
    let state = app.state::<EpsilonState>();
    let enqueued = state.enqueue(ids);
    if enqueued.start_worker {
        let handle = app.clone();
        let spawned = thread::Builder::new()
            .name("epsilon-worker".to_string())
            .spawn(move || run_worker(&handle));
        if let Err(e) = spawned {
            eprintln!("Epsilon の解析の担当を起こせませんでした: {e}");
            // 待ちを空にして、ワーカーが動いていない状態に戻す（次に足したとき、また起こせるように）
            let state = app.state::<EpsilonState>();
            while !state.next_batch().is_empty() {}
        }
    }
    enqueued
}

/// 裏の担当: 待ちがなくなるまで、まとまりごとに解析する。
fn run_worker(app: &AppHandle) {
    loop {
        let ids = app.state::<EpsilonState>().next_batch();
        if ids.is_empty() {
            return;
        }
        run_one_batch(app, &ids);
    }
}

fn run_one_batch(app: &AppHandle, ids: &[String]) {
    let (targets, unknown) = resolve_targets(app, ids);
    for id in unknown {
        emit_progress(
            app,
            EpsilonProgress {
                error: Some(format!("半荘が見つかりません: {id}")),
                session_id: id,
                done: 0,
                total: 0,
                state: GameState::Failed,
            },
        );
    }
    if targets.is_empty() {
        return;
    }
    let located = match locate_now(app) {
        Ok(located) => located,
        Err(reason) => {
            let total = targets.len();
            for (index, target) in targets.iter().enumerate() {
                emit_progress(
                    app,
                    EpsilonProgress {
                        session_id: target.session_id.clone(),
                        done: index + 1,
                        total,
                        state: GameState::Failed,
                        error: Some(reason.clone()),
                    },
                );
            }
            return;
        }
    };
    let dirs = Dirs::under(&config_dir(app));
    let state = app.state::<EpsilonState>();
    let cancel = state.cancel_flag();
    let ctx = BatchContext {
        model: &located.model.key,
        work_dir: &dirs.input,
        timeout: GAME_TIMEOUT,
        poll: POLL_INTERVAL,
        cancel: &cancel,
    };
    // エンジンを起こすのは、ここだけ（形は OS ごと。macOS の bot には、使うモデルのフォルダを渡す）
    let mut start = || -> Result<RunningEngine, EpsilonError> {
        match located.kind {
            EpsilonEngineKind::Reviewer => {
                Engine::start(&located.dir, &dirs, Arc::clone(&cancel)).map(RunningEngine::Reviewer)
            }
            EpsilonEngineKind::Bridge => {
                let model_dir = located.model.dir.as_deref().ok_or_else(|| {
                    EpsilonError::Unavailable("モデルのフォルダが分かりません".to_string())
                })?;
                let (process, ready) =
                    BridgeProcess::start(&located.dir, model_dir, &dirs, Arc::clone(&cancel))?;
                BridgeAnalyzer::new(process, located.model.clone(), &ready)
                    .map(RunningEngine::Bridge)
            }
        }
    };
    let outcomes = run_batch(&mut start, &ctx, &targets, &mut |progress: &Progress<
        '_,
    >| {
        emit_progress(
            app,
            EpsilonProgress {
                session_id: progress.session_id.to_string(),
                done: progress.done,
                total: progress.total,
                state: progress.state,
                error: progress.error.map(str::to_string),
            },
        )
    });
    for outcome in outcomes.iter().filter(|o| o.state == GameState::Failed) {
        eprintln!(
            "Epsilon の解析に失敗しました（{}）: {}",
            outcome.session_id,
            outcome.error.as_deref().unwrap_or("")
        );
    }
}

/// 取り込みに成功した半荘を、解析の待ちに足す（設定の `epsilon_auto` が入で、エンジンが見つかるときだけ。F26）。
/// 取り込みの結果には影響しない: 待ちに足せなくても、何も返さず、取り込みは成功のまま。
pub fn queue_after_import(app: &AppHandle, session_id: &str) {
    if !settings_of(app).epsilon_auto || locate_now(app).is_err() {
        return;
    }
    enqueue(app, vec![session_id.to_string()]);
}

/// 解析を、アプリを閉じる前に止める（待っている半荘を捨て、動いているものに止まるよう知らせる）。
pub fn cancel_before_exit(app: &AppHandle) {
    if let Some(state) = app.try_state::<EpsilonState>() {
        state.cancel();
    }
}

/// エンジンの状態。通信しない（フォルダの中のファイルを調べて、`models.json` を読むだけ）。
#[tauri::command]
pub async fn epsilon_status(
    app: AppHandle,
    window: WebviewWindow,
) -> Result<EpsilonStatusView, String> {
    ensure_main(&window)?;
    blocking(move || status_of(&app)).await
}

/// 使うエンジンのフォルダを選ぶ（画面が、フォルダを選ぶダイアログで選んだパスを渡す）。使えるフォルダか確かめて、設定（`epsilon_engine_dir`）に覚える。
/// パスが `None` か空なら、選びを外す（環境変数・インストール先から探す）。使えないフォルダは、理由を返して、設定を変えない。
#[tauri::command]
pub async fn choose_epsilon_engine_dir(
    app: AppHandle,
    window: WebviewWindow,
    path: Option<String>,
) -> Result<EpsilonStatusView, String> {
    ensure_main(&window)?;
    blocking(move || {
        let chosen = path
            .filter(|text| !text.trim().is_empty())
            .map(PathBuf::from);
        if let Some(dir) = &chosen {
            validate_engine_dir(dir, platform::EPSILON_ENGINE)?;
        }
        let current = settings_of(&app);
        set_settings_now(
            &app,
            Settings {
                epsilon_engine_dir: chosen,
                ..current
            },
        )?;
        Ok(status_of(&app))
    })
    .await?
}

/// 解析を待ちに足す。`session_ids` が無ければ「このモデルの結果がまだ無い半荘すべて」。解析は裏で動き、進み具合は `epsilon-progress` で知らせる。
/// エンジンが使えないときは、その理由を返す。
#[tauri::command]
pub async fn epsilon_analyze(
    app: AppHandle,
    window: WebviewWindow,
    session_ids: Option<Vec<String>>,
) -> Result<EpsilonQueued, String> {
    ensure_main(&window)?;
    blocking(move || {
        let located = locate_now(&app)?;
        match session_ids {
            Some(ids) => {
                let (targets, unknown) = resolve_targets(&app, &ids);
                let enqueued = enqueue(&app, targets.into_iter().map(|t| t.session_id).collect());
                Ok(EpsilonQueued {
                    queued: enqueued.queued,
                    already_queued: enqueued.already_queued,
                    already_done: 0,
                    without_report: 0,
                    unknown,
                })
            }
            None => {
                let plan = plan_missing(all_sessions(&app)?, &located.model.key);
                let enqueued = enqueue(
                    &app,
                    plan.targets.into_iter().map(|t| t.session_id).collect(),
                );
                Ok(EpsilonQueued {
                    queued: enqueued.queued,
                    already_queued: enqueued.already_queued,
                    already_done: plan.already_done,
                    without_report: plan.without_report,
                    unknown: Vec::new(),
                })
            }
        }
    })
    .await?
}

/// 解析を取り消す（待っている半荘を捨て、動いている解析を止める）。動いていなければ、何もしない。
#[tauri::command]
pub async fn epsilon_cancel(app: AppHandle, window: WebviewWindow) -> Result<(), String> {
    ensure_main(&window)?;
    for id in app.state::<EpsilonState>().cancel() {
        emit_progress(
            &app,
            EpsilonProgress {
                session_id: id,
                done: 0,
                total: 0,
                state: GameState::Cancelled,
                error: None,
            },
        );
    }
    Ok(())
}

/// 半荘の Epsilon の結果（開いた文書の文字と、ファイル名）。無ければ `None`。いまのエンジンのモデルの結果があればそれ、なければ、いちばん新しい結果
/// （エンジンが見つからなくても、置いてある結果は読める）。
#[tauri::command]
pub async fn read_epsilon_result(
    app: AppHandle,
    window: WebviewWindow,
    session_id: String,
) -> Result<Option<EpsilonResultText>, String> {
    ensure_main(&window)?;
    let dir = session_dir(&app, &session_id)?;
    let preferred: Option<ModelKey> = locate_now(&app).ok().map(|found| found.model.key);
    blocking(move || {
        result_file::read(&dir, preferred.as_ref())
            .map(|found| {
                found.map(|stored| EpsilonResultText {
                    file_name: stored.file_name,
                    text: stored.text,
                })
            })
            .map_err(|e| e.to_string())
    })
    .await?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::fs;
    use std::path::Path;

    const TWO_MODELS: &str = r#"{
      "models": [
        {"modelId": "epsilon-prism", "revision": "v760", "displayName": "Epsilon-Prism", "version": "v760", "sha256": "90b3"},
        {"modelId": "epsilon-prism", "revision": "v800", "displayName": "Epsilon-Prism", "version": "v800", "sha256": "aa11"}
      ],
      "defaultModel": {"modelId": "epsilon-prism", "revision": "v760"}
    }"#;

    fn fake_engine(dir: &Path, models: &str) {
        for path in [
            super::super::locate::java_path(dir),
            super::super::locate::jar_path(dir),
            super::super::locate::models_path(dir),
        ] {
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, b"x").unwrap();
        }
        fs::write(super::super::locate::models_path(dir), models).unwrap();
    }

    fn base() -> EpsilonStatus {
        EpsilonStatus {
            supported: true,
            available: false,
            engine_dir: None,
            source: None,
            model: None,
            reason: None,
            auto: true,
            running: false,
            busy: 0,
        }
    }

    #[test]
    fn the_status_lists_the_models_of_the_engine_and_names_the_one_in_use() {
        let tmp = tempfile::tempdir().unwrap();
        fake_engine(tmp.path(), TWO_MODELS);
        let found = |wanted: Option<&str>| {
            locate_epsilon_engine(Some(tmp.path()), None, None, EpsilonEngineKind::Reviewer)
                .map(|l| l.choosing(wanted))
        };
        // 選んでいない: エンジンの既定を使い、2 つの一覧と既定を渡す
        let view = view_of(base(), found(None));
        assert!(view.status.available);
        assert_eq!(view.status.model.as_ref().unwrap().revision, "v760");
        assert_eq!(
            view.models
                .iter()
                .map(|m| m.revision.as_str())
                .collect::<Vec<_>>(),
            ["v760", "v800"]
        );
        assert_eq!(view.default_model.as_ref().unwrap().revision, "v760");
        assert_eq!(view.model_note, None);
        // 一覧にあるモデルを選ぶ: それを使う。一覧と既定は変わらない
        let view = view_of(base(), found(Some("epsilon-prism@v800")));
        assert_eq!(view.status.model.as_ref().unwrap().revision, "v800");
        assert_eq!(view.models.len(), 2);
        assert_eq!(view.default_model.as_ref().unwrap().revision, "v760");
        assert_eq!(view.model_note, None);
        // 一覧に無いモデルを選んでいる: 既定に戻し、理由を渡す
        let view = view_of(base(), found(Some("epsilon-prism@v999")));
        assert_eq!(view.status.model.as_ref().unwrap().revision, "v760");
        let note = view.model_note.expect("理由がある");
        assert!(note.contains("epsilon-prism@v999"), "{note}");
        // エンジンが使えない: 一覧は空、理由は、使えない理由
        let view = view_of(base(), Err("見つかりません".into()));
        assert!(!view.status.available);
        assert_eq!(view.status.reason.as_deref(), Some("見つかりません"));
        assert!(view.models.is_empty());
        assert!(view.default_model.is_none() && view.model_note.is_none());
    }

    #[test]
    fn analysis_and_the_stored_result_use_the_model_in_use() {
        // 解析（`run_one_batch`・`plan_missing`）も、結果の読み（`read_epsilon_result`）も、`locate_now` の `model.key` を使う。
        // その鍵が、選びに従うことを確かめる（結果は、モデルごとのファイル名で置くので、切り替えても、前の結果が残る）。
        let tmp = tempfile::tempdir().unwrap();
        fake_engine(tmp.path(), TWO_MODELS);
        let default =
            locate_epsilon_engine(Some(tmp.path()), None, None, EpsilonEngineKind::Reviewer)
                .unwrap();
        let chosen = default.clone().choosing(Some("epsilon-prism@v800"));
        assert_ne!(default.model.key, chosen.model.key);
        assert_ne!(
            result_file::result_file_name(&default.model.key),
            result_file::result_file_name(&chosen.model.key)
        );
        assert_eq!(
            result_file::result_file_name(&chosen.model.key),
            "epsilon-prism@v800.json.gz"
        );
    }

    #[test]
    fn the_progress_event_and_the_dtos_carry_the_names_and_shapes_the_screen_listens_for() {
        // 画面（`src/api/epsilon.ts`）が読む名前と形。変えるときは、画面と一緒に変える。
        assert_eq!(EVENT_EPSILON_PROGRESS, "epsilon-progress");
        assert_eq!(
            serde_json::to_value(EpsilonProgress {
                session_id: "20261011-153540".into(),
                done: 2,
                total: 7,
                state: GameState::Running,
                error: None,
            })
            .unwrap(),
            json!({"sessionId": "20261011-153540", "done": 2, "total": 7, "state": "running", "error": null})
        );
        assert_eq!(
            serde_json::to_value(EpsilonStatus {
                supported: true,
                available: true,
                engine_dir: Some("C:/E/engine".into()),
                source: Some("env".into()),
                model: Some(EpsilonModel {
                    id: "epsilon-prism".into(),
                    revision: "v760".into(),
                    display_name: "Epsilon-Prism".into(),
                    version: "v760".into(),
                }),
                reason: None,
                auto: true,
                running: false,
                busy: 0,
            })
            .unwrap(),
            json!({
                "supported": true, "available": true, "engineDir": "C:/E/engine", "source": "env",
                "model": {"id": "epsilon-prism", "revision": "v760", "displayName": "Epsilon-Prism", "version": "v760"},
                "reason": null, "auto": true, "running": false, "busy": 0
            })
        );
        // モデルの選びの材料は、`EpsilonStatus` の項目と同じ階層に足す（`EpsilonStatus` の形は変えない）
        let prism = EpsilonModel {
            id: "epsilon-prism".into(),
            revision: "v760".into(),
            display_name: "Epsilon-Prism".into(),
            version: "v760".into(),
        };
        let other = EpsilonModel {
            id: "other".into(),
            revision: "v1".into(),
            display_name: "Other".into(),
            version: "v1".into(),
        };
        let view = EpsilonStatusView {
            status: EpsilonStatus {
                supported: true,
                available: true,
                engine_dir: None,
                source: None,
                model: Some(other.clone()),
                reason: None,
                auto: true,
                running: false,
                busy: 0,
            },
            models: vec![prism.clone(), other.clone()],
            default_model: Some(prism.clone()),
            model_note: Some("理由".into()),
        };
        let value = serde_json::to_value(&view).unwrap();
        assert_eq!(
            value["model"],
            json!({"id": "other", "revision": "v1", "displayName": "Other", "version": "v1"})
        );
        assert_eq!(value["models"].as_array().unwrap().len(), 2);
        assert_eq!(value["models"][0]["id"], "epsilon-prism");
        assert_eq!(value["defaultModel"]["id"], "epsilon-prism");
        assert_eq!(value["modelNote"], "理由");
        assert_eq!(value["supported"], true);
        assert_eq!(value["busy"], 0);
        assert!(value.get("status").is_none(), "{value}");
        let unavailable = serde_json::to_value(EpsilonStatusView {
            status: EpsilonStatus {
                supported: true,
                available: false,
                engine_dir: None,
                source: None,
                model: None,
                reason: Some("見つかりません".into()),
                auto: true,
                running: false,
                busy: 0,
            },
            models: Vec::new(),
            default_model: None,
            model_note: None,
        })
        .unwrap();
        assert_eq!(unavailable["models"], json!([]));
        assert_eq!(unavailable["defaultModel"], json!(null));
        assert_eq!(unavailable["modelNote"], json!(null));
        assert_eq!(
            serde_json::to_value(EpsilonQueued {
                queued: vec!["a".into()],
                already_queued: 1,
                already_done: 2,
                without_report: 3,
                unknown: vec!["z".into()],
            })
            .unwrap(),
            json!({"queued": ["a"], "alreadyQueued": 1, "alreadyDone": 2, "withoutReport": 3, "unknown": ["z"]})
        );
        assert_eq!(
            serde_json::to_value(EpsilonResultText {
                file_name: "epsilon-prism@v760.json.gz".into(),
                text: "{}".into(),
            })
            .unwrap(),
            json!({"fileName": "epsilon-prism@v760.json.gz", "text": "{}"})
        );
    }
}
