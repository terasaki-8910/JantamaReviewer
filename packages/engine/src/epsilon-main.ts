/**
 * 「Epsilon を主にする」設定（`main_ai = "epsilon"`。docs/epsilon-ui.md の 10 章。確認シート 19 回目 R19-5 で承認）の、判定に使う純粋な計算。
 *
 * 判定（正解・悪手・細かいミス・僅差の局面・一発正解）の決まりは、Mortal の結果（`ReportEntry`）を読む関数として、すでにある
 * （`quiz-choice.ts` の `isCorrectChoice` など）。Epsilon を主にするときは、その決まりを複製せず、Epsilon の評価を同じ形に直して読ませる:
 * 判断の記録（`entry`）の `details` を Epsilon の候補（表示の確率つき。損失の小さい順）に差し替えた「Epsilon の判断」（`MainView.decision`）を作り、
 * 判定の関数にだけ渡す。答えのボタン・手牌・盤面・Mortal の評価の表示は、いつも元の判断（Mortal の記録）のまま。
 * 確率のまとめ方は、決まりの側がする（答えのボタンと同じ: 鳴きは組み合わせごと、カンは 1 つ、しない・スルーは「何もしない」か打牌の合計）。
 *
 * 確率の話でない決まりは、ここで渡す:
 * - 悪手: 実戦の手の損失が 0.005 以上（R18-2。`EPSILON_AUTHOR_BAD_MOVE_RULE`）。確率 5% 未満ではない（`MainView.badMove`）
 * - 一発正解・細かいミス・僅差の局面: Epsilon の判断をそのまま読ませる（1位は損失が最小の候補。僅差の局面は同じ割合・同じ巡目の条件）
 *
 * Epsilon の候補に実戦の手が無い判断（`loggedIndex` が null。固定データ 7 半荘では 0 件）は、Epsilon で判定できないので `null` を返し、
 * 呼ぶ側は、その判断だけ Mortal で判定する。
 */
import type { Decision } from './decision';
import {
  isEpsilonBadMove,
  type EpsilonAlignment,
  type EpsilonJudgement,
} from './epsilon';
import { EPSILON_AUTHOR_BAD_MOVE_RULE, epsilonDeclarationOf } from './epsilon-view';
import type { ReportDetail, ReportEntry } from './report-types';

/** 判定に使う AI。 */
export type MainAi = 'mortal' | 'epsilon';

/** 設定 `main_ai` の既定（Mortal。いままでの動き）。 */
export const DEFAULT_MAIN_AI: MainAi = 'mortal';

/** 保存してある・渡された値を、使える値にする。`"epsilon"` のほかは、すべて Mortal。 */
export function normalizeMainAi(value: unknown): MainAi {
  return value === 'epsilon' ? 'epsilon' : DEFAULT_MAIN_AI;
}

/** 判定に使う AI の名前（画面の文言）。 */
export const MAIN_AI_NAMES: Readonly<Record<MainAi, string>> = { mortal: 'Mortal', epsilon: 'Epsilon' };

/** 判断 1 つの、Epsilon で読む形。 */
export interface MainView {
  /** 判定の関数にだけ渡す判断（元の判断の `entry`・`declaration` を Epsilon の候補に差し替えたもの。ほかは元の判断のまま）。 */
  decision: Decision;
  judgement: EpsilonJudgement;
  /** リーチの判断で、実戦でリーチを宣言したときの、宣言牌の局面の評価。 */
  declaration: EpsilonJudgement | null;
  /** 実戦の手の損失。損失の無い文書（温度の無いモデル）は null。 */
  loggedLoss: number | null;
  /** 実戦の手の Epsilon の確率。 */
  actualProbability: number;
  /** 悪手か（R18-2: 実戦の手の損失が 0.005 以上。損失の無い文書は悪手に数えない）。 */
  badMove: boolean;
}

/** 判断を Epsilon で読む。Epsilon の評価が当てはまらない判断は null（Mortal で判定する）。 */
export type MainJudge = (decision: Pick<Decision, 'index'>) => MainView | null;

/** Epsilon の候補（損失の小さい順）を、結果 JSON の候補の形（`q_value` の大きい順）にする。`q_value` は -損失（損失が無ければ確率）。 */
function detailsOf(judgement: EpsilonJudgement): ReportDetail[] {
  return judgement.candidates.map((candidate) => ({
    action: candidate.action,
    q_value: candidate.loss === null ? candidate.prob : -candidate.loss,
    prob: candidate.prob,
  }));
}

/**
 * 判断の記録を、Epsilon の候補に差し替えた記録にする。実戦の手（`actual`）と、局面の項目（巡目・手牌・向聴数など）は、元のまま。
 * 実戦の手が Epsilon の候補に無いときは null。
 */
export function epsilonEntryOf(entry: ReportEntry, judgement: EpsilonJudgement): ReportEntry | null {
  if (judgement.loggedIndex === null) return null;
  const details = detailsOf(judgement);
  return {
    ...entry,
    details,
    expected: (details[0] as ReportDetail).action,
    is_equal: judgement.agrees,
    actual_index: judgement.loggedIndex,
  };
}

/**
 * Epsilon の評価の当てはまり（`alignEpsilon`）から、判断ごとの Epsilon で読む形を引く関数を作る。同じ判断には、同じ結果を返す（作った形を覚える）。
 */
export function createEpsilonMain(alignment: Pick<EpsilonAlignment, 'byDecision'>): MainJudge {
  const cache = new Map<number, MainView | null>();
  return (decision) => {
    const cached = cache.get(decision.index);
    if (cached !== undefined) return cached;
    const view = viewOf(alignment, decision as Decision);
    cache.set(decision.index, view);
    return view;
  };
}

function viewOf(alignment: Pick<EpsilonAlignment, 'byDecision'>, decision: Decision): MainView | null {
  const judgement = alignment.byDecision.get(decision.index);
  if (judgement === undefined) return null;
  const entry = epsilonEntryOf(decision.entry, judgement);
  if (entry === null) return null;
  const declaration = epsilonDeclarationOf(alignment, decision);
  const declarationEntry =
    decision.declaration === undefined || declaration === null ? null : epsilonEntryOf(decision.declaration, declaration);
  const derived: Decision = { ...decision, entry };
  if (declarationEntry !== null) derived.declaration = declarationEntry;
  else delete derived.declaration;
  return {
    decision: derived,
    judgement,
    declaration: declarationEntry === null ? null : declaration,
    loggedLoss: judgement.loggedLoss,
    actualProbability: (entry.details[entry.actual_index] as ReportDetail).prob,
    badMove: isEpsilonBadMove(judgement, EPSILON_AUTHOR_BAD_MOVE_RULE),
  };
}

/**
 * 保存してある答えを、どの AI が判定したか（保存しない。主の AI を替えたあとに開いた答えで、判定が食い違うときだけ分かる）。
 * 保存してある正誤が、いまの主の AI の判定と違い、もう一方の AI の判定と同じなら、もう一方の AI が判定した（`LEGACY_VERDICT_TEXT` と同じ考え方）。
 * 違わないとき・もう一方の判定が無いとき・どちらとも違うとき（前の決まりの判定など）は null。
 */
export function judgedByOtherAi(stored: boolean, mainCorrect: boolean, otherCorrect: boolean | null, main: MainAi): MainAi | null {
  if (otherCorrect === null || stored === mainCorrect || stored !== otherCorrect) return null;
  return main === 'epsilon' ? 'mortal' : 'epsilon';
}
