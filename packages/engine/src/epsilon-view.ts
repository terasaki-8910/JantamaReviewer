/**
 * Epsilon の評価を画面に出すための、純粋な計算（F26 の画面。docs/epsilon-ui.md。確認シート 18 回目・19 回目で承認）。
 * 結果文書の読み取りと判断への当てはめは `epsilon.ts`。ここは、その結果を「人に見せる形」にするところだけで、画面・時計・ファイルには触れない。
 *
 * - 等級（設計 2 章）: 損失 L（最善の手と比べた、着順の価値の差。0 以上）を、作者の解析アプリ（Epsilon AI Reviewer）の区切りで 4 つに分ける。
 *   最善（L = 0）・ほぼ同等（0 < L < 0.002）・やや損（0.002 ≤ L < 0.005）・悪手（L ≥ 0.005）。損失の無い文書は、等級を出さない
 * - 悪手の基準（作者の区切り。`EPSILON_AUTHOR_BAD_MOVE_RULE`）: 損失が 0.005 以上。`DEFAULT_EPSILON_BAD_MOVE_RULE`（確率 5% 未満）は、比べの試験のためだけに残す。
 *   2026-12-06 の確認シート 18 回目（R18-2）で、この基準に決まった。画面はこの値を渡して数える
 * - 2 つの AI の判定（設計 3.1。`twoAiVerdict`）: 自分の答えへの、Mortal の「正解・不正解」と、Epsilon の等級（最善とほぼ同等が「正解」、
 *   やや損と悪手が「不正解」）を 1 つの札にする。最善の手が同じかどうかではなく、自分の答えへの判定で決める
 * - 自分の答えが指す Epsilon の候補（`epsilonChoiceIndex`・`epsilonAnswerLoss`）: 出題の答え（`QuizChoice`）は、Epsilon の行動の鍵
 *   （`epsilonActionKey`）より粗い（鳴きは赤五を区別せず、ポン・カンは牌を持たず、自分の手番の「しない」には「何もしない」の候補が無い）ので、
 *   指す候補が複数あるときは、いちばん損失の小さい（並びの先の）ものを取る
 * - 候補の一覧（設計 3.2。`epsilonListRows`）: 最善から最大 5 行。5 行に入らない自分の答えと実戦の手は、最後に足す。名札（自分・実戦・Mortal）つき
 * - 一覧の書き方（Mortal の一覧と同じ。2026-12-06 の確認シート 18 回目 R18-4 の直し）: 行は、等級や損失ではなく、表示の確率（`EpsilonCandidate.prob`）で出す。
 *   打牌は牌ごと（`epsilonListRows`）、打牌以外の判断（鳴き・和了・カン・リーチ）は、Mortal の答えのボタンと同じにまとめて確率を足す（`epsilonOptionRows`）。
 *   リーチの判断の「リーチ xx%・ダマ xx%」の確率は `epsilonRiichiProbabilities`。等級（`epsilonGradeOf`）は、半荘の「Epsilon 悪手率」と
 *   2 つの AI の判定の札が使うために残し、一覧の行には出さない
 */
import type { Decision, DecisionKind } from './decision';
import {
  epsilonActionKey,
  type EpsilonAlignment,
  type EpsilonBadMoveRule,
  type EpsilonCandidate,
  type EpsilonJudgement,
} from './epsilon';
import { optionIdOfAction, type QuizChoice } from './quiz-choice';
import type { ReportEntry } from './report-types';
import { type Tile, plainTile, sortTiles } from './tiles';

// ---- 等級 ----

/** 等級。`best` = 最善、`near` = ほぼ同等、`minor` = やや損、`bad` = 悪手。 */
export type EpsilonGrade = 'best' | 'near' | 'minor' | 'bad';

/** ほぼ同等の上限（損失がこれ未満）。 */
export const EPSILON_NEAR_BELOW = 0.002;
/** 悪手の下限（損失がこれ以上）。やや損の上限でもある。 */
export const EPSILON_BAD_AT_LEAST = 0.005;

/** 等級の名前（作者の名前のまま）。 */
export const EPSILON_GRADE_NAMES: Readonly<Record<EpsilonGrade, string>> = {
  best: '最善',
  near: 'ほぼ同等',
  minor: 'やや損',
  bad: '悪手',
};

/** 作者の悪手の基準（損失が 0.005 以上）。画面の「Epsilon 悪手率」は、この基準で数える。 */
export const EPSILON_AUTHOR_BAD_MOVE_RULE: EpsilonBadMoveRule = { kind: 'loss', atLeast: EPSILON_BAD_AT_LEAST };

/** 損失の等級。損失が無ければ（温度の無いモデル）null。0 以下は最善（同じ値の手も含む）。 */
export function epsilonGradeOf(loss: number | null): EpsilonGrade | null {
  if (loss === null) return null;
  if (loss <= 0) return 'best';
  if (loss < EPSILON_NEAR_BELOW) return 'near';
  if (loss < EPSILON_BAD_AT_LEAST) return 'minor';
  return 'bad';
}

/** 等級が「正解」か（最善とほぼ同等。やや損と悪手は「不正解」）。 */
export function isEpsilonGradeCorrect(grade: EpsilonGrade): boolean {
  return grade === 'best' || grade === 'near';
}

/**
 * 損失の書き方: 小数第 3 位で切り捨てる（例 0.0049 → 0.004）。等級の区切り（0.002・0.005）は 0.001 の倍数なので、
 * 切り捨てると、出る数と等級がそろう（やや損は 0.002〜0.004、悪手は 0.005 以上）。四捨五入だと、0.005 に届かない
 * やや損が「0.005」と出て、悪手の「0.005」と並んでしまう。最善は「0」、0 でないのに 0.001 未満のものは「<0.001」。
 */
export function formatEpsilonLoss(loss: number): string {
  if (loss <= 0) return '0';
  // 浮動小数の誤差（0.005 * 1000 が 4.999… になる）を吸ってから切り捨てる
  const thousandths = Math.floor(loss * 1000 + 1e-9);
  return thousandths === 0 ? '<0.001' : (thousandths / 1000).toFixed(3);
}

// ---- 2 つの AI の判定 ----

export type TwoAiVerdictKind = 'both-correct' | 'both-wrong' | 'split';

/** 2 つの AI の判定の札。 */
export interface TwoAiVerdict {
  kind: TwoAiVerdictKind;
  /** 札の文字。 */
  label: '両AIとも正解' | '両AIとも不正解' | 'AIで判定が割れた';
  mortalCorrect: boolean;
  epsilonCorrect: boolean;
  epsilonGrade: EpsilonGrade;
  /** 割れたときだけ、札に添える文（例: 「Mortal は正解・Epsilon はやや損」）。 */
  note: string | null;
}

/**
 * 自分の答えへの、2 つの AI の判定。`mortalCorrect` は答え合わせの「正解」（`verdict.correct`。決まりは今のまま）、
 * `epsilonLoss` は自分の答えの Epsilon の損失（当てはまらない・損失が無いときは null で、札は出さない＝null を返す）。
 */
export function twoAiVerdict(mortalCorrect: boolean, epsilonLoss: number | null): TwoAiVerdict | null {
  const grade = epsilonGradeOf(epsilonLoss);
  if (grade === null) return null;
  const epsilonCorrect = isEpsilonGradeCorrect(grade);
  const kind: TwoAiVerdictKind = mortalCorrect === epsilonCorrect ? (mortalCorrect ? 'both-correct' : 'both-wrong') : 'split';
  const label = kind === 'both-correct' ? '両AIとも正解' : kind === 'both-wrong' ? '両AIとも不正解' : 'AIで判定が割れた';
  return {
    kind,
    label,
    mortalCorrect,
    epsilonCorrect,
    epsilonGrade: grade,
    note: kind === 'split' ? `Mortal は${mortalCorrect ? '正解' : '不正解'}・Epsilon は${EPSILON_GRADE_NAMES[grade]}` : null,
  };
}

// ---- 自分の答えが指す Epsilon の候補 ----

/** チーの答えの鍵（手牌から出す 2 枚。赤五は普通の五として）。`quiz-choice.ts` の答えのボタンの鍵と同じ。 */
function chiAnswerId(consumed: readonly Tile[]): string {
  return `chi:${sortTiles(consumed.map(plainTile)).join('+')}`;
}

/**
 * 自分の答えが指す Epsilon の候補の位置（`candidates` は最善が先の並び。複数に当たるときは、先のもの＝損失が小さいもの）。当たらなければ null。
 * - 打牌（`dahai`）: その牌の打牌。赤五は別の候補で、同じ牌が無いときだけ、赤を区別せずに探す
 * - リーチの宣言（`riichi`）: リーチの候補（リーチ宣言つきの打牌の、最小の損失。宣言牌ごとの評価は、宣言牌の局面の評価）
 * - ボタン（`option`）: チー（組み合わせ。赤五は区別しない）・ポン・カン（どのカンも 1 つ）・リーチ・和了・スルー。
 *   「しない」（`pass`）は、「何もしない」の候補があればそれ、無ければ（自分の手番のリーチ・カン・和了）いちばんよい打牌
 */
export function epsilonChoiceIndex(candidates: readonly EpsilonCandidate[], kind: DecisionKind, choice: QuizChoice): number | null {
  const find = (test: (candidate: EpsilonCandidate) => boolean): number | null => {
    const at = candidates.findIndex(test);
    return at < 0 ? null : at;
  };
  if (choice.type === 'dahai') {
    const exact = find((c) => c.action.type === 'dahai' && c.action.pai === choice.tile);
    if (exact !== null) return exact;
    return find((c) => c.action.type === 'dahai' && plainTile(c.action.pai) === plainTile(choice.tile));
  }
  if (choice.type === 'riichi') return find((c) => c.action.type === 'reach');
  const { id } = choice;
  if (id.startsWith('chi:')) return find((c) => c.action.type === 'chi' && chiAnswerId(c.action.consumed) === id);
  switch (id) {
    case 'pon':
      return find((c) => c.action.type === 'pon');
    case 'kan':
      return find((c) => c.action.type === 'ankan');
    case 'reach':
      return find((c) => c.action.type === 'reach');
    case 'hora':
      return find((c) => c.action.type === 'hora');
    case 'pass': {
      const none = find((c) => c.action.type === 'none');
      if (none !== null || kind === 'call') return none;
      return find((c) => c.action.type === 'dahai');
    }
    default:
      return null;
  }
}

/** 自分の答えの Epsilon の損失（当てはまらなければ null＝札も名札も出さない。損失の無い文書は loss が null）。 */
export interface EpsilonAnswerLoss {
  /** 判断の候補（`judgement.candidates`）の中の、答えが指す候補の位置。 */
  index: number;
  /** 損失（最善の手と比べた、着順の価値の差）。無ければ null。 */
  loss: number | null;
  /**
   * リーチの宣言（宣言牌つき）の答えで、宣言牌の局面の評価に当てはまったときの、その候補の位置（`declaration.candidates` の中）。
   * それ以外は null。
   */
  declarationIndex: number | null;
}

/**
 * 自分の答えの損失。リーチの宣言（宣言牌つき）は、リーチの損失に、宣言牌の局面の中での、その牌の損失（その中の最善から引き直した値）を足したもの
 * （リーチ宣言つきの打牌 1 つ分の、元の損失と同じ）。宣言牌の局面の評価が無いときは、リーチの損失（宣言牌を選ばないときの値）のまま。
 */
export function epsilonAnswerLoss(
  judgement: EpsilonJudgement,
  kind: DecisionKind,
  choice: QuizChoice,
  declaration: EpsilonJudgement | null = null,
): EpsilonAnswerLoss | null {
  const index = epsilonChoiceIndex(judgement.candidates, kind, choice);
  if (index === null) return null;
  const candidate = judgement.candidates[index] as EpsilonCandidate;
  let declarationIndex: number | null = null;
  let loss = candidate.loss;
  if (choice.type === 'riichi' && choice.tile !== null && declaration !== null) {
    const at = epsilonChoiceIndex(declaration.candidates, 'discard', { type: 'dahai', tile: choice.tile });
    if (at !== null) {
      declarationIndex = at;
      const extra = (declaration.candidates[at] as EpsilonCandidate).loss;
      loss = loss === null || extra === null ? null : loss + extra;
    }
  }
  return { index, loss, declarationIndex };
}

/**
 * リーチの判断の宣言牌の局面の評価（リーチ宣言つきの打牌だけに絞った評価）。実戦でリーチを宣言し、その次の判断が宣言牌の局面のときだけある
 * （`Decision.declaration`。判断の通し番号が 1 つ後の判断）。無ければ null。
 */
export function epsilonDeclarationOf(
  alignment: Pick<EpsilonAlignment, 'byDecision'>,
  decision: Pick<Decision, 'index' | 'kind' | 'declaration'>,
): EpsilonJudgement | null {
  if (decision.kind !== 'riichi' || decision.declaration === undefined) return null;
  const next = alignment.byDecision.get(decision.index + 1);
  return next !== undefined && next.declaration ? next : null;
}

/** Mortal の 1 位の行動の鍵（`epsilonActionKey` と同じ決まり）。記録に候補が無ければ null。 */
export function mortalTopKeyOf(entry: Pick<ReportEntry, 'details'>): string | null {
  const top = entry.details[0]?.action;
  return top === undefined ? null : epsilonActionKey(top);
}

// ---- 候補の一覧 ----

/** 一覧の行の名札。 */
export type EpsilonRowTag = '自分' | '実戦' | 'Mortal';

/** 一覧に出す候補の数（最善から）。 */
export const EPSILON_LIST_LIMIT = 5;

/** 名札の付け方。どれも、行動の鍵（`epsilonActionKey`）で指す。`answerKey` は自分の答え（通して見る画面の答える場面でない手は null）。 */
export interface EpsilonListMarks {
  answerKey?: string | null;
  /** 実戦の手。 */
  actualKey?: string | null;
  /** Mortal の 1 位。 */
  mortalKey?: string | null;
}

export interface EpsilonListRow {
  /** 行動の鍵。 */
  key: string;
  candidate: EpsilonCandidate;
  /** 等級。損失の無い文書は null。 */
  grade: EpsilonGrade | null;
  /** 名札（自分・実戦・Mortal の順）。 */
  tags: EpsilonRowTag[];
}

/**
 * Epsilon の候補の一覧の行（設計 3.2）。最善（損失の小さい順）から最大 5 行、そのあとに、5 行に入らなかった自分の答えと実戦の手を、
 * 最善に近い順に足す。Mortal の名札は、一覧に出る行のうち、Mortal の 1 位に当たる行に付ける（一覧に出ない Mortal の 1 位は足さない）。
 * `candidates` は最善が先（`EpsilonJudgement.candidates`、または、その中の絞り込み）。
 */
export function epsilonListRows(candidates: readonly EpsilonCandidate[], marks: EpsilonListMarks = {}): EpsilonListRow[] {
  const { answerKey = null, actualKey = null, mortalKey = null } = marks;
  const keyed = candidates.map((candidate) => ({ candidate, key: epsilonActionKey(candidate.action) }));
  const shown = keyed.filter((_, index) => index < EPSILON_LIST_LIMIT);
  const extras = keyed.filter((row, index) => index >= EPSILON_LIST_LIMIT && (row.key === answerKey || row.key === actualKey));
  return [...shown, ...extras].map(({ candidate, key }) => {
    const tags: EpsilonRowTag[] = [];
    if (key === answerKey) tags.push('自分');
    if (key === actualKey) tags.push('実戦');
    if (key === mortalKey) tags.push('Mortal');
    return { key, candidate, grade: epsilonGradeOf(candidate.loss), tags };
  });
}

// ---- 打牌以外の判断の一覧（Mortal の答えのボタンと同じまとめ方）----

/** 打牌以外の判断の一覧の名札の付け方。どれも、答えのボタンの鍵（`optionIdOfAction`。chi:3s+5s・pon・kan・reach・hora・pass）で指す。 */
export interface EpsilonOptionMarks {
  /** 自分の答え（通して見る画面の答える場面でない手は null）。 */
  answerId?: string | null;
  /** 実戦の手。 */
  actualId?: string | null;
  /** Mortal の 1 位のボタン。 */
  mortalId?: string | null;
}

export interface EpsilonOptionRow {
  /** 答えのボタンの鍵。 */
  id: string;
  /**
   * 行の代表の候補（まとめた候補の中で、損失がいちばん小さいもの）。名前と牌の描き方に使う
   * （「スルー・しない・スキップ」の行では、「何もしない」の候補か、いちばんよい打牌）。
   */
  candidate: EpsilonCandidate;
  /** 表示の確率（まとめた候補の合計）。 */
  probability: number;
  /** 名札（自分・実戦・Mortal の順）。 */
  tags: EpsilonRowTag[];
}

/**
 * 打牌以外の判断（鳴き・和了・カン・リーチ）の候補の一覧の行。Mortal の答えのボタン（`answerOptions`）と同じにまとめて、確率を足す:
 * チーは組み合わせごと（赤五を区別しない）、ポン・カン・リーチ・和了は 1 つずつ、スルー・しない・スキップは「何もしない」の候補（無ければ、
 * ほかの候補＝ふつうの打牌や九種九牌の合計）。確率の大きい順（同じなら、最善が先の並びのまま）に最大 5 行、5 行に入らない自分の答えと
 * 実戦の手は最後に足す。`candidates` は最善が先（`EpsilonJudgement.candidates`）。
 */
export function epsilonOptionRows(candidates: readonly EpsilonCandidate[], marks: EpsilonOptionMarks = {}): EpsilonOptionRow[] {
  const { answerId = null, actualId = null, mortalId = null } = marks;
  const groups = new Map<string, { candidate: EpsilonCandidate; probability: number }>();
  // 「何もしない」の候補があれば、それだけが「しない」の確率（Mortal の `answerOptions` と同じ）。無ければ、ほかの候補の合計
  const none: { candidate: EpsilonCandidate | null; probability: number } = { candidate: null, probability: 0 };
  const other: { candidate: EpsilonCandidate | null; probability: number } = { candidate: null, probability: 0 };
  for (const candidate of candidates) {
    const id = optionIdOfAction(candidate.action);
    if (id === 'pass') {
      const side = candidate.action.type === 'none' ? none : other;
      side.candidate ??= candidate;
      side.probability += candidate.prob;
      continue;
    }
    const found = groups.get(id);
    if (found === undefined) groups.set(id, { candidate, probability: candidate.prob });
    else found.probability += candidate.prob;
  }
  const pass = none.candidate !== null ? none : other;
  if (pass.candidate !== null) groups.set('pass', { candidate: pass.candidate, probability: pass.probability });
  const sorted = [...groups.entries()]
    .map(([id, group], index) => ({ id, ...group, index }))
    .sort((a, b) => b.probability - a.probability || a.index - b.index);
  const shown = sorted.filter((_, index) => index < EPSILON_LIST_LIMIT);
  const extras = sorted.filter((row, index) => index >= EPSILON_LIST_LIMIT && (row.id === answerId || row.id === actualId));
  return [...shown, ...extras].map(({ id, candidate, probability }) => {
    const tags: EpsilonRowTag[] = [];
    if (id === answerId) tags.push('自分');
    if (id === actualId) tags.push('実戦');
    if (id === mortalId) tags.push('Mortal');
    return { id, candidate, probability, tags };
  });
}

/** リーチの判断の、リーチの確率（リーチの候補）とダマの確率（打牌の候補の合計）。Mortal の `riichiProbabilities` と同じまとめ方。 */
export function epsilonRiichiProbabilities(candidates: readonly EpsilonCandidate[]): { reach: number; dama: number } {
  let reach = 0;
  let dama = 0;
  for (const candidate of candidates) {
    if (candidate.action.type === 'reach') reach += candidate.prob;
    else if (candidate.action.type === 'dahai') dama += candidate.prob;
  }
  return { reach, dama };
}

// ---- リーチの判断の 2 行 ----

/** リーチの判断の、どちらの側か。 */
export type EpsilonRiichiSide = 'riichi' | 'dama';

/** 「リーチ」「ダマ」の 1 行。 */
export interface EpsilonSideRow {
  side: EpsilonRiichiSide;
  /** 損失。ダマは、ダマの打牌の中の最善の損失。この側の候補が無い（リーチできない記録など）ときは行ごと無い。 */
  loss: number | null;
  grade: EpsilonGrade | null;
  tags: EpsilonRowTag[];
}

/** リーチの判断の名札の付け方（側で指す）。 */
export interface EpsilonSideMarks {
  answer?: EpsilonRiichiSide | null;
  actual?: EpsilonRiichiSide | null;
  mortal?: EpsilonRiichiSide | null;
}

/**
 * リーチの判断の「リーチ」「ダマ」の 2 行（この順）。リーチは、リーチ宣言つきの打牌の中の最小の損失、ダマは、打牌の中の最小の損失。
 * どちらかの候補が無ければ、その行は出さない。
 */
export function epsilonRiichiSides(candidates: readonly EpsilonCandidate[], marks: EpsilonSideMarks = {}): EpsilonSideRow[] {
  const rows: EpsilonSideRow[] = [];
  for (const side of ['riichi', 'dama'] as const) {
    const type = side === 'riichi' ? 'reach' : 'dahai';
    const best = candidates.find((candidate) => candidate.action.type === type);
    if (best === undefined) continue;
    const tags: EpsilonRowTag[] = [];
    if (marks.answer === side) tags.push('自分');
    if (marks.actual === side) tags.push('実戦');
    if (marks.mortal === side) tags.push('Mortal');
    rows.push({ side, loss: best.loss, grade: epsilonGradeOf(best.loss), tags });
  }
  return rows;
}

/** 候補の行動の種類が、打牌か（ダマの打牌の一覧に絞るとき）。 */
export function isEpsilonDiscardCandidate(candidate: EpsilonCandidate): boolean {
  return candidate.action.type === 'dahai';
}
