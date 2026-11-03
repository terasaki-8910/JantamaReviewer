/**
 * 成績の画面で選んだ範囲（U-59）を、この端末の画面の保存領域（localStorage）に覚える。起動し直しても残す、便利のための記憶。
 * 保存領域が使えない・知らない値のときは、既定の範囲（直近100半荘）。覚えられないだけで、その場の切り替えは動く。
 */
import { useCallback, useState } from 'react';

import { DEFAULT_STATS_RANGE, isStatsRange, type StatsRangeId } from './statsModel';

/** 覚えておく名前。 */
export const STATS_RANGE_KEY = 'jantama.stats.range';

function readRange(): StatsRangeId {
  try {
    const stored = window.localStorage.getItem(STATS_RANGE_KEY);
    return isStatsRange(stored) ? stored : DEFAULT_STATS_RANGE;
  } catch {
    return DEFAULT_STATS_RANGE;
  }
}

function writeRange(range: StatsRangeId): void {
  try {
    window.localStorage.setItem(STATS_RANGE_KEY, range);
  } catch {
    // 覚えられないだけ。
  }
}

export function useStatsRange(): [StatsRangeId, (range: StatsRangeId) => void] {
  const [range, setRange] = useState(readRange);
  const update = useCallback((next: StatsRangeId) => {
    setRange(next);
    writeRange(next);
  }, []);
  return [range, update];
}
