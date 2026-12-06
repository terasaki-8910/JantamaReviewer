/**
 * 2 つの AI の判定の札（F26。docs/epsilon-ui.md の 3.1）。答え合わせの判定のすぐ下に、1 行。
 * 自分の答えへの Mortal の判定（いまの「正解」「不正解」）と、Epsilon の判定（自分の答えの等級。最善とほぼ同等は正解）をまとめる。
 * 最善の手が同じかどうかではなく、自分の答えへの判定で決める。自分の答えが Epsilon の候補に当てはまらないときは、何も出さない。
 * 札は `.tag`（中立の灰色）。割れたときは、両方の判定を添える。説明のアイコンに、3 つの意味と、Epsilon の「正解」の意味を書く。
 */
import { epsilonAnswerLoss, twoAiVerdict, type Decision, type QuizChoice } from '@jantama/engine';

import { InfoTip } from '../InfoTip';
import { useEpsilonFor } from './EpsilonContext';

interface AgreementTagProps {
  decision: Decision;
  /** 自分の答え。 */
  choice: QuizChoice | null;
  /** 自分の答えへの Mortal の判定（答え合わせの「正解」）。 */
  mortalCorrect: boolean;
}

export function AgreementTag({ decision, choice, mortalCorrect }: AgreementTagProps) {
  const found = useEpsilonFor(decision);
  if (found === null || choice === null) return null;
  const answer = epsilonAnswerLoss(found.judgement, decision.kind, choice, found.declaration);
  const verdict = answer === null ? null : twoAiVerdict(mortalCorrect, answer.loss);
  if (verdict === null) return null;
  return (
    <div className="eps-agree" data-ai="epsilon-verdict">
      <span className="tag" data-kind={verdict.kind}>
        {verdict.label}
      </span>
      {verdict.note !== null && <span className="eps-agree-note">{verdict.note}</span>}
      <InfoTip label="2つのAIの判定の説明">
        Mortal と Epsilon の、2 つの AI が、あなたの答えをどう判定したかです。両AIとも正解と両AIとも不正解は、2 つの判定がそろったとき。
        AIで判定が割れたは、片方が正解で、もう片方が不正解のときで、下に両方の判定を添えます。Epsilon の「正解」は、あなたの答えの等級が、最善かほぼ同等のときです。やや損と悪手は「不正解」です。
      </InfoTip>
    </div>
  );
}
