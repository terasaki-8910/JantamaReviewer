/**
 * 通して見る画面（半荘ごとに 1 回だけ Epsilon の結果を読む）のための、入れ物の用意。半荘の結果を読み出せたあと、画面（`ReplayScreen`）を
 * これで包むと、答える場面の答え合わせと、答える場面でない自分の判断の右の欄が、同じ結果を使う。
 */
import type { ImportedGame } from '@jantama/engine';
import type { ReactNode } from 'react';

import { EpsilonProvider } from './EpsilonContext';
import { useEpsilonView } from './useEpsilonView';

export function EpsilonScope({ sessionId, game, children }: { sessionId: string; game: ImportedGame; children: ReactNode }) {
  const view = useEpsilonView(sessionId, game);
  return <EpsilonProvider value={view}>{children}</EpsilonProvider>;
}
