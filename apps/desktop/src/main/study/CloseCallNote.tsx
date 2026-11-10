/**
 * 答え合わせの一言「僅差の局面: 2位は1位の 0.42 倍」（U-63）。いまの設定の割合で僅差の局面なら、AI の1位と2位の確率の比を、小数 2 桁で出す
 * （試しのモードで質を見るため。出題・解き直し・通して見る画面のどの答え合わせにも出る）。僅差でなければ、何も出さない。
 * 答え合わせのあとにだけ置かれる（AI の情報なので、`data-ai` を付ける）。
 */
import { closeCallRatioOf, isCloseCall, type Decision } from '@jantama/engine';

import { useCloseCallRatio } from './StudyProvider';

export function CloseCallNote({ decision }: { decision: Pick<Decision, 'kind' | 'entry'> }) {
  const ratio = useCloseCallRatio();
  const found = closeCallRatioOf(decision);
  if (found === null || !isCloseCall(decision, ratio)) return null;
  return (
    <div className="q-sec close-call" data-ai="close-call">
      <p className="v-why">{`僅差の局面: 2位は1位の ${found.toFixed(2)} 倍`}</p>
    </div>
  );
}
