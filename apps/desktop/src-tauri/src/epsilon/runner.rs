//! Epsilon の解析エンジン（Epsilon AI Reviewer の `resources\engine`。F26）を子のプロセスとして動かし、標準入出力の枠でやり取りする。
//! 本体がエンジンを起こすのは、このファイルの 1 か所だけ（`tests/safety.rs` の S-5 が確かめる）。
//!
//! 起動: `runtime\bin\java.exe` に、決まった 8 つの引数を渡す（`JAVA_ARGS`。shell は通さない）。作業のフォルダはエンジンのフォルダ。
//! 環境は、本体の環境から `JAVA_TOOL_OPTIONS`・`_JAVA_OPTIONS`・`JDK_JAVA_OPTIONS` を除き、決まった 12 の変数（`engine_env`）を足したもの。
//! 窓は出さず、優先度は標準より低い（`platform::background_process`）。標準エラーは、エンジンのログのファイルへ（起動のとき 1 MiB を超えていれば空にする）。
//! 標準入力の終わりで、エンジンは終わる（`shutdown`: 入力を閉じて 5 秒待ち、終わらなければ、この子だけを止める）。
//! 1 つのエンジンのプロセスは、まとめて解析する半荘の間、使い回す（`Rpc` の実装として、呼び出しのたびに 1 つの答えを待つ）。

use std::ffi::OsString;
use std::fs::{self, OpenOptions};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use super::error::EpsilonError;
use super::frames::{read_frame, write_frame, Frame};
use super::locate::{java_path, models_path, native_dir};
use crate::platform;

/// 半荘 1 つにかけてよい時間。取り込み・開始・待ち・結果の受け取りを通した時間で、超えたら、エンジンを止める。
pub const GAME_TIMEOUT: Duration = Duration::from_secs(5 * 60);
/// 標準入力を閉じてから、エンジンが終わるのを待つ時間。超えたら、その子のプロセスだけを止める。
pub const STOP_GRACE: Duration = Duration::from_secs(5);
/// エンジンの標準エラーのログの上限（バイト）。起動のとき、これを超えていれば空にする。
pub const STDERR_LOG_LIMIT: u64 = 1024 * 1024;
/// エンジンのログのファイル名。
pub const STDERR_LOG_FILE: &str = "engine-stderr.log";

/// 答えを待つ間に、取り消しと時間切れを見る間隔。
const WAIT_SLICE: Duration = Duration::from_millis(100);
/// 終わるのを待つ間に、子のプロセスの状態を見る間隔。
const STOP_POLL: Duration = Duration::from_millis(50);
/// 起動に失敗したとき、エンジンが送る `failed` の知らせを待つ時間。
const FAILURE_NOTICE_WAIT: Duration = Duration::from_millis(500);

/// Java に渡す引数。これだけ（Epsilon AI Reviewer のデスクトップ版と同じ。パスは引数でなく環境変数で渡す）。
const JAVA_ARGS: [&str; 8] = [
    "-Xms32m",
    "-Xmx1g",
    "-XX:+UseSerialGC",
    "-Dfile.encoding=UTF-8",
    "-Dlogback.configurationFile=reviewer-stdio-logback.xml",
    "-cp",
    "lib\\epsilon-reviewer.jar",
    "com.epsilon.reviewer.StdioMain",
];

/// 本体の環境から取り除く変数（利用者の環境にある JVM の設定を、エンジンに混ぜない）。
const ENV_REMOVED: [&str; 3] = ["JAVA_TOOL_OPTIONS", "_JAVA_OPTIONS", "JDK_JAVA_OPTIONS"];

/// 値が決まっている環境変数。
const ENV_FIXED: [(&str, &str); 6] = [
    ("PYTORCH_FLAVOR", "cpu"),
    ("PYTORCH_VERSION", "2.11.0"),
    ("DJL_OFFLINE", "true"),
    ("OPT_OUT_TRACKING", "true"),
    ("OMP_NUM_THREADS", "2"),
    ("KMP_BLOCKTIME", "1"),
];

/// 値がパスの環境変数の名前（結果の保存先・モデルの一覧・ログ・ネイティブの部品・キャッシュ 2 つ）。
const ENV_PATH_KEYS: [&str; 6] = [
    "EPSILON_REVIEWER_DATA",
    "EPSILON_REVIEWER_MODELS",
    "EPSILON_REVIEWER_LOGS",
    "PYTORCH_LIBRARY_PATH",
    "ENGINE_CACHE_DIR",
    "DJL_CACHE_DIR",
];

/// エンジンに使わせる、本体の側のフォルダ（設定のフォルダの中。ユーザーの記録の保存先ではない）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Dirs {
    /// エンジンが解析結果を置く場所（`EPSILON_REVIEWER_DATA`）。
    pub data: PathBuf,
    /// エンジンの記録（`EPSILON_REVIEWER_LOGS`）と、標準エラーのログ。
    pub logs: PathBuf,
    /// キャッシュ（`ENGINE_CACHE_DIR`・`DJL_CACHE_DIR`）。
    pub cache: PathBuf,
    /// エンジンに渡す一時の mjai ファイルを置く場所（解析が終わると、ファイルは消える）。環境変数には出さない。
    pub input: PathBuf,
}

impl Dirs {
    /// 設定のフォルダの下の `epsilon/` に置く 3 つのフォルダ。
    pub fn under(config_dir: &Path) -> Dirs {
        let base = config_dir.join("epsilon");
        Dirs {
            data: base.join("data"),
            logs: base.join("logs"),
            cache: base.join("cache"),
            input: base.join("input"),
        }
    }
}

/// Java に渡す引数（決まった並び）。
pub fn engine_args() -> Vec<OsString> {
    JAVA_ARGS.iter().map(OsString::from).collect()
}

/// エンジンの環境に足す変数（名前と値。この順）。
pub fn engine_env(engine_dir: &Path, dirs: &Dirs) -> Vec<(&'static str, OsString)> {
    let mut env: Vec<(&'static str, OsString)> = vec![
        (ENV_PATH_KEYS[0], dirs.data.clone().into_os_string()),
        (ENV_PATH_KEYS[1], models_path(engine_dir).into_os_string()),
        (ENV_PATH_KEYS[2], dirs.logs.clone().into_os_string()),
        (ENV_PATH_KEYS[3], native_dir(engine_dir).into_os_string()),
        (ENV_PATH_KEYS[4], dirs.cache.clone().into_os_string()),
        (ENV_PATH_KEYS[5], dirs.cache.clone().into_os_string()),
    ];
    env.extend(
        ENV_FIXED
            .iter()
            .map(|(name, value)| (*name, OsString::from(value))),
    );
    env
}

/// エンジンの標準エラーのログを開く（追記）。上限を超えていれば、先に空にする。
fn open_stderr_log(logs: &Path) -> Result<fs::File, EpsilonError> {
    fs::create_dir_all(logs)
        .map_err(|e| EpsilonError::Start(format!("{}: {e}", logs.display())))?;
    let path = logs.join(STDERR_LOG_FILE);
    let oversized = fs::metadata(&path).is_ok_and(|meta| meta.len() > STDERR_LOG_LIMIT);
    let mut options = OpenOptions::new();
    options.create(true);
    if oversized {
        options.write(true).truncate(true);
    } else {
        options.append(true);
    }
    options
        .open(&path)
        .map_err(|e| EpsilonError::Start(format!("{}: {e}", path.display())))
}

/// 1 つの答え。
#[derive(Debug, Clone, PartialEq)]
pub struct Reply {
    /// `response`（無い答えは `null`）。
    pub response: Value,
    /// 本文（`result` の gzip の文書。無ければ空）。
    pub body: Vec<u8>,
}

/// エンジンとの 1 回の呼び出し。試験では、偽のエンジンに替える。
pub trait Rpc {
    /// 命令を送って、答えを 1 つ待つ。`deadline` を過ぎたら `Timeout`、取り消されたら `Cancelled`。
    fn call(
        &mut self,
        command: &str,
        request: Value,
        deadline: Instant,
    ) -> Result<Reply, EpsilonError>;
}

/// 標準出力を読む担当から届くもの。
enum Incoming {
    Frame(Frame),
    /// 読めなくなった（エンジンが終わった・枠が壊れた）。理由つき。
    Closed(String),
}

/// 動いているエンジンのプロセス 1 つ。
pub struct Engine {
    child: Child,
    stdin: Option<ChildStdin>,
    incoming: Receiver<Incoming>,
    next_id: u64,
    cancel: Arc<AtomicBool>,
}

impl Engine {
    /// エンジンを起こす。`cancel` が立つと、待っている呼び出しは `Cancelled` で終わる。
    /// 呼べるのは、`epsilon/commands.rs` だけ（S-5）。
    pub fn start(
        engine_dir: &Path,
        dirs: &Dirs,
        cancel: Arc<AtomicBool>,
    ) -> Result<Engine, EpsilonError> {
        for dir in [&dirs.data, &dirs.cache] {
            fs::create_dir_all(dir)
                .map_err(|e| EpsilonError::Start(format!("{}: {e}", dir.display())))?;
        }
        // エンジンのフォルダが無いと、起こすときの失敗が「ディレクトリ名が無効」になり、何がないのか分からないので、先に確かめる
        let java = java_path(engine_dir);
        if !java.is_file() {
            return Err(EpsilonError::Start(format!(
                "{} がありません",
                java.display()
            )));
        }
        let stderr_log = open_stderr_log(&dirs.logs)?;
        let mut command = Command::new(java_path(engine_dir));
        command
            .args(engine_args())
            .current_dir(engine_dir)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::from(stderr_log));
        for name in ENV_REMOVED {
            command.env_remove(name);
        }
        command.envs(engine_env(engine_dir, dirs));
        platform::background_process(&mut command);
        let mut child = command.spawn().map_err(|e| {
            if e.kind() == ErrorKind::NotFound {
                EpsilonError::Start(format!("{} がありません", java_path(engine_dir).display()))
            } else {
                EpsilonError::Start(e.to_string())
            }
        })?;
        let (Some(stdin), Some(mut stdout)) = (child.stdin.take(), child.stdout.take()) else {
            let _ = child.kill();
            let _ = child.wait();
            return Err(EpsilonError::Start(
                "標準入出力を開けませんでした".to_string(),
            ));
        };
        let (sender, incoming) = mpsc::channel::<Incoming>();
        let spawned = thread::Builder::new()
            .name("epsilon-stdout".to_string())
            .spawn(move || loop {
                match read_frame(&mut stdout) {
                    Ok(Some(frame)) => {
                        if sender.send(Incoming::Frame(frame)).is_err() {
                            return;
                        }
                    }
                    Ok(None) => {
                        let _ = sender.send(Incoming::Closed(
                            "エンジンが標準出力を閉じました".to_string(),
                        ));
                        return;
                    }
                    Err(e) => {
                        let _ = sender.send(Incoming::Closed(e.to_string()));
                        return;
                    }
                }
            });
        if let Err(e) = spawned {
            let _ = child.kill();
            let _ = child.wait();
            return Err(EpsilonError::Start(format!(
                "標準出力を読む担当を起こせませんでした: {e}"
            )));
        }
        Ok(Engine {
            child,
            stdin: Some(stdin),
            incoming,
            next_id: 1,
            cancel,
        })
    }

    /// 標準入力を閉じて、終わるのを待つ。`STOP_GRACE` を過ぎても終わらなければ、この子のプロセスだけを止める。
    pub fn shutdown(&mut self) {
        self.stdin = None;
        let until = Instant::now() + STOP_GRACE;
        loop {
            match self.child.try_wait() {
                Ok(Some(_)) => return,
                Ok(None) if Instant::now() < until => thread::sleep(STOP_POLL),
                _ => break,
            }
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }

    /// 起動の失敗（`failed` の知らせ）か、終わった理由を、少しだけ待って集める。
    fn explain_closed(&self, fallback: String) -> EpsilonError {
        let until = Instant::now() + FAILURE_NOTICE_WAIT;
        loop {
            let left = until.saturating_duration_since(Instant::now());
            match self.incoming.recv_timeout(left) {
                Ok(Incoming::Frame(frame)) => {
                    if let Some(error) = failure_of(&frame) {
                        return error;
                    }
                }
                Ok(Incoming::Closed(reason)) => return EpsilonError::Engine(reason),
                Err(_) => return EpsilonError::Engine(fallback),
            }
        }
    }
}

impl Drop for Engine {
    fn drop(&mut self) {
        self.shutdown();
    }
}

/// `{"event": "failed", "error": {code, message}}` の知らせなら、その理由。
fn failure_of(frame: &Frame) -> Option<EpsilonError> {
    if frame.header.get("event").and_then(Value::as_str) != Some("failed") {
        return None;
    }
    let (code, message) = error_parts(frame.header.get("error"));
    Some(EpsilonError::Engine(format!("{code}: {message}")))
}

/// 答えの `error`（`{code, message}`）から、文字を取り出す。
fn error_parts(error: Option<&Value>) -> (String, String) {
    let text = |key: &str| {
        error
            .and_then(|e| e.get(key))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string()
    };
    let code = text("code");
    (
        if code.is_empty() {
            "unknown".to_string()
        } else {
            code
        },
        text("message"),
    )
}

impl Rpc for Engine {
    fn call(
        &mut self,
        command: &str,
        request: Value,
        deadline: Instant,
    ) -> Result<Reply, EpsilonError> {
        if self.cancel.load(Ordering::SeqCst) {
            return Err(EpsilonError::Cancelled);
        }
        let id = self.next_id;
        self.next_id += 1;
        let header = json!({ "id": id, "command": command, "request": request });
        let Some(stdin) = self.stdin.as_mut() else {
            return Err(EpsilonError::Engine("エンジンは止まっています".to_string()));
        };
        if let Err(e) = write_frame(stdin, &header, &[]) {
            return Err(self.explain_closed(e.to_string()));
        }
        loop {
            if self.cancel.load(Ordering::SeqCst) {
                return Err(EpsilonError::Cancelled);
            }
            let now = Instant::now();
            if now >= deadline {
                return Err(EpsilonError::Timeout);
            }
            let wait = WAIT_SLICE.min(deadline - now);
            match self.incoming.recv_timeout(wait) {
                Ok(Incoming::Frame(frame)) => {
                    if let Some(error) = failure_of(&frame) {
                        return Err(error);
                    }
                    match frame.header.get("id").and_then(Value::as_u64) {
                        // `ready` などの知らせ（id の無い枠）は、読み飛ばす
                        None => continue,
                        Some(reply_id) if reply_id == id => return reply_of(frame),
                        Some(other) => {
                            return Err(EpsilonError::Protocol(format!(
                                "要求 {id} への答えのはずが、{other} への答えが届きました"
                            )))
                        }
                    }
                }
                Ok(Incoming::Closed(reason)) => return Err(EpsilonError::Engine(reason)),
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => {
                    return Err(EpsilonError::Engine(
                        "エンジンからの読み取りが止まりました".to_string(),
                    ))
                }
            }
        }
    }
}

/// 答えの枠（`{"id", "ok", ...}`）から、結果か、断られた理由を取り出す。
fn reply_of(frame: Frame) -> Result<Reply, EpsilonError> {
    match frame.header.get("ok").and_then(Value::as_bool) {
        Some(true) => Ok(Reply {
            response: frame.header.get("response").cloned().unwrap_or(Value::Null),
            body: frame.body,
        }),
        Some(false) => {
            let (code, message) = error_parts(frame.header.get("error"));
            Err(EpsilonError::Rejected { code, message })
        }
        None => Err(EpsilonError::Protocol("答えに ok がありません".to_string())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dirs() -> Dirs {
        Dirs {
            data: PathBuf::from("cfg/epsilon/data"),
            logs: PathBuf::from("cfg/epsilon/logs"),
            cache: PathBuf::from("cfg/epsilon/cache"),
            input: PathBuf::from("cfg/epsilon/input"),
        }
    }

    #[test]
    fn s5_the_engine_gets_exactly_the_fixed_java_arguments() {
        let args: Vec<String> = engine_args()
            .iter()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        assert_eq!(
            args,
            [
                "-Xms32m",
                "-Xmx1g",
                "-XX:+UseSerialGC",
                "-Dfile.encoding=UTF-8",
                "-Dlogback.configurationFile=reviewer-stdio-logback.xml",
                "-cp",
                "lib\\epsilon-reviewer.jar",
                "com.epsilon.reviewer.StdioMain",
            ]
        );
    }

    #[test]
    fn s5_the_engine_environment_has_exactly_these_twelve_variables_and_drops_the_jvm_options() {
        let engine = Path::new("C:/Epsilon/resources/engine");
        let env = engine_env(engine, &dirs());
        let names: Vec<&str> = env.iter().map(|(name, _)| *name).collect();
        assert_eq!(
            names,
            [
                "EPSILON_REVIEWER_DATA",
                "EPSILON_REVIEWER_MODELS",
                "EPSILON_REVIEWER_LOGS",
                "PYTORCH_LIBRARY_PATH",
                "ENGINE_CACHE_DIR",
                "DJL_CACHE_DIR",
                "PYTORCH_FLAVOR",
                "PYTORCH_VERSION",
                "DJL_OFFLINE",
                "OPT_OUT_TRACKING",
                "OMP_NUM_THREADS",
                "KMP_BLOCKTIME",
            ]
        );
        let value = |name: &str| {
            env.iter()
                .find(|(n, _)| *n == name)
                .map(|(_, v)| v.to_string_lossy().replace('\\', "/"))
                .unwrap()
        };
        assert_eq!(value("EPSILON_REVIEWER_DATA"), "cfg/epsilon/data");
        assert_eq!(value("EPSILON_REVIEWER_LOGS"), "cfg/epsilon/logs");
        assert_eq!(
            value("EPSILON_REVIEWER_MODELS"),
            "C:/Epsilon/resources/engine/models/models.json"
        );
        assert_eq!(
            value("PYTORCH_LIBRARY_PATH"),
            "C:/Epsilon/resources/engine/native"
        );
        assert_eq!(value("ENGINE_CACHE_DIR"), "cfg/epsilon/cache");
        assert_eq!(value("DJL_CACHE_DIR"), "cfg/epsilon/cache");
        assert_eq!(value("PYTORCH_FLAVOR"), "cpu");
        assert_eq!(value("PYTORCH_VERSION"), "2.11.0");
        assert_eq!(value("DJL_OFFLINE"), "true");
        assert_eq!(value("OPT_OUT_TRACKING"), "true");
        assert_eq!(value("OMP_NUM_THREADS"), "2");
        assert_eq!(value("KMP_BLOCKTIME"), "1");
        assert_eq!(
            ENV_REMOVED,
            ["JAVA_TOOL_OPTIONS", "_JAVA_OPTIONS", "JDK_JAVA_OPTIONS"]
        );
    }

    #[test]
    fn the_engine_folders_live_under_the_config_folder_and_not_in_the_data_folder() {
        let dirs = Dirs::under(Path::new("cfg"));
        for dir in [&dirs.data, &dirs.logs, &dirs.cache, &dirs.input] {
            assert!(dir.starts_with(Path::new("cfg").join("epsilon")), "{dir:?}");
        }
        assert_ne!(dirs.data, dirs.logs);
        assert_ne!(dirs.data, dirs.cache);
    }

    #[test]
    fn the_stderr_log_is_appended_and_emptied_when_it_is_over_one_mebibyte() {
        use std::io::Write;
        let tmp = tempfile::tempdir().unwrap();
        let logs = tmp.path().join("logs");
        let path = logs.join(STDERR_LOG_FILE);
        // 新しく作る
        open_stderr_log(&logs)
            .unwrap()
            .write_all(b"first\n")
            .unwrap();
        // 上限以内なら、追記する
        open_stderr_log(&logs)
            .unwrap()
            .write_all(b"second\n")
            .unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "first\nsecond\n");
        // 上限ちょうどは、そのまま。超えたら、空にする
        fs::write(&path, vec![b'x'; STDERR_LOG_LIMIT as usize]).unwrap();
        open_stderr_log(&logs).unwrap().write_all(b"+").unwrap();
        assert_eq!(fs::metadata(&path).unwrap().len(), STDERR_LOG_LIMIT + 1);
        open_stderr_log(&logs).unwrap().write_all(b"new").unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "new");
    }

    #[test]
    fn answers_and_refusals_are_read_from_the_header() {
        let ok = Frame {
            header: json!({"id": 3, "ok": true, "response": {"jobId": "j"}}),
            body: b"gz".to_vec(),
        };
        let reply = reply_of(ok).unwrap();
        assert_eq!(reply.response, json!({"jobId": "j"}));
        assert_eq!(reply.body, b"gz");
        let no_response = Frame {
            header: json!({"id": 3, "ok": true}),
            body: Vec::new(),
        };
        assert_eq!(reply_of(no_response).unwrap().response, Value::Null);
        let refused = Frame {
            header: json!({"id": 3, "ok": false, "error": {"code": "invalid_request", "message": "x"}}),
            body: Vec::new(),
        };
        assert_eq!(
            reply_of(refused).unwrap_err(),
            EpsilonError::Rejected {
                code: "invalid_request".into(),
                message: "x".into()
            }
        );
        let bare = Frame {
            header: json!({"id": 3, "ok": false}),
            body: Vec::new(),
        };
        assert_eq!(
            reply_of(bare).unwrap_err(),
            EpsilonError::Rejected {
                code: "unknown".into(),
                message: String::new()
            }
        );
        let broken = Frame {
            header: json!({"id": 3}),
            body: Vec::new(),
        };
        assert!(matches!(
            reply_of(broken).unwrap_err(),
            EpsilonError::Protocol(_)
        ));
    }

    #[test]
    fn a_failed_notice_is_a_fatal_engine_error_and_ready_is_ignored() {
        let failed = Frame {
            header: json!({"event": "failed", "error": {"code": "data_locked", "message": "locked"}}),
            body: Vec::new(),
        };
        let error = failure_of(&failed).unwrap();
        assert_eq!(
            error,
            EpsilonError::Engine("data_locked: locked".to_string())
        );
        assert!(error.is_fatal());
        let ready = Frame {
            header: json!({"event": "ready"}),
            body: Vec::new(),
        };
        assert!(failure_of(&ready).is_none());
    }

    #[cfg(windows)]
    #[test]
    fn a_missing_java_is_reported_as_a_start_failure_naming_the_file() {
        let tmp = tempfile::tempdir().unwrap();
        let dirs = Dirs::under(tmp.path());
        let error = Engine::start(
            &tmp.path().join("no-engine"),
            &dirs,
            Arc::new(AtomicBool::new(false)),
        )
        .err()
        .unwrap();
        assert!(matches!(error, EpsilonError::Start(_)), "{error:?}");
        assert!(error.to_string().contains("java.exe"), "{error}");
    }
}
