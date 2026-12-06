/**
 * 答え合わせの内容（AI の候補・確率・受け入れ枚数の比較）を、答えを出したときに初めて組み立てる（U-1）。
 * 答える前の画面には、ここで作るものを一切出さない（呼ぶ側が、答え合わせを押すまで呼ばない）。
 *
 * 組み立てるのは、エンジンの計算をつなぎ、画面に出す順に並べるだけ:
 * - AI の評価の棒: 候補の確率の高い順に、上位 4 つと、自分の答え・実戦の行動（どれにも当たらない自分の答えは、確率 0 で足す）
 * - 受け入れ枚数の行（打牌の判断だけ）: 自分・実戦・AI・最大。同じ打牌の行は 1 つにまとめる（E-22: 手牌だけの枚数と残り）
 * - 一言: 自分の打牌と AI の打牌の、向聴数と受け入れ枚数の比べ方
 * - 役の欄（F13。R14-1）: 自分・実戦・AI の行動ごとの、確定している役・近い役・役無しの警告（エンジンの `yakuBoxOf`）
 * - 待ちと打点（F14。R15-2・R15-3）: 聴牌になる行動ごとの、待ち牌ごとの役・飜・符・点数と待ちの形（エンジンの `waitBoxOf`）。タブ「待ちと打点」の中身
 * - 守備の目安（F14。R15-2・R15-4・R16-6）: 他家のリーチがある場面の、切れる牌ごとの現物・スジ・壁・字牌・無スジと、副露の気配の 1 行（エンジンの `dangerBoxOf`）。タブ「守備」の中身
 */
import {
  actualButtonChoice,
  actualChoice,
  answerOptions,
  choiceProbability,
  choiceText,
  compareDiscardUkeire,
  dangerBoxOf,
  declaredTile,
  discardCandidates,
  findDiscardDetail,
  followAfterTwoShanten,
  isCorrectByLegacyRule,
  isCorrectChoice,
  matchesTopChoice,
  plainTile,
  riichiProbabilities,
  riichiTileCandidates,
  riichiTopSide,
  sameChoice,
  shantenTag,
  topButton,
  topButtonChoice,
  topChoice,
  topProbability,
  yakuBoxOf,
  type AnswerOption,
  type DangerBox,
  type Decision,
  type DiscardCandidate,
  type DiscardDetail,
  type MainAi,
  type MainView,
  type QuizChoice,
  type Tile,
  type TwoShantenFollow,
  type WaitBox,
  type YakuBox,
  waitBoxOf,
} from '@jantama/engine';

import { formatBarProbability } from './aiBars';

export type BarMark = '自分' | '実戦' | 'AI';
export type BarKind = 'you' | 'top' | 'act' | 'other';

/** AI の評価の棒 1 本（打牌は牌、ほかの判断は答えのボタン）。 */
export interface Bar {
  key: string;
  tags: BarMark[];
  kind: BarKind;
  tile: Tile | null;
  option: AnswerOption | null;
  probability: number;
}

export type UkeireTag = '自分' | '実戦' | 'AI' | '最大';

/** 受け入れ枚数の行 1 つ。 */
export interface UkeireRow {
  tags: UkeireTag[];
  tile: Tile;
  detail: DiscardDetail;
  color: 'you' | 'top' | 'act' | 'max';
  /** いちばん進む打牌より向聴数が多い（枚数で比べられない）。 */
  worse: boolean;
}

export interface UkeireBox {
  rows: UkeireRow[];
  /** 棒の長さをそろえる、行の受け入れ枚数の最大。 */
  maxCount: number;
  /** いちばん進む打牌の向聴数。 */
  minShanten: number;
  anyWorse: boolean;
  /** 自分の打牌と AI の打牌の比べ方の一言。AI の 1 位が打牌でないときは空。 */
  takeaway: string;
  /** 天鳳牌理のリンク（ツモ牌を含む手牌）。 */
  pairiUrl: string;
  /** 判断の手牌（ツモ牌を含む）。2 向聴からの先の計算に使う。 */
  tiles: Tile[];
  /** 切る牌の種類ごとの結果（行の中の牌の結果を引く）。 */
  details: DiscardDetail[];
}

/** 正解の決まりの種類。half: 1位か 1位の半分以上（打牌。E-59）、max: 確率が最大のボタンだけ（鳴き・カン・和了。E-62）、riichi: リーチかダマかと切る牌（E-63）。 */
export type VerdictRule = 'half' | 'max' | 'riichi';

/** リーチの判断（新しい形の答え）の、答え合わせの内容（E-63）。 */
export interface RiichiReveal {
  /** リーチの確率（リーチの候補の合計）。 */
  reach: number;
  /** ダマの確率（打牌の候補の合計）。 */
  dama: number;
  /** 「リーチ 51.2%・ダマ 48.8%」。 */
  line: string;
  /** ダマの打牌の候補の棒（手牌の上の棒を出せない過去の盤面で、右の欄に出す）。 */
  damaBars: Bar[];
  /** 宣言牌の局面の候補の棒。自分の答えか実戦がリーチで、宣言牌の局面が牌譜にあるときだけ。 */
  declarationBars: Bar[] | null;
  /** 自分の答えがリーチで、宣言牌の局面が牌譜に無いときの、宣言牌の AI の評価が無いわけの一言。 */
  note: string | null;
}

/** 宣言牌の局面が牌譜に無い理由（実戦でリーチしなかったとき）。 */
export const NO_DECLARATION_NOT_RIICHI = '実戦ではリーチしなかったので、宣言牌の AI の評価はありません。';
/** 宣言牌の局面が牌譜に無い理由（実戦でリーチしたが、宣言牌の選択肢が 1 つだけで、記録が作られなかったとき）。 */
export const NO_DECLARATION_SINGLE = '実戦では宣言牌の選択肢が 1 つだけだったので、宣言牌の AI の評価はありません。';

/**
 * 「Epsilon を主にする」設定のときの、判定の材料（R19）。`view` は、この判断を Epsilon で読んだ形（`createEpsilonMain` が作る）。結果が無い半荘・
 * Epsilon の評価が当てはまらない判断では null で、そのときは Mortal で判定し、`note` がそのわけ（画面に静かな一言を出す）。
 * 渡さないとき（設定が `mortal`）は、いままでどおり Mortal で判定する。
 */
export interface RevealMain {
  view: MainView | null;
  note: JudgeNote;
}

/** Mortal で判定したわけ（設定が `epsilon` なのに）。no-result: この半荘に Epsilon の結果が無い、no-eval: この判断に Epsilon の評価が当てはまらない。 */
export type JudgeNote = 'no-result' | 'no-eval';

export interface RevealModel {
  /** 判定に使った AI の、自分の答えの確率（Mortal 判定なら Mortal の、Epsilon 判定なら Epsilon の。画面の「AI が…の確率で選ぶ手です」）。 */
  probability: number;
  /** 判定に使った AI（設定 `main_ai`。結果が無い半荘・評価が当てはまらない判断は、設定が `epsilon` でも `mortal`）。 */
  judgedBy: MainAi;
  /** 設定が `epsilon` なのに Mortal で判定したときの、そのわけ（それ以外は null）。 */
  judgeNote: JudgeNote | null;
  /** 判定に使った判断（Mortal 判定は元の判断。Epsilon 判定は、候補を Epsilon のものに差し替えた判断。僅差の一言が読む）。 */
  verdictDecision: Decision;
  /** Mortal の判定（Epsilon で判定したときも、Mortal の判定を持つ。2 つの AI の札と、どちらの AI が判定した答えかの見分けに使う）。 */
  mortalCorrect: boolean;
  /** Epsilon の判定（Epsilon の評価が当てはまる判断だけ。無ければ null）。 */
  epsilonCorrect: boolean | null;
  /** 正解か（打牌: AI の1位と同じか 1位の確率の半分以上〔E-59〕、鳴き・カン・和了: 確率が最大のボタン〔E-62〕、リーチ: E-63）。判定に使った AI の値で。 */
  correct: boolean;
  /** 正解の決まりの種類（正解の一言の言い方を決める）。前の形のリーチの答えは half（前の決まりで判定したため）。 */
  rule: VerdictRule;
  /** リーチの判断の判定に使った「リーチ 51.2%・ダマ 48.8%」（判定に使った AI の確率。Epsilon で判定したときは、`riichi.line` と別）。リーチの判断でなければ null。 */
  verdictLine: string | null;
  /** リーチの判断（新しい形の答え）の答え合わせ。それ以外は null。 */
  riichi: RiichiReveal | null;
  /** 前の決まり（確率 5% 以上で正解。2026-11-02 まで）での判定。保存してある答えが、前の決まりで判定されたものかを見分ける。 */
  legacyCorrect: boolean;
  /** 自分の答えが AI の1位と同じか。 */
  matchesTop: boolean;
  /** AI の1位の確率（答えのボタンと同じまとめ方）。 */
  topProbability: number;
  /** AI の1位の答えの言い方（例: 打5m・リーチしない）。1位が答えの形にならないとき（九種九牌など）は null。 */
  topText: string | null;
  bars: Bar[];
  /** 実戦の打牌（打牌の判断で、実戦が打牌のとき。リーチの判断は、実戦のダマの打牌か宣言牌）。 */
  actualTile: Tile | null;
  /** AI の 1 位の打牌（打牌の判断で、1 位が打牌のとき。リーチの判断は、1位の側の候補の1位の牌）。 */
  topTile: Tile | null;
  ukeire: UkeireBox | null;
  /** 欄「役」の中身。比べる行動が無い判断（カン・和了）は null。 */
  yaku: YakuBox | null;
  /** タブ「待ちと打点」の中身。聴牌になる行動が無い場面は null（タブを出さない）。 */
  waits: WaitBox | null;
  /** タブ「守備」の中身。他家のリーチも副露の気配の 1 行の人も無い場面と、切れる牌が無い判断は null（タブを出さない）。 */
  danger: DangerBox | null;
}

/** 確率の書き方: 97.72%、0.01% 未満は <0.01%。 */
export function formatProbability(probability: number): string {
  const percent = probability * 100;
  return percent >= 0.01 ? `${percent.toFixed(2)}%` : '<0.01%';
}

function barKind(tags: readonly BarMark[]): BarKind {
  if (tags.includes('自分')) return 'you';
  if (tags.includes('AI')) return 'top';
  if (tags.includes('実戦')) return 'act';
  return 'other';
}

/** 自分の打牌と AI の打牌の比べ方の一言（9回目のサンプルの文言）。 */
function takeawayOf(mine: DiscardDetail, ai: DiscardDetail | undefined, same: boolean): string {
  if (ai === undefined) return '';
  if (same) return 'AIと同じ打牌です';
  if (mine.shanten > ai.shanten) {
    return `自分の打牌は${shantenTag(mine.shanten)}、AIの打牌は${shantenTag(ai.shanten)} → 向聴数で差がついた`;
  }
  if (mine.shanten < ai.shanten) {
    return '自分の打牌のほうが向聴数が少ない → 受け入れ枚数ではなく、守備・打点・形の質で差がついた';
  }
  if (ai.ukeire < mine.ukeire) return 'AIの打牌のほうが受け入れが少ない → 形の質・打点・守備のどれかで差がついた';
  if (ai.ukeire === mine.ukeire) return '受け入れ枚数は同じ → 形の質・打点・守備のどれかで差がついた';
  return 'AIの打牌のほうが受け入れが多い → 受け入れ枚数で差がついた';
}

/**
 * 切る牌の候補の棒（確率の高い順の上位 4 つと、自分の答え・実戦の牌。自分の答えが候補に無いときは、確率 0 で足す）。
 * 鍵の頭 `prefix` は、棒の一覧ごとに分ける（dahai: 打牌・ダマ、riichi: 宣言牌）。
 */
function tileBars(candidates: readonly DiscardCandidate[], marks: { mine: Tile | null; actual: Tile | null; top: Tile | null }, prefix: string): Bar[] {
  const { mine, actual: actualTile, top: topTile } = marks;
  const sorted = [...candidates].sort((a, b) => b.probability - a.probability);
  const list = mine === null || sorted.some((c) => c.tile === mine) ? sorted : [...sorted, { tile: mine, probability: 0, q: 0 }];
  const rows = list.filter((c, index) => index < 4 || c.tile === mine || c.tile === actualTile);
  return rows.map((c) => {
    const tags: BarMark[] = [];
    if (c.tile === mine) tags.push('自分');
    if (c.tile === actualTile) tags.push('実戦');
    if (c.tile === topTile) tags.push('AI');
    return { key: `${prefix}:${c.tile}`, tags, kind: barKind(tags), tile: c.tile, option: null, probability: c.probability };
  });
}

function discardBars(decision: Decision, choice: Extract<QuizChoice, { type: 'dahai' }>): Bar[] {
  const { entry } = decision;
  const actualTile = entry.actual.type === 'dahai' ? entry.actual.pai : null;
  const topAction = entry.details[0]?.action;
  const topTile = topAction?.type === 'dahai' ? topAction.pai : null;
  return tileBars(discardCandidates(entry), { mine: choice.tile, actual: actualTile, top: topTile }, 'dahai');
}

/** 答えが指す牌（打牌の答えとリーチの宣言牌。ボタンの答えと、宣言牌の無いリーチは null）。 */
function tileOf(choice: QuizChoice | null): Tile | null {
  return choice !== null && (choice.type === 'dahai' || choice.type === 'riichi') ? choice.tile : null;
}

/** リーチの判断の答え合わせ（新しい形の答え。E-63）。 */
function riichiReveal(decision: Decision, choice: Extract<QuizChoice, { type: 'dahai' | 'riichi' }>): RiichiReveal {
  const { reach, dama } = riichiProbabilities(decision.entry);
  const topSide = riichiTopSide(decision.entry);
  const actual = actualChoice(decision);
  const damaCandidates = discardCandidates(decision.entry);
  const damaBars = tileBars(
    damaCandidates,
    { mine: choice.type === 'dahai' ? choice.tile : null, actual: actual.type === 'dahai' ? actual.tile : null, top: topSide === 'dama' ? (damaCandidates[0]?.tile ?? null) : null },
    'dahai',
  );
  const declaration = riichiTileCandidates(decision, 'riichi');
  const answeredRiichi = choice.type === 'riichi';
  const actualRiichi = decision.entry.actual.type === 'reach';
  let declarationBars: Bar[] | null = null;
  let note: string | null = null;
  if (declaration !== null) {
    if (answeredRiichi || actualRiichi) {
      declarationBars = tileBars(
        declaration,
        { mine: choice.type === 'riichi' ? choice.tile : null, actual: declaredTile(decision), top: topSide === 'riichi' ? (declaration[0]?.tile ?? null) : null },
        'riichi',
      );
    }
  } else if (answeredRiichi) {
    note = actualRiichi ? NO_DECLARATION_SINGLE : NO_DECLARATION_NOT_RIICHI;
  }
  return {
    reach,
    dama,
    line: `リーチ ${formatBarProbability(reach)}・ダマ ${formatBarProbability(dama)}`,
    damaBars,
    declarationBars,
    note,
  };
}

/** 打牌以外の判断の評価の行。`choice` は自分の答え（通して見る画面の、答える場面でない手番では無いので null）。 */
function optionBars(decision: Decision, choice: QuizChoice | null): Bar[] {
  const options = [...answerOptions(decision)].sort((a, b) => b.probability - a.probability);
  // リーチの判断のボタン（リーチ／しない）は、前の形の答えと通して見る画面の評価の行。実戦と1位もボタンの形で見る
  const riichi = decision.kind === 'riichi';
  const actual = riichi ? actualButtonChoice(decision) : actualChoice(decision);
  const top = riichi ? topButtonChoice(decision) : topChoice(decision);
  const rows = options.filter(
    (o, index) =>
      index < 4 ||
      (choice !== null && sameChoice(choice, { type: 'option', id: o.id })) ||
      sameChoice(actual, { type: 'option', id: o.id }),
  );
  return rows.map((o) => {
    const as: QuizChoice = { type: 'option', id: o.id };
    const tags: BarMark[] = [];
    if (choice !== null && sameChoice(choice, as)) tags.push('自分');
    if (sameChoice(actual, as)) tags.push('実戦');
    if (top !== null && sameChoice(top, as)) tags.push('AI');
    return { key: `option:${o.id}`, tags, kind: barKind(tags), tile: null, option: o, probability: o.probability };
  });
}

/**
 * 通して見る画面で、答える場面でない自分の判断（打牌以外）の、AI の評価の行。自分の答えが無いので、印は実戦と AI だけ。
 * 打牌の判断は、手牌の上の棒（`aiBars.ts`）で出すので、空を返す。
 */
export function browseBars(decision: Decision): Bar[] {
  return decision.kind === 'discard' ? [] : optionBars(decision, null);
}

function ukeireBox(decision: Decision, mineTile: Tile): UkeireBox | null {
  const cmp = compareDiscardUkeire(decision, mineTile);
  if (cmp === null || cmp.details.length === 0) return null;
  const { details } = cmp;
  const mine = plainTile(mineTile);
  const actualTile = cmp.actual?.tile ?? null;
  const topTile = cmp.top?.tile ?? null;
  const bestTile = cmp.best.some((o) => o.tile === mine)
    ? mine
    : topTile !== null && cmp.best.some((o) => o.tile === topTile)
      ? topTile
      : (cmp.best[0]?.tile ?? mine);
  const defs: Array<[UkeireTag, Tile | null, UkeireRow['color']]> = [
    ['自分', mine, 'you'],
    ['実戦', actualTile, 'act'],
    ['AI', topTile, 'top'],
    ['最大', bestTile, 'max'],
  ];
  const minShanten = Math.min(...details.map((d) => d.shanten));
  const merged: Array<{ tile: Tile; tags: UkeireTag[]; colors: UkeireRow['color'][] }> = [];
  for (const [tag, tile, color] of defs) {
    if (tile === null) continue;
    const found = merged.find((row) => row.tile === tile);
    if (found !== undefined) {
      found.tags.push(tag);
      found.colors.push(color);
    } else {
      merged.push({ tile, tags: [tag], colors: [color] });
    }
  }
  const rows: UkeireRow[] = [];
  for (const row of merged) {
    const detail = findDiscardDetail(details, row.tile);
    if (detail === undefined) continue;
    const color = row.colors.includes('you') ? 'you' : row.colors.includes('top') ? 'top' : row.colors.includes('act') ? 'act' : 'max';
    rows.push({ tags: row.tags, tile: row.tile, detail, color, worse: detail.shanten > minShanten });
  }
  const mineDetail = findDiscardDetail(details, mine);
  const aiDetail = topTile === null ? undefined : findDiscardDetail(details, topTile);
  const tiles = decision.board.drawn === null ? [...decision.board.hand] : [...decision.board.hand, decision.board.drawn];
  return {
    rows,
    maxCount: Math.max(1, ...rows.map((r) => r.detail.ukeire)),
    minShanten,
    anyWorse: rows.some((r) => r.worse),
    takeaway: mineDetail === undefined ? '' : takeawayOf(mineDetail, aiDetail, topTile !== null && topTile === mine),
    pairiUrl: cmp.pairiUrl,
    tiles,
    details,
  };
}

/** 「リーチ 51.2%・ダマ 48.8%」（リーチの判断の判定に使った確率）。 */
function riichiLineOf(decision: Decision): string {
  const { reach, dama } = riichiProbabilities(decision.entry);
  return `リーチ ${formatBarProbability(reach)}・ダマ ${formatBarProbability(dama)}`;
}

/**
 * 答え合わせの内容。正解は、打牌: AI の1位と同じか、答えの確率が 1位の確率の半分以上（E-59）、鳴き・カン・和了: 確率が最大のボタンだけ（E-62）、
 * リーチ: リーチかダマかが確率の大きいほうで、切る牌がその側の候補の1位の半分以上（E-63）。
 * 前の形（ボタン）で保存したリーチの答えは、前の決まり（E-59）と前の見た目（リーチ／しないの棒）で組み立てる。
 * `main`（R19）: 「Epsilon を主にする」設定のとき、判定の材料。Epsilon で判定するのは、判定に関わる値（正解か・1位の確率と答え・自分の答えの確率・僅差の一言の元）だけで、
 * 棒・一覧・受け入れ枚数・役などの表示は、元の判断（Mortal の記録）のまま。
 */
export function buildReveal(decision: Decision, choice: QuizChoice, main?: RevealMain): RevealModel {
  // 判定に使う判断。Epsilon を主にして、Epsilon の評価が当てはまるときだけ、候補を Epsilon のものに差し替えた判断。表示（棒・一覧・受け入れ・役）は、いつも元の判断
  const epsilon = main?.view ?? null;
  const judged = epsilon === null ? decision : epsilon.decision;
  const probability = choiceProbability(judged, choice);
  const legacyRiichi = decision.kind === 'riichi' && choice.type === 'option';
  const top = legacyRiichi ? topButtonChoice(judged) : topChoice(judged);
  const rule: VerdictRule = decision.kind === 'discard' || legacyRiichi ? 'half' : decision.kind === 'riichi' ? 'riichi' : 'max';
  const mortalCorrect = isCorrectChoice(decision, choice);
  const verdict = {
    judgedBy: (epsilon === null ? 'mortal' : 'epsilon') as MainAi,
    judgeNote: main === undefined || epsilon !== null ? null : main.note,
    verdictDecision: judged,
    mortalCorrect,
    epsilonCorrect: epsilon === null ? null : isCorrectChoice(epsilon.decision, choice),
    correct: isCorrectChoice(judged, choice),
    rule,
    verdictLine: judged.kind === 'riichi' && !legacyRiichi ? riichiLineOf(judged) : null,
    // 前の決まり（AI の確率 5% 以上で正解）は、Mortal の確率の決まり。どの AI で判定していても、Mortal の確率で見分ける
    legacyCorrect: isCorrectByLegacyRule(epsilon === null ? probability : choiceProbability(decision, choice)),
    matchesTop: matchesTopChoice(judged, choice),
    topProbability: legacyRiichi ? (topButton(judged)?.probability ?? 0) : topProbability(judged),
    topText: top === null ? null : choiceText(judged, top),
  };
  if (decision.kind === 'riichi' && (choice.type === 'dahai' || choice.type === 'riichi')) {
    const riichi = riichiReveal(decision, choice);
    return {
      probability,
      ...verdict,
      riichi,
      bars: riichi.damaBars,
      actualTile: tileOf(actualChoice(decision)),
      topTile: tileOf(topChoice(decision)),
      ukeire: null,
      yaku: yakuBoxOf(decision, choice),
      waits: waitBoxOf(decision, choice),
      danger: dangerBoxOf(decision, choice),
    };
  }
  if (decision.kind === 'discard' && choice.type === 'dahai') {
    const topAction = decision.entry.details[0]?.action;
    return {
      probability,
      ...verdict,
      riichi: null,
      bars: discardBars(decision, choice),
      actualTile: decision.entry.actual.type === 'dahai' ? decision.entry.actual.pai : null,
      topTile: topAction?.type === 'dahai' ? topAction.pai : null,
      ukeire: ukeireBox(decision, choice.tile),
      yaku: yakuBoxOf(decision, choice),
      waits: waitBoxOf(decision, choice),
      danger: dangerBoxOf(decision, choice),
    };
  }
  return {
    probability,
    ...verdict,
    riichi: null,
    bars: optionBars(decision, choice),
    actualTile: null,
    topTile: null,
    ukeire: null,
    yaku: yakuBoxOf(decision, choice),
    waits: waitBoxOf(decision, choice),
    danger: dangerBoxOf(decision, choice),
  };
}

/**
 * 2 向聴からの先（E-23）。行を開いたときに初めて数える。切ったあとが 2 向聴でなければ null。
 * `tiles` は判断の手牌（ツモ牌を含む）、`discard` は切る牌。
 */
export function followOf(tiles: readonly Tile[], discard: Tile): TwoShantenFollow | null {
  const index = tiles.findIndex((t) => plainTile(t) === plainTile(discard));
  if (index < 0) return null;
  return followAfterTwoShanten(tiles.filter((_, i) => i !== index));
}


