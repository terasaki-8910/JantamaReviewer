/**
 * 卓を置く場所（`.table-area`）の高さを測り、卓の列を狭くした配置（`data-compact`）にするかを決める（出題と通して見る画面）。
 * 計算は `tableFit.ts`。卓は、`Board` が `TableAreaContext` の受け口に、置く場所の要素を渡す。
 *
 * 卓の列に、卓・手牌と、右の欄が横に並ぶ配置のときだけ測る（その配置では、置く場所が `container-type: size` の枠になる）。
 * 縦に並ぶ配置・測れない環境（試験の jsdom）では測らず、`fallbackCompact`（呼ぶ側が決める）を返す。
 *
 * `rows`・`riichiAny` は、配置を決める単位の最大を渡す: 出題は、その問題の局。通して見る画面は、半荘全体（局ごとに渡すと、段の少ない局だけが
 * 大きい配置に入り、局をまたぐと卓の高さが約 17px 跳ねる。U-65）。
 */
import { createContext, useCallback, useRef, useState } from 'react';

import { nextCompact } from './tableFit';

/** `Board` が、卓を置く場所の要素を渡す受け口。無ければ（試験の部品だけの描画など）何もしない。 */
export const TableAreaContext = createContext<((element: HTMLElement | null) => void) | null>(null);

export interface TableFit {
  /** 卓の列を狭くした配置にするか。 */
  compact: boolean;
  /** `TableAreaContext.Provider` に渡す。 */
  bindArea: (element: HTMLElement | null) => void;
}

export function useTableFit(rows: number, riichiAny: boolean, fallbackCompact = false): TableFit {
  // 卓を置く場所の高さ（px）。測っていない（縦に並ぶ配置・測れない環境）ときは null
  const [area, setArea] = useState<number | null>(null);
  const [compactNow, setCompactNow] = useState(false);
  const observer = useRef<ResizeObserver | null>(null);

  const bindArea = useCallback((element: HTMLElement | null) => {
    observer.current?.disconnect();
    observer.current = null;
    if (element === null) return;
    const read = () => {
      // 横に並ぶ配置のときだけ、置く場所が高さを持つ枠になる（縦に並ぶ配置の高さは、卓そのものの高さで、測っても意味が無い）
      const sized = window.getComputedStyle(element).containerType === 'size';
      setArea(sized ? element.clientHeight : null);
    };
    read();
    if (typeof ResizeObserver === 'undefined') return;
    const watcher = new ResizeObserver(read);
    watcher.observe(element);
    observer.current = watcher;
  }, []);

  const measured = area === null ? null : nextCompact(compactNow, area, rows, riichiAny);
  if (measured !== null && measured !== compactNow) setCompactNow(measured);
  return { compact: measured ?? fallbackCompact, bindArea };
}
