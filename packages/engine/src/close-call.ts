/**
 * 僅差の局面（E-64、F25）。
 *
 * 自分の打牌の判断（種類が打牌）で、巡目が 7 以上、打牌の候補（同じ牌はまとめる。`discardCandidates`）が 2 つ以上あり、
 * 2 位の確率が 1 位の確率 × 割合以上のもの。割合は 1/4（既定）か 1/2（設定「僅差の局面」。ちょうどは含む）。
 * 序盤は字牌などの切り順の違いで僅差になりやすいので、7 巡目より前は数えない。
 *
 * 出題に使うのは、実戦の打牌が AI の1位だった僅差の局面（`isPlayedTopCloseCall`。迷い・悪手に当たる判断は、問題の一覧の側で除く）。
 * 試しのモードは、実戦の打牌を問わず、僅差の局面すべてを使う（`isCloseCall`）。
 */
import type { Decision } from './decision';
import { actualChoice, discardCandidates, matchesTopChoice } from './quiz-choice';

/** 設定「僅差の局面」で選べる割合。2 位が 1 位の 1/4 以上（既定）か、半分以上。 */
export const CLOSE_CALL_RATIOS = [0.25, 0.5] as const;

export type CloseCallRatio = (typeof CLOSE_CALL_RATIOS)[number];

/** 割合の既定（2 位が 1 位の 1/4 以上）。 */
export const DEFAULT_CLOSE_CALL_RATIO: CloseCallRatio = 0.25;

/** 僅差の局面に数える、巡目の下限。 */
export const CLOSE_CALL_MIN_JUNME = 7;

/** 浮動小数点の誤差を見込む幅（`isCorrectAnswer` と同じ。ちょうどの割合を含めるため）。 */
const RATIO_EPSILON = 1e-12;

/** 保存してある・渡された割合を、使える割合にする。1/4 と 1/2 のほかの値・数でない値は、既定の 1/4。 */
export function normalizeCloseCallRatio(value: unknown): CloseCallRatio {
  return CLOSE_CALL_RATIOS.find((ratio) => ratio === value) ?? DEFAULT_CLOSE_CALL_RATIO;
}

/** 打牌の判断の、1 位と 2 位の確率（巡目が 7 以上で、打牌の候補が 2 つ以上、1 位の確率が 0 より大きいときだけ）。 */
function topTwoProbabilities(decision: Pick<Decision, 'kind' | 'entry'>): { first: number; second: number } | null {
  if (decision.kind !== 'discard' || decision.entry.junme < CLOSE_CALL_MIN_JUNME) return null;
  const candidates = discardCandidates(decision.entry);
  const first = candidates[0];
  const second = candidates[1];
  if (first === undefined || second === undefined || !(first.probability > 0)) return null;
  return { first: first.probability, second: second.probability };
}

/**
 * 判断の 2 位の確率が 1 位の確率の何倍か（答え合わせの一言「2位は1位の 0.42 倍」に使う）。
 * 打牌の判断で、巡目が 7 以上、打牌の候補が 2 つ以上あり、1 位の確率が 0 より大きいときだけ値を返す。ほかは null。
 */
export function closeCallRatioOf(decision: Pick<Decision, 'kind' | 'entry'>): number | null {
  const top = topTwoProbabilities(decision);
  return top === null ? null : top.second / top.first;
}

/** 僅差の局面か（割合は設定のもの。ちょうどの割合も含む。2 位 ≥ 1 位 × 割合）。 */
export function isCloseCall(
  decision: Pick<Decision, 'kind' | 'entry'>,
  ratio: number = DEFAULT_CLOSE_CALL_RATIO,
): boolean {
  const top = topTwoProbabilities(decision);
  return top !== null && top.second >= top.first * ratio - RATIO_EPSILON;
}

/** 僅差の局面のうち、実戦の打牌が AI の1位（赤五と普通の五は同じ）だったもの。 */
export function isPlayedTopCloseCall(
  decision: Pick<Decision, 'kind' | 'entry' | 'board'>,
  ratio: number = DEFAULT_CLOSE_CALL_RATIO,
): boolean {
  return isCloseCall(decision, ratio) && matchesTopChoice(decision, actualChoice(decision));
}
