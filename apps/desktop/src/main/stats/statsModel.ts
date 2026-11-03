/**
 * 成績の画面（F8、U-59。2026-11-03 の依頼「成績（手入力）のところをこれまでの取り込んだ牌譜から成績を概算するようにしてほしい」）の数。
 *
 * - 数えるのは、取り込んだ半荘の記録だけ（雀魂の成績の画面は読まない。R14-4）。数え方は週の集計の表と同じ（`collectImportedRows`。
 *   エンジンの `hanchanStatOf`・`totalStats`・`aiMetricsOf`）
 * - 範囲（`STATS_RANGES`）: 直近50半荘・直近100半荘・すべて・1か月・6か月。直近の N 半荘は、数えた半荘の新しいほうから N 個。
 *   1か月・6か月は、今日（午前 4 時の区切り。`studyDate`）の 1か月前・6か月前の同じ日の翌日から今日まで（月末は、その月の最後の日）
 * - 順位の推移: 範囲の半荘（古い順）の順位と、その半荘までの直近 10 半荘の平均（`rankMovingAverage`）
 * 画面の部品は StatsPage.tsx。ここは、画面に依存しない数え方だけ。
 */
import {
  RANK_TREND_WINDOW,
  rankMovingAverage,
  studyDate,
  totalAiMetrics,
  totalStats,
  type AiMetrics,
  type HanchanStatTotals,
} from '@jantama/engine';

import type { SessionRecord } from '../../api/types';
import type { SummaryMap } from '../sessionSummaries';
import type { GameState } from '../study/gameStore';
import { monthDayText } from '../week/weekModel';
import { collectImportedRows, type ImportedHanchanRow } from '../week/importedStats';

export type StatsRangeId = 'last50' | 'last100' | 'all' | 'month1' | 'month6';

export interface StatsRange {
  id: StatsRangeId;
  label: string;
  /** 直近の半荘の数（半荘の数で区切る範囲）。 */
  games?: number;
  /** さかのぼる月の数（期間で区切る範囲）。 */
  months?: number;
}

/** 範囲の選び方（押して切り替える。並びは依頼のまま: 半荘の数、すべて、期間）。 */
export const STATS_RANGES: readonly StatsRange[] = [
  { id: 'last50', label: '直近50半荘', games: 50 },
  { id: 'last100', label: '直近100半荘', games: 100 },
  { id: 'all', label: 'すべて' },
  { id: 'month1', label: '1か月', months: 1 },
  { id: 'month6', label: '6か月', months: 6 },
];

/** 既定の範囲（雀魂の成績の画面のグラフと同じ、直近100）。 */
export const DEFAULT_STATS_RANGE: StatsRangeId = 'last100';

/** 範囲の名前か。 */
export function isStatsRange(value: unknown): value is StatsRangeId {
  return STATS_RANGES.some((range) => range.id === value);
}

function rangeOf(id: StatsRangeId): StatsRange {
  return STATS_RANGES.find((range) => range.id === id) as StatsRange;
}

const pad = (value: number) => String(value).padStart(2, '0');

/** 暦の日付（YYYY-MM-DD）の `months` か月前の同じ日。その月に同じ日が無ければ、その月の最後の日（3月31日の1か月前は2月28日）。 */
export function monthsBefore(date: string, months: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (m === null || !Number.isInteger(months) || months < 0) throw new RangeError(`日付か月の数が正しくありません: ${date} ${months}`);
  const year = Number(m[1]);
  const day = Number(m[3]);
  if (Number(m[2]) < 1 || Number(m[2]) > 12 || day < 1 || day > new Date(year, Number(m[2]), 0).getDate()) {
    throw new RangeError(`実在する日付ではありません: ${date}`);
  }
  const month = Number(m[2]) - 1 - months;
  const first = new Date(year, month, 1);
  const last = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  return `${first.getFullYear()}-${pad(first.getMonth() + 1)}-${pad(Math.min(day, last))}`;
}

/** 順位の推移の 1 点（範囲の半荘 1 つ）。 */
export interface RankPoint {
  /** 半荘の名前（フォルダの名前）。 */
  id: string;
  /** 半荘の呼び名。例: 10月9日(金) 19:09。 */
  label: string;
  rank: 1 | 2 | 3 | 4;
  /** その半荘までの直近 10 半荘の平均順位（範囲の中で数える）。 */
  average: number;
}

export interface StatsModel {
  range: StatsRangeId;
  /** 範囲の中の、結果を取り込んだ半荘の数（数えられなかったものも含む）。半荘の数で区切る範囲では、取り込んだ半荘すべて。 */
  imported: number;
  /** 読み込み中の半荘の数。 */
  loading: number;
  /** 牌譜が読めず、数えられなかった半荘の数。 */
  unreadable: number;
  /** 範囲の半荘（数えたもの。古い順）。 */
  rows: ImportedHanchanRow[];
  totals: HanchanStatTotals;
  ai: AiMetrics;
  /** 順位の推移（`rows` と同じ順）。 */
  trend: RankPoint[];
}

export interface StatsInput {
  /** 消していない半荘（一覧に出ているもの。ごみ箱の半荘は数えない。D-3）。 */
  sessions: readonly SessionRecord[];
  summaries: SummaryMap;
  gameState: (sessionId: string) => GameState | undefined;
  range: StatsRangeId;
  /** 今日（`studyDate`。YYYY-MM-DD）。期間で区切る範囲の基準。 */
  today: string;
}

/** 成績の画面の数を組み立てる。 */
export function buildStatsModel(input: StatsInput): StatsModel {
  const { sessions, summaries, gameState, today } = input;
  const range = rangeOf(input.range);
  let base = sessions;
  if (range.months !== undefined) {
    const after = monthsBefore(today, range.months);
    base = sessions.filter((session) => {
      const day = studyDate(new Date(session.started_ms));
      return day > after && day <= today;
    });
  }
  const collected = collectImportedRows(base, summaries, gameState);
  const rows = range.games === undefined ? collected.rows : collected.rows.slice(-range.games);
  const averages = rankMovingAverage(
    rows.map((row) => row.stat.rank),
    RANK_TREND_WINDOW,
  );
  return {
    range: range.id,
    imported: collected.imported,
    loading: collected.loading,
    unreadable: collected.unreadable,
    rows,
    totals: totalStats(rows.map((row) => row.stat)),
    ai: totalAiMetrics(rows.map((row) => row.ai)),
    trend: rows.map((row, i) => ({ id: row.id, label: row.label, rank: row.stat.rank, average: averages[i] as number })),
  };
}

/** 範囲の 1 行。例: 「18半荘・214局（10月9日〜11月2日）」。1 日だけなら「（10月9日）」。半荘が無ければ null。 */
export function spanText(model: Pick<StatsModel, 'rows' | 'totals'>): string | null {
  const first = model.rows[0];
  const last = model.rows[model.rows.length - 1];
  if (first === undefined || last === undefined) return null;
  const from = monthDayText(studyDate(new Date(first.startedMs)));
  const to = monthDayText(studyDate(new Date(last.startedMs)));
  const days = from === to ? from : `${from}〜${to}`;
  return `${model.totals.hanchanCount}半荘・${model.totals.kyokuCount}局（${days}）`;
}
