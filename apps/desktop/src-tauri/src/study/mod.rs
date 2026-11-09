//! 答え・解き直しの予定・今日の出題を置く SQLite（D-3、SPEC 6章）。
//!
//! 保存先の `study.sqlite` に置く。検討画面だけが使う（出題・解き直し・答え合わせ）。ウィジェット・ボタンを拾う部分・補助プログラムは、
//! ここを使わない（`tests/safety.rs` が、SQLite の部品をこの `study` の中だけに限っていることを確かめる）。
//! 日付の計算（今日・次の解き直しの日）は、画面側（エンジンの `studyDate`・`scheduleReview`）が決めた値を、そのまま置くだけ。
//!
//! - `answers`: 答え 1 件ごとの行。出題（quiz）と解き直し（review）の両方。答えた問題ごとに、最後の答えの `interval_days`・
//!   `due_date` が、次の解き直しの予定になる
//! - `daily_sets`: 日ごとの今日の出題の組（日付・順番・半荘の名前・判断の鍵）。その日の組は、作ったら入れ替えない
//! - `weeks`: 週ごとの、手で入れる数（成績 6 つ）と来週の重点（版 2。U-30、R11-12）。鍵は、週の月曜の日付（YYYY-MM-DD）。
//!   書き出し（D-2「週の数」）が使う入口は、`StudyDb::list_weeks`（読む）・`set_week`（1 週を置き換える）・`replace_weeks`（全部を置き換える）
//!
//! 記録の書き出し・読み込み（D-2）は `records.rs`。そこが使う入口は、`StudyDb::list_answers`・`list_daily_sets`・`list_weeks`（読む）と、
//! `replace_all`（答え・今日の出題・週の記録を、1 つの取引で全部置き換える。ファイルの入れ替えを、取引の中に挟める）。
//!
//! 表の作りは `PRAGMA user_version` で版を持つ。新しい版のアプリが作ったファイルは、読まずにエラーにする（壊さないため）。
//! 版 3（F15 同期）で、答えに端末をまたいで一意の `uid` を足した（手元の番号 `id` はそのまま。同期は `uid` で突き合わせる。`uid.rs`）。
//! 消した半荘は、アプリを閉じるとき（落ちたときは次の起動のとき）に、答えと予定も消す（`forget_sessions`。`trash.rs` が呼ぶ）。
//! 消した半荘を置き場に置いている間は、行をそのまま残す（元に戻せば、答えも戻る）。

pub mod commands;
pub mod records;
pub mod uid;

use std::collections::BTreeSet;
use std::fmt;
use std::path::{Path, PathBuf};
use std::time::Duration;

use rusqlite::{params, params_from_iter, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::store::{ensure_outside_git, StoreError};

/// 答えを置くファイルの名前（保存先の直下）。
pub const STUDY_FILE: &str = "study.sqlite";

/// 表の作りの版。
pub const SCHEMA_VERSION: i64 = 3;

/// 差の原因（U-20）。画面の 5 つのチェックボックスの値。
pub const CAUSES: [&str; 5] = ["ukeire", "shape", "value", "defense", "other"];

/// 文字の欄（理由・学んだ原則）の長さの上限（文字数）。
const TEXT_LIMIT: usize = 400;

/// 別の接続が書いているとき（置き場の片づけと、画面の保存が重なったとき）に待つ時間。
const BUSY_WAIT: Duration = Duration::from_secs(5);

#[derive(Debug)]
pub enum StudyError {
    /// 保存先が Git のリポジトリの中（D-1）。
    Store(StoreError),
    /// 値が正しくない（理由を含む）。
    Invalid(String),
    /// 新しい版のアプリが作ったファイル（この版では読まない）。
    NewerVersion {
        found: i64,
        supported: i64,
    },
    /// 更新する答えが無い。
    UnknownAnswer(i64),
    Sqlite(rusqlite::Error),
    Io(std::io::Error),
}

impl fmt::Display for StudyError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            StudyError::Store(e) => write!(f, "{e}"),
            StudyError::Invalid(reason) => write!(f, "答えの記録の値が正しくありません: {reason}"),
            StudyError::NewerVersion { found, supported } => write!(
                f,
                "答えのファイルは、新しい版のアプリで作られています（版 {found}。この版は {supported} まで）。アプリを新しくしてください。"
            ),
            StudyError::UnknownAnswer(id) => write!(f, "答えが見つかりません: {id}"),
            StudyError::Sqlite(e) => write!(f, "答えのファイルを扱えませんでした: {e}"),
            StudyError::Io(e) => write!(f, "答えのファイルを開けませんでした: {e}"),
        }
    }
}

impl std::error::Error for StudyError {}

impl From<rusqlite::Error> for StudyError {
    fn from(e: rusqlite::Error) -> Self {
        StudyError::Sqlite(e)
    }
}

impl From<std::io::Error> for StudyError {
    fn from(e: std::io::Error) -> Self {
        StudyError::Io(e)
    }
}

impl From<StoreError> for StudyError {
    fn from(e: StoreError) -> Self {
        StudyError::Store(e)
    }
}

/// 答えの種類。出題（今日の出題）か、解き直しか。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AnswerMode {
    Quiz,
    Review,
}

impl AnswerMode {
    fn as_str(self) -> &'static str {
        match self {
            AnswerMode::Quiz => "quiz",
            AnswerMode::Review => "review",
        }
    }

    fn parse(text: &str) -> Option<AnswerMode> {
        match text {
            "quiz" => Some(AnswerMode::Quiz),
            "review" => Some(AnswerMode::Review),
            _ => None,
        }
    }
}

/// 答え合わせをするときに記録する答え。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NewAnswer {
    /// 半荘の名前（フォルダの名前）。
    pub session_id: String,
    /// 判断の鍵（エンジンの `decisionKey`。例: k2h1e14）。
    pub decision_key: String,
    pub mode: AnswerMode,
    /// 問題を見せた時刻（ミリ秒）。
    pub shown_at: i64,
    /// 答え合わせを押した時刻（ミリ秒）。
    pub answered_at: i64,
    /// 選んだ答え（JSON。打牌なら `{"type":"dahai","tile":"1s"}`、ボタンなら `{"type":"option","id":"pon"}`）。
    pub choice: Value,
    /// 理由（1 行。必須）。
    pub reason: String,
    /// 答えるまでの時間（ミリ秒）。
    pub duration_ms: i64,
    /// 選び直した回数（一度選んだ牌や行動を変えた回数。R8-6）。
    pub reselect_count: u32,
    /// 正解か（AI がその行動に付けた確率が基準以上）。
    pub correct: bool,
    /// 差の原因（`CAUSES` のいくつか）。答え合わせのあとに付ける。
    #[serde(default)]
    pub causes: Vec<String>,
    /// 学んだ原則（1 行）。答え合わせのあとに書く。
    #[serde(default)]
    pub principle: String,
    /// MAKA が推した打牌（任意。牌の表記）。
    #[serde(default)]
    pub maka_move: Option<String>,
    /// この答えのあとの、次の解き直しまでの間隔（日）。
    pub interval_days: u32,
    /// 次に解き直す日（YYYY-MM-DD。画面側が、午前 4 時までを前の日として数えた日付から決める）。
    pub due_date: String,
}

/// 記録した答え（`NewAnswer` に番号が付いたもの）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AnswerRow {
    pub id: i64,
    /// 端末をまたいで一意の id（同期の突き合わせに使う。F15）。昔の書き出しのファイルには無い（読み込むとき、内容から決める）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub uid: Option<String>,
    #[serde(flatten)]
    pub answer: NewAnswer,
}

/// 答え合わせのあとに直す欄（差の原因・学んだ原則・MAKA の打牌）。3 つとも、いまの値をそのまま渡す。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AnswerNotes {
    pub causes: Vec<String>,
    pub principle: String,
    pub maka_move: Option<String>,
}

/// 問題 1 つ（半荘の名前と、判断の鍵）。今日の出題の組の要素。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProblemRef {
    pub session_id: String,
    pub decision_key: String,
}

/// ある日の今日の出題の組（日付と、順番どおりの問題）。書き出しの JSON の「今日の出題」の 1 件も、この形。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DailySetRecord {
    /// 日付（YYYY-MM-DD。午前 4 時までを前の日として数えた日付）。
    pub date: String,
    pub items: Vec<ProblemRef>,
}

/// 週の成績（手で入れる数。雀魂の成績の画面から）。入れていない項目は `None`。
/// 率は %（0 から 100）、平均順位は 1 から 4。
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct WeekStats {
    /// 4位率（%）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rank4: Option<f64>,
    /// 放銃率（%）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deal: Option<f64>,
    /// 平均順位（1 から 4）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub avg: Option<f64>,
    /// 和了率（%）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub win: Option<f64>,
    /// 副露率（%）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub call: Option<f64>,
    /// 立直率（%）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub riichi: Option<f64>,
}

impl WeekStats {
    fn is_empty(&self) -> bool {
        self.rank4.is_none()
            && self.deal.is_none()
            && self.avg.is_none()
            && self.win.is_none()
            && self.call.is_none()
            && self.riichi.is_none()
    }
}

/// 1 週ぶんの、手で入れた数と来週の重点。書き出しの JSON の「週の数」の 1 件も、この形。
/// 例: `{"week":"2026-10-05","stats":{"rank4":20.4,"avg":2.41},"focus":"受け入れを数えてから切る。"}`
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct WeekRecord {
    /// 週の月曜の日付（YYYY-MM-DD）。週は月曜から日曜（検討ログと同じ。日の区切りは午前 4 時）。
    pub week: String,
    #[serde(default)]
    pub stats: WeekStats,
    /// 来週の重点（1 から 3 行。空なら書いていない）。保存するときに、行の前後の空白と空の行を除く。
    #[serde(default)]
    pub focus: String,
}

/// 重点の行数の上限と、1 行の文字数の上限。
const FOCUS_LINES: usize = 3;
const FOCUS_LINE_CHARS: usize = 100;

/// 週の月曜の日付か（暦に実在する日で、月曜日）。
fn valid_week_start(week: &str) -> bool {
    if !valid_date(week) {
        return false;
    }
    chrono::NaiveDate::parse_from_str(week, "%Y-%m-%d")
        .map(|date| chrono::Datelike::weekday(&date) == chrono::Weekday::Mon)
        .unwrap_or(false)
}

fn check_rate(name: &str, value: Option<f64>, min: f64, max: f64) -> Result<(), StudyError> {
    match value {
        None => Ok(()),
        Some(v) if v.is_finite() && (min..=max).contains(&v) => Ok(()),
        Some(v) => Err(invalid(format!("{name}は {min} から {max} の数です: {v}"))),
    }
}

/// 重点を、行の前後の空白と空の行を除いた形にする。3 行を超える・1 行が長すぎるときは断る。
fn normalize_focus(focus: &str) -> Result<String, StudyError> {
    let lines: Vec<&str> = focus
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect();
    if lines.len() > FOCUS_LINES {
        return Err(invalid(format!("重点は {FOCUS_LINES} 行までです")));
    }
    if lines
        .iter()
        .any(|line| line.chars().count() > FOCUS_LINE_CHARS)
    {
        return Err(invalid(format!(
            "重点の 1 行は {FOCUS_LINE_CHARS} 文字までです"
        )));
    }
    Ok(lines.join("\n"))
}

/// 週の記録の値を確かめて、保存する形（重点を整えたもの）にする。
fn check_week(record: &WeekRecord) -> Result<WeekRecord, StudyError> {
    if !valid_week_start(&record.week) {
        return Err(invalid(format!(
            "週は、月曜の日付（YYYY-MM-DD）で指定します: {}",
            record.week
        )));
    }
    let stats = &record.stats;
    check_rate("4位率", stats.rank4, 0.0, 100.0)?;
    check_rate("放銃率", stats.deal, 0.0, 100.0)?;
    check_rate("平均順位", stats.avg, 1.0, 4.0)?;
    check_rate("和了率", stats.win, 0.0, 100.0)?;
    check_rate("副露率", stats.call, 0.0, 100.0)?;
    check_rate("立直率", stats.riichi, 0.0, 100.0)?;
    Ok(WeekRecord {
        week: record.week.clone(),
        stats: stats.clone(),
        focus: normalize_focus(&record.focus)?,
    })
}

/// 半荘の名前の形（英数字と `-` だけ）。
fn valid_session_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

/// 判断の鍵の形（`k<数>h<数>e<数>`）。
fn valid_decision_key(key: &str) -> bool {
    let Some(rest) = key.strip_prefix('k') else {
        return false;
    };
    let Some((kyoku, rest)) = rest.split_once('h') else {
        return false;
    };
    let Some((honba, entry)) = rest.split_once('e') else {
        return false;
    };
    [kyoku, honba, entry]
        .iter()
        .all(|part| !part.is_empty() && part.len() <= 6 && part.bytes().all(|b| b.is_ascii_digit()))
}

/// 牌の表記（mjai。1m〜9s・東南西北白發中・赤五 5mr 5pr 5sr）。
fn valid_tile(tile: &str) -> bool {
    matches!(
        tile,
        "E" | "S" | "W" | "N" | "P" | "F" | "C" | "5mr" | "5pr" | "5sr"
    ) || (tile.len() == 2
        && tile.as_bytes()[0].is_ascii_digit()
        && tile.as_bytes()[0] != b'0'
        && matches!(tile.as_bytes()[1], b'm' | b'p' | b's'))
}

/// 暦の日付（YYYY-MM-DD）の形。月と日が、ありえる範囲か（実在の日かまでは見ない）。
fn valid_date(date: &str) -> bool {
    let bytes = date.as_bytes();
    if bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-' {
        return false;
    }
    let digits = |range: std::ops::Range<usize>| -> Option<u32> {
        date.get(range)
            .filter(|s| s.bytes().all(|b| b.is_ascii_digit()))
            .and_then(|s| s.parse().ok())
    };
    let (Some(year), Some(month), Some(day)) = (digits(0..4), digits(5..7), digits(8..10)) else {
        return false;
    };
    year >= 2000 && (1..=12).contains(&month) && (1..=31).contains(&day)
}

fn invalid(reason: impl Into<String>) -> StudyError {
    StudyError::Invalid(reason.into())
}

fn check_causes(causes: &[String]) -> Result<(), StudyError> {
    for (index, cause) in causes.iter().enumerate() {
        if !CAUSES.contains(&cause.as_str()) {
            return Err(invalid(format!("差の原因が知らない値です: {cause}")));
        }
        if causes[..index].contains(cause) {
            return Err(invalid(format!("差の原因が重なっています: {cause}")));
        }
    }
    Ok(())
}

fn check_notes(principle: &str, maka_move: Option<&str>) -> Result<(), StudyError> {
    if principle.chars().count() > TEXT_LIMIT {
        return Err(invalid("学んだ原則が長すぎます"));
    }
    if let Some(tile) = maka_move {
        if !valid_tile(tile) {
            return Err(invalid(format!(
                "MAKA の打牌が牌の表記ではありません: {tile}"
            )));
        }
    }
    Ok(())
}

/// 記録する答えの値を確かめる。
fn validate(answer: &NewAnswer) -> Result<(), StudyError> {
    if !valid_session_id(&answer.session_id) {
        return Err(invalid(format!(
            "半荘の名前の形が違います: {}",
            answer.session_id
        )));
    }
    if !valid_decision_key(&answer.decision_key) {
        return Err(invalid(format!(
            "判断の鍵の形が違います: {}",
            answer.decision_key
        )));
    }
    if answer.reason.chars().count() > TEXT_LIMIT {
        return Err(invalid("理由が長すぎます"));
    }
    if !answer.choice.is_object() || !answer.choice.get("type").is_some_and(Value::is_string) {
        return Err(invalid("選んだ答えの形が違います"));
    }
    if answer.shown_at < 0 || answer.answered_at < 0 || answer.duration_ms < 0 {
        return Err(invalid("時刻と時間は 0 以上です"));
    }
    if answer.interval_days == 0 || answer.interval_days > 3650 {
        return Err(invalid("間隔は 1 日から 3650 日です"));
    }
    if !valid_date(&answer.due_date) {
        return Err(invalid(format!(
            "期限の日付の形が違います: {}",
            answer.due_date
        )));
    }
    check_causes(&answer.causes)?;
    check_notes(&answer.principle, answer.maka_move.as_deref())
}

/// 答えのファイルの場所。
pub fn study_path(data_dir: &Path) -> PathBuf {
    data_dir.join(STUDY_FILE)
}

pub struct StudyDb {
    conn: Connection,
}

impl StudyDb {
    /// 保存先の `study.sqlite` を開く（無ければ作る）。保存先がリポジトリの中なら拒む（D-1）。
    /// 新しい版のアプリが作ったファイルは、開かない。
    pub fn open(data_dir: &Path) -> Result<StudyDb, StudyError> {
        ensure_outside_git(data_dir)?;
        std::fs::create_dir_all(data_dir)?;
        let conn = Connection::open(study_path(data_dir))?;
        StudyDb::prepare(conn)
    }

    fn prepare(conn: Connection) -> Result<StudyDb, StudyError> {
        conn.busy_timeout(BUSY_WAIT)?;
        let version: i64 = conn.pragma_query_value(None, "user_version", |row| row.get(0))?;
        if version > SCHEMA_VERSION {
            return Err(StudyError::NewerVersion {
                found: version,
                supported: SCHEMA_VERSION,
            });
        }
        if version < 1 {
            // 版 1: 答えと、日ごとの今日の出題。途中で止まっても、半端な表が残らないよう、1 つの取引で作る。
            conn.execute_batch(
                "BEGIN;
                 CREATE TABLE IF NOT EXISTS answers (
                   id INTEGER PRIMARY KEY AUTOINCREMENT,
                   session_id TEXT NOT NULL,
                   decision_key TEXT NOT NULL,
                   mode TEXT NOT NULL CHECK (mode IN ('quiz', 'review')),
                   shown_at INTEGER NOT NULL,
                   answered_at INTEGER NOT NULL,
                   choice TEXT NOT NULL,
                   reason TEXT NOT NULL,
                   duration_ms INTEGER NOT NULL,
                   reselect_count INTEGER NOT NULL,
                   correct INTEGER NOT NULL CHECK (correct IN (0, 1)),
                   causes TEXT NOT NULL DEFAULT '[]',
                   principle TEXT NOT NULL DEFAULT '',
                   maka_move TEXT,
                   interval_days INTEGER NOT NULL,
                   due_date TEXT NOT NULL
                 );
                 CREATE INDEX IF NOT EXISTS answers_problem ON answers (session_id, decision_key);
                 CREATE INDEX IF NOT EXISTS answers_due ON answers (due_date);
                 CREATE TABLE IF NOT EXISTS daily_sets (
                   date TEXT NOT NULL,
                   position INTEGER NOT NULL,
                   session_id TEXT NOT NULL,
                   decision_key TEXT NOT NULL,
                   PRIMARY KEY (date, position)
                 );
                 PRAGMA user_version = 1;
                 COMMIT;",
            )?;
        }
        if version < 2 {
            // 版 2: 週ごとの成績（手入力）と来週の重点。版 1 のファイルには、答えを残したまま足す。
            conn.execute_batch(
                "BEGIN;
                 CREATE TABLE IF NOT EXISTS weeks (
                   week TEXT PRIMARY KEY,
                   rank4_pct REAL,
                   deal_pct REAL,
                   avg_rank REAL,
                   win_pct REAL,
                   call_pct REAL,
                   riichi_pct REAL,
                   focus TEXT NOT NULL DEFAULT ''
                 );
                 PRAGMA user_version = 2;
                 COMMIT;",
            )?;
        }
        if version < 3 {
            migrate_to_v3(&conn)?;
        }
        Ok(StudyDb { conn })
    }

    /// 表の作りの版。
    pub fn schema_version(&self) -> Result<i64, StudyError> {
        Ok(self
            .conn
            .pragma_query_value(None, "user_version", |row| row.get(0))?)
    }

    /// 答えを記録する。番号を付けた行を返す。
    pub fn record_answer(&mut self, answer: NewAnswer) -> Result<AnswerRow, StudyError> {
        validate(&answer)?;
        let choice = serde_json::to_string(&answer.choice).map_err(|e| invalid(e.to_string()))?;
        let causes = serde_json::to_string(&answer.causes).map_err(|e| invalid(e.to_string()))?;
        self.conn.execute(
            "INSERT INTO answers (session_id, decision_key, mode, shown_at, answered_at, choice, reason,
               duration_ms, reselect_count, correct, causes, principle, maka_move, interval_days, due_date, uid)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)",
            params![
                answer.session_id,
                answer.decision_key,
                answer.mode.as_str(),
                answer.shown_at,
                answer.answered_at,
                choice,
                answer.reason.trim(),
                answer.duration_ms,
                answer.reselect_count,
                i32::from(answer.correct),
                causes,
                answer.principle,
                answer.maka_move,
                answer.interval_days,
                answer.due_date,
                crate::ids::new_uid(),
            ],
        )?;
        let id = self.conn.last_insert_rowid();
        self.answer(id)
    }

    /// 番号の答え。
    pub fn answer(&self, id: i64) -> Result<AnswerRow, StudyError> {
        self.conn
            .query_row(
                &format!("{SELECT_ANSWER} WHERE id = ?1"),
                params![id],
                row_to_answer,
            )
            .optional()?
            .ok_or(StudyError::UnknownAnswer(id))
    }

    /// 答え合わせのあとに直す欄（差の原因・学んだ原則・MAKA の打牌）を置き換える。直した行を返す。
    pub fn update_notes(&mut self, id: i64, notes: AnswerNotes) -> Result<AnswerRow, StudyError> {
        check_causes(&notes.causes)?;
        check_notes(&notes.principle, notes.maka_move.as_deref())?;
        let causes = serde_json::to_string(&notes.causes).map_err(|e| invalid(e.to_string()))?;
        let changed = self.conn.execute(
            "UPDATE answers SET causes = ?2, principle = ?3, maka_move = ?4 WHERE id = ?1",
            params![id, causes, notes.principle, notes.maka_move],
        )?;
        if changed == 0 {
            return Err(StudyError::UnknownAnswer(id));
        }
        self.answer(id)
    }

    /// すべての答え（答えた順）。
    pub fn list_answers(&self) -> Result<Vec<AnswerRow>, StudyError> {
        let mut statement = self
            .conn
            .prepare(&format!("{SELECT_ANSWER} ORDER BY answered_at, id"))?;
        let rows = statement.query_map([], row_to_answer)?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    /// 日付の今日の出題の組。まだ作っていなければ `None`。
    pub fn daily_set(&self, date: &str) -> Result<Option<Vec<ProblemRef>>, StudyError> {
        if !valid_date(date) {
            return Err(invalid(format!("日付の形が違います: {date}")));
        }
        let mut statement = self.conn.prepare(
            "SELECT session_id, decision_key FROM daily_sets WHERE date = ?1 ORDER BY position",
        )?;
        let items = statement
            .query_map(params![date], |row| {
                Ok(ProblemRef {
                    session_id: row.get(0)?,
                    decision_key: row.get(1)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(if items.is_empty() { None } else { Some(items) })
    }

    /// その日の今日の出題の組を作る。その日の組がすでにあれば、入れ替えずに、あるものを返す（その日のうちは入れ替えない。E-24）。
    /// 組が空なら、何も作らない（問題が増えたあとで、その日の組を作れるように）。いまの組（作ったもの、または元からあるもの）を返す。
    pub fn save_daily_set(
        &mut self,
        date: &str,
        items: &[ProblemRef],
    ) -> Result<Vec<ProblemRef>, StudyError> {
        if let Some(existing) = self.daily_set(date)? {
            return Ok(existing);
        }
        for item in items {
            if !valid_session_id(&item.session_id) || !valid_decision_key(&item.decision_key) {
                return Err(invalid("今日の出題の問題の形が違います"));
            }
        }
        if items.is_empty() {
            return Ok(Vec::new());
        }
        let tx = self.conn.transaction()?;
        {
            let mut insert = tx.prepare(
                "INSERT OR IGNORE INTO daily_sets (date, position, session_id, decision_key)
                 VALUES (?1, ?2, ?3, ?4)",
            )?;
            for (position, item) in items.iter().enumerate() {
                insert.execute(params![
                    date,
                    position as i64,
                    item.session_id,
                    item.decision_key
                ])?;
            }
        }
        tx.commit()?;
        Ok(self.daily_set(date)?.unwrap_or_default())
    }

    /// その日の今日の出題の組の後ろに、問題を足す（「もう N 問」。U-62）。足した行は、いまの最後の位置の次から、渡した順に並ぶ
    /// （その日の組がまだ無ければ、位置 0 から新しく作る）。その日の組にすでにある問題と、渡した問題の中の重複（先のものを残す）は、足さない。
    /// 問題の形が違うものがあれば、何も足さずに断る。足したあとのその日の組（全部）を返す。
    pub fn append_daily_set(
        &mut self,
        date: &str,
        items: &[ProblemRef],
    ) -> Result<Vec<ProblemRef>, StudyError> {
        let existing = self.daily_set(date)?.unwrap_or_default();
        for item in items {
            if !valid_session_id(&item.session_id) || !valid_decision_key(&item.decision_key) {
                return Err(invalid("今日の出題の問題の形が違います"));
            }
        }
        let mut known: std::collections::HashSet<(&str, &str)> = existing
            .iter()
            .map(|p| (p.session_id.as_str(), p.decision_key.as_str()))
            .collect();
        let fresh: Vec<&ProblemRef> = items
            .iter()
            .filter(|p| known.insert((p.session_id.as_str(), p.decision_key.as_str())))
            .collect();
        if fresh.is_empty() {
            return Ok(existing);
        }
        let tx = self.conn.transaction()?;
        {
            let mut insert = tx.prepare(
                "INSERT INTO daily_sets (date, position, session_id, decision_key)
                 VALUES (?1, ?2, ?3, ?4)",
            )?;
            for (offset, item) in fresh.iter().enumerate() {
                insert.execute(params![
                    date,
                    (existing.len() + offset) as i64,
                    item.session_id,
                    item.decision_key
                ])?;
            }
        }
        tx.commit()?;
        Ok(self.daily_set(date)?.unwrap_or_default())
    }

    /// 半荘ごとの、答えた問題の数（同じ問題を何度答えても 1 問）。答えの無い半荘は 0。渡した順。
    pub fn solved_counts(&self, session_ids: &[String]) -> Result<Vec<(String, u32)>, StudyError> {
        let mut statement = self
            .conn
            .prepare("SELECT COUNT(DISTINCT decision_key) FROM answers WHERE session_id = ?1")?;
        let mut counts = Vec::with_capacity(session_ids.len());
        for id in session_ids {
            let count: u32 = statement.query_row(params![id], |row| row.get(0))?;
            counts.push((id.clone(), count));
        }
        Ok(counts)
    }

    /// すべての週の記録（週の古い順）。書き出し（D-2「週の数」）が使う。
    pub fn list_weeks(&self) -> Result<Vec<WeekRecord>, StudyError> {
        let mut statement = self.conn.prepare(
            "SELECT week, rank4_pct, deal_pct, avg_rank, win_pct, call_pct, riichi_pct, focus
             FROM weeks ORDER BY week",
        )?;
        let rows = statement.query_map([], |row| {
            Ok(WeekRecord {
                week: row.get(0)?,
                stats: WeekStats {
                    rank4: row.get(1)?,
                    deal: row.get(2)?,
                    avg: row.get(3)?,
                    win: row.get(4)?,
                    call: row.get(5)?,
                    riichi: row.get(6)?,
                },
                focus: row.get(7)?,
            })
        })?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    /// すべての日の今日の出題の組（日付の古い順。組の中は順番どおり）。書き出し（D-2）が使う。
    pub fn list_daily_sets(&self) -> Result<Vec<DailySetRecord>, StudyError> {
        let mut statement = self.conn.prepare(
            "SELECT date, session_id, decision_key FROM daily_sets ORDER BY date, position",
        )?;
        let rows = statement.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                ProblemRef {
                    session_id: row.get(1)?,
                    decision_key: row.get(2)?,
                },
            ))
        })?;
        let mut sets: Vec<DailySetRecord> = Vec::new();
        for row in rows {
            let (date, item) = row?;
            match sets.last_mut() {
                Some(last) if last.date == date => last.items.push(item),
                _ => sets.push(DailySetRecord {
                    date,
                    items: vec![item],
                }),
            }
        }
        Ok(sets)
    }

    /// 答え・今日の出題の組・週の記録を、渡したもの全部に置き換える（書き出したものを読み込むとき。D-2）。
    /// すべてを確かめてから、1 つの取引で、いまの行をすべて消して書く。答えには、渡した番号をそのまま付ける
    /// （次に記録する答えの番号も、渡した番号の最大の次になる）。
    ///
    /// `before_commit` は、行を書き終えたあと、取引を確定する前に呼ばれる（半荘のフォルダのファイルの入れ替えを、ここに挟む）。
    /// これがエラーを返したら、取引を取り消して、何も変えない。確定に失敗したときも、何も変わらない（そのときは、呼んだ側が、
    /// 入れ替えたファイルを戻す）。
    pub fn replace_all<E>(
        &mut self,
        answers: &[AnswerRow],
        daily_sets: &[DailySetRecord],
        weeks: &[WeekRecord],
        before_commit: impl FnOnce() -> Result<(), E>,
    ) -> Result<(), ReplaceError<E>> {
        let weeks = check_snapshot(answers, daily_sets, weeks).map_err(ReplaceError::Study)?;
        let tx = self
            .conn
            .transaction()
            .map_err(|e| ReplaceError::Study(e.into()))?;
        write_snapshot(&tx, answers, daily_sets, &weeks).map_err(ReplaceError::Study)?;
        // ここから先の失敗では、取引は確定せずに捨てられる（`Transaction` は、確定しないまま落とすと取り消す）
        before_commit().map_err(ReplaceError::Hook)?;
        tx.commit().map_err(|e| ReplaceError::Study(e.into()))
    }

    /// 1 週ぶんを置き換える（値を確かめてから、1 つの取引で書く）。成績が 1 つも無く、重点も空なら、その週の行を消す。
    /// 保存した記録（重点を整えたもの）を返す。消したときは `None`。
    pub fn set_week(&mut self, record: WeekRecord) -> Result<Option<WeekRecord>, StudyError> {
        let record = check_week(&record)?;
        let tx = self.conn.transaction()?;
        let kept = write_week(&tx, &record)?;
        tx.commit()?;
        Ok(kept.then_some(record))
    }

    /// すべての週の記録を、渡したものに置き換える（書き出したものを読み込むとき。D-2）。すべてを確かめてから、1 つの取引で書く
    /// （1 つでも正しくなければ、何も変えない）。同じ週が 2 つあれば断る。書いた週の数（空の記録は数えない）を返す。
    pub fn replace_weeks(&mut self, records: Vec<WeekRecord>) -> Result<usize, StudyError> {
        let mut checked: Vec<WeekRecord> = Vec::with_capacity(records.len());
        for record in &records {
            let one = check_week(record)?;
            if checked.iter().any(|other| other.week == one.week) {
                return Err(invalid(format!("同じ週が重なっています: {}", one.week)));
            }
            checked.push(one);
        }
        let tx = self.conn.transaction()?;
        tx.execute("DELETE FROM weeks", [])?;
        let mut written = 0;
        for record in &checked {
            if write_week(&tx, record)? {
                written += 1;
            }
        }
        tx.commit()?;
        Ok(written)
    }

    /// 半荘の答えと、今日の出題の組の行を消す。消した行の数（答え、組）を返す。
    pub fn forget_sessions(
        &mut self,
        session_ids: &[String],
    ) -> Result<(usize, usize), StudyError> {
        if session_ids.is_empty() {
            return Ok((0, 0));
        }
        let tx = self.conn.transaction()?;
        let placeholders = vec!["?"; session_ids.len()].join(", ");
        let answers = tx.execute(
            &format!("DELETE FROM answers WHERE session_id IN ({placeholders})"),
            params_from_iter(session_ids.iter()),
        )?;
        let sets = tx.execute(
            &format!("DELETE FROM daily_sets WHERE session_id IN ({placeholders})"),
            params_from_iter(session_ids.iter()),
        )?;
        tx.commit()?;
        Ok((answers, sets))
    }

    // ---- 同期（F15）が使う入口。同期は、端末をまたいで一意の `uid` で記録を突き合わせる ----

    /// `uid` の答え。無ければ `None`。
    pub fn answer_by_uid(&self, uid: &str) -> Result<Option<AnswerRow>, StudyError> {
        Ok(self
            .conn
            .query_row(
                &format!("{SELECT_ANSWER} WHERE uid = ?1"),
                params![uid],
                row_to_answer,
            )
            .optional()?)
    }

    /// 同期で届いた答えを、`uid` で置く。まだ無ければ足し（手元の番号 `id` は、ここで新しく付く）、あれば全部の欄を置き換える。
    /// 値は、ふだんの記録と同じ決まりで確かめる。
    pub fn put_answer_by_uid(&mut self, uid: &str, answer: &NewAnswer) -> Result<(), StudyError> {
        if !valid_uid(uid) {
            return Err(invalid(format!("答えの uid の形が違います: {uid}")));
        }
        validate(answer)?;
        let choice = serde_json::to_string(&answer.choice).map_err(|e| invalid(e.to_string()))?;
        let causes = serde_json::to_string(&answer.causes).map_err(|e| invalid(e.to_string()))?;
        self.conn.execute(
            "INSERT INTO answers (session_id, decision_key, mode, shown_at, answered_at, choice, reason,
               duration_ms, reselect_count, correct, causes, principle, maka_move, interval_days, due_date, uid)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)
             ON CONFLICT(uid) DO UPDATE SET
               session_id = excluded.session_id, decision_key = excluded.decision_key, mode = excluded.mode,
               shown_at = excluded.shown_at, answered_at = excluded.answered_at, choice = excluded.choice,
               reason = excluded.reason, duration_ms = excluded.duration_ms, reselect_count = excluded.reselect_count,
               correct = excluded.correct, causes = excluded.causes, principle = excluded.principle,
               maka_move = excluded.maka_move, interval_days = excluded.interval_days, due_date = excluded.due_date",
            params![
                answer.session_id,
                answer.decision_key,
                answer.mode.as_str(),
                answer.shown_at,
                answer.answered_at,
                choice,
                answer.reason.trim(),
                answer.duration_ms,
                answer.reselect_count,
                i32::from(answer.correct),
                causes,
                answer.principle,
                answer.maka_move,
                answer.interval_days,
                answer.due_date,
                uid,
            ],
        )?;
        Ok(())
    }

    /// 多くの操作を 1 つの取引にまとめる（同期が、新しい端末で記録を一度に入れるとき、1 件ごとの書き込みを待たないため）。
    /// `begin_batch` のあと、`end_batch` まで、書き込みは取引の中。`end_batch(false)` は、取り消す。
    pub fn begin_batch(&mut self) -> Result<(), StudyError> {
        self.conn.execute_batch("BEGIN")?;
        Ok(())
    }

    /// `begin_batch` で始めた取引を、確定する（`commit` が false なら、取り消す）。
    pub fn end_batch(&mut self, commit: bool) -> Result<(), StudyError> {
        self.conn
            .execute_batch(if commit { "COMMIT" } else { "ROLLBACK" })?;
        Ok(())
    }

    /// `uid` の答えを消す（同期で、ほかの端末が消したとき）。消したなら true。
    pub fn delete_answer_by_uid(&mut self, uid: &str) -> Result<bool, StudyError> {
        Ok(self
            .conn
            .execute("DELETE FROM answers WHERE uid = ?1", params![uid])?
            > 0)
    }

    /// その日の今日の出題の組を、渡したものにそのまま置き換える（同期で届いた組。`save_daily_set` と違い、あっても入れ替える）。
    /// 組が空なら、その日の組を消す。
    pub fn put_daily_set(&mut self, date: &str, items: &[ProblemRef]) -> Result<(), StudyError> {
        if !valid_date(date) {
            return Err(invalid(format!("日付の形が違います: {date}")));
        }
        for item in items {
            if !valid_session_id(&item.session_id) || !valid_decision_key(&item.decision_key) {
                return Err(invalid("今日の出題の問題の形が違います"));
            }
        }
        let tx = self.conn.transaction()?;
        tx.execute("DELETE FROM daily_sets WHERE date = ?1", params![date])?;
        {
            let mut insert = tx.prepare(
                "INSERT INTO daily_sets (date, position, session_id, decision_key) VALUES (?1, ?2, ?3, ?4)",
            )?;
            for (position, item) in items.iter().enumerate() {
                insert.execute(params![
                    date,
                    position as i64,
                    item.session_id,
                    item.decision_key
                ])?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    /// その日の今日の出題の組を消す（同期で、ほかの端末が消したとき）。
    pub fn delete_daily_set(&mut self, date: &str) -> Result<(), StudyError> {
        self.conn
            .execute("DELETE FROM daily_sets WHERE date = ?1", params![date])?;
        Ok(())
    }
}

/// `replace_all` が失敗した理由: 値が正しくない・ファイルの扱いに失敗した（`Study`）か、確定の前に挟んだ処理が失敗した（`Hook`）。
#[derive(Debug)]
pub enum ReplaceError<E> {
    Study(StudyError),
    Hook(E),
}

/// 置き換える中身を確かめる: 答えの番号（1 以上・重ならない）と値、今日の出題の組（日付が重ならない・問題の形）、週の記録。
/// 週の記録は、保存する形（重点を整えたもの）にして返す。
fn check_snapshot(
    answers: &[AnswerRow],
    daily_sets: &[DailySetRecord],
    weeks: &[WeekRecord],
) -> Result<Vec<WeekRecord>, StudyError> {
    let mut ids = BTreeSet::new();
    for row in answers {
        if row.id < 1 {
            return Err(invalid(format!("答えの番号は 1 以上です: {}", row.id)));
        }
        if !ids.insert(row.id) {
            return Err(invalid(format!("答えの番号が重なっています: {}", row.id)));
        }
        validate(&row.answer)?;
    }
    resolve_answer_uids(answers)?;
    let mut dates = BTreeSet::new();
    for set in daily_sets {
        if !valid_date(&set.date) {
            return Err(invalid(format!(
                "今日の出題の日付の形が違います: {}",
                set.date
            )));
        }
        if !dates.insert(set.date.as_str()) {
            return Err(invalid(format!(
                "同じ日の今日の出題が重なっています: {}",
                set.date
            )));
        }
        if set.items.is_empty() {
            return Err(invalid(format!("今日の出題が空です: {}", set.date)));
        }
        for item in &set.items {
            if !valid_session_id(&item.session_id) || !valid_decision_key(&item.decision_key) {
                return Err(invalid("今日の出題の問題の形が違います"));
            }
        }
    }
    let mut checked: Vec<WeekRecord> = Vec::with_capacity(weeks.len());
    for record in weeks {
        let one = check_week(record)?;
        if checked.iter().any(|other| other.week == one.week) {
            return Err(invalid(format!("同じ週が重なっています: {}", one.week)));
        }
        checked.push(one);
    }
    Ok(checked)
}

/// いまの答え・今日の出題の組・週の記録をすべて消して、確かめ済みの中身を、取引の中で書く。
fn write_snapshot(
    tx: &rusqlite::Transaction<'_>,
    answers: &[AnswerRow],
    daily_sets: &[DailySetRecord],
    weeks: &[WeekRecord],
) -> Result<(), StudyError> {
    tx.execute("DELETE FROM answers", [])?;
    tx.execute("DELETE FROM daily_sets", [])?;
    tx.execute("DELETE FROM weeks", [])?;
    // 答えの番号の数え直し（AUTOINCREMENT は、消した番号も覚えている）。書いた最大の番号の次から付く。
    tx.execute("DELETE FROM sqlite_sequence WHERE name = 'answers'", [])?;
    {
        let mut insert = tx.prepare(
            "INSERT INTO answers (id, session_id, decision_key, mode, shown_at, answered_at, choice, reason,
               duration_ms, reselect_count, correct, causes, principle, maka_move, interval_days, due_date, uid)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)",
        )?;
        let uids = resolve_answer_uids(answers)?;
        for (row, uid) in answers.iter().zip(uids) {
            let answer = &row.answer;
            let choice =
                serde_json::to_string(&answer.choice).map_err(|e| invalid(e.to_string()))?;
            let causes =
                serde_json::to_string(&answer.causes).map_err(|e| invalid(e.to_string()))?;
            insert.execute(params![
                row.id,
                answer.session_id,
                answer.decision_key,
                answer.mode.as_str(),
                answer.shown_at,
                answer.answered_at,
                choice,
                answer.reason.trim(),
                answer.duration_ms,
                answer.reselect_count,
                i32::from(answer.correct),
                causes,
                answer.principle,
                answer.maka_move,
                answer.interval_days,
                answer.due_date,
                uid,
            ])?;
        }
    }
    {
        let mut insert = tx.prepare(
            "INSERT INTO daily_sets (date, position, session_id, decision_key) VALUES (?1, ?2, ?3, ?4)",
        )?;
        for set in daily_sets {
            for (position, item) in set.items.iter().enumerate() {
                insert.execute(params![
                    set.date,
                    position as i64,
                    item.session_id,
                    item.decision_key
                ])?;
            }
        }
    }
    for record in weeks {
        write_week(tx, record)?;
    }
    Ok(())
}

/// 週の記録を、取引の中で書く。中身が空なら、行を消す。行を残した（書いた）なら true。
fn write_week(tx: &rusqlite::Transaction<'_>, record: &WeekRecord) -> Result<bool, StudyError> {
    if record.stats.is_empty() && record.focus.is_empty() {
        tx.execute("DELETE FROM weeks WHERE week = ?1", params![record.week])?;
        return Ok(false);
    }
    let stats = &record.stats;
    tx.execute(
        "INSERT INTO weeks (week, rank4_pct, deal_pct, avg_rank, win_pct, call_pct, riichi_pct, focus)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
         ON CONFLICT(week) DO UPDATE SET
           rank4_pct = excluded.rank4_pct, deal_pct = excluded.deal_pct, avg_rank = excluded.avg_rank,
           win_pct = excluded.win_pct, call_pct = excluded.call_pct, riichi_pct = excluded.riichi_pct,
           focus = excluded.focus",
        params![
            record.week,
            stats.rank4,
            stats.deal,
            stats.avg,
            stats.win,
            stats.call,
            stats.riichi,
            record.focus,
        ],
    )?;
    Ok(true)
}

/// 答えの uid の形（英数字と `-`、64 文字まで）。
fn valid_uid(uid: &str) -> bool {
    !uid.is_empty()
        && uid.len() <= 64
        && uid.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

/// 渡した答えそれぞれの uid を決める。`uid` を持つ答えはそれを使い（形と重なりを確かめる）、持たない答え（昔の書き出しのファイル）は、
/// 内容から決める（`uid::legacy_answer_uid`。同じ中身の答えが続くときだけ、重なりの番号で区別する）。
fn resolve_answer_uids(answers: &[AnswerRow]) -> Result<Vec<String>, StudyError> {
    let mut taken: BTreeSet<String> = BTreeSet::new();
    for row in answers {
        if let Some(uid) = &row.uid {
            if !valid_uid(uid) {
                return Err(invalid(format!("答えの uid の形が違います: {uid}")));
            }
            if !taken.insert(uid.clone()) {
                return Err(invalid(format!("答えの uid が重なっています: {uid}")));
            }
        }
    }
    let mut uids = Vec::with_capacity(answers.len());
    for row in answers {
        match &row.uid {
            Some(uid) => uids.push(uid.clone()),
            None => {
                let mut dup = 0;
                loop {
                    let uid = uid::legacy_answer_uid(&row.answer, dup);
                    if taken.insert(uid.clone()) {
                        uids.push(uid);
                        break;
                    }
                    dup += 1;
                }
            }
        }
    }
    Ok(uids)
}

/// 版 3: 答えに `uid` を足す。手元の番号 `id` と、答えの中身は変えない。すでにある答えには、中身から決めた uid を付ける
/// （同じ記録を写した別の端末と、同じ uid になる。`uid::legacy_answer_uid`）。1 つの取引で行い、途中で止まっても、半端な表は残らない。
fn migrate_to_v3(conn: &Connection) -> Result<(), StudyError> {
    conn.execute_batch("BEGIN; ALTER TABLE answers ADD COLUMN uid TEXT;")?;
    let migrated = (|| -> Result<(), StudyError> {
        let rows: Vec<(i64, String, String, String, i64, i64)> = {
            let mut statement = conn.prepare(
                "SELECT id, session_id, decision_key, mode, shown_at, answered_at FROM answers ORDER BY id",
            )?;
            let mapped = statement.query_map([], |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                ))
            })?;
            mapped.collect::<Result<Vec<_>, _>>()?
        };
        let mut taken: BTreeSet<String> = BTreeSet::new();
        let mut update = conn.prepare("UPDATE answers SET uid = ?2 WHERE id = ?1")?;
        for (id, session_id, decision_key, mode, shown_at, answered_at) in rows {
            let key = NewAnswer {
                session_id,
                decision_key,
                mode: AnswerMode::parse(&mode).unwrap_or(AnswerMode::Quiz),
                shown_at,
                answered_at,
                choice: Value::Null,
                reason: String::new(),
                duration_ms: 0,
                reselect_count: 0,
                correct: false,
                causes: Vec::new(),
                principle: String::new(),
                maka_move: None,
                interval_days: 1,
                due_date: String::new(),
            };
            let mut dup = 0;
            let uid = loop {
                let uid = uid::legacy_answer_uid(&key, dup);
                if taken.insert(uid.clone()) {
                    break uid;
                }
                dup += 1;
            };
            update.execute(params![id, uid])?;
        }
        drop(update);
        conn.execute_batch(
            "CREATE UNIQUE INDEX IF NOT EXISTS answers_uid ON answers (uid);
             PRAGMA user_version = 3;
             COMMIT;",
        )?;
        Ok(())
    })();
    if migrated.is_err() {
        let _ = conn.execute_batch("ROLLBACK");
    }
    migrated
}

const SELECT_ANSWER: &str = "SELECT id, session_id, decision_key, mode, shown_at, answered_at, choice, reason,
   duration_ms, reselect_count, correct, causes, principle, maka_move, interval_days, due_date, uid FROM answers";

fn row_to_answer(row: &rusqlite::Row<'_>) -> rusqlite::Result<AnswerRow> {
    let corrupt = |column: usize, what: &str| {
        rusqlite::Error::FromSqlConversionFailure(
            column,
            rusqlite::types::Type::Text,
            what.to_string().into(),
        )
    };
    let mode_text: String = row.get(3)?;
    let choice_text: String = row.get(6)?;
    let causes_text: String = row.get(11)?;
    Ok(AnswerRow {
        id: row.get(0)?,
        uid: row.get(16)?,
        answer: NewAnswer {
            session_id: row.get(1)?,
            decision_key: row.get(2)?,
            mode: AnswerMode::parse(&mode_text)
                .ok_or_else(|| corrupt(3, "答えの種類が読めません"))?,
            shown_at: row.get(4)?,
            answered_at: row.get(5)?,
            choice: serde_json::from_str(&choice_text)
                .map_err(|_| corrupt(6, "選んだ答えが読めません"))?,
            reason: row.get(7)?,
            duration_ms: row.get(8)?,
            reselect_count: row.get(9)?,
            correct: row.get::<_, i32>(10)? != 0,
            causes: serde_json::from_str(&causes_text)
                .map_err(|_| corrupt(11, "差の原因が読めません"))?,
            principle: row.get(12)?,
            maka_move: row.get(13)?,
            interval_days: row.get(14)?,
            due_date: row.get(15)?,
        },
    })
}

/// 消した半荘（ごみ箱へ送ったもの）の答えと予定を、保存先の `study.sqlite` から消す（D-3）。
/// ファイルがまだ無ければ、何もしない（ファイルを作らない）。
pub fn forget_sessions(data_dir: &Path, session_ids: &[String]) -> Result<(), StudyError> {
    let session_ids: Vec<String> = session_ids
        .iter()
        .filter(|id| valid_session_id(id))
        .cloned()
        .collect();
    if session_ids.is_empty() {
        return Ok(());
    }
    let path = match std::path::absolute(study_path(data_dir)) {
        Ok(path) => path,
        Err(e) => return Err(StudyError::Io(e)),
    };
    if !path.is_file() {
        return Ok(());
    }
    let mut db = StudyDb::prepare(Connection::open(path)?)?;
    db.forget_sessions(&session_ids)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn sample(session: &str, key: &str, answered_at: i64) -> NewAnswer {
        NewAnswer {
            session_id: session.to_string(),
            decision_key: key.to_string(),
            mode: AnswerMode::Quiz,
            shown_at: (answered_at - 38_000).max(0),
            answered_at,
            choice: json!({"type": "dahai", "tile": "1s"}),
            reason: "孤立の1sを切り、受け入れを広く".to_string(),
            duration_ms: 38_000,
            reselect_count: 0,
            correct: false,
            causes: Vec::new(),
            principle: String::new(),
            maka_move: None,
            interval_days: 1,
            due_date: "2026-10-10".to_string(),
        }
    }

    fn open() -> (tempfile::TempDir, PathBuf, StudyDb) {
        let tmp = tempfile::tempdir().unwrap();
        let data = tmp.path().join("data");
        let db = StudyDb::open(&data).unwrap();
        (tmp, data, db)
    }

    #[test]
    fn d3_the_file_is_created_in_the_data_dir_with_a_versioned_schema() {
        let (_tmp, data, db) = open();
        assert!(study_path(&data).is_file());
        assert_eq!(db.schema_version().unwrap(), SCHEMA_VERSION);
        assert_eq!(db.list_answers().unwrap(), Vec::new());
        assert_eq!(db.daily_set("2026-10-09").unwrap(), None);
    }

    #[test]
    fn d3_answers_and_the_days_set_survive_closing_and_opening_again() {
        let (_tmp, data, mut db) = open();
        let mut a = sample("20261009-190953", "k2h1e14", 1_000_000);
        a.causes = vec!["ukeire".to_string(), "value".to_string()];
        a.principle = "ドラは先に切らない".to_string();
        a.maka_move = Some("5pr".to_string());
        let row = db.record_answer(a.clone()).unwrap();
        db.save_daily_set(
            "2026-10-09",
            &[ProblemRef {
                session_id: "20261009-190953".to_string(),
                decision_key: "k2h1e14".to_string(),
            }],
        )
        .unwrap();
        drop(db);

        let db = StudyDb::open(&data).unwrap();
        assert_eq!(db.list_answers().unwrap(), vec![row.clone()]);
        assert_eq!(row.answer, a);
        assert_eq!(db.answer(row.id).unwrap(), row);
        assert_eq!(
            db.daily_set("2026-10-09").unwrap().unwrap()[0].decision_key,
            "k2h1e14"
        );
    }

    #[test]
    fn u16_every_field_of_an_answer_is_saved_as_given() {
        let (_tmp, _data, mut db) = open();
        let mut a = sample("20261009-190953", "k0h0e4", 5_000);
        a.mode = AnswerMode::Review;
        a.choice = json!({"type": "option", "id": "chi:4s+5s"});
        a.reselect_count = 2;
        a.correct = true;
        a.interval_days = 7;
        a.due_date = "2026-10-16".to_string();
        let row = db.record_answer(a.clone()).unwrap();
        let read = db.answer(row.id).unwrap();
        assert_eq!(read.answer, a);
        assert!(row.id > 0);
        // 続けて記録した答えは、番号が増え、答えた順に並ぶ
        let later = db
            .record_answer(sample("20261009-190953", "k0h0e4", 9_000))
            .unwrap();
        assert!(later.id > row.id);
        let earlier = db
            .record_answer(sample("20261009-190953", "k1h0e1", 7_000))
            .unwrap();
        let order: Vec<i64> = db.list_answers().unwrap().iter().map(|r| r.id).collect();
        assert_eq!(order, vec![row.id, earlier.id, later.id]);
    }

    #[test]
    fn u2_blank_reason_is_saved_as_an_empty_string() {
        let (_tmp, _data, mut db) = open();
        let answer = NewAnswer {
            reason: "  \t".to_string(),
            ..sample("20261009-190953", "k0h0e4", 5_000)
        };
        let row = db.record_answer(answer).unwrap();
        assert_eq!(row.answer.reason, "");
        assert_eq!(db.answer(row.id).unwrap().answer.reason, "");
    }

    #[test]
    fn u20_causes_the_principle_and_the_maka_move_can_be_replaced_after_the_reveal() {
        let (_tmp, _data, mut db) = open();
        let row = db
            .record_answer(sample("20261009-190953", "k2h1e14", 1_000))
            .unwrap();
        let updated = db
            .update_notes(
                row.id,
                AnswerNotes {
                    causes: vec!["value".to_string(), "defense".to_string()],
                    principle: "リーチに無筋は切らない".to_string(),
                    maka_move: Some("3m".to_string()),
                },
            )
            .unwrap();
        assert_eq!(updated.answer.causes, vec!["value", "defense"]);
        assert_eq!(updated.answer.principle, "リーチに無筋は切らない");
        assert_eq!(updated.answer.maka_move.as_deref(), Some("3m"));
        // 答えそのものは変わらない
        assert_eq!(updated.answer.reason, row.answer.reason);
        assert_eq!(updated.answer.choice, row.answer.choice);
        // 取り消し（Ctrl+Z）は、前の値で置き換える
        let undone = db
            .update_notes(
                row.id,
                AnswerNotes {
                    causes: Vec::new(),
                    principle: "リーチに無筋は切らない".to_string(),
                    maka_move: None,
                },
            )
            .unwrap();
        assert!(undone.answer.causes.is_empty());
        assert_eq!(undone.answer.maka_move, None);
        assert!(matches!(
            db.update_notes(
                999,
                AnswerNotes {
                    causes: Vec::new(),
                    principle: String::new(),
                    maka_move: None
                }
            ),
            Err(StudyError::UnknownAnswer(999))
        ));
    }

    #[test]
    fn d3_values_that_are_not_valid_are_refused_and_nothing_is_saved() {
        let (_tmp, _data, mut db) = open();
        let base = sample("20261009-190953", "k2h1e14", 1_000);
        let cases: Vec<(&str, NewAnswer)> = vec![
            (
                "半荘の名前",
                NewAnswer {
                    session_id: "../x".to_string(),
                    ..base.clone()
                },
            ),
            (
                "判断の鍵",
                NewAnswer {
                    decision_key: "k1h1".to_string(),
                    ..base.clone()
                },
            ),
            (
                "選んだ答え",
                NewAnswer {
                    choice: json!("1s"),
                    ..base.clone()
                },
            ),
            (
                "間隔 0",
                NewAnswer {
                    interval_days: 0,
                    ..base.clone()
                },
            ),
            (
                "期限",
                NewAnswer {
                    due_date: "2026/10/10".to_string(),
                    ..base.clone()
                },
            ),
            (
                "期限の月",
                NewAnswer {
                    due_date: "2026-13-10".to_string(),
                    ..base.clone()
                },
            ),
            (
                "原因",
                NewAnswer {
                    causes: vec!["nothing".to_string()],
                    ..base.clone()
                },
            ),
            (
                "原因の重なり",
                NewAnswer {
                    causes: vec!["ukeire".to_string(), "ukeire".to_string()],
                    ..base.clone()
                },
            ),
            (
                "MAKA の牌",
                NewAnswer {
                    maka_move: Some("0m".to_string()),
                    ..base.clone()
                },
            ),
            (
                "時間",
                NewAnswer {
                    duration_ms: -1,
                    ..base.clone()
                },
            ),
        ];
        for (label, answer) in cases {
            assert!(
                matches!(db.record_answer(answer), Err(StudyError::Invalid(_))),
                "{label} を断る"
            );
        }
        assert_eq!(db.list_answers().unwrap(), Vec::new());
    }

    #[test]
    fn e24_the_days_set_is_made_once_and_then_stays_the_same_that_day() {
        let (_tmp, _data, mut db) = open();
        let item = |key: &str| ProblemRef {
            session_id: "20261009-190953".to_string(),
            decision_key: key.to_string(),
        };
        // 空の組は作らない（問題が増えたあとで作れるように）
        assert_eq!(db.save_daily_set("2026-10-09", &[]).unwrap(), Vec::new());
        assert_eq!(db.daily_set("2026-10-09").unwrap(), None);

        let first = db
            .save_daily_set(
                "2026-10-09",
                &[item("k0h0e4"), item("k1h0e12"), item("k2h1e6")],
            )
            .unwrap();
        assert_eq!(first.len(), 3);
        // 同じ日に、別の組を保存しても、入れ替えない（あるものを返す）
        let again = db
            .save_daily_set("2026-10-09", &[item("k9h9e9"), item("k8h8e8")])
            .unwrap();
        assert_eq!(again, first);
        assert_eq!(db.daily_set("2026-10-09").unwrap().unwrap(), first);
        // 並びは、保存した順
        assert_eq!(
            first
                .iter()
                .map(|p| p.decision_key.as_str())
                .collect::<Vec<_>>(),
            vec!["k0h0e4", "k1h0e12", "k2h1e6"]
        );
        // 別の日は、別の組
        let next_day = db.save_daily_set("2026-10-10", &[item("k5h0e1")]).unwrap();
        assert_eq!(next_day.len(), 1);
        assert_eq!(db.daily_set("2026-10-09").unwrap().unwrap(), first);
        // 形が違う問題・日付は断る
        assert!(db.save_daily_set("2026-10-11", &[item("zzz")]).is_err());
        assert!(db.daily_set("tomorrow").is_err());
    }

    #[test]
    fn u62_more_problems_are_appended_after_the_last_position_and_stay_after_reopening() {
        let (tmp, data, mut db) = open();
        let item = |key: &str| ProblemRef {
            session_id: "20261009-190953".to_string(),
            decision_key: key.to_string(),
        };
        let keys = |set: &[ProblemRef]| -> Vec<String> {
            set.iter().map(|p| p.decision_key.clone()).collect()
        };
        let first = db
            .save_daily_set("2026-10-09", &[item("k0h0e4"), item("k1h0e12")])
            .unwrap();
        assert_eq!(first.len(), 2);
        // 後ろに足す（渡した順）。足した行は、最後の位置の次から
        let more = db
            .append_daily_set("2026-10-09", &[item("k2h1e6"), item("k3h0e2")])
            .unwrap();
        assert_eq!(keys(&more), ["k0h0e4", "k1h0e12", "k2h1e6", "k3h0e2"]);
        assert_eq!(db.daily_set("2026-10-09").unwrap().unwrap(), more);
        // もう一度足す: 前に足した分の後ろに続く
        let again = db
            .append_daily_set("2026-10-09", &[item("k4h0e1")])
            .unwrap();
        assert_eq!(
            keys(&again),
            ["k0h0e4", "k1h0e12", "k2h1e6", "k3h0e2", "k4h0e1"]
        );
        // その日の組にすでにある問題と、渡した中の重複は足さない
        let same = db
            .append_daily_set(
                "2026-10-09",
                &[
                    item("k0h0e4"),
                    item("k5h0e1"),
                    item("k5h0e1"),
                    item("k2h1e6"),
                ],
            )
            .unwrap();
        assert_eq!(
            keys(&same),
            ["k0h0e4", "k1h0e12", "k2h1e6", "k3h0e2", "k4h0e1", "k5h0e1"]
        );
        // 空・全部すでにあるときは、何も変えない
        assert_eq!(db.append_daily_set("2026-10-09", &[]).unwrap(), same);
        assert_eq!(
            db.append_daily_set("2026-10-09", &[item("k5h0e1")])
                .unwrap(),
            same
        );
        // 別の日の組は変わらない。その日の組がまだ無い日に足すと、位置 0 から作る
        assert_eq!(db.daily_set("2026-10-10").unwrap(), None);
        let other = db
            .append_daily_set("2026-10-10", &[item("k9h0e1"), item("k9h0e2")])
            .unwrap();
        assert_eq!(keys(&other), ["k9h0e1", "k9h0e2"]);
        assert_eq!(db.daily_set("2026-10-09").unwrap().unwrap(), same);
        // 足した組は、開き直しても残る（保存してある）。足した日のうちは、組を入れ替えない
        drop(db);
        let reopened = StudyDb::open(&data).unwrap();
        assert_eq!(reopened.daily_set("2026-10-09").unwrap().unwrap(), same);
        let mut reopened = reopened;
        assert_eq!(
            reopened
                .save_daily_set("2026-10-09", &[item("k8h8e8")])
                .unwrap(),
            same
        );
        drop(tmp);
    }

    #[test]
    fn u62_appending_checks_the_shape_of_every_problem_and_the_date_and_adds_nothing_on_failure() {
        let (_tmp, _data, mut db) = open();
        let item = |session: &str, key: &str| ProblemRef {
            session_id: session.to_string(),
            decision_key: key.to_string(),
        };
        db.save_daily_set("2026-10-09", &[item("20261009-190953", "k0h0e4")])
            .unwrap();
        // 形が違う問題が 1 つでもあれば、ほかの問題も足さずに断る
        assert!(db
            .append_daily_set(
                "2026-10-09",
                &[
                    item("20261009-190953", "k1h0e12"),
                    item("20261009-190953", "zzz")
                ]
            )
            .is_err());
        assert!(db
            .append_daily_set("2026-10-09", &[item("../escape", "k1h0e12")])
            .is_err());
        assert_eq!(db.daily_set("2026-10-09").unwrap().unwrap().len(), 1);
        // 日付の形が違えば断る
        assert!(db
            .append_daily_set("tomorrow", &[item("20261009-190953", "k1h0e12")])
            .is_err());
    }

    #[test]
    fn u9_solved_counts_are_per_session_and_count_a_problem_once() {
        let (_tmp, _data, mut db) = open();
        db.record_answer(sample("20261009-190953", "k0h0e4", 1_000))
            .unwrap();
        db.record_answer(sample("20261009-190953", "k1h0e12", 2_000))
            .unwrap();
        // 解き直しで同じ問題をもう一度答えても、1 問
        let mut review = sample("20261009-190953", "k0h0e4", 3_000);
        review.mode = AnswerMode::Review;
        db.record_answer(review).unwrap();
        db.record_answer(sample("20261009-171200", "k3h0e15", 4_000))
            .unwrap();
        let ids = vec![
            "20261009-190953".to_string(),
            "20261009-171200".to_string(),
            "20260101-000000".to_string(),
        ];
        assert_eq!(
            db.solved_counts(&ids).unwrap(),
            vec![
                ("20261009-190953".to_string(), 2),
                ("20261009-171200".to_string(), 1),
                ("20260101-000000".to_string(), 0),
            ]
        );
    }

    #[test]
    fn d3_forgetting_a_session_deletes_its_answers_and_its_days_set_rows_only() {
        let (_tmp, data, mut db) = open();
        db.record_answer(sample("20261009-190953", "k0h0e4", 1_000))
            .unwrap();
        db.record_answer(sample("20261009-190953", "k1h0e12", 2_000))
            .unwrap();
        db.record_answer(sample("20261009-171200", "k3h0e15", 3_000))
            .unwrap();
        db.save_daily_set(
            "2026-10-09",
            &[
                ProblemRef {
                    session_id: "20261009-190953".to_string(),
                    decision_key: "k0h0e4".to_string(),
                },
                ProblemRef {
                    session_id: "20261009-171200".to_string(),
                    decision_key: "k3h0e15".to_string(),
                },
            ],
        )
        .unwrap();
        let (answers, sets) = db
            .forget_sessions(&["20261009-190953".to_string()])
            .unwrap();
        assert_eq!((answers, sets), (2, 1));
        let left = db.list_answers().unwrap();
        assert_eq!(left.len(), 1);
        assert_eq!(left[0].answer.session_id, "20261009-171200");
        assert_eq!(db.daily_set("2026-10-09").unwrap().unwrap().len(), 1);
        drop(db);

        // 保存先から、別の接続で消す（アプリを閉じるとき・起動したときの片づけ）
        forget_sessions(
            &data,
            &["20261009-171200".to_string(), "../bad".to_string()],
        )
        .unwrap();
        let db = StudyDb::open(&data).unwrap();
        assert_eq!(db.list_answers().unwrap(), Vec::new());
        assert_eq!(db.daily_set("2026-10-09").unwrap(), None);
    }

    #[test]
    fn d3_forgetting_without_a_study_file_does_nothing_and_creates_none() {
        let tmp = tempfile::tempdir().unwrap();
        let data = tmp.path().join("data");
        std::fs::create_dir_all(&data).unwrap();
        forget_sessions(&data, &["20261009-190953".to_string()]).unwrap();
        assert!(!study_path(&data).exists());
        forget_sessions(
            &tmp.path().join("missing"),
            &["20261009-190953".to_string()],
        )
        .unwrap();
    }

    #[test]
    fn d3_a_file_made_by_a_newer_version_is_refused_and_left_alone() {
        let tmp = tempfile::tempdir().unwrap();
        let data = tmp.path().join("data");
        std::fs::create_dir_all(&data).unwrap();
        {
            let conn = Connection::open(study_path(&data)).unwrap();
            conn.execute_batch("CREATE TABLE answers (x); PRAGMA user_version = 99;")
                .unwrap();
        }
        let result = StudyDb::open(&data);
        assert!(matches!(
            result,
            Err(StudyError::NewerVersion { found: 99, .. })
        ));
        let conn = Connection::open(study_path(&data)).unwrap();
        let version: i64 = conn
            .pragma_query_value(None, "user_version", |r| r.get(0))
            .unwrap();
        assert_eq!(version, 99);
    }

    #[test]
    fn d1_a_data_dir_inside_a_repository_is_refused() {
        let tmp = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(tmp.path().join("repo").join(".git")).unwrap();
        let result = StudyDb::open(&tmp.path().join("repo").join("data"));
        assert!(matches!(result, Err(StudyError::Store(_))));
        assert!(!tmp.path().join("repo").join("data").exists());
    }

    // ---- 週ごとの成績と重点（U-30、R11-12。D-2「週の数」） ----

    fn week(week: &str, stats: WeekStats, focus: &str) -> WeekRecord {
        WeekRecord {
            week: week.to_string(),
            stats,
            focus: focus.to_string(),
        }
    }

    fn stats(rank4: f64, avg: f64) -> WeekStats {
        WeekStats {
            rank4: Some(rank4),
            avg: Some(avg),
            ..WeekStats::default()
        }
    }

    #[test]
    fn u30_the_weeks_table_is_empty_at_first_and_what_is_set_survives_reopening() {
        let (_tmp, data, mut db) = open();
        assert_eq!(db.list_weeks().unwrap(), Vec::new());
        let full = WeekStats {
            rank4: Some(20.4),
            deal: Some(11.6),
            avg: Some(2.41),
            win: Some(22.1),
            call: Some(31.5),
            riichi: Some(19.8),
        };
        let saved = db
            .set_week(week(
                "2026-10-05",
                full.clone(),
                "受け入れを数えてから切る。",
            ))
            .unwrap()
            .unwrap();
        assert_eq!(saved.stats, full);
        db.set_week(week("2026-09-28", stats(25.0, 2.6), ""))
            .unwrap();
        drop(db);

        let db = StudyDb::open(&data).unwrap();
        let weeks = db.list_weeks().unwrap();
        // 週の古い順
        assert_eq!(
            weeks.iter().map(|w| w.week.as_str()).collect::<Vec<_>>(),
            vec!["2026-09-28", "2026-10-05"]
        );
        assert_eq!(weeks[1].stats, full);
        assert_eq!(weeks[1].focus, "受け入れを数えてから切る。");
        assert_eq!(weeks[0].stats, stats(25.0, 2.6));
        assert_eq!(weeks[0].focus, "");
    }

    #[test]
    fn u30_setting_a_week_replaces_it_and_an_empty_week_is_removed() {
        let (_tmp, _data, mut db) = open();
        db.set_week(week("2026-10-05", stats(20.0, 2.5), "一行目\n二行目"))
            .unwrap();
        // 置き換える（足し合わせない。入れていない項目は、消える）
        db.set_week(week(
            "2026-10-05",
            WeekStats {
                win: Some(21.0),
                ..WeekStats::default()
            },
            "",
        ))
        .unwrap();
        let weeks = db.list_weeks().unwrap();
        assert_eq!(weeks.len(), 1);
        assert_eq!(weeks[0].stats.rank4, None);
        assert_eq!(weeks[0].stats.win, Some(21.0));
        assert_eq!(weeks[0].focus, "");
        // 成績も重点も空にすると、行ごと消える（空の行を残さない）
        let kept = db
            .set_week(week("2026-10-05", WeekStats::default(), "  \n "))
            .unwrap();
        assert_eq!(kept, None);
        assert_eq!(db.list_weeks().unwrap(), Vec::new());
        // 無い週を空で置き換えても、何も起きない
        assert_eq!(
            db.set_week(week("2026-10-12", WeekStats::default(), ""))
                .unwrap(),
            None
        );
    }

    #[test]
    fn u30_the_focus_is_trimmed_by_line_and_blank_lines_are_dropped() {
        let (_tmp, _data, mut db) = open();
        let saved = db
            .set_week(week(
                "2026-10-05",
                WeekStats::default(),
                "  受け入れを数える。 \r\n\r\n 押し引きは現物から。\n",
            ))
            .unwrap()
            .unwrap();
        assert_eq!(saved.focus, "受け入れを数える。\n押し引きは現物から。");
        assert_eq!(db.list_weeks().unwrap()[0].focus, saved.focus);
    }

    #[test]
    fn u30_values_that_are_not_valid_are_refused_and_nothing_is_saved() {
        let (_tmp, _data, mut db) = open();
        let ok = week("2026-10-05", stats(20.0, 2.5), "重点");
        db.set_week(ok.clone()).unwrap();
        let long = "あ".repeat(101);
        let cases: Vec<(&str, WeekRecord)> = vec![
            ("火曜", week("2026-10-06", stats(20.0, 2.5), "")),
            ("日曜", week("2026-10-11", stats(20.0, 2.5), "")),
            ("形", week("2026/10/05", stats(20.0, 2.5), "")),
            ("無い日", week("2026-02-30", stats(20.0, 2.5), "")),
            ("週が空", week("", stats(20.0, 2.5), "")),
            (
                "4位率が 100 を超える",
                week("2026-10-05", stats(100.5, 2.5), ""),
            ),
            ("4位率が負", week("2026-10-05", stats(-0.1, 2.5), "")),
            (
                "平均順位が 1 未満",
                week("2026-10-05", stats(20.0, 0.9), ""),
            ),
            (
                "平均順位が 4 を超える",
                week("2026-10-05", stats(20.0, 4.01), ""),
            ),
            ("数でない", week("2026-10-05", stats(f64::NAN, 2.5), "")),
            ("無限大", week("2026-10-05", stats(f64::INFINITY, 2.5), "")),
            (
                "重点が 4 行",
                week("2026-10-05", WeekStats::default(), "1\n2\n3\n4"),
            ),
            (
                "重点の 1 行が長い",
                week("2026-10-05", WeekStats::default(), &long),
            ),
        ];
        for (label, record) in cases {
            assert!(
                matches!(db.set_week(record), Err(StudyError::Invalid(_))),
                "{label} を断る"
            );
        }
        // 境界の値は通る（率 0 と 100、平均順位 1 と 4、重点は 3 行・100 文字）
        let edge = WeekStats {
            rank4: Some(0.0),
            deal: Some(100.0),
            avg: Some(1.0),
            win: Some(0.0),
            call: Some(100.0),
            riichi: Some(0.0),
        };
        db.set_week(week(
            "2026-10-12",
            edge,
            &format!("{}\nb\nc", "あ".repeat(100)),
        ))
        .unwrap();
        db.set_week(week("2026-10-19", stats(20.0, 4.0), ""))
            .unwrap();
        // 断ったものは、何も書いていない
        assert_eq!(db.list_weeks().unwrap().len(), 3);
        assert_eq!(db.list_weeks().unwrap()[0], ok);
    }

    #[test]
    fn u30_weeks_run_monday_to_sunday_including_across_the_new_year() {
        assert!(valid_week_start("2026-10-05"));
        assert!(valid_week_start("2025-12-29"));
        assert!(valid_week_start("2024-01-01"));
        assert!(valid_week_start("2026-01-05"));
        for not_monday in ["2025-12-30", "2025-12-28", "2026-01-01", "2026-10-04"] {
            assert!(!valid_week_start(not_monday), "{not_monday}");
        }
    }

    #[test]
    fn u30_replacing_all_weeks_is_all_or_nothing_and_refuses_the_same_week_twice() {
        let (_tmp, _data, mut db) = open();
        db.set_week(week("2026-09-28", stats(25.0, 2.6), "古い重点"))
            .unwrap();
        // 1 つでも正しくなければ、何も変えない
        let bad = vec![
            week("2026-10-05", stats(20.0, 2.5), ""),
            week("2026-10-06", stats(20.0, 2.5), ""),
        ];
        assert!(matches!(db.replace_weeks(bad), Err(StudyError::Invalid(_))));
        let twice = vec![
            week("2026-10-05", stats(20.0, 2.5), ""),
            week("2026-10-05", stats(21.0, 2.4), ""),
        ];
        assert!(matches!(
            db.replace_weeks(twice),
            Err(StudyError::Invalid(_))
        ));
        assert_eq!(db.list_weeks().unwrap().len(), 1);
        assert_eq!(db.list_weeks().unwrap()[0].week, "2026-09-28");
        // 正しければ、すべてを置き換える（空の記録は書かない）
        let written = db
            .replace_weeks(vec![
                week("2026-10-12", stats(18.0, 2.4), "新しい重点"),
                week("2026-10-05", stats(20.0, 2.5), ""),
                week("2026-10-19", WeekStats::default(), ""),
            ])
            .unwrap();
        assert_eq!(written, 2);
        let weeks = db.list_weeks().unwrap();
        assert_eq!(
            weeks.iter().map(|w| w.week.as_str()).collect::<Vec<_>>(),
            vec!["2026-10-05", "2026-10-12"]
        );
        assert_eq!(db.replace_weeks(Vec::new()).unwrap(), 0);
        assert_eq!(db.list_weeks().unwrap(), Vec::new());
    }

    #[test]
    fn u30_the_weeks_json_shape_is_stable_for_the_export() {
        let record = week("2026-10-05", stats(20.4, 2.41), "受け入れを数える。");
        let json = serde_json::to_value(&record).unwrap();
        // 入れていない項目は出さない
        assert_eq!(
            json,
            json!({
                "week": "2026-10-05",
                "stats": {"rank4": 20.4, "avg": 2.41},
                "focus": "受け入れを数える。"
            })
        );
        let back: WeekRecord = serde_json::from_value(json).unwrap();
        assert_eq!(back, record);
        // 項目が足りない JSON（昔の書き出し・手で書いたもの）も読める
        let minimal: WeekRecord = serde_json::from_value(json!({"week": "2026-10-05"})).unwrap();
        assert_eq!(minimal.stats, WeekStats::default());
        assert_eq!(minimal.focus, "");
    }

    #[test]
    fn u30_a_version_1_file_gains_the_weeks_table_and_keeps_its_answers() {
        let tmp = tempfile::tempdir().unwrap();
        let data = tmp.path().join("data");
        std::fs::create_dir_all(&data).unwrap();
        {
            // 版 1 のファイル（週の表が無い）を、そのまま作る
            let conn = Connection::open(study_path(&data)).unwrap();
            conn.execute_batch(
                r#"CREATE TABLE answers (
                   id INTEGER PRIMARY KEY AUTOINCREMENT,
                   session_id TEXT NOT NULL,
                   decision_key TEXT NOT NULL,
                   mode TEXT NOT NULL CHECK (mode IN ('quiz', 'review')),
                   shown_at INTEGER NOT NULL,
                   answered_at INTEGER NOT NULL,
                   choice TEXT NOT NULL,
                   reason TEXT NOT NULL,
                   duration_ms INTEGER NOT NULL,
                   reselect_count INTEGER NOT NULL,
                   correct INTEGER NOT NULL CHECK (correct IN (0, 1)),
                   causes TEXT NOT NULL DEFAULT '[]',
                   principle TEXT NOT NULL DEFAULT '',
                   maka_move TEXT,
                   interval_days INTEGER NOT NULL,
                   due_date TEXT NOT NULL
                 );
                 CREATE TABLE daily_sets (
                   date TEXT NOT NULL,
                   position INTEGER NOT NULL,
                   session_id TEXT NOT NULL,
                   decision_key TEXT NOT NULL,
                   PRIMARY KEY (date, position)
                 );
                 INSERT INTO answers (session_id, decision_key, mode, shown_at, answered_at, choice, reason,
                   duration_ms, reselect_count, correct, interval_days, due_date)
                 VALUES ('20261009-190953', 'k2h1e14', 'quiz', 1, 2, '{"type":"dahai","tile":"1s"}', '理由', 1, 0, 1, 1, '2026-10-10');
                 PRAGMA user_version = 1;"#,
            )
            .unwrap();
        }
        let mut db = StudyDb::open(&data).unwrap();
        assert_eq!(db.schema_version().unwrap(), SCHEMA_VERSION);
        assert_eq!(db.list_answers().unwrap().len(), 1);
        assert_eq!(db.list_weeks().unwrap(), Vec::new());
        db.set_week(week("2026-10-05", stats(20.0, 2.5), "重点"))
            .unwrap();
        drop(db);
        let db = StudyDb::open(&data).unwrap();
        assert_eq!(db.list_weeks().unwrap().len(), 1);
        assert_eq!(db.list_answers().unwrap().len(), 1);
    }

    #[test]
    fn u30_forgetting_a_session_leaves_the_weeks_alone() {
        let (_tmp, _data, mut db) = open();
        db.record_answer(sample("20261009-190953", "k0h0e4", 1_000))
            .unwrap();
        db.set_week(week("2026-10-05", stats(20.0, 2.5), "重点"))
            .unwrap();
        db.forget_sessions(&["20261009-190953".to_string()])
            .unwrap();
        assert_eq!(db.list_weeks().unwrap().len(), 1);
    }

    #[test]
    fn the_shapes_of_keys_tiles_and_dates_are_checked() {
        assert!(valid_decision_key("k2h1e14"));
        assert!(valid_decision_key("k0h0e0"));
        assert!(!valid_decision_key("k2h1"));
        assert!(!valid_decision_key("2h1e14"));
        assert!(!valid_decision_key("kXh1e14"));
        assert!(valid_tile("5pr"));
        assert!(valid_tile("E"));
        assert!(valid_tile("9s"));
        assert!(!valid_tile("0m"));
        assert!(!valid_tile("5x"));
        assert!(!valid_tile("Z"));
        assert!(valid_date("2026-10-09"));
        assert!(!valid_date("2026-1-09"));
        assert!(!valid_date("2026-00-09"));
        assert!(!valid_date("2026-10-32"));
    }

    // ---- 版 3（F15 同期）: 答えに uid を足す。いまの記録は変えない ----

    /// 版 2 の表の作りで、答え 3 件（そのうち 2 件は、同じ中身）を入れたファイルを作る。
    fn make_v2_file(data: &Path) {
        std::fs::create_dir_all(data).unwrap();
        let conn = Connection::open(study_path(data)).unwrap();
        conn.execute_batch(
            r#"CREATE TABLE answers (
                 id INTEGER PRIMARY KEY AUTOINCREMENT,
                 session_id TEXT NOT NULL,
                 decision_key TEXT NOT NULL,
                 mode TEXT NOT NULL CHECK (mode IN ('quiz', 'review')),
                 shown_at INTEGER NOT NULL,
                 answered_at INTEGER NOT NULL,
                 choice TEXT NOT NULL,
                 reason TEXT NOT NULL,
                 duration_ms INTEGER NOT NULL,
                 reselect_count INTEGER NOT NULL,
                 correct INTEGER NOT NULL CHECK (correct IN (0, 1)),
                 causes TEXT NOT NULL DEFAULT '[]',
                 principle TEXT NOT NULL DEFAULT '',
                 maka_move TEXT,
                 interval_days INTEGER NOT NULL,
                 due_date TEXT NOT NULL
               );
               CREATE INDEX answers_problem ON answers (session_id, decision_key);
               CREATE INDEX answers_due ON answers (due_date);
               CREATE TABLE daily_sets (
                 date TEXT NOT NULL, position INTEGER NOT NULL, session_id TEXT NOT NULL, decision_key TEXT NOT NULL,
                 PRIMARY KEY (date, position)
               );
               CREATE TABLE weeks (
                 week TEXT PRIMARY KEY, rank4_pct REAL, deal_pct REAL, avg_rank REAL, win_pct REAL, call_pct REAL,
                 riichi_pct REAL, focus TEXT NOT NULL DEFAULT ''
               );
               INSERT INTO answers (id, session_id, decision_key, mode, shown_at, answered_at, choice, reason,
                 duration_ms, reselect_count, correct, causes, principle, maka_move, interval_days, due_date)
               VALUES (5, '20261009-190953', 'k2h1e14', 'quiz', 1, 2, '{"type":"dahai","tile":"1s"}', '理由', 1, 0, 1, '["shape"]', '原則', '5pr', 3, '2026-10-12'),
                      (9, '20261009-190953', 'k0h0e4', 'review', 10, 20, '{"type":"option","id":"pon"}', '理由2', 4, 2, 0, '[]', '', NULL, 1, '2026-10-10'),
                      (12, '20261009-190953', 'k0h0e4', 'review', 10, 20, '{"type":"option","id":"pon"}', '理由3', 4, 2, 0, '[]', '', NULL, 1, '2026-10-10');
               PRAGMA user_version = 2;"#,
        )
        .unwrap();
    }

    #[test]
    fn d4_a_version_2_file_gets_uids_without_changing_any_record() {
        let tmp = tempfile::tempdir().unwrap();
        let data = tmp.path().join("data");
        make_v2_file(&data);
        // 上げる前の中身（番号と中身）
        let before: Vec<(i64, String, i64)> = {
            let conn = Connection::open(study_path(&data)).unwrap();
            let mut st = conn
                .prepare("SELECT id, reason, answered_at FROM answers ORDER BY id")
                .unwrap();
            st.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
                .unwrap()
                .map(Result::unwrap)
                .collect()
        };
        let db = StudyDb::open(&data).unwrap();
        assert_eq!(db.schema_version().unwrap(), 3);
        let rows = db.list_answers().unwrap();
        let after: Vec<(i64, String, i64)> = rows
            .iter()
            .map(|r| (r.id, r.answer.reason.clone(), r.answer.answered_at))
            .collect();
        assert_eq!(before, after, "番号も中身も変わらない");
        assert_eq!(rows[0].answer.causes, vec!["shape"]);
        assert_eq!(rows[0].answer.maka_move.as_deref(), Some("5pr"));
        let uids: BTreeSet<String> = rows.iter().map(|r| r.uid.clone().unwrap()).collect();
        assert_eq!(uids.len(), 3, "同じ中身の答えも、別の uid になる");
        assert!(rows
            .iter()
            .all(|r| r.uid.as_deref().unwrap().starts_with('l')));
        // 次の記録は、番号が続き、新しい uid が付く
        drop(db);
        let mut db = StudyDb::open(&data).unwrap();
        let next = db
            .record_answer(sample("20261009-190953", "k0h0e9", 99))
            .unwrap();
        assert_eq!(next.id, 13);
        assert!(next.uid.as_deref().unwrap().starts_with('n'));
    }

    #[test]
    fn d4_two_copies_of_the_same_old_file_get_the_same_uids() {
        let tmp = tempfile::tempdir().unwrap();
        let (a, b) = (tmp.path().join("a"), tmp.path().join("b"));
        make_v2_file(&a);
        make_v2_file(&b);
        let uids = |dir: &Path| -> Vec<(i64, String)> {
            StudyDb::open(dir)
                .unwrap()
                .list_answers()
                .unwrap()
                .into_iter()
                .map(|r| (r.id, r.uid.unwrap()))
                .collect()
        };
        assert_eq!(uids(&a), uids(&b));
    }

    #[test]
    fn d4_migration_failure_leaves_the_version_2_file_as_it_was() {
        let tmp = tempfile::tempdir().unwrap();
        let data = tmp.path().join("data");
        make_v2_file(&data);
        {
            // answers_uid という名前の別の表があると、版 3 の索引を作れず、途中で止まる
            let conn = Connection::open(study_path(&data)).unwrap();
            conn.execute_batch("CREATE TABLE answers_uid (x);").unwrap();
        }
        assert!(StudyDb::open(&data).is_err());
        let conn = Connection::open(study_path(&data)).unwrap();
        let version: i64 = conn
            .pragma_query_value(None, "user_version", |r| r.get(0))
            .unwrap();
        assert_eq!(version, 2);
        let has_uid = conn.prepare("SELECT uid FROM answers LIMIT 1").is_ok();
        assert!(!has_uid, "半端な列が残っていない");
    }

    #[test]
    fn d4_answers_are_found_put_and_deleted_by_uid_and_the_local_id_stays_local() {
        let (_tmp, _data, mut db) = open();
        let row = db
            .record_answer(sample("20261009-190953", "k2h1e14", 1_000))
            .unwrap();
        let uid = row.uid.clone().unwrap();
        assert_eq!(db.answer_by_uid(&uid).unwrap(), Some(row.clone()));
        // 同じ uid で置くと、同じ行が置き換わる（番号は変わらない）
        let mut edited = row.answer.clone();
        edited.principle = "直した".to_string();
        db.put_answer_by_uid(&uid, &edited).unwrap();
        let after = db.answer_by_uid(&uid).unwrap().unwrap();
        assert_eq!(after.id, row.id);
        assert_eq!(after.answer.principle, "直した");
        // 別の端末から届いた答え: 新しい番号が付く
        db.put_answer_by_uid("nremote-1", &sample("20261009-190953", "k0h0e1", 2_000))
            .unwrap();
        let remote = db.answer_by_uid("nremote-1").unwrap().unwrap();
        assert!(remote.id > row.id);
        assert_eq!(db.list_answers().unwrap().len(), 2);
        // 正しくない値は断る
        let mut bad = edited.clone();
        bad.choice = json!("1s");
        assert!(db.put_answer_by_uid(&uid, &bad).is_err());
        assert!(db.put_answer_by_uid("bad uid!", &edited).is_err());
        // 消す
        assert!(db.delete_answer_by_uid(&uid).unwrap());
        assert!(!db.delete_answer_by_uid(&uid).unwrap());
        assert_eq!(db.list_answers().unwrap().len(), 1);
    }

    #[test]
    fn d4_a_daily_set_can_be_put_over_an_existing_one_and_deleted() {
        let (_tmp, _data, mut db) = open();
        let item = |key: &str| ProblemRef {
            session_id: "20261009-190953".to_string(),
            decision_key: key.to_string(),
        };
        db.save_daily_set("2026-10-12", &[item("k0h0e1"), item("k0h0e2")])
            .unwrap();
        // save_daily_set は、あっても入れ替えない。put_daily_set は、入れ替える（同期で届いた組）
        db.put_daily_set("2026-10-12", &[item("k1h0e1")]).unwrap();
        assert_eq!(
            db.daily_set("2026-10-12").unwrap(),
            Some(vec![item("k1h0e1")])
        );
        db.delete_daily_set("2026-10-12").unwrap();
        assert_eq!(db.daily_set("2026-10-12").unwrap(), None);
        assert!(db.put_daily_set("2026/10/12", &[]).is_err());
    }

    #[test]
    fn d4_replacing_everything_keeps_the_given_uids_and_decides_the_missing_ones_from_the_content()
    {
        let (_tmp, _dir, mut db) = open();
        let mut with_uid = AnswerRow {
            id: 3,
            uid: Some("nkeep-1".to_string()),
            answer: sample("20261009-190953", "k0h0e1", 1_000),
        };
        with_uid.answer.principle = "x".to_string();
        let without = AnswerRow {
            id: 4,
            uid: None,
            answer: sample("20261009-190953", "k0h0e2", 2_000),
        };
        db.replace_all(&[with_uid.clone(), without.clone()], &[], &[], || {
            Ok::<(), String>(())
        })
        .unwrap();
        let rows = db.list_answers().unwrap();
        assert_eq!(rows[0].uid.as_deref(), Some("nkeep-1"));
        assert_eq!(
            rows[1].uid,
            Some(uid::legacy_answer_uid(&without.answer, 0)),
            "uid の無い答えは、内容から決める"
        );
        // uid が重なるファイルは断る
        let clash = AnswerRow {
            id: 5,
            uid: Some("nkeep-1".to_string()),
            answer: sample("20261009-190953", "k0h0e3", 3_000),
        };
        let outcome = db.replace_all(&[with_uid, clash], &[], &[], || Ok::<(), String>(()));
        assert!(matches!(outcome, Err(ReplaceError::Study(_))));
    }

    // ---- D-2: 書き出し・読み込みの入口（list_daily_sets・replace_all） ----

    fn day_set(date: &str, items: &[(&str, &str)]) -> DailySetRecord {
        DailySetRecord {
            date: date.to_string(),
            items: items
                .iter()
                .map(|(session, key)| ProblemRef {
                    session_id: session.to_string(),
                    decision_key: key.to_string(),
                })
                .collect(),
        }
    }

    #[test]
    fn d2_the_days_sets_are_listed_by_date_and_in_their_order() {
        let (_tmp, _dir, mut db) = open();
        db.save_daily_set(
            "2026-10-12",
            &day_set(
                "",
                &[("20261009-190953", "k0h0e4"), ("20261009-190953", "k2h1e3")],
            )
            .items,
        )
        .unwrap();
        db.save_daily_set(
            "2026-10-11",
            &day_set("", &[("20261008-214000", "k1h0e9")]).items,
        )
        .unwrap();
        assert_eq!(
            db.list_daily_sets().unwrap(),
            vec![
                day_set("2026-10-11", &[("20261008-214000", "k1h0e9")]),
                day_set(
                    "2026-10-12",
                    &[("20261009-190953", "k0h0e4"), ("20261009-190953", "k2h1e3")]
                ),
            ]
        );
    }

    #[test]
    fn d2_replacing_everything_keeps_the_given_ids_and_restarts_the_numbering_after_them() {
        let (_tmp, _dir, mut db) = open();
        for n in 0..3 {
            db.record_answer(sample("20261009-190953", "k0h0e1", 1_000 + n))
                .unwrap();
        }
        let mut given = AnswerRow {
            id: 41,
            uid: Some("t-given-41".to_string()),
            answer: sample("20261009-190953", "k0h0e2", 5_000),
        };
        given.answer.causes = vec!["shape".to_string()];
        let sets = [day_set("2026-10-12", &[("20261009-190953", "k0h0e2")])];
        let weeks = [week("2026-10-05", stats(20.0, 2.5), "重点")];
        db.replace_all(std::slice::from_ref(&given), &sets, &weeks, || {
            Ok::<(), String>(())
        })
        .unwrap();
        assert_eq!(db.list_answers().unwrap(), vec![given]);
        assert_eq!(db.list_daily_sets().unwrap(), sets.to_vec());
        assert_eq!(db.list_weeks().unwrap(), weeks.to_vec());
        // 次の番号は、渡した最大の次（消した番号の続きではない）
        let next = db
            .record_answer(sample("20261009-190953", "k0h0e3", 6_000))
            .unwrap();
        assert_eq!(next.id, 42);
        // 空で置き換えると、すべて消え、番号も 1 から
        db.replace_all(&[], &[], &[], || Ok::<(), String>(()))
            .unwrap();
        assert!(db.list_answers().unwrap().is_empty());
        assert!(db.list_daily_sets().unwrap().is_empty());
        assert!(db.list_weeks().unwrap().is_empty());
        let first = db
            .record_answer(sample("20261009-190953", "k0h0e4", 7_000))
            .unwrap();
        assert_eq!(first.id, 1);
    }

    #[test]
    fn d2_replacing_is_all_or_nothing_when_a_value_is_refused_or_the_step_before_commit_fails() {
        let (_tmp, _dir, mut db) = open();
        db.record_answer(sample("20261009-190953", "k0h0e1", 1_000))
            .unwrap();
        db.set_week(week("2026-10-05", stats(20.0, 2.5), "元の重点"))
            .unwrap();
        let answers_before = db.list_answers().unwrap();
        let weeks_before = db.list_weeks().unwrap();

        let good = AnswerRow {
            id: 7,
            uid: None,
            answer: sample("20261009-190953", "k9h0e9", 9_000),
        };
        // 取引を確定する前の処理が失敗したら、書いた行も取り消す
        let failed = db.replace_all(std::slice::from_ref(&good), &[], &[], || {
            Err::<(), String>("入れ替えに失敗".to_string())
        });
        assert!(matches!(failed, Err(ReplaceError::Hook(ref m)) if m == "入れ替えに失敗"));
        assert_eq!(db.list_answers().unwrap(), answers_before);
        assert_eq!(db.list_weeks().unwrap(), weeks_before);

        // 値が 1 つでも正しくなければ、確かめる段階で断る（前処理も呼ばない）
        let mut bad = good.clone();
        bad.answer.reason = " ".to_string();
        let mut duplicate = good.clone();
        duplicate.id = 7;
        let not_called = std::cell::Cell::new(false);
        for (answers, sets, weeks) in [
            (vec![good.clone(), bad], vec![], vec![]),
            (vec![good.clone(), duplicate], vec![], vec![]),
            (
                vec![AnswerRow {
                    id: 0,
                    ..good.clone()
                }],
                vec![],
                vec![],
            ),
            (
                vec![good.clone()],
                vec![
                    day_set("2026-10-12", &[]),
                    day_set("2026-10-13", &[("a", "k0h0e1")]),
                ],
                vec![],
            ),
            (
                vec![good.clone()],
                vec![
                    day_set("2026-10-12", &[("20261009-190953", "k0h0e1")]),
                    day_set("2026-10-12", &[("20261009-190953", "k0h0e2")]),
                ],
                vec![],
            ),
            (
                vec![good.clone()],
                vec![],
                vec![week("2026-10-06", WeekStats::default(), "月曜ではない")],
            ),
        ] {
            let outcome = db.replace_all(&answers, &sets, &weeks, || {
                not_called.set(true);
                Ok::<(), String>(())
            });
            assert!(
                matches!(outcome, Err(ReplaceError::Study(_))),
                "{outcome:?}"
            );
        }
        assert!(!not_called.get());
        assert_eq!(db.list_answers().unwrap(), answers_before);
        assert_eq!(db.list_weeks().unwrap(), weeks_before);
    }
}
