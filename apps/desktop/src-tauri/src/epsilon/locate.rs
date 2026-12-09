//! インストール済みの Epsilon の解析エンジンを探して、確かめる（F26）。
//!
//! エンジンは、アプリには同梱しない（GPL-3.0 の別のプログラム）。探す順は、(1) 設定 `epsilon_engine_dir`、(2) 環境変数
//! `JANTAMA_EPSILON_ENGINE`（開発と試験用）、(3) OS ごとの置き場（`platform::epsilon_install_root`）。エンジンの形は OS ごとに 1 つ（`EpsilonEngineKind`）:
//!
//! - Windows（`Reviewer`）: Epsilon AI Reviewer の `resources\engine`。置き場は `%LOCALAPPDATA%\Programs\*\resources\engine`。
//!   使えるフォルダは、`runtime\bin\java.exe`・`lib\epsilon-reviewer.jar`・`models\models.json` の 3 つが全部あるもの。
//!   `models.json` の `defaultModel`（無ければ最初のモデル）が、既定のモデル。
//! - macOS（`Bridge`）: Akagi 用の Epsilon-Prism の bot（`epsilon-prism-macos-arm64.zip` を展開したフォルダ）。置き場は、設定のフォルダの
//!   `epsilon/engine/*`。使えるフォルダは、`runtime/runtime.json`（このパソコンの OS と CPU 向け）・同梱の Java・bridge の jar・libtorch と、
//!   `config/models.toml` の 4 人打ちのモデル（重みのファイルがあるもの）が 1 つ以上あるもの。`config/modes.toml` の 4 人打ちの公式の設定のモデルが、既定のモデル。
//!   モデルの名前と版は、Windows の版と同じ（`epsilon-prism@v760`。`release_tag` と `policy.json` の版から作る）。
//!
//! モデルが何個か並んでいるときは、設定 `epsilon_model`（`<モデル>@<版>`）で選んだものを使い、一覧に無いとき（エンジンを入れ替えたあと）は、
//! 既定のモデルに戻して、その理由を持つ（`Located::choosing`）。ここは、ファイルの有無と一覧を見るだけで、エンジンを動かさない（動かすのは `runner`）。

use std::collections::BTreeMap;
use std::ffi::OsStr;
use std::fs;
use std::path::{Component, Path, PathBuf};

use serde::Deserialize;

pub use crate::platform::EpsilonEngineKind;

/// エンジンのフォルダを指す環境変数（開発と試験用）。
pub const ENGINE_DIR_ENV: &str = "JANTAMA_EPSILON_ENGINE";

/// 使えるエンジンのフォルダに要る 3 つのファイル（フォルダからの道）。
const JAVA_PATH: [&str; 3] = ["runtime", "bin", "java.exe"];
const JAR_PATH: [&str; 2] = ["lib", "epsilon-reviewer.jar"];
const MODELS_PATH: [&str; 2] = ["models", "models.json"];

/// `models.json`・`models.toml`・`modes.toml`・`runtime.json`・`policy.json` の大きさの上限（バイト）。
const MODELS_FILE_LIMIT: u64 = 1024 * 1024;

/// Akagi 用の bot（`Bridge`）の、フォルダからの道。
const BRIDGE_RUNTIME_PATH: [&str; 2] = ["runtime", "runtime.json"];
const BRIDGE_JAVA_PATH: [&str; 4] = ["runtime", "java", "bin", "java"];
/// bridge の jar（作業のフォルダ = エンジンのフォルダ からの道。Java に渡す引数にもなる）。
pub const BRIDGE_JAR: &str = "runtime/bridge/epsilon-prism-akagi-bridge.jar";
const BRIDGE_LIBTORCH_PATH: [&str; 2] = ["runtime", "libtorch"];
const BRIDGE_MODELS_PATH: [&str; 2] = ["config", "models.toml"];
const BRIDGE_MODES_PATH: [&str; 2] = ["config", "modes.toml"];
/// 解析するのは 4 人打ちの半荘だけ（取り込む結果 JSON が 4 人打ち）。
const BRIDGE_PLAYERS: u32 = 4;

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

/// エンジンの一覧の 1 モデル。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ModelInfo {
    pub key: ModelKey,
    pub display_name: String,
    pub version: String,
    pub sha256: String,
    /// モデルのフォルダ（エンジンのフォルダからの道。`Bridge` だけ。bridge に渡す）。
    pub dir: Option<String>,
}

impl ModelKey {
    /// 設定 `epsilon_model` に入れる書き方（`<モデル>@<版>`。結果のファイル名の頭と同じ）。
    pub fn text(&self) -> String {
        format!("{}@{}", self.model_id, self.revision)
    }
}

/// エンジンのモデルの一覧を読んだ結果。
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
    /// エンジンの形（OS ごとに決まる）。
    pub kind: EpsilonEngineKind,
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
        dir: None,
    }
}

/// フォルダがエンジンとして使えるか確かめて、既定のモデルを返す。使えないときは、その理由。
pub fn validate_engine_dir(dir: &Path, kind: EpsilonEngineKind) -> Result<ModelInfo, String> {
    read_engine_of(dir, kind).map(|engine| engine.default)
}

/// フォルダが、その形のエンジンとして使えるか確かめて、既定のモデルと使えるモデルの一覧を返す。使えないときは、その理由。
pub fn read_engine_of(dir: &Path, kind: EpsilonEngineKind) -> Result<EngineModels, String> {
    match kind {
        EpsilonEngineKind::Reviewer => read_engine(dir),
        EpsilonEngineKind::Bridge => read_bridge(dir, &host_platform()),
    }
}

/// フォルダが Epsilon AI Reviewer のエンジンとして使えるか確かめて、既定のモデルと使えるモデルの一覧を返す。使えないときは、その理由。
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

// ---- Akagi 用の bot（Bridge）----

/// このパソコンの OS と CPU（bot の `runtime.json` の `platform` と同じ書き方。`macos-arm64` など）。
pub fn host_platform() -> String {
    // OS の名前は、Rust の書き方（macos・windows・linux）が bot の書き方と同じ
    let os = std::env::consts::OS;
    let arch = match std::env::consts::ARCH {
        "aarch64" => "arm64",
        "x86_64" => "x64",
        other => other,
    };
    format!("{os}-{arch}")
}

/// bot の同梱の Java（`runtime/java/bin/java`）。
pub fn bridge_java_path(dir: &Path) -> PathBuf {
    join(dir, &BRIDGE_JAVA_PATH)
}

/// bot の同梱の libtorch と DJL の部品のフォルダ（`runtime/libtorch`）。
pub fn bridge_libtorch_dir(dir: &Path) -> PathBuf {
    join(dir, &BRIDGE_LIBTORCH_PATH)
}

/// OS ごとの、libtorch（CPU）と DJL の部品のファイル名。
fn native_names(platform: &str) -> [&'static str; 2] {
    match platform.split('-').next().unwrap_or("") {
        "windows" => ["torch_cpu.dll", "djl_torch.dll"],
        "linux" => ["libtorch_cpu.so", "libdjl_torch.so"],
        _ => ["libtorch_cpu.dylib", "libdjl_torch.dylib"],
    }
}

/// 上限つきで、文字のファイルを読む。
fn read_small(path: &Path, what: &str) -> Result<String, String> {
    let size = fs::metadata(path)
        .map(|m| m.len())
        .map_err(|e| format!("{what} を読めません（{e}）"))?;
    if size > MODELS_FILE_LIMIT {
        return Err(format!("{what} が大きすぎます"));
    }
    fs::read_to_string(path)
        .map(|text| text.trim_start_matches('\u{feff}').to_string())
        .map_err(|e| format!("{what} を読めません（{e}）"))
}

#[derive(Deserialize)]
struct RawRuntime {
    platform: String,
}

#[derive(Deserialize)]
struct RawRegistry {
    #[serde(default)]
    models: BTreeMap<String, RawBridgeModel>,
}

#[derive(Deserialize)]
struct RawBridgeModel {
    #[serde(default)]
    display: Option<String>,
    dir: String,
    players: u32,
    #[serde(default)]
    release_tag: Option<String>,
    #[serde(default)]
    sha256: BTreeMap<String, String>,
}

#[derive(Deserialize)]
struct RawModes {
    #[serde(default)]
    modes: BTreeMap<String, RawMode>,
}

#[derive(Deserialize)]
struct RawMode {
    players: u32,
    #[serde(default)]
    strategy: Option<String>,
    #[serde(default)]
    status: Option<String>,
    #[serde(default)]
    model: Option<String>,
}

#[derive(Deserialize)]
struct RawPolicy {
    version: u64,
}

/// モデルのフォルダの道が、bot のフォルダの中を指すか（絶対パス・`..` を断る）。
fn is_inner_path(text: &str) -> bool {
    !text.is_empty()
        && Path::new(text)
            .components()
            .all(|c| matches!(c, Component::Normal(_)))
}

/// `models.toml` の 1 モデルを、一覧の 1 モデルにする。重みのファイルが無い・名前を作れないモデルは `None`。
/// 名前は Windows の版と同じ: `release_tag`（無ければ表の名前）の終わりの `-v<版>` を外したものがモデル、`policy.json` の版が `v<版>`。
fn bridge_model(dir: &Path, id: &str, raw: &RawBridgeModel) -> Option<ModelInfo> {
    if !is_inner_path(&raw.dir) {
        return None;
    }
    let model_dir = dir.join(&raw.dir);
    if !model_dir.join("m0").join("weights.bin").is_file() {
        return None;
    }
    let policy: RawPolicy =
        serde_json::from_str(&read_small(&model_dir.join("policy.json"), "policy.json").ok()?)
            .ok()?;
    let revision = format!("v{}", policy.version);
    let tag = raw.release_tag.as_deref().unwrap_or(id);
    let model_id = tag
        .strip_suffix(&format!("-{revision}"))
        .unwrap_or(tag)
        .to_string();
    if !is_safe_part(&model_id) || !is_safe_part(&revision) {
        return None;
    }
    // 「Epsilon-Prism v760 (4P)」から、版と人数を外して「Epsilon-Prism」にする（Windows の版の表示の名前と同じ）
    let display = raw
        .display
        .as_deref()
        .unwrap_or(&model_id)
        .replace(&format!(" {revision}"), "");
    let display = display.trim_end_matches(" (4P)").trim().to_string();
    Some(ModelInfo {
        key: ModelKey {
            model_id: model_id.clone(),
            revision: revision.clone(),
        },
        display_name: if display.is_empty() {
            model_id
        } else {
            display
        },
        version: revision,
        sha256: raw
            .sha256
            .get("m0/weights.bin")
            .cloned()
            .unwrap_or_default(),
        dir: Some(raw.dir.clone()),
    })
}

/// フォルダが、このパソコン（`host`。`macos-arm64` など）で動く Akagi 用の bot か確かめて、4 人打ちのモデルの一覧を返す。使えないときは、その理由。
pub fn read_bridge(dir: &Path, host: &str) -> Result<EngineModels, String> {
    if !dir.is_dir() {
        return Err(format!("フォルダがありません: {}", dir.display()));
    }
    let runtime = join(dir, &BRIDGE_RUNTIME_PATH);
    if !runtime.is_file() {
        return Err(format!(
            "Epsilon-Prism の bot（epsilon-prism-{host}）のフォルダではありません（runtime/runtime.json がありません）: {}",
            dir.display()
        ));
    }
    let runtime: RawRuntime = serde_json::from_str(&read_small(&runtime, "runtime.json")?)
        .map_err(|e| format!("runtime.json を読めません（{e}）"))?;
    if runtime.platform != host {
        return Err(format!(
            "この Epsilon-Prism の bot は {} 用です（このパソコンは {host}）。epsilon-prism-{host} を使ってください",
            runtime.platform
        ));
    }
    let [torch, jni] = native_names(host);
    let libtorch = bridge_libtorch_dir(dir);
    for (path, what) in [
        (bridge_java_path(dir), "runtime/java/bin/java".to_string()),
        (dir.join(BRIDGE_JAR), BRIDGE_JAR.to_string()),
        (libtorch.join(torch), format!("runtime/libtorch/{torch}")),
        (libtorch.join(jni), format!("runtime/libtorch/{jni}")),
    ] {
        if !path.is_file() {
            return Err(format!(
                "Epsilon-Prism の bot の部品がありません（{what}）: {}",
                dir.display()
            ));
        }
    }
    let registry: RawRegistry = toml::from_str(&read_small(
        &join(dir, &BRIDGE_MODELS_PATH),
        "config/models.toml",
    )?)
    .map_err(|e| format!("config/models.toml を読めません（{e}）"))?;
    let all: Vec<ModelInfo> = registry
        .models
        .iter()
        .filter(|(_, raw)| raw.players == BRIDGE_PLAYERS)
        .filter_map(|(id, raw)| bridge_model(dir, id, raw))
        .collect();
    let Some(first) = all.first().cloned() else {
        return Err(format!(
            "Epsilon-Prism の bot に、使える 4 人打ちのモデルがありません: {}",
            dir.display()
        ));
    };
    // 既定: modes.toml の、4 人打ちの公式の設定で使えるモードのモデル（無い・読めないときは、一覧の最初）
    let official = read_small(&join(dir, &BRIDGE_MODES_PATH), "config/modes.toml")
        .ok()
        .and_then(|text| toml::from_str::<RawModes>(&text).ok())
        .and_then(|modes| {
            modes.modes.into_values().find(|mode| {
                mode.players == BRIDGE_PLAYERS
                    && mode.strategy.as_deref() == Some("official")
                    && mode.status.as_deref() == Some("available")
            })
        })
        .and_then(|mode| mode.model)
        .and_then(|id| registry.models.get(&id).map(|raw| raw.dir.clone()));
    let default = official
        .and_then(|dir| all.iter().find(|m| m.dir.as_deref() == Some(&dir)).cloned())
        .unwrap_or(first);
    Ok(EngineModels { default, all })
}

/// 置き場の下の、エンジンの候補。名前の順（毎回同じ順にする）。
/// `Reviewer` は `<Programs>\*\resources\engine`、`Bridge` は `<置き場>/*`（ZIP を展開したフォルダ）。
fn installed_candidates(root: &Path, kind: EpsilonEngineKind) -> Vec<PathBuf> {
    let Ok(entries) = fs::read_dir(root) else {
        return Vec::new();
    };
    let mut found: Vec<PathBuf> = entries
        .flatten()
        .filter(|entry| entry.file_type().is_ok_and(|t| t.is_dir()))
        // macOS の置き場の、入れ替えで残した前の版（`<名前>.old-<日時>`）と、入れている途中のフォルダ（`.` で始まる）は使わない
        .filter(|entry| {
            kind == EpsilonEngineKind::Reviewer || {
                let name = entry.file_name().to_string_lossy().into_owned();
                !name.starts_with('.') && !name.contains(".old-")
            }
        })
        .map(|entry| match kind {
            EpsilonEngineKind::Reviewer => entry.path().join("resources").join("engine"),
            EpsilonEngineKind::Bridge => entry.path(),
        })
        .filter(|path| path.is_dir())
        .collect();
    found.sort();
    found
}

fn located(dir: PathBuf, kind: EpsilonEngineKind, source: Source, engine: EngineModels) -> Located {
    Located {
        dir,
        kind,
        source,
        model: engine.default.clone(),
        default_model: engine.default,
        models: engine.all,
        model_note: None,
    }
}

/// エンジンを探す。`setting` は設定の値、`env` は環境変数の値、`programs` は OS ごとの置き場（Windows は `%LOCALAPPDATA%\Programs`、
/// macOS は設定のフォルダの `epsilon/engine`）、`kind` はエンジンの形。
/// 設定か環境変数が指すフォルダが使えなくても、次の探し方へ進む（見つからなければ、使えなかった理由を返す）。
pub fn locate_epsilon_engine(
    setting: Option<&Path>,
    env: Option<&OsStr>,
    programs: Option<&Path>,
    kind: EpsilonEngineKind,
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
        match read_engine_of(&path, kind) {
            Ok(engine) => {
                // 相対パスで渡されても、子のプロセスの作業のフォルダを変えたあとで、同じ場所を指すように、絶対パスにする
                let dir = std::path::absolute(&path).unwrap_or(path);
                return Ok(located(dir, kind, source, engine));
            }
            Err(reason) => reasons.push(format!("{label}は使えません: {reason}")),
        }
    }
    let product = match kind {
        EpsilonEngineKind::Reviewer => "Epsilon AI Reviewer".to_string(),
        EpsilonEngineKind::Bridge => {
            format!("Epsilon-Prism の bot（epsilon-prism-{}）", host_platform())
        }
    };
    if let Some(programs) = programs {
        for dir in installed_candidates(programs, kind) {
            if let Ok(engine) = read_engine_of(&dir, kind) {
                return Ok(located(dir, kind, Source::Installed, engine));
            }
        }
        reasons.push(format!(
            "{product}が、インストール先（{}）に見つかりません",
            programs.display()
        ));
    } else {
        reasons.push(format!("{product}のインストール先を調べられません"));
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
        let model = validate_engine_dir(tmp.path(), EpsilonEngineKind::Reviewer).unwrap();
        assert_eq!(model.key.model_id, "epsilon-prism");
        assert_eq!(model.key.revision, "v760");
        assert_eq!(model.display_name, "Epsilon-Prism");
        assert_eq!(model.version, "v760");
        assert_eq!(model.sha256, "90b3");
        // 前の方の BOM があっても読める
        fake_engine(tmp.path(), &format!("\u{feff}{MODELS}"));
        assert!(validate_engine_dir(tmp.path(), EpsilonEngineKind::Reviewer).is_ok());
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
            let reason = validate_engine_dir(tmp.path(), EpsilonEngineKind::Reviewer).unwrap_err();
            assert!(reason.contains(name), "{reason}");
        }
        let nowhere = Path::new("no-such-folder-for-epsilon");
        assert!(validate_engine_dir(nowhere, EpsilonEngineKind::Reviewer)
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
            validate_engine_dir(tmp.path(), EpsilonEngineKind::Reviewer)
                .unwrap()
                .key
                .model_id,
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
            validate_engine_dir(tmp.path(), EpsilonEngineKind::Reviewer)
                .unwrap()
                .key
                .model_id,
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
            assert!(
                validate_engine_dir(tmp.path(), EpsilonEngineKind::Reviewer).is_err(),
                "{bad}"
            );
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
        let found = locate_epsilon_engine(None, None, Some(&programs), EpsilonEngineKind::Reviewer)
            .unwrap();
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
        let found = locate_epsilon_engine(None, None, Some(&programs), EpsilonEngineKind::Reviewer)
            .unwrap();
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
            let reason = validate_engine_dir(tmp.path(), EpsilonEngineKind::Reviewer).unwrap_err();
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
        let all = locate_epsilon_engine(
            Some(&setting),
            Some(env.as_os_str()),
            Some(&programs),
            EpsilonEngineKind::Reviewer,
        )
        .unwrap();
        assert_eq!(
            (all.source, all.dir.clone()),
            (Source::Setting, setting.clone())
        );
        let without_setting = locate_epsilon_engine(
            None,
            Some(env.as_os_str()),
            Some(&programs),
            EpsilonEngineKind::Reviewer,
        )
        .unwrap();
        assert_eq!(without_setting.source, Source::Env);
        let only_installed =
            locate_epsilon_engine(None, None, Some(&programs), EpsilonEngineKind::Reviewer)
                .unwrap();
        assert_eq!(
            (only_installed.source, only_installed.dir),
            (Source::Installed, installed)
        );
        // 空の設定・空の環境変数は、無いのと同じ
        let empty = locate_epsilon_engine(
            Some(Path::new("")),
            Some(OsStr::new("")),
            Some(&programs),
            EpsilonEngineKind::Reviewer,
        )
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
        let reason = locate_epsilon_engine(
            Some(&broken),
            None,
            Some(&programs),
            EpsilonEngineKind::Reviewer,
        )
        .unwrap_err();
        assert!(
            reason.contains("設定で選んだフォルダは使えません"),
            "{reason}"
        );
        assert!(reason.contains("インストール先"), "{reason}");
        // インストール先が見つかれば、使えない設定は黙って飛ばす
        let installed = programs.join("Epsilon").join("resources").join("engine");
        fake_engine(&installed, MODELS);
        assert_eq!(
            locate_epsilon_engine(
                Some(&broken),
                None,
                Some(&programs),
                EpsilonEngineKind::Reviewer
            )
            .unwrap()
            .source,
            Source::Installed
        );
        assert!(
            locate_epsilon_engine(None, None, None, EpsilonEngineKind::Reviewer)
                .unwrap_err()
                .contains("調べられません")
        );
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
        let found = locate_epsilon_engine(None, None, Some(&programs), EpsilonEngineKind::Reviewer)
            .unwrap();
        assert!(
            found.dir.starts_with(programs.join("A-App")),
            "{:?}",
            found.dir
        );
    }

    // ---- Akagi 用の bot（Bridge。macOS）----

    const BRIDGE_MODELS_TOML: &str = r#"
[models.epsilon-prism-v760]
display = "Epsilon-Prism v760 (4P)"
dir = "models/epsilon-prism-v760"
players = 4
release_tag = "epsilon-prism-v760"
[models.epsilon-prism-v760.sha256]
"m0/weights.bin" = "0b8a"

[models.epsilon-prism-3p-u3-v413]
display = "Epsilon-Prism 3P u3-v413"
dir = "models/epsilon-prism-3p-u3-v413"
players = 3
release_tag = "epsilon-prism-3p-u3-v413"
"#;

    const BRIDGE_MODES_TOML: &str = r#"
[modes.epsilon-prism-4p-official]
players = 4
strategy = "official"
status = "available"
model = "epsilon-prism-v760"

[modes.epsilon-prism-4p-top]
players = 4
strategy = "top"
status = "requires-model"
"#;

    fn write(path: &Path, text: &str) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    fn bridge_model_files(dir: &Path, model_dir: &str, version: u64) {
        write(&dir.join(model_dir).join("m0").join("weights.bin"), "w");
        write(
            &dir.join(model_dir).join("policy.json"),
            &format!("{{\n  \"version\": {version}\n}}"),
        );
    }

    /// ZIP を展開した bot の形の、偽のフォルダ（このパソコン向け）。
    fn fake_bridge(dir: &Path, platform: &str) {
        write(
            &dir.join("runtime").join("runtime.json"),
            &format!("{{\"platform\": \"{platform}\", \"bridge_jar\": \"{BRIDGE_JAR}\"}}"),
        );
        write(&bridge_java_path(dir), "java");
        write(&dir.join(BRIDGE_JAR), "jar");
        for name in native_names(platform) {
            write(&bridge_libtorch_dir(dir).join(name), "lib");
        }
        write(&dir.join("config").join("models.toml"), BRIDGE_MODELS_TOML);
        write(&dir.join("config").join("modes.toml"), BRIDGE_MODES_TOML);
        bridge_model_files(dir, "models/epsilon-prism-v760", 760);
        bridge_model_files(dir, "models/epsilon-prism-3p-u3-v413", 413);
    }

    #[test]
    fn a_whole_bridge_package_lists_its_four_player_model_with_the_windows_names() {
        let tmp = tempfile::tempdir().unwrap();
        let host = host_platform();
        fake_bridge(tmp.path(), &host);
        let engine = read_bridge(tmp.path(), &host).unwrap();
        // 3 人打ちのモデルは入れない。名前は Windows の版（Epsilon AI Reviewer）と同じ
        assert_eq!(engine.all.len(), 1);
        let model = &engine.default;
        assert_eq!(model.key.text(), "epsilon-prism@v760");
        assert_eq!(model.display_name, "Epsilon-Prism");
        assert_eq!(model.version, "v760");
        assert_eq!(model.sha256, "0b8a");
        assert_eq!(model.dir.as_deref(), Some("models/epsilon-prism-v760"));
        assert_eq!(
            validate_engine_dir(tmp.path(), EpsilonEngineKind::Bridge)
                .unwrap()
                .key
                .text(),
            "epsilon-prism@v760"
        );
        // Windows の形としては使えない（逆も同じ）
        assert!(validate_engine_dir(tmp.path(), EpsilonEngineKind::Reviewer).is_err());
        let reviewer = tempfile::tempdir().unwrap();
        fake_engine(reviewer.path(), MODELS);
        assert!(read_bridge(reviewer.path(), &host)
            .unwrap_err()
            .contains("runtime/runtime.json"));
    }

    #[test]
    fn a_bridge_package_for_another_computer_is_refused_and_names_both_platforms() {
        let tmp = tempfile::tempdir().unwrap();
        fake_bridge(tmp.path(), "windows-x64");
        let reason = read_bridge(tmp.path(), "macos-arm64").unwrap_err();
        assert!(reason.contains("windows-x64"), "{reason}");
        assert!(reason.contains("epsilon-prism-macos-arm64"), "{reason}");
        fake_bridge(tmp.path(), "macos-arm64");
        assert!(read_bridge(tmp.path(), "macos-arm64").is_ok());
        assert!(read_bridge(tmp.path(), "macos-x64")
            .unwrap_err()
            .contains("macos-arm64"));
    }

    #[test]
    fn a_bridge_package_missing_a_part_is_refused_and_names_it() {
        let host = "macos-arm64";
        for (part, name) in [
            ("runtime/java/bin/java", "runtime/java/bin/java"),
            (BRIDGE_JAR, "epsilon-prism-akagi-bridge.jar"),
            ("runtime/libtorch/libtorch_cpu.dylib", "libtorch_cpu.dylib"),
            ("runtime/libtorch/libdjl_torch.dylib", "libdjl_torch.dylib"),
            ("config/models.toml", "config/models.toml"),
        ] {
            let tmp = tempfile::tempdir().unwrap();
            fake_bridge(tmp.path(), host);
            fs::remove_file(tmp.path().join(part)).unwrap();
            let reason = read_bridge(tmp.path(), host).unwrap_err();
            assert!(reason.contains(name), "{part}: {reason}");
        }
        // 重みの無い 4 人打ちのモデルは使えない（ほかに無ければ、エンジンも使えない）
        let tmp = tempfile::tempdir().unwrap();
        fake_bridge(tmp.path(), host);
        fs::remove_file(tmp.path().join("models/epsilon-prism-v760/m0/weights.bin")).unwrap();
        assert!(read_bridge(tmp.path(), host)
            .unwrap_err()
            .contains("4 人打ちのモデルがありません"));
        // 壊れた models.toml は、理由つきで断る
        write(&tmp.path().join("config/models.toml"), "[models");
        assert!(read_bridge(tmp.path(), host)
            .unwrap_err()
            .contains("models.toml を読めません"));
        assert!(read_bridge(Path::new("no-such-bridge"), host)
            .unwrap_err()
            .contains("フォルダがありません"));
    }

    #[test]
    fn a_bridge_model_outside_the_package_or_without_a_version_is_left_out() {
        let host = "macos-arm64";
        let tmp = tempfile::tempdir().unwrap();
        fake_bridge(tmp.path(), host);
        let extra = r#"
[models.escape]
dir = "../escape"
players = 4
release_tag = "escape-v1"

[models.absolute]
dir = "/models/abs"
players = 4

[models.noversion]
dir = "models/noversion"
players = 4
"#;
        write(
            &tmp.path().join("config/models.toml"),
            &format!("{BRIDGE_MODELS_TOML}{extra}"),
        );
        write(&tmp.path().join("../escape/m0/weights.bin"), "w");
        write(&tmp.path().join("models/noversion/m0/weights.bin"), "w");
        write(&tmp.path().join("models/noversion/policy.json"), "{}");
        let engine = read_bridge(tmp.path(), host).unwrap();
        assert_eq!(
            engine.all.iter().map(|m| m.key.text()).collect::<Vec<_>>(),
            ["epsilon-prism@v760"]
        );
    }

    #[test]
    fn the_official_four_player_mode_decides_the_default_and_the_first_model_is_the_fallback() {
        let host = "macos-arm64";
        let tmp = tempfile::tempdir().unwrap();
        fake_bridge(tmp.path(), host);
        // 2 つ目の 4 人打ちのモデル（名前の順で先）
        let second = r#"
[models.alpha-v900]
display = "Alpha v900 (4P)"
dir = "models/alpha"
players = 4
"#;
        write(
            &tmp.path().join("config/models.toml"),
            &format!("{BRIDGE_MODELS_TOML}{second}"),
        );
        bridge_model_files(tmp.path(), "models/alpha", 900);
        let engine = read_bridge(tmp.path(), host).unwrap();
        assert_eq!(
            engine.all.iter().map(|m| m.key.text()).collect::<Vec<_>>(),
            ["alpha@v900", "epsilon-prism@v760"]
        );
        assert_eq!(engine.all[0].display_name, "Alpha");
        assert_eq!(engine.default.key.text(), "epsilon-prism@v760");
        // 公式の設定が無ければ、一覧の最初
        fs::remove_file(tmp.path().join("config/modes.toml")).unwrap();
        assert_eq!(
            read_bridge(tmp.path(), host).unwrap().default.key.text(),
            "alpha@v900"
        );
    }

    #[test]
    fn the_bridge_is_found_under_the_install_root_in_name_order_and_named_when_missing() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("epsilon").join("engine");
        let host = host_platform();
        let missing =
            locate_epsilon_engine(None, None, Some(&root), EpsilonEngineKind::Bridge).unwrap_err();
        assert!(
            missing.contains(&format!("epsilon-prism-{host}")),
            "{missing}"
        );
        // 部品の足りないフォルダ・ファイルは飛ばす
        fs::create_dir_all(root.join("aaa-half").join("runtime")).unwrap();
        write(&root.join("a-file"), "x");
        fake_bridge(&root.join("epsilon-prism-b"), &host);
        fake_bridge(&root.join("epsilon-prism-a"), &host);
        let found =
            locate_epsilon_engine(None, None, Some(&root), EpsilonEngineKind::Bridge).unwrap();
        assert_eq!(found.source, Source::Installed);
        assert_eq!(found.kind, EpsilonEngineKind::Bridge);
        assert_eq!(found.dir, root.join("epsilon-prism-a"));
        assert_eq!(found.model.key.text(), "epsilon-prism@v760");
        // 入れ替えで残した前の版と、入れている途中のフォルダは、名前の順で先でも使わない
        fs::remove_dir_all(root.join("epsilon-prism-a")).unwrap();
        fake_bridge(&root.join(".epsilon-prism-0.installing"), &host);
        fake_bridge(&root.join("epsilon-prism-0.old-20261209-120000"), &host);
        let found =
            locate_epsilon_engine(None, None, Some(&root), EpsilonEngineKind::Bridge).unwrap();
        assert_eq!(found.dir, root.join("epsilon-prism-b"));
        fs::remove_dir_all(root.join("epsilon-prism-b")).unwrap();
        assert!(locate_epsilon_engine(None, None, Some(&root), EpsilonEngineKind::Bridge).is_err());
        // 設定で選んだフォルダが先
        let chosen = tmp.path().join("chosen");
        fake_bridge(&chosen, &host);
        let setting =
            locate_epsilon_engine(Some(&chosen), None, Some(&root), EpsilonEngineKind::Bridge)
                .unwrap();
        assert_eq!((setting.source, setting.dir), (Source::Setting, chosen));
    }
}
