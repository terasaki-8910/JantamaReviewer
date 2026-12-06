/**
 * Epsilon-Prism の解析結果（Epsilon AI Reviewer の結果文書）の読み取りと、JantamaReviewer の判断（`Decision`）への当てはめ（F26。確認シート 18 回目で承認）。
 *
 * 結果文書は、インストール済みの Epsilon AI Reviewer の解析エンジンが書き（本体の Rust が、エンジンの返したままの gzip で保存する）、
 * 画面は gunzip した文字（Rust の `read_epsilon_result`）をここに渡す。ここは、純粋な計算だけ（ファイル・gzip・時計には触れない）。
 * 文書の形（format 6 と 7。7 が現行の先頭）の元は、Epsilon AI Reviewer の `protocol/result.ts`。
 *
 * - 読み取り: `readEpsilonResultV6` / `readEpsilonResultV7`（形の番号ごとに 1 つ）と、番号で振り分ける `readEpsilonResult` / `readEpsilonResultText`。
 *   使う項目だけを検査し、局面の差分（`start`・`delta`）は読まない。ほかの形の番号は、理由つきで断る。
 * - 位置: `rounds[].firstEvent` は、その局の `start_kyoku` の `mjai_log` の添字（`start_game` が 0）。`event` を持つ手順は 1 つずつ続く添字を取り、
 *   `seat` を持つ手順（判断）の cause は「直前の出来事の添字」（明示の `cause` があればそれ）。
 * - 当てはめ: `alignEpsilon` は、取り込んだ半荘（`ImportedGame`）の判断ごとに、(席, cause) = (本人の席, `Decision.eventIndex`) で Epsilon の判断を探す。
 *   Epsilon の候補は、結果 JSON（Mortal）の行動の言葉（`ActionEvent`）に直す。打牌は、ツモ切りと手出しのうち損失が小さいほうを 1 つにまとめる。
 *   リーチの判断の `reach` は、リーチ宣言つきの打牌（RIICHI_DAHAI）すべての中の最小の損失。宣言牌の局面（`at_self_riichi`）は、
 *   直前のツモの判断を、リーチ宣言つきの打牌だけに絞り、損失を、その中の最善で引き直したもの。鳴きは、牌の組で、和了は `hora`、見送りは `none`、九種九牌は `ryukyoku`。
 *   カンは、結果 JSON の候補と同じく、大明槓も加槓も暗槓の形（`ankan`、4 枚）で表す。
 * - 指標: `epsilonMetrics`（一致率・実戦の手の損失の平均・悪手の数。悪手の基準は引数）。
 *
 * 表示の確率は softmax(-損失 / 温度)（温度は文書の `temperature`。Epsilon-Prism v760 は 0.002）。format 6 の判断が `probabilities` を持つときは、それを使う。
 * まとめた候補の確率は、まとめた行の確率の和（損失は最小）。宣言牌の局面の確率は、リーチ宣言つきの行の確率を、その中で足して 1 になるよう直したもの
 * （仕様は「まとめるとき」の確率を決めていなかったので、方策の質量が保たれる定義にした）。
 * 温度が無い文書（価値を推定しないモデル）では、候補の値がそのまま確率で、損失は `null`。
 */
import type { Decision } from './decision';
import type { ImportedGame } from './import';
import type { ActionEvent, MjaiEvent, Seat } from './report-types';
import { type Result, err, ok } from './result';
import { type Tile, isTile, sortTiles } from './tiles';

// ---- 文書の型 ----

/** 読める文書の形の番号。 */
export type EpsilonFormat = 6 | 7;

export interface EpsilonModelInfo {
  modelId: string;
  revision: string;
  displayName: string;
  version: string;
}

/** 候補の 1 行。`[行動 ID, 値]` か `[行動 ID, 値, 牌]`（牌を持つのは、チー・ポン・カンだけ）。値は、温度があれば損失、無ければ確率。 */
export type EpsilonCandidateRow = readonly [actionId: number, value: number] | readonly [actionId: number, value: number, tiles: readonly Tile[]];

/** 局の中の出来事（牌譜の 1 件）。局面の差分は読まない。 */
export interface EpsilonEventStep {
  event: string;
  actor?: number;
}

/** 1 席の判断。候補は表示の順（最善が先）。 */
export interface EpsilonDecisionStep {
  seat: number;
  /** 判断を起こした出来事の位置。無ければ、この判断の前の最後の出来事。 */
  cause?: number;
  /** 判断が解かれた出来事の位置。無ければ cause + 1。 */
  resolve?: number;
  candidates: readonly EpsilonCandidateRow[];
  /** 牌譜で選んだ候補の位置。無ければ、記録に無い判断。 */
  chosen?: number;
  /** 表示の確率（候補の順。format 6 の、温度から作れない評価のときだけ）。 */
  probabilities?: readonly number[];
}

export type EpsilonStep = EpsilonEventStep | EpsilonDecisionStep;

export interface EpsilonRound {
  roundIndex: number;
  honba: number;
  dealer: number;
  /** この局の最初の出来事（start_kyoku）の、牌譜（mjai_log）の添字。 */
  firstEvent: number;
  steps: readonly EpsilonStep[];
}

export interface EpsilonResult {
  format: EpsilonFormat;
  resultId: string;
  createdAt: string;
  model: EpsilonModelInfo;
  /** 4 席の名前と最終の持ち点・局数。 */
  record: { names: readonly string[]; finalScores?: readonly number[]; roundCount: number };
  /** 損失から確率を作る温度。無ければ、候補の値が確率。 */
  temperature?: number;
  rounds: readonly EpsilonRound[];
}

export interface EpsilonReadError {
  /** 利用者に見せてよい理由（日本語）。 */
  message: string;
  /** 悪い項目の場所（`rounds[3].steps[10]` のような形。分かるとき）。 */
  path?: string;
}

// ---- 行動 ID ----

/** 行動の種類（Epsilon の Action.Type と同じ名前と並び）。 */
export type EpsilonActionType =
  | 'DAHAI'
  | 'CHI'
  | 'PON'
  | 'DAIMINKAN'
  | 'ANKAN'
  | 'KAKAN'
  | 'RIICHI_DAHAI'
  | 'TSUMO_AGARI'
  | 'RON_AGARI'
  | 'PASS'
  | 'KYUSHU_KYUHAI'
  | 'NUKI';

/** 行動 ID だけで決まる手の形。 */
export interface EpsilonActionShape {
  type: EpsilonActionType;
  tsumogiri: boolean;
  /** 打牌とリーチ宣言つきの打牌の牌（赤は `5mr` の形）。ほかの手は null。 */
  tile: Tile | null;
}

/** format 6 の行動 ID の最大（九種九牌）。format 7 は北抜きの 372 まで。 */
export const EPSILON_MAX_ACTION_ID_V6 = 371;
export const EPSILON_MAX_ACTION_ID_V7 = 372;

const HONORS = ['E', 'S', 'W', 'N', 'P', 'F', 'C'] as const;
const RED_FIVES = ['5mr', '5pr', '5sr'] as const;

/** 牌の種類の番号（0..33。萬・筒・索の 1..9、東南西北白發中）の牌の記号。 */
function tileOfType(type: number): Tile {
  if (type >= 27) return HONORS[type - 27] as Tile;
  return `${(type % 9) + 1}${'mps'[Math.floor(type / 9)]}`;
}

/** 打牌の 74 通り（手出し 34・ツモ切り 34・赤の手出し 3・赤のツモ切り 3）の 1 つ。 */
function discardShape(type: 'DAHAI' | 'RIICHI_DAHAI', offset: number): EpsilonActionShape {
  if (offset < 34) return { type, tsumogiri: false, tile: tileOfType(offset) };
  if (offset < 68) return { type, tsumogiri: true, tile: tileOfType(offset - 34) };
  if (offset < 71) return { type, tsumogiri: false, tile: RED_FIVES[offset - 68] as Tile };
  return { type, tsumogiri: true, tile: RED_FIVES[offset - 71] as Tile };
}

/**
 * 行動 ID を手の形にする。並びは固定: 打牌 0..73、チー 74..154、ポン 155..191、大明槓 192..225、暗槓 226..259、加槓 260..293、
 * リーチ宣言つきの打牌 294..367（打牌と同じ 74 通り）、ツモ和了 368、ロン 369、見送り 370、九種九牌 371、北抜き 372（format 7）。
 */
export function epsilonActionOf(actionId: number): EpsilonActionShape {
  if (!Number.isInteger(actionId) || actionId < 0 || actionId > EPSILON_MAX_ACTION_ID_V7) {
    throw new RangeError(`行動 ID は 0 から ${EPSILON_MAX_ACTION_ID_V7} の整数です: ${actionId}`);
  }
  if (actionId < 74) return discardShape('DAHAI', actionId);
  if (actionId < 155) return { type: 'CHI', tsumogiri: false, tile: null };
  if (actionId < 192) return { type: 'PON', tsumogiri: false, tile: null };
  if (actionId < 226) return { type: 'DAIMINKAN', tsumogiri: false, tile: null };
  if (actionId < 260) return { type: 'ANKAN', tsumogiri: false, tile: null };
  if (actionId < 294) return { type: 'KAKAN', tsumogiri: false, tile: null };
  if (actionId < 368) return discardShape('RIICHI_DAHAI', actionId - 294);
  const type = (['TSUMO_AGARI', 'RON_AGARI', 'PASS', 'KYUSHU_KYUHAI', 'NUKI'] as const)[actionId - 368] as EpsilonActionType;
  return { type, tsumogiri: false, tile: null };
}

// ---- 読み取り ----

/** format 6 の出来事の種類（牌譜の mjai の名前。start_game は手順にならない）。 */
const EVENT_KINDS_V6: ReadonlySet<string> = new Set([
  'start_kyoku',
  'tsumo',
  'dahai',
  'chi',
  'pon',
  'daiminkan',
  'ankan',
  'kakan',
  'reach',
  'reach_accepted',
  'dora',
  'hora',
  'ryukyoku',
  'end_kyoku',
  'end_game',
  'none',
]);
/** format 7 の出来事の種類（三人打ちの北抜き `kita` が増えた）。 */
const EVENT_KINDS_V7: ReadonlySet<string> = new Set([...EVENT_KINDS_V6, 'kita']);

interface FormatSpec {
  format: EpsilonFormat;
  maxActionId: number;
  events: ReadonlySet<string>;
  /** 判断の `probabilities` を読むか（format 6 だけが書く）。 */
  probabilities: boolean;
}

const SPEC_V6: FormatSpec = { format: 6, maxActionId: EPSILON_MAX_ACTION_ID_V6, events: EVENT_KINDS_V6, probabilities: true };
const SPEC_V7: FormatSpec = { format: 7, maxActionId: EPSILON_MAX_ACTION_ID_V7, events: EVENT_KINDS_V7, probabilities: false };

type Obj = Record<string, unknown>;

class ReadFailure extends Error {
  constructor(
    message: string,
    readonly path: string,
  ) {
    super(message);
  }
}

function fail(path: string, message: string): never {
  throw new ReadFailure(message, path);
}

function isObject(value: unknown): value is Obj {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function needObject(value: unknown, path: string): Obj {
  if (!isObject(value)) fail(path, 'オブジェクトではありません');
  return value;
}

function needArray(value: unknown, path: string): unknown[] {
  if (!Array.isArray(value)) fail(path, '配列ではありません');
  return value;
}

function needString(value: unknown, path: string): string {
  if (typeof value !== 'string' || value.length === 0) fail(path, '文字ではありません');
  return value;
}

function needInt(value: unknown, path: string, min = 0): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min) fail(path, `${min} 以上の整数ではありません`);
  return value;
}

function needFinite(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) fail(path, '数ではありません');
  return value;
}

function readModel(value: unknown, path: string): EpsilonModelInfo {
  const o = needObject(value, path);
  return {
    modelId: needString(o.modelId, `${path}.modelId`),
    revision: needString(o.revision, `${path}.revision`),
    displayName: needString(o.displayName, `${path}.displayName`),
    version: needString(o.version, `${path}.version`),
  };
}

function readRecord(value: unknown, path: string): EpsilonResult['record'] {
  const o = needObject(value, path);
  const names = needArray(o.names, `${path}.names`).map((name, i) => {
    if (typeof name !== 'string') fail(`${path}.names[${i}]`, '文字ではありません');
    return name;
  });
  const record: EpsilonResult['record'] = { names, roundCount: needInt(o.roundCount, `${path}.roundCount`) };
  if (o.finalScores !== undefined) {
    record.finalScores = needArray(o.finalScores, `${path}.finalScores`).map((score, i) => needFinite(score, `${path}.finalScores[${i}]`));
  }
  return record;
}

function readRow(value: unknown, path: string, spec: FormatSpec): EpsilonCandidateRow {
  const row = needArray(value, path);
  if (row.length !== 2 && row.length !== 3) fail(path, '候補の行は 2 つか 3 つの値です');
  const actionId = needInt(row[0], `${path}[0]`);
  if (actionId > spec.maxActionId) fail(`${path}[0]`, `行動 ID は ${spec.maxActionId} 以下です（${actionId}）`);
  const amount = needFinite(row[1], `${path}[1]`);
  if (row.length === 2) return [actionId, amount];
  const tiles = needArray(row[2], `${path}[2]`).map((tile, i) => {
    if (!isTile(tile)) fail(`${path}[2][${i}]`, `牌の記号ではありません`);
    return tile;
  });
  return [actionId, amount, tiles];
}

function readDecision(o: Obj, path: string, spec: FormatSpec): EpsilonDecisionStep {
  const seat = needInt(o.seat, `${path}.seat`);
  if (seat > 3) fail(`${path}.seat`, '席は 0 から 3 です');
  const rows = needArray(o.candidates, `${path}.candidates`);
  if (rows.length === 0) fail(`${path}.candidates`, '候補がありません');
  const step: EpsilonDecisionStep = { seat, candidates: rows.map((row, i) => readRow(row, `${path}.candidates[${i}]`, spec)) };
  if (o.cause !== undefined) step.cause = needInt(o.cause, `${path}.cause`);
  if (o.resolve !== undefined) step.resolve = needInt(o.resolve, `${path}.resolve`);
  if (o.chosen !== undefined) {
    const chosen = needInt(o.chosen, `${path}.chosen`);
    if (chosen >= rows.length) fail(`${path}.chosen`, '候補の数を超えています');
    step.chosen = chosen;
  }
  if (spec.probabilities && o.probabilities !== undefined) {
    const probabilities = needArray(o.probabilities, `${path}.probabilities`).map((p, i) => needFinite(p, `${path}.probabilities[${i}]`));
    if (probabilities.length !== rows.length) fail(`${path}.probabilities`, '候補の数と合いません');
    step.probabilities = probabilities;
  }
  return step;
}

function readStep(value: unknown, path: string, spec: FormatSpec): EpsilonStep {
  const o = needObject(value, path);
  if (o.event !== undefined) {
    const event = needString(o.event, `${path}.event`);
    if (!spec.events.has(event)) fail(`${path}.event`, `知らない出来事です（${event}）`);
    const step: EpsilonEventStep = { event };
    if (o.actor !== undefined) step.actor = needInt(o.actor, `${path}.actor`, -1);
    return step;
  }
  if (o.seat !== undefined) return readDecision(o, path, spec);
  return fail(path, '出来事（event）でも判断（seat）でもありません');
}

function readRound(value: unknown, path: string, spec: FormatSpec): EpsilonRound {
  const o = needObject(value, path);
  const steps = needArray(o.steps, `${path}.steps`).map((step, i) => readStep(step, `${path}.steps[${i}]`, spec));
  return {
    roundIndex: needInt(o.roundIndex, `${path}.roundIndex`),
    honba: needInt(o.honba, `${path}.honba`),
    dealer: needInt(o.dealer, `${path}.dealer`),
    firstEvent: needInt(o.firstEvent, `${path}.firstEvent`),
    steps,
  };
}

function readDocument(json: unknown, spec: FormatSpec): Result<EpsilonResult, EpsilonReadError> {
  try {
    const o = needObject(json, '$');
    if (o.format !== spec.format) {
      return err({ message: `Epsilon の結果の形の番号が ${spec.format} ではありません（${describeFormat(o.format)}）`, path: 'format' });
    }
    const result: EpsilonResult = {
      format: spec.format,
      resultId: needString(o.resultId, 'resultId'),
      createdAt: needString(o.createdAt, 'createdAt'),
      model: readModel(o.model, 'model'),
      record: readRecord(o.record, 'record'),
      rounds: needArray(o.rounds, 'rounds').map((round, i) => readRound(round, `rounds[${i}]`, spec)),
    };
    if (o.temperature !== undefined) {
      const temperature = needFinite(o.temperature, 'temperature');
      if (temperature <= 0) fail('temperature', '0 より大きい数ではありません');
      result.temperature = temperature;
    }
    return ok(result);
  } catch (e) {
    if (e instanceof ReadFailure) return err({ message: `Epsilon の結果を読めません（${e.path}: ${e.message}）`, path: e.path });
    throw e;
  }
}

function describeFormat(value: unknown): string {
  return value === undefined ? '形の番号がありません' : `形の番号 ${typeof value === 'string' ? JSON.stringify(value) : String(value)}`;
}

/** format 6（Epsilon AI Reviewer v760 までの形）の結果を読む。 */
export function readEpsilonResultV6(json: unknown): Result<EpsilonResult, EpsilonReadError> {
  return readDocument(json, SPEC_V6);
}

/** format 7（現行の先頭の形。三人打ちの北抜きがある。判断に `probabilities` は無い）の結果を読む。 */
export function readEpsilonResultV7(json: unknown): Result<EpsilonResult, EpsilonReadError> {
  return readDocument(json, SPEC_V7);
}

/** 形の番号で読み分ける。6 と 7 のほかは、理由つきで断る。 */
export function readEpsilonResult(json: unknown): Result<EpsilonResult, EpsilonReadError> {
  const format = isObject(json) ? json.format : undefined;
  if (format === 6) return readEpsilonResultV6(json);
  if (format === 7) return readEpsilonResultV7(json);
  return err({
    message: `この Epsilon の結果は読めません（${describeFormat(format)}。読めるのは形の番号 6 と 7 だけです）`,
    path: 'format',
  });
}

/** JSON の文字（gunzip したもの）から読む。 */
export function readEpsilonResultText(text: string): Result<EpsilonResult, EpsilonReadError> {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    return err({ message: `Epsilon の結果を読めません（JSON として正しくありません: ${reason}）` });
  }
  return readEpsilonResult(json);
}

// ---- 確率と損失 ----

/** 損失から表示の確率を作る: p_i = exp(-loss_i / T) / Σ_j exp(-loss_j / T)。和は候補の順に binary64 で取り、各値を float32 に丸める（文書の書き手と同じ）。 */
export function epsilonDisplayProbabilities(losses: readonly number[], temperature: number): number[] {
  const weights = losses.map((loss) => Math.exp(-loss / temperature));
  let total = 0;
  for (const weight of weights) total += weight;
  return weights.map((weight) => Math.fround(weight / total));
}

/** 判断の行ごとの表示の確率（行の順）。`probabilities` があればそれ、温度が無ければ値がそのまま確率。 */
export function epsilonRowProbabilities(step: EpsilonDecisionStep, temperature: number | undefined): number[] {
  if (step.probabilities !== undefined) return [...step.probabilities];
  const values = step.candidates.map((row) => row[1]);
  return temperature === undefined ? values : epsilonDisplayProbabilities(values, temperature);
}

// ---- Epsilon の候補を結果 JSON の行動の言葉にする ----

/** 当てはめた Epsilon の候補 1 つ。 */
export interface EpsilonCandidate {
  /** 結果 JSON（Mortal）の行動の言葉。カンは暗槓の形（4 枚）。打牌の `tsumogiri` は、損失が小さいほうの行のもの。 */
  action: ActionEvent;
  /** 最善手との価値差（0 以上）。温度が無い文書は null。 */
  loss: number | null;
  /** 表示の確率。 */
  prob: number;
}

/** 行動の同じ・違うを決める鍵。打牌は牌（赤は別）、鳴きは牌の組（`consumed` と `pai` の全部）、カンは 4 枚、和了・見送り・九種九牌は種類だけ。 */
export function epsilonActionKey(action: ActionEvent): string {
  switch (action.type) {
    case 'dahai':
      return `dahai:${action.pai}`;
    case 'reach':
      return 'reach';
    case 'chi':
    case 'pon':
      return `${action.type}:${sortTiles([...action.consumed, action.pai]).join(',')}`;
    case 'daiminkan':
    case 'kakan':
      return `kan:${sortTiles([...action.consumed, action.pai]).join(',')}`;
    case 'ankan':
      return `kan:${sortTiles(action.consumed).join(',')}`;
    case 'hora':
      return 'hora';
    case 'ryukyoku':
      return 'ryukyoku';
    case 'none':
      return 'none';
  }
}

/** 候補の行を、牌の組から作った行動にするときの、行の元の情報。 */
interface Context {
  seat: Seat;
  /** 判断を起こした出来事。 */
  cause: MjaiEvent | undefined;
}

/** 出来事の席（無ければ undefined）。 */
function actorOf(event: MjaiEvent | undefined): Seat | undefined {
  return event !== undefined && 'actor' in event ? event.actor : undefined;
}

function removeOne(tiles: readonly Tile[], tile: Tile): Tile[] {
  const at = tiles.indexOf(tile);
  return at < 0 ? [...tiles] : [...tiles.slice(0, at), ...tiles.slice(at + 1)];
}

/**
 * 候補の 1 行を、結果 JSON の行動の言葉にする。リーチ宣言つきの打牌は、`declaration` が偽なら `reach`、真なら打牌。
 * 結果 JSON に無い行動（北抜き）は null。
 */
function actionOfRow(row: EpsilonCandidateRow, context: Context, declaration: boolean): ActionEvent | null {
  const shape = epsilonActionOf(row[0]);
  const { seat, cause } = context;
  const tiles = row.length === 3 ? row[2] : [];
  const calledPai = cause !== undefined && 'pai' in cause ? cause.pai : undefined;
  switch (shape.type) {
    case 'DAHAI':
      return { type: 'dahai', actor: seat, pai: shape.tile as Tile, tsumogiri: shape.tsumogiri };
    case 'RIICHI_DAHAI':
      return declaration ? { type: 'dahai', actor: seat, pai: shape.tile as Tile, tsumogiri: shape.tsumogiri } : { type: 'reach', actor: seat };
    case 'CHI':
    case 'PON': {
      const target = actorOf(cause);
      if (calledPai === undefined || target === undefined) return null;
      return {
        type: shape.type === 'CHI' ? 'chi' : 'pon',
        actor: seat,
        target,
        pai: calledPai,
        consumed: removeOne(tiles, calledPai),
      };
    }
    case 'DAIMINKAN':
    case 'ANKAN':
    case 'KAKAN':
      // 結果 JSON の候補と同じく、どのカンも暗槓の形（4 枚）で表す
      return { type: 'ankan', actor: seat, consumed: [...tiles] };
    case 'TSUMO_AGARI':
      return { type: 'hora', actor: seat, target: seat };
    case 'RON_AGARI':
      return { type: 'hora', actor: seat, target: actorOf(cause) ?? seat };
    case 'PASS':
      return { type: 'none' };
    case 'KYUSHU_KYUHAI':
      return { type: 'ryukyoku' };
    case 'NUKI':
      return null;
  }
}

interface Group {
  action: ActionEvent;
  key: string;
  loss: number | null;
  prob: number;
}

/** 同じ鍵の行を 1 つにまとめる（損失は最小、確率は和。打牌のツモ切り・手出しは、損失が小さい行のものを残す）。 */
function groupRows(rows: readonly { action: ActionEvent; loss: number | null; prob: number }[]): Group[] {
  const groups = new Map<string, Group>();
  for (const row of rows) {
    const key = epsilonActionKey(row.action);
    const group = groups.get(key);
    if (group === undefined) {
      groups.set(key, { action: row.action, key, loss: row.loss, prob: row.prob });
      continue;
    }
    group.prob += row.prob;
    if (row.loss !== null && (group.loss === null || row.loss < group.loss)) {
      group.loss = row.loss;
      group.action = row.action;
    }
  }
  return [...groups.values()];
}

/** 損失の小さい順（損失が無ければ確率の大きい順）。同じなら、行の順を保つ。 */
function sortGroups(groups: Group[]): Group[] {
  return groups
    .map((group, index) => ({ group, index }))
    .sort((a, b) => {
      if (a.group.loss !== null && b.group.loss !== null && a.group.loss !== b.group.loss) return a.group.loss - b.group.loss;
      if ((a.group.loss === null || b.group.loss === null) && a.group.prob !== b.group.prob) return b.group.prob - a.group.prob;
      return a.index - b.index;
    })
    .map(({ group }) => group);
}

/**
 * Epsilon の判断 1 つの候補を、結果 JSON の行動の言葉にして、最善が先の並びにする。
 * `declaration` が真のときは、リーチ宣言つきの打牌だけを使い（宣言牌の局面）、損失をその中の最善で引き直し、確率をその中で足して 1 に直す。
 */
export function epsilonCandidatesOf(
  step: EpsilonDecisionStep,
  temperature: number | undefined,
  context: Context,
  declaration = false,
): EpsilonCandidate[] {
  const probabilities = epsilonRowProbabilities(step, temperature);
  let rows = step.candidates.map((row, index) => ({
    id: row[0],
    action: actionOfRow(row, context, declaration),
    loss: temperature === undefined ? null : row[1],
    prob: probabilities[index] as number,
  }));
  if (declaration) {
    rows = rows.filter((row) => epsilonActionOf(row.id).type === 'RIICHI_DAHAI');
    const best = rows.reduce<number | null>((min, row) => (row.loss === null ? min : min === null || row.loss < min ? row.loss : min), null);
    const mass = rows.reduce((sum, row) => sum + row.prob, 0);
    rows = rows.map((row) => ({ ...row, loss: row.loss === null || best === null ? null : row.loss - best, prob: mass > 0 ? row.prob / mass : row.prob }));
  }
  const known = rows.filter((row): row is typeof row & { action: ActionEvent } => row.action !== null);
  return sortGroups(groupRows(known)).map(({ action, loss, prob }) => ({ action, loss, prob }));
}

// ---- 判断への当てはめ ----

/** 実戦の行動の Epsilon の評価（Decision 1 つ分）。 */
export interface EpsilonJudgement {
  /** 半荘の判断の通し番号（`Decision.index`）。 */
  decisionIndex: number;
  /** 宣言牌の局面（リーチ宣言つきの打牌だけに絞った評価）か。 */
  declaration: boolean;
  /** Epsilon の候補（最善が先）。 */
  candidates: readonly EpsilonCandidate[];
  /** 実戦の行動（結果 JSON の `actual`）。 */
  logged: ActionEvent;
  /** 実戦の行動の、候補の中の位置。候補に無いときは null。 */
  loggedIndex: number | null;
  loggedLoss: number | null;
  loggedProb: number | null;
  /** 実戦の行動の順位（1 が最善。自分より損失が小さい候補の数 + 1。温度が無ければ、確率が大きい候補の数 + 1）。 */
  loggedRank: number | null;
  /** Epsilon の最善。 */
  best: EpsilonCandidate;
  /** 実戦の行動が、Epsilon の最善と同じか（同じ損失の別の候補でも、一致とする）。 */
  agrees: boolean;
  /** Epsilon が牌譜で選んだとする候補（`chosen`）が、実戦の行動と同じか。`chosen` が無ければ null（突き合わせ用）。 */
  chosenMatches: boolean | null;
}

export interface EpsilonAlignment {
  /** 当てはまった判断（`Decision.index` の順）。 */
  judgements: readonly EpsilonJudgement[];
  /** `Decision.index` から評価を引く表。 */
  byDecision: ReadonlyMap<number, EpsilonJudgement>;
  /** Epsilon の判断が見つからなかった判断。理由つき。 */
  unaligned: readonly { decision: Decision; reason: string }[];
  /** 結果と牌譜が合わないなど、全体の問題。空でなければ、当てはまりは空。 */
  problems: readonly string[];
}

interface IndexedDecision {
  step: EpsilonDecisionStep;
  cause: number;
}

/** 手順の位置を数え、牌譜の出来事と合うか確かめ、(席, cause) で判断を引ける表を作る。合わない・重なるときは、理由を返す。 */
function indexDecisions(result: EpsilonResult, log: readonly MjaiEvent[]): { table: Map<string, IndexedDecision>; problems: string[] } {
  const table = new Map<string, IndexedDecision>();
  const problems: string[] = [];
  for (const [roundNumber, round] of result.rounds.entries()) {
    let position = round.firstEvent;
    let lastEvent = round.firstEvent - 1;
    for (const [stepNumber, step] of round.steps.entries()) {
      const where = `rounds[${roundNumber}].steps[${stepNumber}]`;
      if ('event' in step) {
        const logged = log[position];
        if (logged === undefined || logged.type !== step.event) {
          problems.push(`${where}: 出来事 ${step.event} が、牌譜の ${position} 番目（${logged?.type ?? 'なし'}）と合いません`);
        }
        lastEvent = position;
        position += 1;
        continue;
      }
      const cause = step.cause ?? lastEvent;
      const key = `${step.seat}:${cause}`;
      if (table.has(key)) problems.push(`${where}: 席 ${step.seat} の判断が、牌譜の ${cause} 番目の出来事に 2 つあります`);
      else table.set(key, { step, cause });
    }
    if (problems.length > 20) break;
  }
  return { table, problems };
}

/**
 * 取り込んだ半荘の判断ごとに、Epsilon の評価を当てはめる。(席, cause) の鍵が合う判断が無ければ、その判断は `unaligned`
 * （あいまいに近い判断へは当てない）。結果と牌譜の出来事が合わないときは、`problems` に理由を入れて、何も当てない。
 * 実戦の行動は、結果 JSON の `entry.actual`（Epsilon の `chosen` ではない。`chosen` は突き合わせにだけ使う）。
 */
export function alignEpsilon(game: ImportedGame, result: EpsilonResult): EpsilonAlignment {
  const log = game.report.mjai_log;
  const { table, problems } = indexDecisions(result, log);
  if (problems.length > 0) {
    return {
      judgements: [],
      byDecision: new Map(),
      unaligned: game.decisions.map((decision) => ({ decision, reason: '結果と牌譜が合いません' })),
      problems,
    };
  }
  const judgements: EpsilonJudgement[] = [];
  const unaligned: { decision: Decision; reason: string }[] = [];
  for (const decision of game.decisions) {
    const declaration = decision.entry.at_self_riichi;
    // 宣言牌の局面の元は、直前のツモの判断（宣言の出来事 `reach` の 1 つ前が、そのツモ）
    const cause = declaration ? decision.eventIndex - 1 : decision.eventIndex;
    const found = table.get(`${game.playerId}:${cause}`);
    if (found === undefined) {
      unaligned.push({ decision, reason: `席 ${game.playerId} の判断が、牌譜の ${cause} 番目の出来事にありません` });
      continue;
    }
    if (declaration && !found.step.candidates.some((row) => epsilonActionOf(row[0]).type === 'RIICHI_DAHAI')) {
      unaligned.push({ decision, reason: 'リーチ宣言つきの打牌の候補がありません' });
      continue;
    }
    const context: Context = { seat: game.playerId, cause: log[found.cause] };
    const candidates = epsilonCandidatesOf(found.step, result.temperature, context, declaration);
    const best = candidates[0];
    if (best === undefined) {
      unaligned.push({ decision, reason: '候補がありません' });
      continue;
    }
    judgements.push(judge(decision, found.step, context, declaration, candidates, best));
  }
  return { judgements, byDecision: new Map(judgements.map((judgement) => [judgement.decisionIndex, judgement])), unaligned, problems: [] };
}

function judge(
  decision: Decision,
  step: EpsilonDecisionStep,
  context: Context,
  declaration: boolean,
  candidates: EpsilonCandidate[],
  best: EpsilonCandidate,
): EpsilonJudgement {
  const logged = decision.entry.actual;
  const loggedKey = epsilonActionKey(logged);
  const loggedIndex = candidates.findIndex((candidate) => epsilonActionKey(candidate.action) === loggedKey);
  const loggedCandidate = loggedIndex < 0 ? undefined : candidates[loggedIndex];
  let loggedRank: number | null = null;
  if (loggedCandidate !== undefined) {
    const better =
      loggedCandidate.loss !== null
        ? candidates.filter((c) => c.loss !== null && c.loss < (loggedCandidate.loss as number)).length
        : candidates.filter((c) => c.prob > loggedCandidate.prob).length;
    loggedRank = better + 1;
  }
  let chosenMatches: boolean | null = null;
  if (step.chosen !== undefined) {
    const chosenRow = step.candidates[step.chosen] as EpsilonCandidateRow;
    const action = actionOfRow(chosenRow, context, declaration);
    chosenMatches = action !== null && epsilonActionKey(action) === loggedKey;
  }
  return {
    decisionIndex: decision.index,
    declaration,
    candidates,
    logged,
    loggedIndex: loggedIndex < 0 ? null : loggedIndex,
    loggedLoss: loggedCandidate?.loss ?? null,
    loggedProb: loggedCandidate?.prob ?? null,
    loggedRank,
    best,
    agrees: loggedRank === 1,
    chosenMatches,
  };
}

// ---- 指標 ----

/** 悪手の基準。確率が `below` より低い、または損失が `atLeast` 以上の手を悪手とする。 */
export type EpsilonBadMoveRule = { kind: 'prob'; below: number } | { kind: 'loss'; atLeast: number };

/**
 * 悪手の基準の仮の既定（実戦の手の確率が 5% より低い。Mortal の悪手の基準と同じ値）。
 * 画面の基準は R18-2 で決まった `EPSILON_AUTHOR_BAD_MOVE_RULE`（損失 0.005 以上。epsilon-view.ts）。この値は、比べの試験のためだけに残す。
 */
export const DEFAULT_EPSILON_BAD_MOVE_RULE: EpsilonBadMoveRule = { kind: 'prob', below: 0.05 };

export interface EpsilonMetrics {
  /** 数えた判断（実戦の行動が Epsilon の候補の中にあったもの）。 */
  decisions: number;
  /** 実戦の行動が Epsilon の最善と同じだった判断。 */
  agreed: number;
  /** 一致率（0 から 1）。判断が無ければ null。 */
  agreementRate: number | null;
  /** 実戦の手の損失の平均。損失の無い判断を除く。数えた判断が無ければ null。 */
  meanLoss: number | null;
  /** 悪手の数（基準は引数）。 */
  badMoves: number;
  /** 悪手率（0 から 1）。判断が無ければ null。 */
  badMoveRate: number | null;
}

/** 実戦の手が、基準で悪手か。基準が損失で、損失の無い判断のときは、悪手に数えない。 */
export function isEpsilonBadMove(judgement: EpsilonJudgement, rule: EpsilonBadMoveRule): boolean {
  if (judgement.loggedProb === null) return false;
  if (rule.kind === 'prob') return judgement.loggedProb < rule.below;
  return judgement.loggedLoss !== null && judgement.loggedLoss >= rule.atLeast;
}

/** 判断の評価から、一致率・実戦の手の損失の平均・悪手の数を出す。基準は引数（画面は R18-2 の `EPSILON_AUTHOR_BAD_MOVE_RULE`。`DEFAULT_EPSILON_BAD_MOVE_RULE` は比べの試験のためだけ）。 */
export function epsilonMetrics(judgements: Iterable<EpsilonJudgement>, rule: EpsilonBadMoveRule): EpsilonMetrics {
  let decisions = 0;
  let agreed = 0;
  let badMoves = 0;
  let lossSum = 0;
  let lossCount = 0;
  for (const judgement of judgements) {
    if (judgement.loggedIndex === null) continue;
    decisions += 1;
    if (judgement.agrees) agreed += 1;
    if (isEpsilonBadMove(judgement, rule)) badMoves += 1;
    if (judgement.loggedLoss !== null) {
      lossSum += judgement.loggedLoss;
      lossCount += 1;
    }
  }
  return {
    decisions,
    agreed,
    agreementRate: decisions === 0 ? null : agreed / decisions,
    meanLoss: lossCount === 0 ? null : lossSum / lossCount,
    badMoves,
    badMoveRate: decisions === 0 ? null : badMoves / decisions,
  };
}
