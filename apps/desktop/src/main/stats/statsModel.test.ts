/**
 * 成績の画面（ACCEPTANCE の U-59・E-61）の数の組み立ての単体試験。数え方そのものは、エンジンの hanchan-stats.test.ts（牌譜から数え直した値）と、
 * 週の集計の importedStats.test.ts（同じ `collectImportedRows`）が確かめる。ここでは、どの半荘が、どの範囲に入るか:
 * - 直近50半荘・直近100半荘は、数えた半荘の新しいほうから。すべては、取り込んだ半荘すべて
 * - 1か月・6か月は、今日の 1か月前・6か月前の同じ日の翌日から今日まで（日の区切りは午前 4 時。月末は、その月の最後の日）
 * - 消した半荘（一覧に無い半荘）・結果を取り込んでいない半荘は数えない。読み込み中・牌譜が読めない半荘は、数に入れず、その数を持つ
 */
import { RANK_TREND_WINDOW, rankMovingAverage, totalStats } from '@jantama/engine';
import { describe, expect, it } from 'vitest';

import { REPORT_TEXTS, local, seedSession, type ReportKey } from '../../../tests/fake-sessions';
import type { SessionRecord } from '../../api/types';
import type { SummaryMap } from '../sessionSummaries';
import { gameFromReportText, type GameState } from '../study/gameStore';
import { DEFAULT_STATS_RANGE, STATS_RANGES, buildStatsModel, isStatsRange, monthsBefore, spanText, type StatsRangeId } from './statsModel';

interface Seed {
  key: ReportKey;
  at: number;
  id: string;
}

const KEYS: ReportKey[] = ['fx1a', 'fx1b', 'fx1c', 'fx1d', 'fx1e', 'fx5', 'fx4'];
const sessionOf = (seed: Seed): SessionRecord => seedSession(seed.at, { id: seed.id, report: seed.key }).session;
const noSummaries: SummaryMap = new Map();
const TEXT_GAMES = new Map(KEYS.map((key) => [key, gameFromReportText(REPORT_TEXTS[key])] as const));

function model(seeds: readonly Seed[], range: StatsRangeId, today: string, games?: ReadonlyMap<string, GameState>, sessions = seeds.map(sessionOf)) {
  const states = games ?? new Map(seeds.map((seed) => [seed.id, TEXT_GAMES.get(seed.key) as GameState] as const));
  return buildStatsModel({ sessions, summaries: noSummaries, gameState: (id) => states.get(id), range, today });
}

/** `count` 個の半荘を、2026-11-03 から 1 日ずつさかのぼって置く（新しいほうが先。固定データの 7 半荘を順に使う）。 */
function daily(count: number): Seed[] {
  return Array.from({ length: count }, (_, i) => ({
    key: KEYS[i % KEYS.length] as ReportKey,
    at: local(2026, 11, 3, 20, 0) - i * 86_400_000,
    id: `g${String(i).padStart(3, '0')}`,
  }));
}

describe('U-59 範囲の選び方', () => {
  it('直近50半荘・直近100半荘・すべて・1か月・6か月（依頼の並び）。既定は直近100半荘', () => {
    expect(STATS_RANGES.map((range) => range.label)).toEqual(['直近50半荘', '直近100半荘', 'すべて', '1か月', '6か月']);
    expect(DEFAULT_STATS_RANGE).toBe('last100');
    expect(isStatsRange('month6')).toBe(true);
    expect(isStatsRange('week')).toBe(false);
    expect(isStatsRange(null)).toBe(false);
  });

  it('E-61 直近の N 半荘は、数えた半荘の新しいほうから N 個（古い順に並べる）。すべては全部', () => {
    const seeds = daily(120);
    const last50 = model(seeds, 'last50', '2026-11-03');
    expect(last50.rows).toHaveLength(50);
    // いちばん新しい半荘（g000）が最後、50 番目に新しい半荘（g049）が最初
    expect(last50.rows[0]?.id).toBe('g049');
    expect(last50.rows.at(-1)?.id).toBe('g000');
    expect(last50.totals.hanchanCount).toBe(50);
    expect(model(seeds, 'last100', '2026-11-03').rows).toHaveLength(100);
    const all = model(seeds, 'all', '2026-11-03');
    expect(all.rows).toHaveLength(120);
    expect(all.imported).toBe(120);
    // 半荘が範囲より少なければ、全部
    expect(model(daily(30), 'last50', '2026-11-03').rows).toHaveLength(30);
  });

  it('E-61 1か月は、1か月前の同じ日の翌日から今日まで（11月3日なら 10月4日から）。6か月は 5月4日から', () => {
    const seeds = daily(200);
    const month = model(seeds, 'month1', '2026-11-03');
    // 11/3 から 10/4 までの 31 日ぶん（1 日 1 半荘）
    expect(month.rows).toHaveLength(31);
    expect(spanText(month)).toMatch(/（10月4日〜11月3日）$/);
    const half = model(seeds, 'month6', '2026-11-03');
    expect(spanText(half)).toMatch(/（5月4日〜11月3日）$/);
    expect(half.rows).toHaveLength(184);
    // 範囲の外の半荘は、数えた数にも、読み込み中の数にも入らない
    expect(month.imported).toBe(31);
  });

  it('E-61 日の区切りは午前 4 時: 10月4日の午前 3 時 59 分に始めた半荘は 10月3日の半荘（1か月に入らない）、午前 4 時ちょうどは入る', () => {
    const early: Seed = { key: 'fx1a', at: local(2026, 10, 4, 3, 59), id: 'g-early' };
    const edge: Seed = { key: 'fx1b', at: local(2026, 10, 4, 4, 0), id: 'g-edge' };
    // 今日（11月3日）の午前 4 時前の遅い時刻は、まだ 11月2日。11月4日の午前 3 時に始めた半荘は、11月3日の半荘
    const late: Seed = { key: 'fx1c', at: local(2026, 11, 4, 3, 0), id: 'g-late' };
    const tomorrow: Seed = { key: 'fx1d', at: local(2026, 11, 4, 4, 0), id: 'g-tomorrow' };
    expect(model([early, edge, late, tomorrow], 'month1', '2026-11-03').rows.map((row) => row.id)).toEqual(['g-edge', 'g-late']);
  });

  it('月末の扱い: 3月31日の1か月前は 2月28日（うるう年は 29日）、5月31日の6か月前は 11月30日', () => {
    expect(monthsBefore('2026-03-31', 1)).toBe('2026-02-28');
    expect(monthsBefore('2028-03-31', 1)).toBe('2028-02-29');
    expect(monthsBefore('2026-05-31', 6)).toBe('2025-11-30');
    expect(monthsBefore('2026-11-03', 1)).toBe('2026-10-03');
    expect(monthsBefore('2026-01-15', 1)).toBe('2025-12-15');
    expect(monthsBefore('2026-11-03', 0)).toBe('2026-11-03');
    expect(() => monthsBefore('2026-13-01', 1)).toThrow(RangeError);
    expect(() => monthsBefore('2026-11-03', -1)).toThrow(RangeError);
  });
});

describe('U-59 範囲の数と、順位の推移', () => {
  it('7 半荘（すべて）: もとの数と値が、固定データの 7 半荘の値と一致する（週の集計の表と同じ数え方）', () => {
    const seeds = daily(7);
    const all = model(seeds, 'all', '2026-11-03');
    expect(all.totals).toMatchObject({ hanchanCount: 7, kyokuCount: 82, fourthCount: 2, rankSum: 19, winCount: 16, dealInCount: 9 });
    expect(all.totals).toEqual(totalStats(all.rows.map((row) => row.stat)));
    expect(all.totals.rankCounts.reduce((a, b) => a + b, 0)).toBe(7);
    expect(spanText(all)).toBe('7半荘・82局（10月28日〜11月3日）');
  });

  it('順位の推移: 範囲の半荘の順位（古い順）と、その半荘までの直近 10 半荘の平均', () => {
    const seeds = daily(25);
    const all = model(seeds, 'all', '2026-11-03');
    expect(all.trend.map((point) => point.id)).toEqual(all.rows.map((row) => row.id));
    expect(all.trend.map((point) => point.rank)).toEqual(all.rows.map((row) => row.stat.rank));
    const averages = rankMovingAverage(all.rows.map((row) => row.stat.rank), RANK_TREND_WINDOW);
    expect(all.trend.map((point) => point.average)).toEqual(averages);
    expect(all.trend[0]?.average).toBe(all.trend[0]?.rank);
    expect(all.trend[0]?.label).toBe(all.rows[0]?.label);
  });

  it('消した半荘・結果を取り込んでいない半荘は数えない。読み込み中・牌譜が読めない半荘は、数えずに、その数を持つ', () => {
    const seeds = daily(5);
    const notImported = seedSession(local(2026, 11, 2, 21, 0), { id: 'g-raw' }).session;
    const games = new Map<string, GameState>(seeds.map((seed) => [seed.id, TEXT_GAMES.get(seed.key) as GameState] as const));
    games.set('g001', { status: 'loading' });
    games.set('g002', { status: 'unavailable', reason: '読めない' });
    // g004 は消した（一覧に無い）
    const sessions = [...seeds.filter((seed) => seed.id !== 'g004').map(sessionOf), notImported];
    const result = model(seeds, 'all', '2026-11-03', games, sessions);
    expect(result.rows.map((row) => row.id)).toEqual(['g003', 'g000']);
    expect([result.imported, result.loading, result.unreadable]).toEqual([4, 1, 1]);
  });

  it('半荘が無い範囲は、数が 0・値が null・範囲の 1 行は無い', () => {
    const empty = model([], 'month1', '2026-11-03');
    expect(empty.rows).toEqual([]);
    expect(empty.trend).toEqual([]);
    expect(empty.totals.hanchanCount).toBe(0);
    expect(empty.totals.averageRank).toBeNull();
    expect(empty.ai.matchRate).toBeNull();
    expect(spanText(empty)).toBeNull();
    // 1 日だけなら、日は 1 つ
    expect(spanText(model(daily(1), 'all', '2026-11-03'))).toMatch(/（11月3日）$/);
  });
});
