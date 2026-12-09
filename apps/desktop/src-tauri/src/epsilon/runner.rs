//! Epsilon の解析エンジン（F26）を子のプロセスとして動かし、標準入出力でやり取りする。
//! 本体がエンジンを起こすのは、このファイルの 1 か所（`spawn`）だけ（`tests/safety.rs` の S-5 が確かめる）。形は OS ごとに 1 つ:
//!
//! - Windows（`Reviewer`。Epsilon AI Reviewer の `resources\engine`）: `runtime\bin\java.exe` に、決まった 8 つの引数を渡す（`JAVA_ARGS`）。
//!   環境は、本体の環境から `JAVA_TOOL_OPTIONS`・`_JAVA_OPTIONS`・`JDK_JAVA_OPTIONS` を除き、決まった 12 の変数（`engine_env`）を足したもの。
//!   やり取りは枠（`frames`）で、`Engine` が `Rpc` として、呼び出しのたびに 1 つの答えを待つ。
//! - macOS（`Bridge`。Akagi 用の Epsilon-Prism の bot）: 同梱の `runtime/java/bin/java` に、決まった引数（`BRIDGE_JAVA_ARGS`・`BRIDGE_JAR_ARGS`・
//!   `BRIDGE_SERVE_ARGS`）と、3 つのパス（一時のフォルダ 2 つ・モデルのフォルダ）を渡し、bridge の `serve` を動かす。環境は、本体の環境から、
//!   上の 3 つと `CLASSPATH`・`DYLD_` で始まる変数を除き、決まった 10 の変数を足したもの。やり取りは 1 行に 1 つの JSON で、
//!   `BridgeProcess` が `BridgeLink` として、要求のたびに 1 つの答えを待つ。
//!
//! どちらも、shell は通さず、作業のフォルダはエンジンのフォルダ。窓は出さず、優先度は OS ごとの部分（`platform::background_process`）が決める。
//! 標準エラーは、エンジンのログのファイルへ（起動のとき 1 MiB を超えていれば空にする）。標準入力の終わりで、エンジンは終わる
//! （`shutdown`: 入力を閉じて 5 秒待ち、終わらなければ、この子だけを止める）。1 つのエンジンのプロセスは、まとめて解析する半荘の間、使い回す。

use std::ffi::OsString;
use std::fs::{self, OpenOptions};
use std::io::{BufRead, BufReader, ErrorKind, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use super::bridge::BridgeLink;
use super::error::EpsilonError;
use super::frames::{read_frame, write_frame, Frame};
use super::locate::{
    bridge_java_path, bridge_libtorch_dir, java_path, models_path, native_dir, EpsilonEngineKind,
    BRIDGE_JAR,
};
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
/// bridge が、Java と libtorch とモデルを読み込んで `ready` を返すまでに待つ時間（ふだんは 5 秒ほど。初めての起動は遅いことがある）。
pub const BRIDGE_STARTUP_TIMEOUT: Duration = Duration::from_secs(120);
/// bridge の答えの 1 行の上限（バイト）。
const BRIDGE_LINE_LIMIT: u64 = 16 * 1024 * 1024;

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

/// bridge の Java に渡す、決まった引数（jar の前。Akagi の bot の起動と同じ文字の扱いに、Windows の版と同じメモリと GC の設定を足した）。
const BRIDGE_JAVA_ARGS: [&str; 7] = [
    "-Xms32m",
    "-Xmx1g",
    "-XX:+UseSerialGC",
    "-Dfile.encoding=UTF-8",
    "-Dstdout.encoding=UTF-8",
    "-Dstderr.encoding=UTF-8",
    "--enable-native-access=ALL-UNNAMED",
];

/// bridge の Java の、一時のフォルダの 2 つの設定（値は、設定のフォルダの `epsilon/cache/tmp`）。
const BRIDGE_TMP_PROPERTIES: [&str; 2] = ["-Djna.tmpdir=", "-Djava.io.tmpdir="];

/// bridge の jar（作業のフォルダからの道）。
const BRIDGE_JAR_ARGS: [&str; 2] = ["-jar", BRIDGE_JAR];

/// bridge の動かし方（このあとに、モデルのフォルダ 1 つ）。席は、半荘ごとに `reset` で決める。
const BRIDGE_SERVE_ARGS: [&str; 6] = [
    "serve",
    "--device",
    "cpu",
    "--precision",
    "FLOAT32",
    "--model",
];

/// 本体の環境から取り除く変数（利用者の環境にある JVM の設定を、エンジンに混ぜない）。
const ENV_REMOVED: [&str; 3] = ["JAVA_TOOL_OPTIONS", "_JAVA_OPTIONS", "JDK_JAVA_OPTIONS"];

/// bridge のときに、さらに取り除く変数。`DYLD_` で始まる変数（同梱の Java は、それに従って別の libtorch を読み込める）も、すべて除く。
const BRIDGE_ENV_REMOVED: [&str; 1] = ["CLASSPATH"];
const BRIDGE_ENV_REMOVED_PREFIX: &str = "DYLD_";

/// 値が決まっている環境変数。
const ENV_FIXED: [(&str, &str); 6] = [
    ("PYTORCH_FLAVOR", "cpu"),
    ("PYTORCH_VERSION", "2.11.0"),
    ("DJL_OFFLINE", "true"),
    ("OPT_OUT_TRACKING", "true"),
    ("OMP_NUM_THREADS", "2"),
    ("KMP_BLOCKTIME", "1"),
];

/// bridge のときに足す、値が決まっている変数（DJL に、同梱の libtorch のフォルダの中の、JVM で読めない部品を読ませない）。
const BRIDGE_ENV_FIXED: [(&str, &str); 1] = [(
    "PYTORCH_LIBRARY_EXCLUSION",
    "libdjl_torch.so,libnnapi_backend.so,libtorch_python.so,libjitbackend_test.so,libtorchbind_test.so,libbackend_with_compiler.so,libaoti_custom_ops.so,djl_torch.dll,torch_python.dll,nnapi_backend.dll,jitbackend_test.dll,torchbind_test.dll,backend_with_compiler.dll,aoti_custom_ops.dll,libdjl_torch.dylib,libtorch_python.dylib,libshm.dylib,libtorch_global_deps.dylib",
)];

/// bridge のときの、値がパスの環境変数の名前（同梱の libtorch・キャッシュ 2 つ）。
const BRIDGE_ENV_PATH_KEYS: [&str; 3] =
    ["PYTORCH_LIBRARY_PATH", "ENGINE_CACHE_DIR", "DJL_CACHE_DIR"];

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
    /// bridge の Java の一時のフォルダ（キャッシュの下）。
    pub fn tmp(&self) -> PathBuf {
        self.cache.join("tmp")
    }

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

/// Java に渡す引数（決まった並び）。`model` は、bridge に読ませるモデルのフォルダ（エンジンのフォルダからの道。`Bridge` だけ）。
pub fn engine_args(kind: EpsilonEngineKind, model: Option<&str>, dirs: &Dirs) -> Vec<OsString> {
    match kind {
        EpsilonEngineKind::Reviewer => JAVA_ARGS.iter().map(OsString::from).collect(),
        EpsilonEngineKind::Bridge => {
            let mut args: Vec<OsString> = BRIDGE_JAVA_ARGS.iter().map(OsString::from).collect();
            for property in BRIDGE_TMP_PROPERTIES {
                let mut arg = OsString::from(property);
                arg.push(dirs.tmp().as_os_str());
                args.push(arg);
            }
            args.extend(BRIDGE_JAR_ARGS.iter().map(OsString::from));
            args.extend(BRIDGE_SERVE_ARGS.iter().map(OsString::from));
            args.push(OsString::from(model.unwrap_or("")));
            args
        }
    }
}

/// エンジンの Java の実行ファイル。
fn java_of(engine_dir: &Path, kind: EpsilonEngineKind) -> PathBuf {
    match kind {
        EpsilonEngineKind::Reviewer => java_path(engine_dir),
        EpsilonEngineKind::Bridge => bridge_java_path(engine_dir),
    }
}

/// 本体の環境から取り除く変数の名前。`current` は、本体の環境の変数の名前（`DYLD_` で始まるものを選ぶため）。
pub fn removed_env(
    kind: EpsilonEngineKind,
    current: impl IntoIterator<Item = OsString>,
) -> Vec<OsString> {
    let mut names: Vec<OsString> = ENV_REMOVED.iter().map(OsString::from).collect();
    if kind == EpsilonEngineKind::Bridge {
        names.extend(BRIDGE_ENV_REMOVED.iter().map(OsString::from));
        names.extend(current.into_iter().filter(|name| {
            name.to_string_lossy()
                .starts_with(BRIDGE_ENV_REMOVED_PREFIX)
        }));
    }
    names
}

/// エンジンの環境に足す変数（名前と値。この順）。
pub fn engine_env(
    engine_dir: &Path,
    kind: EpsilonEngineKind,
    dirs: &Dirs,
) -> Vec<(&'static str, OsString)> {
    if kind == EpsilonEngineKind::Bridge {
        let mut env: Vec<(&'static str, OsString)> = vec![
            (
                BRIDGE_ENV_PATH_KEYS[0],
                bridge_libtorch_dir(engine_dir).into_os_string(),
            ),
            (BRIDGE_ENV_PATH_KEYS[1], dirs.cache.clone().into_os_string()),
            (BRIDGE_ENV_PATH_KEYS[2], dirs.cache.clone().into_os_string()),
        ];
        env.extend(
            ENV_FIXED
                .iter()
                .chain(BRIDGE_ENV_FIXED.iter())
                .map(|(name, value)| (*name, OsString::from(value))),
        );
        return env;
    }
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

/// エンジンの子のプロセスを起こす。本体がエンジン（Java）を起こすのは、ここだけ。
/// 起こすのは、探したエンジンのフォルダの Java だけで、引数は `engine_args`、環境は `removed_env` を除いて `engine_env` を足したもの。
fn spawn(
    engine_dir: &Path,
    kind: EpsilonEngineKind,
    model: Option<&str>,
    dirs: &Dirs,
) -> Result<(Child, ChildStdin, ChildStdout), EpsilonError> {
    let mut needed = vec![dirs.data.clone(), dirs.cache.clone()];
    if kind == EpsilonEngineKind::Bridge {
        needed.push(dirs.tmp());
    }
    for dir in &needed {
        fs::create_dir_all(dir)
            .map_err(|e| EpsilonError::Start(format!("{}: {e}", dir.display())))?;
    }
    // エンジンのフォルダが無いと、起こすときの失敗が「ディレクトリ名が無効」になり、何がないのか分からないので、先に確かめる
    let java = java_of(engine_dir, kind);
    if !java.is_file() {
        return Err(EpsilonError::Start(format!(
            "{} がありません",
            java.display()
        )));
    }
    let stderr_log = open_stderr_log(&dirs.logs)?;
    let mut command = Command::new(java_of(engine_dir, kind));
    command
        .args(engine_args(kind, model, dirs))
        .current_dir(engine_dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::from(stderr_log));
    for name in removed_env(kind, std::env::vars_os().map(|(name, _)| name)) {
        command.env_remove(name);
    }
    command.envs(engine_env(engine_dir, kind, dirs));
    platform::background_process(&mut command);
    let mut child = command.spawn().map_err(|e| match e.kind() {
        ErrorKind::NotFound => EpsilonError::Start(format!("{} がありません", java.display())),
        ErrorKind::PermissionDenied => EpsilonError::Start(format!(
            "{} を実行できません（実行の権限がありません）",
            java.display()
        )),
        _ => EpsilonError::Start(e.to_string()),
    })?;
    let (Some(stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else {
        let _ = child.kill();
        let _ = child.wait();
        return Err(EpsilonError::Start(
            "標準入出力を開けませんでした".to_string(),
        ));
    };
    Ok((child, stdin, stdout))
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
        let (child, stdin, mut stdout) =
            spawn(engine_dir, EpsilonEngineKind::Reviewer, None, dirs)?;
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
        let mut child = child;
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

// ---- Akagi 用の Epsilon-Prism の bot の bridge（macOS）----

/// bridge の標準出力を読む担当から届くもの。
enum Line {
    Message(Value),
    /// 読めなくなった（bridge が終わった）。理由つき。
    Closed(String),
}

/// 動いている bridge（`serve`）のプロセス 1 つ。読み込んだモデルは 1 つ。
pub struct BridgeProcess {
    child: Child,
    stdin: Option<ChildStdin>,
    incoming: Receiver<Line>,
    cancel: Arc<AtomicBool>,
    /// bridge の記録のファイル（準備の途中で終わったときの案内に使う）。
    log: PathBuf,
}

impl BridgeProcess {
    /// bridge を起こして、モデルを読み込み終える（`ready`）まで待つ。`model` は、モデルのフォルダ（エンジンのフォルダからの道）。
    /// 返すのは、動いている bridge と、`ready` の知らせ（読み込んだモデルの種類と表示の温度）。
    /// 呼べるのは、`epsilon/commands.rs` だけ（S-5）。
    pub fn start(
        engine_dir: &Path,
        model: &str,
        dirs: &Dirs,
        cancel: Arc<AtomicBool>,
    ) -> Result<(BridgeProcess, Value), EpsilonError> {
        let (child, stdin, stdout) =
            spawn(engine_dir, EpsilonEngineKind::Bridge, Some(model), dirs)?;
        let (sender, incoming) = mpsc::channel::<Line>();
        let mut child = child;
        let spawned = thread::Builder::new()
            .name("epsilon-bridge-stdout".to_string())
            .spawn(move || pump_lines(stdout, &sender));
        if let Err(e) = spawned {
            let _ = child.kill();
            let _ = child.wait();
            return Err(EpsilonError::Start(format!(
                "標準出力を読む担当を起こせませんでした: {e}"
            )));
        }
        let mut process = BridgeProcess {
            child,
            stdin: Some(stdin),
            incoming,
            cancel,
            log: dirs.logs.join(STDERR_LOG_FILE),
        };
        let ready = process.wait_ready()?;
        Ok((process, ready))
    }

    /// `ready` を待つ。`fatal` の知らせ・途中で終わった・時間切れ・取り消しは、失敗。
    fn wait_ready(&mut self) -> Result<Value, EpsilonError> {
        let deadline = Instant::now() + BRIDGE_STARTUP_TIMEOUT;
        loop {
            if self.cancel.load(Ordering::SeqCst) {
                return Err(EpsilonError::Cancelled);
            }
            let now = Instant::now();
            if now >= deadline {
                return Err(EpsilonError::Start(format!(
                    "Epsilon-Prism の bot が {} 秒たっても準備を終えませんでした",
                    BRIDGE_STARTUP_TIMEOUT.as_secs()
                )));
            }
            match self.incoming.recv_timeout(WAIT_SLICE.min(deadline - now)) {
                Ok(Line::Message(message)) => match op_of(&message) {
                    "ready" => return Ok(message),
                    "fatal" => {
                        return Err(EpsilonError::Start(format!(
                            "Epsilon-Prism の bot がモデルを読み込めませんでした（{}）",
                            text_of(&message, "error")
                        )))
                    }
                    _ => {}
                },
                Ok(Line::Closed(_)) | Err(RecvTimeoutError::Disconnected) => {
                    return Err(EpsilonError::Start(self.ended_early()))
                }
                Err(RecvTimeoutError::Timeout) => {}
            }
        }
    }

    /// 準備の途中で終わったときの理由（終わり方・OS ごとの案内・記録のファイル）。
    fn ended_early(&mut self) -> String {
        let until = Instant::now() + FAILURE_NOTICE_WAIT;
        let status = loop {
            match self.child.try_wait() {
                Ok(Some(status)) => break Some(status),
                Ok(None) if Instant::now() < until => thread::sleep(STOP_POLL),
                _ => break None,
            }
        };
        let how = status.map_or_else(|| "終わり方は分かりません".to_string(), |s| s.to_string());
        let mut text = format!("Epsilon-Prism の bot が準備の途中で終わりました（{how}）");
        if !platform::EPSILON_START_HINT.is_empty() {
            text.push('。');
            text.push_str(platform::EPSILON_START_HINT);
        }
        text.push_str(&format!("。記録: {}", self.log.display()));
        text
    }

    /// 標準入力を閉じて（その前に `shutdown` を頼む）、終わるのを待つ。`STOP_GRACE` を過ぎても終わらなければ、この子のプロセスだけを止める。
    pub fn shutdown(&mut self) {
        if let Some(mut stdin) = self.stdin.take() {
            let _ = stdin.write_all(b"{\"op\":\"shutdown\"}\n");
            let _ = stdin.flush();
        }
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
}

impl Drop for BridgeProcess {
    fn drop(&mut self) {
        self.shutdown();
    }
}

/// bridge の標準出力を 1 行ずつ読んで、JSON の知らせにして渡す。JSON でない行（bridge は書かない）は読み飛ばす。
fn pump_lines(stdout: ChildStdout, sender: &mpsc::Sender<Line>) {
    let mut reader = BufReader::new(stdout);
    loop {
        let mut line = Vec::new();
        match (&mut reader)
            .take(BRIDGE_LINE_LIMIT)
            .read_until(b'\n', &mut line)
        {
            Ok(0) => {
                let _ = sender.send(Line::Closed(
                    "Epsilon-Prism の bot が標準出力を閉じました".to_string(),
                ));
                return;
            }
            Ok(_) => {
                if line.last() != Some(&b'\n') && line.len() as u64 >= BRIDGE_LINE_LIMIT {
                    let _ = sender.send(Line::Closed(
                        "Epsilon-Prism の bot の答えが長すぎます".to_string(),
                    ));
                    return;
                }
                let Ok(message) = serde_json::from_slice::<Value>(&line) else {
                    continue;
                };
                if sender.send(Line::Message(message)).is_err() {
                    return;
                }
            }
            Err(e) => {
                let _ = sender.send(Line::Closed(e.to_string()));
                return;
            }
        }
    }
}

fn op_of(message: &Value) -> &str {
    message.get("op").and_then(Value::as_str).unwrap_or("")
}

fn text_of(message: &Value, key: &str) -> String {
    message
        .get(key)
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string()
}

/// 要求に合う答えか。`react` には `id` の同じ `reaction`、`reset` には `reset_ok`。
fn answers(request: &Value, reply: &Value) -> bool {
    match op_of(request) {
        "react" => op_of(reply) == "reaction" && reply.get("id") == request.get("id"),
        "reset" => op_of(reply) == "reset_ok",
        "ping" => op_of(reply) == "pong",
        _ => false,
    }
}

impl BridgeLink for BridgeProcess {
    fn request(&mut self, request: Value, deadline: Instant) -> Result<Value, EpsilonError> {
        if self.cancel.load(Ordering::SeqCst) {
            return Err(EpsilonError::Cancelled);
        }
        let Some(stdin) = self.stdin.as_mut() else {
            return Err(EpsilonError::Engine(
                "Epsilon-Prism の bot は止まっています".to_string(),
            ));
        };
        let mut line = request.to_string();
        line.push('\n');
        if let Err(e) = stdin.write_all(line.as_bytes()).and_then(|_| stdin.flush()) {
            return Err(EpsilonError::Engine(format!(
                "Epsilon-Prism の bot に送れません（{e}）"
            )));
        }
        loop {
            if self.cancel.load(Ordering::SeqCst) {
                return Err(EpsilonError::Cancelled);
            }
            let now = Instant::now();
            if now >= deadline {
                return Err(EpsilonError::Timeout);
            }
            match self.incoming.recv_timeout(WAIT_SLICE.min(deadline - now)) {
                Ok(Line::Message(reply)) => {
                    if answers(&request, &reply) {
                        return Ok(reply);
                    }
                    match op_of(&reply) {
                        "fatal" => return Err(EpsilonError::Engine(text_of(&reply, "error"))),
                        "error" => return Err(EpsilonError::Protocol(text_of(&reply, "error"))),
                        // 時間切れのあとに届いた、前の要求への答えなどは、読み飛ばす
                        _ => {}
                    }
                }
                Ok(Line::Closed(reason)) => return Err(EpsilonError::Engine(reason)),
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => {
                    return Err(EpsilonError::Engine(
                        "Epsilon-Prism の bot からの読み取りが止まりました".to_string(),
                    ))
                }
            }
        }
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
        let args: Vec<String> = engine_args(EpsilonEngineKind::Reviewer, None, &dirs())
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
        let env = engine_env(engine, EpsilonEngineKind::Reviewer, &dirs());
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
        // Windows の形では、DYLD_ の変数も CLASSPATH も、そのまま（取り除くのは 3 つだけ）
        let removed = removed_env(
            EpsilonEngineKind::Reviewer,
            ["DYLD_LIBRARY_PATH", "CLASSPATH", "PATH"].map(OsString::from),
        );
        assert_eq!(
            removed,
            ["JAVA_TOOL_OPTIONS", "_JAVA_OPTIONS", "JDK_JAVA_OPTIONS"].map(OsString::from)
        );
    }

    #[test]
    fn s5_the_bridge_gets_exactly_the_fixed_arguments_with_the_tmp_folder_and_the_model() {
        let args: Vec<String> = engine_args(
            EpsilonEngineKind::Bridge,
            Some("models/epsilon-prism-v760"),
            &dirs(),
        )
        .iter()
        .map(|a| a.to_string_lossy().replace('\\', "/"))
        .collect();
        assert_eq!(
            args,
            [
                "-Xms32m",
                "-Xmx1g",
                "-XX:+UseSerialGC",
                "-Dfile.encoding=UTF-8",
                "-Dstdout.encoding=UTF-8",
                "-Dstderr.encoding=UTF-8",
                "--enable-native-access=ALL-UNNAMED",
                "-Djna.tmpdir=cfg/epsilon/cache/tmp",
                "-Djava.io.tmpdir=cfg/epsilon/cache/tmp",
                "-jar",
                "runtime/bridge/epsilon-prism-akagi-bridge.jar",
                "serve",
                "--device",
                "cpu",
                "--precision",
                "FLOAT32",
                "--model",
                "models/epsilon-prism-v760",
            ]
        );
    }

    #[test]
    fn s5_the_bridge_environment_has_exactly_these_ten_variables_and_drops_dyld_and_classpath() {
        let engine = Path::new("/Users/me/Library/Application Support/jr/epsilon/engine/pkg");
        let env = engine_env(engine, EpsilonEngineKind::Bridge, &dirs());
        let names: Vec<&str> = env.iter().map(|(name, _)| *name).collect();
        assert_eq!(
            names,
            [
                "PYTORCH_LIBRARY_PATH",
                "ENGINE_CACHE_DIR",
                "DJL_CACHE_DIR",
                "PYTORCH_FLAVOR",
                "PYTORCH_VERSION",
                "DJL_OFFLINE",
                "OPT_OUT_TRACKING",
                "OMP_NUM_THREADS",
                "KMP_BLOCKTIME",
                "PYTORCH_LIBRARY_EXCLUSION",
            ]
        );
        let value = |name: &str| {
            env.iter()
                .find(|(n, _)| *n == name)
                .map(|(_, v)| v.to_string_lossy().replace('\\', "/"))
                .unwrap()
        };
        assert_eq!(
            value("PYTORCH_LIBRARY_PATH"),
            "/Users/me/Library/Application Support/jr/epsilon/engine/pkg/runtime/libtorch"
        );
        assert_eq!(value("ENGINE_CACHE_DIR"), "cfg/epsilon/cache");
        assert_eq!(value("DJL_CACHE_DIR"), "cfg/epsilon/cache");
        assert_eq!(value("DJL_OFFLINE"), "true");
        assert!(value("PYTORCH_LIBRARY_EXCLUSION").contains("libtorch_python.dylib"));
        // 結果の保存先などの、Epsilon AI Reviewer の変数は渡さない
        assert!(!names.iter().any(|n| n.starts_with("EPSILON_REVIEWER")));
        let removed = removed_env(
            EpsilonEngineKind::Bridge,
            ["DYLD_LIBRARY_PATH", "DYLD_INSERT_LIBRARIES", "PATH", "HOME"].map(OsString::from),
        );
        assert_eq!(
            removed,
            [
                "JAVA_TOOL_OPTIONS",
                "_JAVA_OPTIONS",
                "JDK_JAVA_OPTIONS",
                "CLASSPATH",
                "DYLD_LIBRARY_PATH",
                "DYLD_INSERT_LIBRARIES",
            ]
            .map(OsString::from)
        );
    }

    #[test]
    fn a_bridge_reply_answers_only_its_own_request() {
        let react = json!({"op": "react", "id": 3, "events": []});
        assert!(answers(&react, &json!({"op": "reaction", "id": 3})));
        // 前の要求（時間切れ）への答えは、この要求の答えではない
        assert!(!answers(&react, &json!({"op": "reaction", "id": 2})));
        assert!(!answers(&react, &json!({"op": "reset_ok"})));
        let reset = json!({"op": "reset", "seat": 1});
        assert!(answers(&reset, &json!({"op": "reset_ok"})));
        assert!(!answers(&reset, &json!({"op": "reaction", "id": 1})));
    }

    #[test]
    fn a_missing_bridge_java_is_reported_as_a_start_failure_naming_the_file() {
        let tmp = tempfile::tempdir().unwrap();
        let dirs = Dirs::under(tmp.path());
        let error = BridgeProcess::start(
            &tmp.path().join("no-engine"),
            "models/x",
            &dirs,
            Arc::new(AtomicBool::new(false)),
        )
        .err()
        .unwrap();
        assert!(matches!(error, EpsilonError::Start(_)), "{error:?}");
        assert!(error.to_string().contains("java"), "{error}");
    }

    #[test]
    fn the_engine_folders_live_under_the_config_folder_and_not_in_the_data_folder() {
        let dirs = Dirs::under(Path::new("cfg"));
        for dir in [
            &dirs.data,
            &dirs.logs,
            &dirs.cache,
            &dirs.input,
            &dirs.tmp(),
        ] {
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
