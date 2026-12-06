/**
 * Epsilon の結果（F26。`useEpsilonView` が半荘ごとに 1 回だけ読む）を、その半荘の画面（出題・解き直し・通して見る画面・半荘のページ）の中の
 * 部品へ渡す入れ物。呼ぶ側の画面は、読んだ結果を `EpsilonProvider` に渡すだけで、部品が自分で判断の評価を引く。
 * 入れ物が無い（渡していない）画面では、部品は何も出さない（Epsilon が使えない画面と同じ）。
 */
import {
  createEpsilonMain,
  epsilonDeclarationOf,
  isCorrectChoice,
  type Decision,
  type EpsilonJudgement,
  type QuizChoice,
} from '@jantama/engine';
import { createContext, useContext, useMemo } from 'react';

import type { EpsilonView } from './useEpsilonView';

const EpsilonContext = createContext<EpsilonView | null>(null);

export const EpsilonProvider = EpsilonContext.Provider;

export function useEpsilon(): EpsilonView | null {
  return useContext(EpsilonContext);
}

/** 判断 1 つの Epsilon の評価（当てはまったときだけ）。 */
export interface EpsilonForDecision {
  view: EpsilonView;
  /** モデルの名前（結果の文書の `displayName`。例: Epsilon-Prism）。 */
  name: string;
  /** 結果の版（例: v760）。 */
  version: string;
  judgement: EpsilonJudgement;
  /** リーチの判断で、実戦でリーチを宣言したときの、宣言牌の局面の評価。 */
  declaration: EpsilonJudgement | null;
}

/** この判断に当てはまった Epsilon の評価。結果が無い・まだ読めていない・この判断に当てはまらないときは null。 */
export function useEpsilonFor(decision: Decision): EpsilonForDecision | null {
  const view = useEpsilon();
  if (view === null || view.alignment === null || view.result === null) return null;
  const judgement = view.alignment.byDecision.get(decision.index);
  if (judgement === undefined) return null;
  return {
    view,
    name: view.result.model.displayName,
    version: view.result.model.version,
    judgement,
    declaration: epsilonDeclarationOf(view.alignment, decision),
  };
}

/**
 * 自分の答えへの Epsilon の判定（正解か）。「Epsilon を主にする」設定（R19）の、Epsilon の判定の規則（`isCorrectChoice` を Epsilon の候補で）。
 * 結果が無い・まだ読めていない・この判断に Epsilon の評価が当てはまらないときは null。答えを保存した主の AI と、いまの主の AI が違うときの、
 * 「どちらの AI が判定した答えか」の見分けに使う。
 */
export function useEpsilonVerdict(decision: Decision, choice: QuizChoice | null): boolean | null {
  const view = useEpsilon();
  const alignment = view === null ? null : view.alignment;
  const judge = useMemo(() => (alignment === null ? null : createEpsilonMain(alignment)), [alignment]);
  if (judge === null || choice === null) return null;
  const main = judge(decision);
  return main === null ? null : isCorrectChoice(main.decision, choice);
}
