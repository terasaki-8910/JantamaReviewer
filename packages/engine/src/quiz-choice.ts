/**
 * 出題の答え（F3、U-16）と、それが指す AI の候補。
 *
 * 答えは、判断の種類で形が違う:
 * - 打牌（discard）: 手牌から切る牌を 1 枚選ぶ（`{ type: 'dahai', tile }`）。AI の候補（打牌）のうち、その牌の確率が、答えの確率
 * - リーチ（riichi。E-63）: ダマで切る牌（`{ type: 'dahai', tile }`）か、リーチの宣言（`{ type: 'riichi', tile }`。tile は宣言牌で、
 *   宣言牌の局面が牌譜に無い問題は null）。前の形（`{ type: 'option', id: 'reach' | 'pass' }`）で保存した答えも読める（判定し直さない）
 * - それ以外（鳴き・和了・カン）: 雀魂と同じ並びのボタンから選ぶ（`{ type: 'option', id }`）。ボタンは、判断の候補の
 *   行動から作る（`answerOptions`）。ボタンの並びは、チー（組み合わせごと）・ポン・カン・リーチ・ツモ／ロン・スキップ（しない・スルー）。
 *   どの答えも、結果 JSON の候補の行動のどれかに当たる:
 *     - チー・ポン・カン・リーチ・和了: その行動の候補。赤五の違いで候補が分かれていても、同じ組み合わせ・同じ行動は 1 つのボタンにまとめる
 *     - スルー・しない・スキップ: 「何もしない」の候補（鳴き・ロンのとき）。無ければ（自分の手番で、リーチ・ツモ・カンをしないとき）、
 *       その行動のほかの候補（ふつうの打牌）の確率の合計
 *   正解は、AI がその行動に付けた確率が最大のボタンだけ（同じ確率のボタンは、どれも正解。E-62）。
 * AI の確率は、答え合わせのあとにだけ使う（答える前の画面には出さない。U-1）。
 */
import type { Decision, DecisionKind } from './decision';
import { actionLabel, tileLabel } from './decision-ref';
import type { ActionEvent, ReportDetail, ReportEntry } from './report-types';
import { isCorrectAnswer } from './srs';
import { type Tile, plainTile, sortTiles, tileKind } from './tiles';

/**
 * 差の原因（U-20）。答え合わせのあとに、当てはまるものをいくつでも選ぶ（チェックボックス）。
 * `id` が保存する値（Rust の `CAUSES` と同じ）、`label` が画面の文字。
 */
export const CAUSE_CHOICES = [
  { id: 'ukeire', label: '受け入れ枚数' },
  { id: 'shape', label: '形の質' },
  { id: 'value', label: '打点' },
  { id: 'defense', label: '守備' },
  { id: 'other', label: 'その他' },
] as const;

export type CauseId = (typeof CAUSE_CHOICES)[number]['id'];

/**
 * 保存する答え。リーチの判断（riichi）の `{ type: 'riichi', tile }` は、リーチの宣言（E-63）。tile は宣言牌で、
 * 宣言牌の局面（`Decision.declaration`）が牌譜に無い問題では null。
 */
export type QuizChoice = { type: 'dahai'; tile: Tile } | { type: 'option'; id: string } | { type: 'riichi'; tile: Tile | null };

/** 答えの判定に使う判断（取り込んだ `Decision` の一部。リーチの判断の `declaration` は宣言牌の局面）。 */
export type QuizDecision = Pick<Decision, 'kind' | 'entry' | 'board' | 'declaration'>;

/** 確率が同じとみなす幅（浮動小数点の誤差を見込む）。 */
const TIE_EPSILON = 1e-12;

/** 答えのボタン 1 つ（打牌以外）。 */
export type AnswerOptionKind = 'chi' | 'pon' | 'kan' | 'reach' | 'hora' | 'pass';

export interface AnswerOption {
  /** 保存する鍵。chi:3s+5s（赤を区別しない）・pon・kan・reach・hora・pass。 */
  id: string;
  kind: AnswerOptionKind;
  /** ボタンの文字。チー・ポン・カン・リーチ・ツモ・ロン・スルー・スキップ・しない。 */
  label: string;
  /** 答えの言い方。例: 6sをチー（4s 5s）・東をポン・リーチしない・スルー。実戦の見出しと答え合わせに使う。 */
  text: string;
  /** 手牌から出す牌（チー・ポン・カン）。ほかは空。 */
  use: Tile[];
  /** 鳴く牌（他家の打牌。チー・ポン・カンのとき。無いときは null）。 */
  called: Tile | null;
  /** AI がこの答えに付けた確率（この答えが指す候補の合計）。答え合わせのあとにだけ使う。 */
  probability: number;
}

/** 打牌の候補 1 つ（同じ牌の候補は 1 つにまとめる）。 */
export interface DiscardCandidate {
  tile: Tile;
  probability: number;
  q: number;
}

const PASS_LABEL: Readonly<Record<DecisionKind, string>> = {
  call: 'スルー',
  win: 'スキップ',
  riichi: 'しない',
  kan: 'しない',
  discard: 'しない',
};

const PASS_TEXT: Readonly<Record<DecisionKind, string>> = {
  call: 'スルー',
  win: 'スキップ',
  riichi: 'リーチしない',
  kan: 'カンしない',
  discard: 'しない',
};

/** チーの組み合わせの鍵（手牌から出す 2 枚。赤五は普通の五として）。 */
function chiId(consumed: readonly Tile[]): string {
  return `chi:${sortTiles(consumed.map(plainTile)).join('+')}`;
}

/** 鳴きの選択肢を並べるときの順（手牌から出す牌の小さいほうから）。 */
function useOrder(use: readonly Tile[]): number[] {
  return use.map(tileKind).sort((a, b) => a - b);
}

function compareUse(a: readonly Tile[], b: readonly Tile[]): number {
  const x = useOrder(a);
  const y = useOrder(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? -1) - (y[i] ?? -1);
    if (d !== 0) return d;
  }
  return 0;
}

/**
 * 判断の候補の行動が、どの答えのボタンに入るか（`pass` は「何もしない」。打牌・九種九牌などもここ）。
 * Epsilon の候補の一覧（`epsilon-view.ts` の `epsilonOptionRows`）が、同じまとめ方をするために使う。
 */
export function optionIdOfAction(action: ActionEvent): string {
  switch (action.type) {
    case 'chi':
      return chiId(action.consumed);
    case 'pon':
      return 'pon';
    case 'daiminkan':
    case 'ankan':
    case 'kakan':
      return 'kan';
    case 'reach':
      return 'reach';
    case 'hora':
      return 'hora';
    default:
      return 'pass';
  }
}

/** 他家の打牌への判断のとき、鳴く牌（画面では、手牌の右に離して置く）。自分の手番の判断なら null。 */
export function calledTileOf(decision: Pick<Decision, 'entry' | 'board'>): Tile | null {
  const { entry, board } = decision;
  return entry.last_actor !== board.playerId && !entry.at_self_chi_pon && !entry.at_self_riichi ? entry.tile : null;
}

/**
 * 打牌以外の判断（鳴き・リーチ・和了・カン）の、答えのボタン。並びは、チー（小さい組み合わせから）・ポン・カン・リーチ・ツモ／ロン・
 * スキップ（しない・スルー）。打牌の判断には空を返す。
 */
export function answerOptions(decision: QuizDecision): AnswerOption[] {
  if (decision.kind === 'discard') return [];
  const { entry } = decision;
  const called = calledTileOf(decision);
  const calledText = called === null ? '' : tileLabel(called);
  const groups = new Map<string, { details: ReportDetail[]; probability: number }>();
  let none = 0;
  let hasNone = false;
  let other = 0;
  for (const detail of entry.details) {
    const id = optionIdOfAction(detail.action);
    if (id === 'pass') {
      if (detail.action.type === 'none') {
        hasNone = true;
        none += detail.prob;
      } else {
        other += detail.prob;
      }
      continue;
    }
    const group = groups.get(id) ?? { details: [], probability: 0 };
    group.details.push(detail);
    group.probability += detail.prob;
    groups.set(id, group);
  }

  const options: AnswerOption[] = [];
  for (const [id, group] of groups) {
    const first = (group.details[0] as ReportDetail).action;
    if (first.type === 'chi') {
      const use = sortTiles(first.consumed);
      options.push({
        id,
        kind: 'chi',
        label: 'チー',
        text: `${calledText}をチー（${use.map(tileLabel).join(' ')}）`,
        use,
        called,
        probability: group.probability,
      });
    } else if (first.type === 'pon') {
      options.push({
        id,
        kind: 'pon',
        label: 'ポン',
        text: `${calledText}をポン`,
        use: sortTiles(first.consumed),
        called,
        probability: group.probability,
      });
    } else if (first.type === 'daiminkan' || first.type === 'ankan' || first.type === 'kakan') {
      options.push({
        id,
        kind: 'kan',
        label: 'カン',
        text: called === null ? 'カン' : `${calledText}をカン`,
        use: first.type === 'kakan' ? [first.pai] : sortTiles(first.consumed),
        called,
        probability: group.probability,
      });
    } else if (first.type === 'reach') {
      options.push({ id, kind: 'reach', label: 'リーチ', text: 'リーチ', use: [], called: null, probability: group.probability });
    } else if (first.type === 'hora') {
      const own = first.actor === first.target;
      options.push({
        id,
        kind: 'hora',
        label: own ? 'ツモ' : 'ロン',
        text: own ? 'ツモ' : 'ロン',
        use: [],
        called: null,
        probability: group.probability,
      });
    }
  }
  const rank: Record<AnswerOptionKind, number> = { chi: 0, pon: 1, kan: 2, reach: 3, hora: 4, pass: 5 };
  options.sort((a, b) => rank[a.kind] - rank[b.kind] || compareUse(a.use, b.use));
  options.push({
    id: 'pass',
    kind: 'pass',
    label: PASS_LABEL[decision.kind],
    text: PASS_TEXT[decision.kind],
    use: [],
    called: null,
    probability: hasNone ? none : other,
  });
  return options;
}

/** 打牌の判断の候補（打牌だけ。同じ牌は 1 つにまとめる）。AI の評価の高い順（結果 JSON の並び）。 */
export function discardCandidates(entry: Pick<ReportEntry, 'details'>): DiscardCandidate[] {
  const merged = new Map<Tile, DiscardCandidate>();
  const order: Tile[] = [];
  for (const detail of entry.details) {
    const action = detail.action;
    if (action.type !== 'dahai') continue;
    const found = merged.get(action.pai);
    if (found === undefined) {
      merged.set(action.pai, { tile: action.pai, probability: detail.prob, q: detail.q_value });
      order.push(action.pai);
    } else {
      found.probability += detail.prob;
      found.q = Math.max(found.q, detail.q_value);
    }
  }
  return order.map((tile) => merged.get(tile) as DiscardCandidate);
}

/** 候補の中の、その牌の確率。同じ牌の候補が無ければ、同じ種類（赤五と普通の五）の候補。それも無ければ 0。 */
function probabilityIn(candidates: readonly DiscardCandidate[], tile: Tile): number {
  const exact = candidates.find((c) => c.tile === tile);
  if (exact !== undefined) return exact.probability;
  const kind = tileKind(tile);
  return candidates.filter((c) => tileKind(c.tile) === kind).reduce((sum, c) => sum + c.probability, 0);
}

/** 打牌の答えの確率。同じ牌の候補が無ければ、同じ種類（赤五と普通の五）の候補。それも無ければ 0。 */
export function discardProbability(entry: Pick<ReportEntry, 'details'>, tile: Tile): number {
  return probabilityIn(discardCandidates(entry), tile);
}

// ---- ボタンの答え（鳴き・和了・カン。リーチの判断の前の形も） ----

/** 確率が最大のボタンすべて（ボタンの並びのまま）。同じ確率のボタンは、どれも正解（E-62）。打牌の判断は空。 */
function maxButtons(decision: QuizDecision): AnswerOption[] {
  const options = answerOptions(decision);
  const max = Math.max(...options.map((option) => option.probability));
  return options.filter((option) => option.probability >= max - TIE_EPSILON);
}

/** ボタンの中で確率が最大のもの（同じ確率なら、ボタンの並びの先。E-62）。ボタンの無い判断（打牌）は null。 */
export function topButton(decision: QuizDecision): AnswerOption | null {
  return maxButtons(decision)[0] ?? null;
}

/**
 * ボタンの答えとしての、AI の1位。鳴き・和了・カンの判断の「AI の1位」はこれで、リーチの判断では、前の形（`option`）で保存した答えの
 * 判定と、リーチの判断の「リーチ／しない」の棒（通して見る画面）が使う。
 */
export function topButtonChoice(decision: QuizDecision): QuizChoice | null {
  if (decision.entry.details[0] === undefined) return null;
  const best = topButton(decision);
  return best === null ? null : { type: 'option', id: best.id };
}

/** ボタンの答えとしての、実戦の行動（リーチの判断でも、前の形の「リーチ／しない」）。 */
export function actualButtonChoice(decision: QuizDecision): QuizChoice {
  return { type: 'option', id: optionIdOfAction(decision.entry.actual) };
}

// ---- リーチの判断（E-63） ----

/** リーチの判断の、どちらの側か（リーチ、またはダマ＝リーチせずに牌を切る）。 */
export type RiichiSide = 'riichi' | 'dama';

/** リーチの判断の記録の、リーチの確率（リーチの候補の合計）とダマの確率（打牌の候補の合計）。 */
export function riichiProbabilities(entry: Pick<ReportEntry, 'details'>): { reach: number; dama: number } {
  let reach = 0;
  let dama = 0;
  for (const detail of entry.details) {
    if (detail.action.type === 'reach') reach += detail.prob;
    else if (detail.action.type === 'dahai') dama += detail.prob;
  }
  return { reach, dama };
}

/** AI の1位の側（確率の大きいほう。同じならリーチ。ボタンの並びの先）。 */
export function riichiTopSide(entry: Pick<ReportEntry, 'details'>): RiichiSide {
  const { reach, dama } = riichiProbabilities(entry);
  return reach >= dama - TIE_EPSILON ? 'riichi' : 'dama';
}

/** 側ごとの、切る牌の候補。ダマは判断の打牌の候補、リーチは宣言牌の局面の候補（局面が牌譜に無ければ null）。 */
export function riichiTileCandidates(decision: Pick<QuizDecision, 'entry' | 'declaration'>, side: RiichiSide): DiscardCandidate[] | null {
  if (side === 'dama') return discardCandidates(decision.entry);
  return decision.declaration === undefined ? null : discardCandidates(decision.declaration);
}

/** 実戦でリーチを宣言したときの、宣言牌（宣言牌の局面が牌譜にあるときだけ。無ければ null）。 */
export function declaredTile(decision: Pick<QuizDecision, 'declaration'>): Tile | null {
  const actual = decision.declaration?.actual;
  return actual !== undefined && actual.type === 'dahai' ? actual.pai : null;
}

/** リーチの判断の答えの判定。 */
export interface RiichiJudgement {
  /** リーチかダマかは、確率の大きいほうか（同じなら両方）。 */
  sideCorrect: boolean;
  /** 切る牌は、その側の候補の1位の確率の半分以上か（リーチで宣言牌の局面が牌譜に無いときは、牌を問わないので true）。 */
  tileCorrect: boolean;
  correct: boolean;
  /** 側が AI の1位の側で、牌がその側の候補の1位（赤五は普通の五と同じ）。宣言牌の局面が無いリーチは、側だけ。 */
  matchesTop: boolean;
}

/** リーチの判断で、ダマの答え（`dahai`）かリーチの宣言（`riichi`）を判定する（E-63）。 */
export function judgeRiichi(
  decision: Pick<QuizDecision, 'entry' | 'declaration'>,
  choice: Extract<QuizChoice, { type: 'dahai' | 'riichi' }>,
): RiichiJudgement {
  const side: RiichiSide = choice.type === 'riichi' ? 'riichi' : 'dama';
  const { reach, dama } = riichiProbabilities(decision.entry);
  const sideCorrect = side === 'riichi' ? reach >= dama - TIE_EPSILON : dama >= reach - TIE_EPSILON;
  const sideTop = riichiTopSide(decision.entry) === side;
  const candidates = riichiTileCandidates(decision, side);
  let tileCorrect = true;
  let tileTop = true;
  if (candidates !== null) {
    if (choice.tile === null) {
      // 宣言牌の局面があるのに牌が無い答え（画面からは作られない形）: 側だけで決める
      tileTop = false;
    } else {
      const top = candidates[0];
      const probability = probabilityIn(candidates, choice.tile);
      tileTop = top !== undefined && plainTile(top.tile) === plainTile(choice.tile);
      tileCorrect = isCorrectAnswer(probability, top?.probability ?? 0, tileTop);
    }
  }
  return { sideCorrect, tileCorrect, correct: sideCorrect && tileCorrect, matchesTop: sideTop && tileTop };
}

/** リーチの判断の、AI の1位の答え（確率の大きい側と、その側の候補の1位）。 */
function riichiTopChoice(decision: QuizDecision): QuizChoice | null {
  const side = riichiTopSide(decision.entry);
  const top = riichiTileCandidates(decision, side)?.[0];
  if (side === 'dama') return top === undefined ? null : { type: 'dahai', tile: top.tile };
  return { type: 'riichi', tile: top === undefined ? null : top.tile };
}

// ---- 答えが指す候補・正解・1位 ----

/**
 * 答えが指す AI の候補の確率。打牌は、その牌の確率。リーチの判断では、ダマの打牌は判断の打牌の確率、リーチは
 * リーチの確率に、宣言牌の局面でのその牌の確率を掛けたもの（宣言牌が無ければ、リーチの確率）。
 * 正解かどうかは `isCorrectChoice`。
 */
export function choiceProbability(decision: QuizDecision, choice: QuizChoice): number {
  if (choice.type === 'dahai') return discardProbability(decision.entry, choice.tile);
  if (choice.type === 'riichi') {
    const { reach } = riichiProbabilities(decision.entry);
    if (choice.tile === null || decision.declaration === undefined) return reach;
    return reach * discardProbability(decision.declaration, choice.tile);
  }
  return answerOptions(decision).find((o) => o.id === choice.id)?.probability ?? 0;
}

/**
 * 実戦の行動に当たる答え。打牌の判断なら打牌、そうでなければ答えのボタン。
 * リーチの判断は、実戦がダマなら打牌、リーチなら `{ type: 'riichi', tile: 宣言牌 }`（宣言牌の局面が牌譜に無ければ tile は null）。
 */
export function actualChoice(decision: QuizDecision): QuizChoice {
  const { actual } = decision.entry;
  if (decision.kind === 'discard' && actual.type === 'dahai') return { type: 'dahai', tile: actual.pai };
  if (decision.kind === 'riichi') {
    if (actual.type === 'dahai') return { type: 'dahai', tile: actual.pai };
    if (actual.type === 'reach') return { type: 'riichi', tile: declaredTile(decision) };
  }
  return { type: 'option', id: optionIdOfAction(actual) };
}

/** AI の 1 位（結果 JSON の候補の先頭。q_value が最大のもの）に当たる答え。リーチの判断は、確率の大きい側と、その側の候補の1位。 */
export function topChoice(decision: QuizDecision): QuizChoice | null {
  const top = decision.entry.details[0]?.action;
  if (top === undefined) return null;
  if (decision.kind === 'discard') return top.type === 'dahai' ? { type: 'dahai', tile: top.pai } : null;
  if (decision.kind === 'riichi') return riichiTopChoice(decision);
  return topButtonChoice(decision);
}

/**
 * AI の1位に当たる答えの確率（答えのボタンと同じまとめ方）。打牌の判断で、1位が打牌でない（九種九牌など）ときは、その行動の確率。
 * 候補が無ければ 0。
 */
export function topProbability(decision: QuizDecision): number {
  const top = topChoice(decision);
  if (top !== null) return choiceProbability(decision, top);
  return decision.entry.details[0]?.prob ?? 0;
}

/**
 * 答えが正解か。
 * - 打牌: AI の1位と同じか、答えの確率が 1位の確率の半分以上（E-59）
 * - 鳴き・和了・カン: 確率が最大のボタンだけ。同じ確率のボタンは、どれも正解（E-62）
 * - リーチ: リーチかダマかが確率の大きいほうで、切る牌がその側の候補の1位の確率の半分以上（E-63）。
 *   前の形（`option`）で保存した答えは、前の決まり（E-59）で判定する（保存してある判定は付け直さない）
 */
export function isCorrectChoice(decision: QuizDecision, choice: QuizChoice): boolean {
  if (decision.kind === 'discard') {
    return isCorrectAnswer(choiceProbability(decision, choice), topProbability(decision), matchesTopChoice(decision, choice));
  }
  if (decision.kind === 'riichi') {
    if (choice.type === 'option') {
      return isCorrectAnswer(choiceProbability(decision, choice), topButton(decision)?.probability ?? 0, matchesTopChoice(decision, choice));
    }
    return judgeRiichi(decision, choice).correct;
  }
  if (choice.type !== 'option') return false;
  return maxButtons(decision).some((option) => option.id === choice.id);
}

/**
 * 答えが AI の1位と同じか（打牌は、赤五と普通の五を同じ牌として）。AI の1位が無ければ false。
 * リーチの判断は、リーチ・ダマと切る牌が、どちらも1位（宣言牌の局面が無いリーチは、リーチが1位なら）。
 */
export function matchesTopChoice(decision: QuizDecision, choice: QuizChoice): boolean {
  if (decision.kind === 'riichi') {
    if (decision.entry.details[0] === undefined) return false;
    if (choice.type === 'option') {
      const top = topButtonChoice(decision);
      return top !== null && sameChoice(choice, top);
    }
    return judgeRiichi(decision, choice).matchesTop;
  }
  const top = topChoice(decision);
  return top !== null && sameChoice(choice, top);
}

/** 同じ答えか（打牌は、赤五と普通の五を同じ牌として）。 */
export function sameChoice(a: QuizChoice, b: QuizChoice): boolean {
  if (a.type === 'dahai' && b.type === 'dahai') return plainTile(a.tile) === plainTile(b.tile);
  if (a.type === 'option' && b.type === 'option') return a.id === b.id;
  if (a.type === 'riichi' && b.type === 'riichi') {
    return a.tile === null || b.tile === null ? a.tile === b.tile : plainTile(a.tile) === plainTile(b.tile);
  }
  return false;
}

/** 答えの言い方。例: 打3m・東をポン・6sをチー（4s 5s）・リーチしない・リーチ（打5m）・リーチ。 */
export function choiceText(decision: QuizDecision, choice: QuizChoice): string {
  const discardText = (tile: Tile) => actionLabel({ type: 'dahai', actor: decision.board.playerId, pai: tile, tsumogiri: false }, decision.kind);
  if (choice.type === 'dahai') return discardText(choice.tile);
  if (choice.type === 'riichi') return choice.tile === null ? 'リーチ' : `リーチ（${discardText(choice.tile)}）`;
  return answerOptions(decision).find((o) => o.id === choice.id)?.text ?? choice.id;
}

/** 実戦の行動の言い方（出題の見出し「実戦：打3m」に使う）。 */
export function actualText(decision: QuizDecision): string {
  if (decision.kind === 'discard') return actionLabel(decision.entry.actual, decision.kind);
  return choiceText(decision, actualChoice(decision));
}
