//! Epsilon-Prism の macOS 版（Akagi 用の bot の bridge。F26）で半荘 1 つを解析し、Windows の版（Epsilon AI Reviewer）と同じ形の
//! 結果の文書（形の番号 7）を、本体が組み立てる。
//!
//! bridge（`serve`）は、1 つの席から見た局面を、牌譜の出来事 1 つずつ受け取り（`react`）、その席に判断があれば、合法手ごとの評価
//! （行動 ID・モデルの値・最善との差の損失・mjai の手の形）を返す。他家の伏せた牌は読まない（bridge は、自分の席の牌だけを使う）。
//! ここは、4 つの席について、牌譜の始めから終わりまでを送り（席ごとに `reset`）、判断を集めて文書にする:
//!
//! - 位置: 判断の `cause` は、bridge が判断を返した出来事の、牌譜（`mjai_log`）の添字。手順は、局ごとに `start_kyoku` から `end_kyoku` までの
//!   出来事を 1 つずつ書き、判断は、その `cause` の出来事のすぐ後に、席の順に書く（`cause` は直前の出来事なので、書かない）。
//!   最後の局の後の `end_game` も、最後の局の手順に足す（Windows の版と同じ）。
//! - 候補: `[行動 ID, 損失]`、鳴きと槓だけ `[行動 ID, 損失, 牌]`。並びは Epsilon の解析と同じ（損失の小さい順。同じ損失は、モデルが貪欲に選ぶ手が先、
//!   ほかは合法手の順）。リーチの宣言のあとの宣言牌の問い（`riichi_follow_up`）は書かない（Windows の版も、宣言牌はツモの判断の
//!   リーチ宣言つきの打牌の候補として持つ）。
//! - `chosen`: 牌譜の次の出来事から、その席が実際に選んだ手を探して、候補の位置を書く（見つからない判断には書かない）。
//! - `temperature`: bridge の `ready` が返す、モデルの表示の温度（v760 は 0.002）。画面は、損失からこの温度で確率（%）を作る。
//!
//! Epsilon の公式の再生（同じ版の bridge の `reference`）と、判断の位置・合法手・値が同じになることを、7 半荘で確かめた
//! （`tests/epsilon_engine.rs`）。ここは、プロセスを起こさない（起こすのは `runner`）。

use std::collections::BTreeMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Instant;

use flate2::write::GzEncoder;
use flate2::Compression;
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};

use super::analyze::{mjai_events, read_report, Context};
use super::batch::GameAnalyzer;
use super::error::EpsilonError;
use super::locate::{ModelInfo, ModelKey};
use super::result_file;

/// 書く結果の文書の形の番号（Epsilon AI Reviewer の現行の形）。
pub const FORMAT: u64 = 7;
/// 解析する人数。
const PLAYERS: usize = 4;
/// 行動 ID の最大（format 7。北抜き）。
const MAX_ACTION_ID: u64 = 372;
/// 4 人打ちのモデルの種類の名前（bridge の `variant`）。
const VARIANT_4P: &str = "TENHOU_4P";

/// 結果の文書の手順に書ける出来事の種類（format 7。`packages/engine/src/epsilon.ts` の `EVENT_KINDS_V7`）。
const EVENT_KINDS: [&str; 17] = [
    "start_kyoku",
    "tsumo",
    "dahai",
    "chi",
    "pon",
    "daiminkan",
    "ankan",
    "kakan",
    "reach",
    "reach_accepted",
    "dora",
    "hora",
    "ryukyoku",
    "end_kyoku",
    "end_game",
    "none",
    "kita",
];

/// 判断のあとで、実際の手を探すときに読み飛ばす、手でない出来事。
const PUBLIC_EVENTS: [&str; 2] = ["dora", "reach_accepted"];

/// bridge との 1 回のやり取り。本体では `runner::BridgeProcess`、試験では偽の bridge。
pub trait BridgeLink {
    /// 1 行の要求（`react`・`reset`）を送って、その答え（`id` の合う `reaction`・`reset_ok`）を待つ。
    /// `deadline` を過ぎたら `Timeout`、取り消されたら `Cancelled`。
    fn request(&mut self, request: Value, deadline: Instant) -> Result<Value, EpsilonError>;
}

/// bridge が返した、1 席の判断の候補 1 つ。
#[derive(Debug, Clone, PartialEq)]
struct Candidate {
    code: u64,
    loss: f64,
    reaction: Value,
}

/// bridge が返した、1 席の判断。
#[derive(Debug, Clone, PartialEq)]
struct Collected {
    seat: usize,
    /// 判断を返した出来事の、牌譜の添字。
    cause: usize,
    /// 合法手の順の候補。
    candidates: Vec<Candidate>,
    /// モデルが貪欲に選ぶ手（合法手の位置）。
    greedy: usize,
}

fn check(deadline: Instant, cancel: &AtomicBool) -> Result<(), EpsilonError> {
    if cancel.load(Ordering::SeqCst) {
        return Err(EpsilonError::Cancelled);
    }
    if Instant::now() >= deadline {
        return Err(EpsilonError::Timeout);
    }
    Ok(())
}

fn type_of(event: &Value) -> &str {
    event.get("type").and_then(Value::as_str).unwrap_or("")
}

fn actor_of(event: &Value) -> Option<u64> {
    event.get("actor").and_then(Value::as_u64)
}

/// 半荘が 4 人打ちか確かめる（`start_game` の名前と、局の始めの手牌の数）。
fn check_players(events: &[Value]) -> Result<(), EpsilonError> {
    let start = events
        .iter()
        .find(|e| type_of(e) == "start_game")
        .ok_or_else(|| EpsilonError::BadReport("start_game がありません".to_string()))?;
    let names = start.get("names").and_then(Value::as_array).map(Vec::len);
    let declared = start
        .get("num_players")
        .and_then(Value::as_u64)
        .map(|n| n as usize);
    let hands = events
        .iter()
        .filter(|e| type_of(e) == "start_kyoku")
        .map(|e| {
            e.get("tehais")
                .and_then(Value::as_array)
                .map_or(0, Vec::len)
        });
    let players = declared.or(names).unwrap_or(PLAYERS);
    if players != PLAYERS || hands.into_iter().any(|n| n != PLAYERS) {
        return Err(EpsilonError::BadReport(
            "Epsilon で解析できるのは、4 人打ちの半荘だけです".to_string(),
        ));
    }
    Ok(())
}

/// bridge に渡す出来事。`start_game` の `id`（bot の席を決める欄）は外す（席は `reset` で決める）。
fn prepared(event: &Value) -> Value {
    if type_of(event) != "start_game" {
        return event.clone();
    }
    let mut event = event.clone();
    if let Some(object) = event.as_object_mut() {
        object.remove("id");
    }
    event
}

/// bridge の答えの判断を読む。リーチの宣言のあとの宣言牌の問いは `None`。
fn read_decision(
    decision: &Value,
    seat: usize,
    cause: usize,
) -> Result<Option<Collected>, EpsilonError> {
    if decision.is_null() {
        return Ok(None);
    }
    if decision.get("riichi_follow_up").and_then(Value::as_bool) == Some(true) {
        return Ok(None);
    }
    let bad = |what: &str| EpsilonError::BadResult(format!("{cause} 番目の出来事の判断: {what}"));
    let rows = decision
        .get("candidates")
        .and_then(Value::as_array)
        .filter(|rows| !rows.is_empty())
        .ok_or_else(|| bad("候補がありません"))?;
    let mut candidates = Vec::with_capacity(rows.len());
    for row in rows {
        let code = row
            .get("code")
            .and_then(Value::as_u64)
            .filter(|code| *code <= MAX_ACTION_ID)
            .ok_or_else(|| bad("行動 ID がありません"))?;
        let loss = row
            .get("loss")
            .and_then(Value::as_f64)
            .filter(|loss| loss.is_finite())
            .ok_or_else(|| bad("損失がありません（価値を返さないモデル）"))?;
        let reaction = row.get("reaction").cloned().unwrap_or(Value::Null);
        candidates.push(Candidate {
            code,
            loss,
            reaction,
        });
    }
    let greedy = decision
        .get("greedy")
        .and_then(Value::as_u64)
        .map_or(0, |g| g as usize);
    Ok(Some(Collected {
        seat,
        cause,
        candidates,
        greedy,
    }))
}

/// 1 つの席について、牌譜の始めから終わりまでを bridge に送り、その席の判断を集める。
fn collect_seat(
    link: &mut dyn BridgeLink,
    events: &[Value],
    seat: usize,
    deadline: Instant,
    cancel: &AtomicBool,
) -> Result<Vec<Collected>, EpsilonError> {
    check(deadline, cancel)?;
    link.request(json!({ "op": "reset", "seat": seat }), deadline)?;
    let mut found = Vec::new();
    for (index, event) in events.iter().enumerate() {
        check(deadline, cancel)?;
        let reply = link.request(
            json!({ "op": "react", "id": index + 1, "events": [prepared(event)] }),
            deadline,
        )?;
        if let Some(error) = reply.get("error").and_then(Value::as_str) {
            let code = if reply.get("fatal").and_then(Value::as_bool) == Some(true) {
                "rule_mismatch"
            } else {
                "record"
            };
            return Err(EpsilonError::Rejected {
                code: code.to_string(),
                message: format!(
                    "席 {seat}・{index} 番目の出来事（{}）: {error}",
                    type_of(event)
                ),
            });
        }
        if let Some(decision) = reply.get("decision") {
            if let Some(collected) = read_decision(decision, seat, index)? {
                found.push(collected);
            }
        }
    }
    Ok(found)
}

// ---- 実際の手（chosen） ----

/// 行動 ID がリーチ宣言つきの打牌なら、そのツモ切りの印（打牌と同じ 74 通りの並び）。
fn riichi_tsumogiri(code: u64) -> Option<bool> {
    let offset = code.checked_sub(294).filter(|offset| *offset < 74)?;
    Some((34..68).contains(&offset) || offset >= 71)
}

fn sorted_tiles(value: Option<&Value>) -> Vec<String> {
    let mut tiles: Vec<String> = value
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|t| t.as_str().map(str::to_string))
        .collect();
    tiles.sort();
    tiles
}

/// 候補（bridge の手の形と行動 ID）が、実際の手と同じか（Akagi の bot の牌譜の検討と同じ決まり）。
fn same_action(candidate: &Candidate, actual: &Value) -> bool {
    let reaction = &candidate.reaction;
    let kind = type_of(reaction);
    if kind != type_of(actual) {
        return false;
    }
    let pai = |v: &Value| v.get("pai").and_then(Value::as_str).map(str::to_string);
    match kind {
        "dahai" => {
            pai(reaction) == pai(actual)
                && actual
                    .get("tsumogiri")
                    .and_then(Value::as_bool)
                    .is_none_or(|flag| {
                        reaction.get("tsumogiri").and_then(Value::as_bool) == Some(flag)
                    })
        }
        "reach" => {
            pai(reaction) == pai(actual)
                && actual
                    .get("tsumogiri")
                    .and_then(Value::as_bool)
                    .is_none_or(|flag| riichi_tsumogiri(candidate.code) == Some(flag))
        }
        "chi" | "pon" | "daiminkan" => {
            pai(reaction) == pai(actual)
                && sorted_tiles(reaction.get("consumed")) == sorted_tiles(actual.get("consumed"))
        }
        "ankan" => sorted_tiles(reaction.get("consumed")) == sorted_tiles(actual.get("consumed")),
        "kakan" => pai(reaction) == pai(actual),
        _ => true,
    }
}

/// 判断のあとの牌譜から、その席が実際に選んだ手（候補と比べられる形）を探す。分からなければ `None`。
fn actual_action(events: &[Value], decision: &Collected) -> Option<Value> {
    let seat = decision.seat as u64;
    let cause = events.get(decision.cause)?;
    let following = events.get(decision.cause + 1..)?;
    // 自分のツモ・鳴きのあとは自分の手番、他家の打牌・加槓・北抜きのあとは応答
    let own_turn = actor_of(cause) == Some(seat);
    if own_turn {
        for (k, event) in following.iter().enumerate() {
            let kind = type_of(event);
            if PUBLIC_EVENTS.contains(&kind) {
                continue;
            }
            if kind == "ryukyoku" && k == 0 {
                return Some(json!({ "type": "ryukyoku" }));
            }
            if actor_of(event) != Some(seat) {
                return None;
            }
            return match kind {
                "reach" => following[k + 1..]
                    .iter()
                    .find(|e| type_of(e) == "dahai" && actor_of(e) == Some(seat))
                    .map(|dahai| {
                        json!({ "type": "reach", "pai": dahai.get("pai"), "tsumogiri": dahai.get("tsumogiri") })
                    }),
                "hora" => Some(json!({ "type": "hora" })),
                "dahai" | "ankan" | "kakan" | "kita" => Some(event.clone()),
                _ => None,
            };
        }
        return None;
    }
    for event in following {
        let kind = type_of(event);
        if PUBLIC_EVENTS.contains(&kind) {
            continue;
        }
        match kind {
            "chi" | "pon" | "daiminkan" => {
                if actor_of(event) == Some(seat) {
                    return Some(event.clone());
                }
                // 下家のチーより、自分の鳴きのほうが先。チーが通ったなら、自分は見送った
                return (kind == "chi").then(|| json!({ "type": "none" }));
            }
            "hora" => {
                if actor_of(event) == Some(seat) {
                    return Some(json!({ "type": "hora" }));
                }
                // 他家のロン。自分もロンした（ダブロン）かは、続きを見る
            }
            "end_kyoku" => return None,
            _ => return Some(json!({ "type": "none" })),
        }
    }
    None
}

/// 候補の中の、実際の手の位置（合法手の順）。
fn chosen_index(events: &[Value], decision: &Collected) -> Option<usize> {
    let actual = actual_action(events, decision)?;
    let hits: Vec<usize> = decision
        .candidates
        .iter()
        .enumerate()
        .filter(|(_, c)| same_action(c, &actual))
        .map(|(i, _)| i)
        .collect();
    hits.first().copied()
}

// ---- 文書 ----

/// 候補の表示の順（Epsilon の解析と同じ）: 損失の小さい順。同じ損失は、貪欲に選ぶ手を先に、ほかは合法手の順。
fn display_order(decision: &Collected) -> Vec<usize> {
    let mut order: Vec<usize> = (0..decision.candidates.len()).collect();
    order.sort_by(|&a, &b| {
        let (la, lb) = (decision.candidates[a].loss, decision.candidates[b].loss);
        la.total_cmp(&lb)
            .then_with(|| (a != decision.greedy).cmp(&(b != decision.greedy)))
            .then_with(|| a.cmp(&b))
    });
    order
}

/// 牌の並べ方（萬・筒・索・字の順、同じ数では赤が後）。
fn tile_order(tile: &str) -> (u8, u8, bool) {
    let honors = ["E", "S", "W", "N", "P", "F", "C"];
    if let Some(at) = honors.iter().position(|h| *h == tile) {
        return (3, at as u8, false);
    }
    let bytes = tile.as_bytes();
    let number = bytes.first().map_or(0, |b| b.saturating_sub(b'0'));
    let suit = match bytes.get(1) {
        Some(b'm') => 0,
        Some(b'p') => 1,
        Some(b's') => 2,
        _ => 4,
    };
    (suit, number, tile.ends_with('r'))
}

/// 鳴きと槓の候補の牌（鳴いた牌を含む 3 枚か、槓の 4 枚）。ほかの手は `None`。
fn candidate_tiles(candidate: &Candidate) -> Option<Vec<String>> {
    let reaction = &candidate.reaction;
    let mut tiles = match candidate.code {
        // チー・ポン・大明槓: 手から出す牌と、鳴いた牌
        74..=225 | 260..=293 => {
            let mut tiles = sorted_tiles(reaction.get("consumed"));
            tiles.extend(
                reaction
                    .get("pai")
                    .and_then(Value::as_str)
                    .map(str::to_string),
            );
            tiles
        }
        // 暗槓: 4 枚
        226..=259 => sorted_tiles(reaction.get("consumed")),
        _ => return None,
    };
    tiles.sort_by_key(|tile| tile_order(tile));
    Some(tiles)
}

fn decision_step(events: &[Value], decision: &Collected) -> Value {
    let order = display_order(decision);
    let rows: Vec<Value> = order
        .iter()
        .map(|&index| {
            let candidate = &decision.candidates[index];
            match candidate_tiles(candidate) {
                Some(tiles) => json!([candidate.code, candidate.loss, tiles]),
                None => json!([candidate.code, candidate.loss]),
            }
        })
        .collect();
    let mut step = Map::new();
    step.insert("seat".to_string(), json!(decision.seat));
    step.insert("candidates".to_string(), Value::Array(rows));
    if let Some(chosen) = chosen_index(events, decision) {
        if let Some(position) = order.iter().position(|&index| index == chosen) {
            step.insert("chosen".to_string(), json!(position));
        }
    }
    Value::Object(step)
}

fn event_step(event: &Value) -> Value {
    let mut step = Map::new();
    step.insert("event".to_string(), json!(type_of(event)));
    if let Some(actor) = event.get("actor").and_then(Value::as_i64) {
        step.insert("actor".to_string(), json!(actor));
    }
    Value::Object(step)
}

/// 局の始め（`start_kyoku`）から、局の番号（東 1 局が 0）・本場・親を読む。
fn round_head(event: &Value, index: usize) -> Result<Map<String, Value>, EpsilonError> {
    let bad = |what: &str| {
        EpsilonError::BadReport(format!("{index} 番目の start_kyoku に {what} がありません"))
    };
    let wind = match event.get("bakaze").and_then(Value::as_str) {
        Some("E") => 0,
        Some("S") => 1,
        Some("W") => 2,
        Some("N") => 3,
        _ => return Err(bad("場風")),
    };
    let kyoku = event
        .get("kyoku")
        .and_then(Value::as_u64)
        .filter(|k| (1..=4).contains(k))
        .ok_or_else(|| bad("局"))?;
    let honba = event.get("honba").and_then(Value::as_u64).unwrap_or(0);
    let dealer = event
        .get("oya")
        .and_then(Value::as_u64)
        .unwrap_or(kyoku - 1);
    let mut head = Map::new();
    head.insert("roundIndex".to_string(), json!(wind * 4 + kyoku - 1));
    head.insert("honba".to_string(), json!(honba));
    head.insert("dealer".to_string(), json!(dealer));
    head.insert("firstEvent".to_string(), json!(index));
    Ok(head)
}

/// 集めた判断から、結果の文書（形の番号 7）を組み立てる。`created_at` は作った時刻（ISO-8601、UTC）。
fn build_document(
    events: &[Value],
    decisions: &[Collected],
    model: &ModelInfo,
    temperature: f64,
    created_at: &str,
) -> Result<Value, EpsilonError> {
    let mut by_cause: BTreeMap<usize, Vec<&Collected>> = BTreeMap::new();
    for decision in decisions {
        by_cause.entry(decision.cause).or_default().push(decision);
    }
    let mut rounds: Vec<Value> = Vec::new();
    // いま書いている局（頭と手順）
    let mut current: Option<(Map<String, Value>, Vec<Value>)> = None;
    let mut last_end: Option<usize> = None;
    for (index, event) in events.iter().enumerate() {
        let kind = type_of(event);
        if kind == "start_kyoku" {
            if let Some((head, steps)) = current.take() {
                rounds.push(close_round(head, steps));
            }
            current = Some((round_head(event, index)?, Vec::new()));
        }
        if kind == "end_game" && current.is_none() && last_end == index.checked_sub(1) {
            // 最後の局のすぐ後の end_game は、最後の局の手順に足す
            if let Some(Value::Object(round)) = rounds.last_mut() {
                if let Some(Value::Array(steps)) = round.get_mut("steps") {
                    steps.push(event_step(event));
                }
            }
            continue;
        }
        let Some((_, steps)) = current.as_mut() else {
            continue;
        };
        if !EVENT_KINDS.contains(&kind) {
            return Err(EpsilonError::BadReport(format!(
                "{index} 番目の出来事の種類（{kind}）を、Epsilon の結果に書けません"
            )));
        }
        steps.push(event_step(event));
        if let Some(found) = by_cause.get(&index) {
            let mut found = found.clone();
            found.sort_by_key(|d| d.seat);
            steps.extend(found.iter().map(|d| decision_step(events, d)));
        }
        if kind == "end_kyoku" {
            if let Some((head, steps)) = current.take() {
                rounds.push(close_round(head, steps));
            }
            last_end = Some(index);
        }
    }
    if let Some((head, steps)) = current.take() {
        rounds.push(close_round(head, steps));
    }
    if rounds.is_empty() {
        return Err(EpsilonError::BadReport("局がありません".to_string()));
    }
    let names: Vec<Value> = events
        .iter()
        .find(|e| type_of(e) == "start_game")
        .and_then(|e| e.get("names"))
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut hasher = Sha256::new();
    hasher.update(created_at.as_bytes());
    hasher.update(model.key.text().as_bytes());
    hasher.update(serde_json::to_vec(events).unwrap_or_default());
    let digest: String = hasher
        .finalize()
        .iter()
        .take(16)
        .map(|b| format!("{b:02x}"))
        .collect();
    Ok(json!({
        "format": FORMAT,
        "resultId": format!("jr-{digest}"),
        "createdAt": created_at,
        "model": {
            "modelId": model.key.model_id,
            "revision": model.key.revision,
            "displayName": model.display_name,
            "version": model.version,
        },
        "record": {
            "source": "mjai",
            "names": names,
            "roundCount": rounds.len(),
        },
        "producer": "jantama-reviewer (epsilon-prism-akagi bridge)",
        "rounds": rounds,
        "temperature": temperature,
    }))
}

fn close_round(mut head: Map<String, Value>, steps: Vec<Value>) -> Value {
    head.insert("steps".to_string(), Value::Array(steps));
    Value::Object(head)
}

/// 半荘 1 つ（牌譜の出来事の並び）を bridge で解析して、結果の文書を返す。
pub fn analyze_events(
    link: &mut dyn BridgeLink,
    events: &[Value],
    model: &ModelInfo,
    temperature: f64,
    deadline: Instant,
    cancel: &AtomicBool,
) -> Result<Value, EpsilonError> {
    check_players(events)?;
    let mut decisions = Vec::new();
    for seat in 0..PLAYERS {
        decisions.extend(collect_seat(link, events, seat, deadline, cancel)?);
    }
    let created_at = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    build_document(events, &decisions, model, temperature, &created_at)
}

/// bridge で半荘を解析するもの（`GameAnalyzer`）。モデルは、bridge を起こすときに読ませた 1 つ。
pub struct BridgeAnalyzer<L: BridgeLink> {
    link: L,
    model: ModelInfo,
    temperature: f64,
}

impl<L: BridgeLink> BridgeAnalyzer<L> {
    /// 起こした bridge の `ready`（読み込んだモデルの種類と表示の温度）を確かめる。4 人打ちのモデルで、温度があるときだけ使える。
    pub fn new(link: L, model: ModelInfo, ready: &Value) -> Result<Self, EpsilonError> {
        let info = ready.get("model").unwrap_or(&Value::Null);
        let variant = info.get("variant").and_then(Value::as_str).unwrap_or("");
        if variant != VARIANT_4P {
            return Err(EpsilonError::Unavailable(format!(
                "Epsilon-Prism の bot が読み込んだモデル（{}）は、4 人打ちのモデルではありません（{variant}）",
                model.key.text()
            )));
        }
        let temperature = info
            .get("display_temperature")
            .and_then(Value::as_f64)
            .filter(|t| t.is_finite() && *t > 0.0)
            .ok_or_else(|| {
                EpsilonError::Unavailable(format!(
                    "Epsilon-Prism の bot のモデル（{}）に、表示の温度がありません",
                    model.key.text()
                ))
            })?;
        Ok(BridgeAnalyzer {
            link,
            model,
            temperature,
        })
    }

    /// 使っている bridge（試験用）。
    pub fn link(&mut self) -> &mut L {
        &mut self.link
    }
}

fn gzip(bytes: &[u8]) -> Result<Vec<u8>, EpsilonError> {
    let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
    encoder
        .write_all(bytes)
        .and_then(|_| encoder.finish())
        .map_err(|e| EpsilonError::Io(format!("結果を gzip にできません（{e}）")))
}

impl<L: BridgeLink> GameAnalyzer for BridgeAnalyzer<L> {
    fn check_model(&mut self, model: &ModelKey) -> Result<(), EpsilonError> {
        if *model == self.model.key {
            Ok(())
        } else {
            Err(EpsilonError::Unavailable(format!(
                "Epsilon-Prism の bot が読み込んだモデルは {} で、{} ではありません",
                self.model.key.text(),
                model.text()
            )))
        }
    }

    fn analyze(
        &mut self,
        ctx: &Context<'_>,
        session_id: &str,
        session_dir: &Path,
    ) -> Result<PathBuf, EpsilonError> {
        let report = read_report(session_id, session_dir)?;
        let events = mjai_events(&report)?;
        let deadline = Instant::now() + ctx.timeout;
        let doc = analyze_events(
            &mut self.link,
            &events,
            &self.model,
            self.temperature,
            deadline,
            ctx.cancel,
        )?;
        let text = serde_json::to_vec(&doc)
            .map_err(|e| EpsilonError::BadResult(format!("文書を書けません（{e}）")))?;
        result_file::save(session_dir, ctx.model, &gzip(&text)?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    /// 判断を返す場所（席, 牌譜の添字）と、その判断。
    type Script = Vec<((usize, usize), Value)>;

    /// 決まった判断を返す、偽の bridge。受け取った要求を覚える。
    struct FakeBridge {
        script: Script,
        seat: Option<usize>,
        requests: Vec<Value>,
        /// この添字の `react` に、`error` を返す（`fatal` も付けるか）。
        fail_at: Option<(usize, bool)>,
    }

    impl FakeBridge {
        fn new(script: Script) -> Self {
            FakeBridge {
                script,
                seat: None,
                requests: Vec::new(),
                fail_at: None,
            }
        }
    }

    impl BridgeLink for FakeBridge {
        fn request(&mut self, request: Value, _deadline: Instant) -> Result<Value, EpsilonError> {
            self.requests.push(request.clone());
            if request["op"] == "reset" {
                self.seat = Some(request["seat"].as_u64().unwrap() as usize);
                return Ok(json!({"op": "reset_ok"}));
            }
            let index = request["id"].as_u64().unwrap() as usize - 1;
            if let Some((at, fatal)) = self.fail_at {
                if at == index {
                    return Ok(
                        json!({"op": "reaction", "id": index + 1, "error": "desynchronised", "fatal": fatal}),
                    );
                }
            }
            let seat = self.seat.expect("reset のあと");
            let decision = self
                .script
                .iter()
                .find(|((s, i), _)| *s == seat && *i == index)
                .map(|(_, d)| d.clone())
                .unwrap_or(Value::Null);
            Ok(
                json!({"op": "reaction", "id": index + 1, "action": {"type": "none"}, "decision": decision}),
            )
        }
    }

    fn model() -> ModelInfo {
        ModelInfo {
            key: ModelKey {
                model_id: "epsilon-prism".into(),
                revision: "v760".into(),
            },
            display_name: "Epsilon-Prism".into(),
            version: "v760".into(),
            sha256: String::new(),
            dir: Some("models/epsilon-prism-v760".into()),
        }
    }

    fn hand() -> Value {
        json!(["1m", "2m", "3m", "4m", "5m", "6m", "7m", "8m", "9m", "1p", "2p", "3p", "E"])
    }

    /// 1 局の小さな半荘。0 がツモって打ち、1 がツモって 3p を打ち、2 がポンして打つ。
    fn game() -> Vec<Value> {
        vec![
            json!({"type": "start_game", "names": ["A", "B", "C", "D"], "id": 3}),
            json!({"type": "start_kyoku", "bakaze": "S", "kyoku": 2, "honba": 1, "kyotaku": 0, "oya": 1, "dora_marker": "1s",
                   "scores": [25000, 25000, 25000, 25000], "tehais": [hand(), hand(), hand(), hand()]}),
            json!({"type": "tsumo", "actor": 1, "pai": "W"}),
            json!({"type": "dahai", "actor": 1, "pai": "W", "tsumogiri": true}),
            json!({"type": "tsumo", "actor": 2, "pai": "3p"}),
            json!({"type": "dahai", "actor": 2, "pai": "3p", "tsumogiri": true}),
            json!({"type": "pon", "actor": 0, "target": 2, "pai": "3p", "consumed": ["3p", "3p"]}),
            json!({"type": "dahai", "actor": 0, "pai": "E", "tsumogiri": false}),
            json!({"type": "ryukyoku", "deltas": [0, 0, 0, 0]}),
            json!({"type": "end_kyoku"}),
            json!({"type": "end_game"}),
        ]
    }

    fn dahai(code: u64, pai: &str, tsumogiri: bool, loss: f64) -> Value {
        json!({"code": code, "loss": loss, "value": -loss, "reaction": {"type": "dahai", "actor": 1, "pai": pai, "tsumogiri": tsumogiri}})
    }

    fn script() -> Script {
        vec![
            // 1 のツモの判断: W のツモ切り（損失 0）と、手出しの E（損失 0.003）と、同じ損失 0 の 1m（貪欲に選ぶのは 1m）
            (
                (1, 2),
                json!({"seat": 1, "kind": "TURN", "greedy": 2, "riichi_follow_up": false, "candidates": [
                    dahai(27, "E", false, 0.003), dahai(64, "W", true, 0.0), dahai(0, "1m", false, 0.0)]}),
            ),
            // 0 の、2 の 3p への応答: ポン（損失 0）と見送り
            (
                (0, 5),
                json!({"seat": 0, "kind": "RESPONSE", "greedy": 0, "riichi_follow_up": false, "candidates": [
                    {"code": 165, "loss": 0.0, "reaction": {"type": "pon", "actor": 0, "target": 2, "pai": "3p", "consumed": ["3p", "3p"]}},
                    {"code": 370, "loss": 0.0123, "reaction": {"type": "none"}}]}),
            ),
            // 0 の、ポンのあとの打牌
            (
                (0, 6),
                json!({"seat": 0, "kind": "POST_CALL_DAHAI", "greedy": 0, "riichi_follow_up": false, "candidates": [
                    dahai(27, "E", false, 0.0)]}),
            ),
            // 3 の、リーチの宣言のあとの宣言牌の問い（書かない）
            (
                (3, 5),
                json!({"seat": 3, "kind": "TURN", "greedy": 0, "riichi_follow_up": true, "candidates": [
                    dahai(5, "6m", false, 0.0)]}),
            ),
        ]
    }

    fn run(link: &mut FakeBridge, events: &[Value]) -> Result<Value, EpsilonError> {
        analyze_events(
            link,
            events,
            &model(),
            0.002,
            Instant::now() + Duration::from_secs(60),
            &AtomicBool::new(false),
        )
    }

    #[test]
    fn the_document_has_the_windows_shape_with_decisions_after_their_cause() {
        let mut link = FakeBridge::new(script());
        let doc = run(&mut link, &game()).unwrap();
        assert_eq!(doc["format"], 7);
        assert_eq!(
            doc["model"],
            json!({"modelId": "epsilon-prism", "revision": "v760", "displayName": "Epsilon-Prism", "version": "v760"})
        );
        assert_eq!(doc["temperature"], 0.002);
        assert_eq!(doc["record"]["names"], json!(["A", "B", "C", "D"]));
        assert_eq!(doc["record"]["roundCount"], 1);
        assert!(doc["resultId"].as_str().unwrap().starts_with("jr-"));
        assert!(doc["createdAt"].as_str().unwrap().ends_with('Z'));
        let round = &doc["rounds"][0];
        // 南 2 局 1 本場。局の最初の出来事は、牌譜の 1 番目
        assert_eq!(round["roundIndex"], 5);
        assert_eq!(round["honba"], 1);
        assert_eq!(round["dealer"], 1);
        assert_eq!(round["firstEvent"], 1);
        let steps: Vec<String> = round["steps"]
            .as_array()
            .unwrap()
            .iter()
            .map(|step| match step.get("event") {
                Some(event) => event.as_str().unwrap().to_string(),
                None => format!("seat{}", step["seat"]),
            })
            .collect();
        assert_eq!(
            steps,
            [
                "start_kyoku",
                "tsumo",
                "seat1",
                "dahai",
                "tsumo",
                "dahai",
                "seat0",
                "pon",
                "seat0",
                "dahai",
                "ryukyoku",
                "end_kyoku",
                "end_game",
            ]
        );
        // 席を持つ出来事にだけ actor。判断に cause・resolve は書かない（直前の出来事）
        assert_eq!(round["steps"][1], json!({"event": "tsumo", "actor": 1}));
        assert_eq!(round["steps"][0], json!({"event": "start_kyoku"}));
        assert!(round["steps"][2].get("cause").is_none());
    }

    #[test]
    fn candidates_are_ordered_by_loss_with_the_greedy_move_first_and_calls_carry_their_tiles() {
        let mut link = FakeBridge::new(script());
        let doc = run(&mut link, &game()).unwrap();
        let steps = doc["rounds"][0]["steps"].as_array().unwrap();
        // 損失 0 の 2 つは、貪欲に選ぶ 1m（合法手の 3 番目）が先。実際の手は W のツモ切り（並びの 2 番目）
        assert_eq!(
            steps[2],
            json!({"seat": 1, "candidates": [[0, 0.0], [64, 0.0], [27, 0.003]], "chosen": 1})
        );
        // ポンは、鳴いた牌を含む 3 枚。実際にポンした
        assert_eq!(
            steps[6],
            json!({"seat": 0, "candidates": [[165, 0.0, ["3p", "3p", "3p"]], [370, 0.0123]], "chosen": 0})
        );
        assert_eq!(
            steps[8],
            json!({"seat": 0, "candidates": [[27, 0.0]], "chosen": 0})
        );
    }

    #[test]
    fn every_seat_is_reset_and_fed_the_whole_record_without_the_start_game_id() {
        let mut link = FakeBridge::new(script());
        run(&mut link, &game()).unwrap();
        let resets: Vec<u64> = link
            .requests
            .iter()
            .filter(|r| r["op"] == "reset")
            .map(|r| r["seat"].as_u64().unwrap())
            .collect();
        assert_eq!(resets, [0, 1, 2, 3]);
        let reacts: Vec<&Value> = link
            .requests
            .iter()
            .filter(|r| r["op"] == "react")
            .collect();
        assert_eq!(reacts.len(), 4 * game().len());
        // 1 つずつ送る。start_game の id（席を決める欄）は外す
        assert!(reacts
            .iter()
            .all(|r| r["events"].as_array().unwrap().len() == 1));
        assert_eq!(
            reacts[0]["events"][0],
            json!({"type": "start_game", "names": ["A", "B", "C", "D"]})
        );
        assert_eq!(reacts[2]["events"][0], game()[2]);
    }

    #[test]
    fn a_bridge_error_fails_the_game_and_names_the_event() {
        let mut link = FakeBridge::new(script());
        link.fail_at = Some((4, false));
        let error = run(&mut link, &game()).unwrap_err();
        let EpsilonError::Rejected { code, message } = &error else {
            panic!("{error:?}");
        };
        assert_eq!(code, "record");
        assert!(message.contains("4 番目の出来事（tsumo）"), "{message}");
        assert!(!error.is_fatal(), "bot はそのまま次の半荘に使える");
        let mut link = FakeBridge::new(script());
        link.fail_at = Some((0, true));
        assert!(matches!(
            run(&mut link, &game()).unwrap_err(),
            EpsilonError::Rejected { code, .. } if code == "rule_mismatch"
        ));
    }

    #[test]
    fn only_four_player_games_are_sent_and_unknown_events_are_refused() {
        let mut three = game();
        three[0] = json!({"type": "start_game", "names": ["A", "B", "C"]});
        let mut link = FakeBridge::new(script());
        assert!(matches!(
            run(&mut link, &three).unwrap_err(),
            EpsilonError::BadReport(reason) if reason.contains("4 人打ち")
        ));
        assert!(link.requests.is_empty(), "bot には何も送らない");
        let mut odd = game();
        odd.insert(4, json!({"type": "nukidora", "actor": 2}));
        let mut link = FakeBridge::new(Vec::new());
        assert!(matches!(
            run(&mut link, &odd).unwrap_err(),
            EpsilonError::BadReport(reason) if reason.contains("nukidora")
        ));
    }

    #[test]
    fn cancelling_and_running_out_of_time_stop_the_game() {
        let mut link = FakeBridge::new(script());
        let cancelled = analyze_events(
            &mut link,
            &game(),
            &model(),
            0.002,
            Instant::now() + Duration::from_secs(60),
            &AtomicBool::new(true),
        );
        assert_eq!(cancelled.unwrap_err(), EpsilonError::Cancelled);
        let late = analyze_events(
            &mut link,
            &game(),
            &model(),
            0.002,
            Instant::now() - Duration::from_millis(1),
            &AtomicBool::new(false),
        );
        assert_eq!(late.unwrap_err(), EpsilonError::Timeout);
    }

    #[test]
    fn a_decision_without_values_is_a_bad_result() {
        let mut script = script();
        script[0].1["candidates"][0]
            .as_object_mut()
            .unwrap()
            .remove("loss");
        let mut link = FakeBridge::new(script);
        assert!(matches!(
            run(&mut link, &game()).unwrap_err(),
            EpsilonError::BadResult(reason) if reason.contains("損失")
        ));
    }

    #[test]
    fn the_actual_move_is_found_for_riichi_ron_kyushu_and_a_pass() {
        let base = Collected {
            seat: 1,
            cause: 0,
            candidates: Vec::new(),
            greedy: 0,
        };
        let events = vec![
            json!({"type": "tsumo", "actor": 1, "pai": "5m"}),
            json!({"type": "reach", "actor": 1}),
            json!({"type": "dahai", "actor": 1, "pai": "5m", "tsumogiri": true}),
            json!({"type": "reach_accepted", "actor": 1}),
            json!({"type": "tsumo", "actor": 2, "pai": "1s"}),
        ];
        // リーチ: 宣言牌の打牌とツモ切りの印で、リーチ宣言つきの打牌の候補を選ぶ（5m のツモ切りは 294 + 34 + 4）
        let riichi = Collected {
            candidates: vec![
                Candidate {
                    code: 294 + 4,
                    loss: 0.0,
                    reaction: json!({"type": "reach", "actor": 1, "pai": "5m"}),
                },
                Candidate {
                    code: 294 + 38,
                    loss: 0.0,
                    reaction: json!({"type": "reach", "actor": 1, "pai": "5m"}),
                },
            ],
            ..base.clone()
        };
        assert_eq!(chosen_index(&events, &riichi), Some(1));
        // 他家（1）の宣言牌への、2 の応答: リーチの成立を読み飛ばし、ツモが来たので見送り
        let pass = Collected {
            seat: 2,
            cause: 2,
            candidates: vec![
                Candidate {
                    code: 369,
                    loss: 0.0,
                    reaction: json!({"type": "hora", "actor": 2, "target": 1}),
                },
                Candidate {
                    code: 370,
                    loss: 0.0,
                    reaction: json!({"type": "none"}),
                },
            ],
            greedy: 0,
        };
        assert_eq!(chosen_index(&events, &pass), Some(1));
        // ロン（ダブロンの 2 人目も）
        let ron = vec![
            json!({"type": "dahai", "actor": 1, "pai": "5m", "tsumogiri": true}),
            json!({"type": "hora", "actor": 3, "target": 1}),
            json!({"type": "hora", "actor": 2, "target": 1}),
            json!({"type": "end_kyoku"}),
        ];
        assert_eq!(
            chosen_index(
                &ron,
                &Collected {
                    cause: 0,
                    ..pass.clone()
                }
            ),
            Some(0)
        );
        // 他家のロンだけで局が終われば、自分の手は分からない
        let other = vec![ron[0].clone(), ron[1].clone(), ron[3].clone()];
        assert_eq!(
            chosen_index(
                &other,
                &Collected {
                    cause: 0,
                    ..pass.clone()
                }
            ),
            None
        );
        // 九種九牌
        let kyushu = vec![
            json!({"type": "tsumo", "actor": 1, "pai": "N"}),
            json!({"type": "ryukyoku"}),
        ];
        let abort = Collected {
            candidates: vec![
                Candidate {
                    code: 30,
                    loss: 0.01,
                    reaction: json!({"type": "dahai", "actor": 1, "pai": "N", "tsumogiri": true}),
                },
                Candidate {
                    code: 371,
                    loss: 0.0,
                    reaction: json!({"type": "ryukyoku"}),
                },
            ],
            ..base
        };
        assert_eq!(chosen_index(&kyushu, &abort), Some(1));
    }

    #[test]
    fn the_analyzer_needs_a_four_player_model_with_a_temperature_and_checks_the_model() {
        let ready = |variant: &str, temperature: Value| json!({"op": "ready", "model": {"variant": variant, "display_temperature": temperature}});
        assert!(matches!(
            BridgeAnalyzer::new(
                FakeBridge::new(Vec::new()),
                model(),
                &ready("TENHOU_3P", json!(0.002))
            ),
            Err(EpsilonError::Unavailable(_))
        ));
        assert!(matches!(
            BridgeAnalyzer::new(
                FakeBridge::new(Vec::new()),
                model(),
                &ready("TENHOU_4P", Value::Null)
            ),
            Err(EpsilonError::Unavailable(_))
        ));
        let mut analyzer = BridgeAnalyzer::new(
            FakeBridge::new(script()),
            model(),
            &ready("TENHOU_4P", json!(0.002)),
        )
        .unwrap();
        assert!(analyzer.check_model(&model().key).is_ok());
        let other = ModelKey {
            model_id: "epsilon-prism".into(),
            revision: "v761".into(),
        };
        assert!(matches!(
            analyzer.check_model(&other),
            Err(EpsilonError::Unavailable(_))
        ));
    }

    #[test]
    fn the_analyzer_saves_a_valid_result_and_reports_a_missing_report() {
        let tmp = tempfile::tempdir().unwrap();
        let session = tmp.path().join("20261209-120000");
        fs_write_report(&session, &game());
        let ready =
            json!({"op": "ready", "model": {"variant": "TENHOU_4P", "display_temperature": 0.002}});
        let mut analyzer = BridgeAnalyzer::new(FakeBridge::new(script()), model(), &ready).unwrap();
        let cancel = AtomicBool::new(false);
        let key = model().key;
        let ctx = Context {
            model: &key,
            work_dir: &tmp.path().join("input"),
            timeout: Duration::from_secs(60),
            poll: Duration::from_millis(1),
            cancel: &cancel,
        };
        let saved = analyzer.analyze(&ctx, "20261209-120000", &session).unwrap();
        assert_eq!(saved, result_file::result_path(&session, &key));
        let stored = result_file::read(&session, Some(&key)).unwrap().unwrap();
        let doc: Value = serde_json::from_str(&stored.text).unwrap();
        assert_eq!(doc["rounds"][0]["steps"][2]["seat"], 1);
        // 一時の牌譜は作らない
        assert!(!tmp.path().join("input").exists());
        let empty = tmp.path().join("20261209-130000");
        std::fs::create_dir_all(&empty).unwrap();
        assert_eq!(
            analyzer
                .analyze(&ctx, "20261209-130000", &empty)
                .unwrap_err(),
            EpsilonError::NoReport("20261209-130000".into())
        );
        assert!(analyzer.link().requests.len() > 4);
    }

    fn fs_write_report(session: &Path, events: &[Value]) {
        std::fs::create_dir_all(session).unwrap();
        std::fs::write(
            session.join(crate::store::REPORT_FILE),
            json!({"mjai_log": events, "player_id": 0}).to_string(),
        )
        .unwrap();
    }
}
