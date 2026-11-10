/**
 * 通して見る画面の、AI の評価を隠す切り替え（F25、U-66）。答える場面でない手（盤面を見ているだけの手）の、手牌の上の棒の帯と、
 * 右の欄の候補の一覧を隠す。答える場面・答え合わせの AI の評価は、この切り替えに関わらず、今までどおり。
 * 画面の保存領域（localStorage の `jantama.aiHidden`）に覚えて、手を進めても、画面を開き直しても、起動し直しても残す。
 * 保存領域が使えないときは、覚えられないだけで動く。
 */
import { usePersistedFlag } from '../usePersistedFlag';

export const AI_HIDDEN_KEY = 'jantama.aiHidden';

/** 既定は出す（切）。 */
export function useAiHidden(): [boolean, (hidden: boolean) => void] {
  return usePersistedFlag(AI_HIDDEN_KEY, false);
}
