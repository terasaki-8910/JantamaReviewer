import { describe, expect, it } from 'vitest';

import { isCloseCall, isPlayedTopCloseCall } from '../src/close-call';
import { type ImportedGame, importReportText } from '../src/import';
import {
  type Problem,
  type ProblemSource,
  buildDailySet,
  chooseMoreProblems,
  chooseProblems,
  listCloseCallProblems,
  listProblems,
  pickSeed,
  problemGroup,
  problemId,
  problemTier,
  restOfProblems,
} from '../src/problems';
import { arrangeApart, createRng, hashSeed, spreadStable } from '../src/seeded-pick';
import { FX1_IDS, FX4_ID, FX5_ID, loadReportText } from './helpers/fixtures';

function load(id: string): ImportedGame {
  const r = importReportText(loadReportText(id));
  if (!r.ok) throw new Error(`${id}: ${r.error.message}`);
  return r.value;
}

const FX4_MARKS = ['k0h0e4', 'k1h0e12', 'k1h1e7', 'k1h1e10', 'k2h1e6', 'k2h1e14'];

/** 固定データの 7 半荘。FX-4 だけ迷いマークを結びつける。 */
const sources: ProblemSource[] = [...FX1_IDS, FX4_ID, FX5_ID].map((id, index) => ({
  sessionId: id,
  startedMs: 1_000 + index,
  game: load(id),
  markKeys: id === FX4_ID ? FX4_MARKS : [],
}));

const problems = listProblems(sources);

/** 同じ局の問題が隣り合っていないか。 */
function noNeighborsShareGroup(list: readonly Problem[]): boolean {
  return list.every((problem, index) => index === 0 || problemGroup(problem) !== problemGroup(list[index - 1] as Problem));
}

/** 数 `counts` の組を、隣り合う組が同じにならず（先頭は `previous` 以外）並べられるか（全並びを調べる）。 */
function arrangeable(groups: readonly string[], previous: string | null): boolean {
  const used = new Array<boolean>(groups.length).fill(false);
  const visit = (last: string | null, left: number): boolean => {
    if (left === 0) return true;
    const tried = new Set<string>();
    for (let i = 0; i < groups.length; i++) {
      const group = groups[i] as string;
      if (used[i] === true || group === last || tried.has(group)) continue;
      tried.add(group);
      used[i] = true;
      const ok = visit(group, left - 1);
      used[i] = false;
      if (ok) return true;
    }
    return false;
  };
  return visit(previous, groups.length);
}

describe('E-65 種つきの乱数: 同じ文字列からは同じ列', () => {
  it('E-65 同じ種は同じ列、違う種は違う列。値は 0 以上 1 未満', () => {
    const a = createRng('2026-11-09/daily');
    const b = createRng('2026-11-09/daily');
    const c = createRng('2026-11-10/daily');
    const first = Array.from({ length: 20 }, () => a());
    expect(Array.from({ length: 20 }, () => b())).toEqual(first);
    expect(Array.from({ length: 20 }, () => c())).not.toEqual(first);
    expect(first.every((v) => v >= 0 && v < 1)).toBe(true);
    expect(hashSeed('a')).not.toBe(hashSeed('b'));
    expect(pickSeed('2026-11-09', 'daily')).toBe('2026-11-09/daily');
    expect(pickSeed('2026-11-09', 'more', 5)).toBe('2026-11-09/more/5');
  });
});

describe('E-65 並べ方: 同じ局の問題を隣り合わせない（そう並べられる組なら必ず）', () => {
  it('E-65 arrangeApart: 小さい組を全部調べて、並べられる組は必ず隣り合わせずに並べる（先頭に避ける組を指定しても）', () => {
    const rng = createRng('property');
    const names = ['A', 'B', 'C', 'D'];
    let arrangeableCases = 0;
    let impossibleCases = 0;
    for (let trial = 0; trial < 400; trial++) {
      const size = 1 + Math.floor(rng() * 7);
      const groups = Array.from({ length: size }, () => names[Math.floor(rng() * (1 + Math.floor(rng() * 4)))] as string);
      const previous = rng() < 0.5 ? null : (names[Math.floor(rng() * 4)] as string);
      const out = arrangeApart(groups, (g) => g, createRng(`t${trial}`), previous);
      expect([...out].sort()).toEqual([...groups].sort());
      if (arrangeable(groups, previous)) {
        arrangeableCases++;
        expect(out.every((g, i) => i === 0 || g !== out[i - 1]), `${groups} / ${previous} → ${out}`).toBe(true);
        expect(out[0] === previous, `${groups} / ${previous} → ${out}`).toBe(false);
      } else {
        impossibleCases++;
      }
    }
    // 両方の場合を試している
    expect(arrangeableCases).toBeGreaterThan(100);
    expect(impossibleCases).toBeGreaterThan(20);
  });

  it('E-65 spreadStable（解き直しの並び）: 並べられる組は必ず隣り合わせず、すでに隣り合っていなければ並びを変えない', () => {
    const rng = createRng('stable');
    const names = ['A', 'B', 'C'];
    for (let trial = 0; trial < 300; trial++) {
      const size = 1 + Math.floor(rng() * 7);
      const groups = Array.from({ length: size }, () => names[Math.floor(rng() * 3)] as string);
      const out = spreadStable(groups, (g) => g);
      expect([...out].sort()).toEqual([...groups].sort());
      if (arrangeable(groups, null)) expect(out.every((g, i) => i === 0 || g !== out[i - 1]), `${groups} → ${out}`).toBe(true);
      if (groups.every((g, i) => i === 0 || g !== groups[i - 1])) expect(out).toEqual(groups);
    }
    // 期限の古い順を、できるだけ保つ: A A B C → A B A C
    expect(spreadStable(['A', 'A', 'B', 'C'], (g) => g)).toEqual(['A', 'B', 'A', 'C']);
    // どうしても並べられないときは、順のまま近づける
    expect(spreadStable(['A', 'A', 'A'], (g) => g)).toEqual(['A', 'A', 'A']);
  });
});

describe('E-65 今日の組の選び方: 段の順・同じ局は1問まで・並びは隣り合わせない・日付で決まる', () => {
  it('E-65 listProblems に僅差の段が足されている: 実戦が AI の1位の僅差の局面で、迷い・悪手を除く', () => {
    const close = problems.filter((p) => p.kind === 'close');
    expect(close.length).toBeGreaterThan(10);
    expect(close.every((p) => isPlayedTopCloseCall(p.decision, 0.25))).toBe(true);
    // 迷い・悪手の問題と重ならない
    expect(new Set(problems.map(problemId)).size).toBe(problems.length);
    expect(close.every((p) => p.probability >= 0.05)).toBe(true);
    const marks = new Set(problems.filter((p) => p.kind === 'mark').map(problemId));
    expect(close.some((p) => marks.has(problemId(p)))).toBe(false);
    // 段の順（細かいミス → ほかの迷い → 悪手 → 僅差）
    expect(problems.map(problemTier)).toEqual([...problems.map(problemTier)].sort((a, b) => a - b));
    expect(new Set(problems.map(problemTier))).toEqual(new Set([0, 1, 2, 3]));
    // 僅差の割合を 1/2 にすると、段の問題が減る
    const half = listProblems(sources, { closeCallRatio: 0.5 }).filter((p) => p.kind === 'close');
    expect(half.length).toBeLessThan(close.length);
    expect(half.every((p) => isPlayedTopCloseCall(p.decision, 0.5))).toBe(true);
    // 実戦が1位の僅差の局面（39）のうち、迷い・悪手の問題に当たらない分だけ
    expect(close.length).toBeLessThanOrEqual(39);
  });

  it('E-65 同じ日付と同じ問題からは同じ組・同じ並び。日付が変わると変わる。問題の渡す順に左右されない', () => {
    const day = buildDailySet(problems, new Set(), 10, new Set(), '2026-11-09');
    expect(buildDailySet(problems, new Set(), 10, new Set(), '2026-11-09').map(problemId)).toEqual(day.map(problemId));
    expect(buildDailySet([...problems].reverse(), new Set(), 10, new Set(), '2026-11-09').map(problemId)).toEqual(day.map(problemId));
    const others = ['2026-11-10', '2026-11-11', '2026-11-12', '2026-11-13'].map((date) =>
      buildDailySet(problems, new Set(), 10, new Set(), date).map(problemId),
    );
    expect(others.some((ids) => ids.join() !== day.map(problemId).join())).toBe(true);
    // 日付が変わると、選ぶ問題そのものも変わる（段が同じ問題がたくさんあるので）
    expect(others.some((ids) => ids.slice().sort().join() !== day.map(problemId).sort().join())).toBe(true);
  });

  it('E-65 上の段から選ぶ: 局の数が足りるかぎり、細かいミスの迷い → ほかの迷い → 悪手 → 僅差の順に埋まる', () => {
    // 全部の問題の局の数
    const groups = (list: readonly Problem[]) => new Set(list.map(problemGroup));
    const tier = (n: number) => problems.filter((p) => problemTier(p) === n);
    // 細かいミス（1 局）だけなら、それが必ず入り、残りは次の段
    const set = buildDailySet(problems, new Set(), 3, new Set(), '2026-11-09');
    expect(set.some((p) => problemTier(p) === 0)).toBe(true);
    expect(set.every((p) => problemTier(p) <= 1)).toBe(true);
    // 迷いの局の数（細かいミス + ほかの迷い）以上の数を頼むと、悪手の段が入り始める
    const markGroups = groups([...tier(0), ...tier(1)]).size;
    const wide = buildDailySet(problems, new Set(), markGroups + 2, new Set(), '2026-11-09');
    expect(wide.filter((p) => problemTier(p) >= 2).length).toBeGreaterThan(0);
    expect(wide.filter((p) => problemTier(p) <= 1).length).toBe(markGroups);
    // 悪手の段の局が尽きるまで、僅差の段は入らない（局が足りるかぎり）
    const topGroups = groups([...tier(0), ...tier(1), ...tier(2)]).size;
    const beyond = buildDailySet(problems, new Set(), topGroups, new Set(), '2026-11-09');
    expect(groups(beyond).size).toBe(topGroups);
    expect(beyond.every((p) => problemTier(p) <= 2)).toBe(true);
    const more = buildDailySet(problems, new Set(), topGroups + 1, new Set(), '2026-11-09');
    expect(more.some((p) => problemTier(p) === 3)).toBe(true);
  });

  it('E-65 同じ局の問題は、ほかの局で数が足りるかぎり組に 1 問まで。足りないときだけ 2 問目を入れる', () => {
    const groupCount = new Set(problems.map(problemGroup)).size;
    for (const date of ['2026-11-09', '2026-11-10', '2026-11-11']) {
      for (const count of [3, 5, 10, 20, groupCount]) {
        const set = buildDailySet(problems, new Set(), count, new Set(), date);
        expect(set).toHaveLength(count);
        expect(new Set(set.map(problemGroup)).size, `${date} ${count}`).toBe(count);
      }
      // 局の数より多く頼むと、2 問目を入れる（全部の局が1問ずつ入ったうえで）
      const over = buildDailySet(problems, new Set(), groupCount + 3, new Set(), date);
      expect(over).toHaveLength(groupCount + 3);
      expect(new Set(over.map(problemGroup)).size).toBe(groupCount);
    }
  });

  it('E-65 並びは、同じ局の問題が隣り合わない（そう並べられる組なら）', () => {
    for (const date of ['2026-11-09', '2026-11-10', '2026-11-11', '2026-11-12']) {
      for (const count of [5, 10, 20, 60]) {
        const set = buildDailySet(problems, new Set(), count, new Set(), date);
        const groups = set.map(problemGroup);
        if (arrangeableCount(groups)) expect(noNeighborsShareGroup(set), `${date} ${count}`).toBe(true);
      }
    }
    // 1 つの局しか無ければ、隣り合うのは避けられない
    const single = problems.filter((p) => problemGroup(p) === problemGroup(problems[0] as Problem));
    expect(single.length).toBeGreaterThan(1);
    expect(chooseProblems(single, single.length, 'x')).toHaveLength(single.length);
  });

  it('E-65 答えた・解決した問題は選ばない。0 問・候補なしは空', () => {
    const first = buildDailySet(problems, new Set(), 10, new Set(), '2026-11-09');
    const answered = new Set(first.slice(0, 4).map(problemId));
    const resolved = new Set(first.slice(4, 6).map(problemId));
    const next = buildDailySet(problems, answered, 10, resolved, '2026-11-09');
    expect(next.some((p) => answered.has(problemId(p)) || resolved.has(problemId(p)))).toBe(false);
    expect(next).toHaveLength(10);
    expect(buildDailySet(problems, new Set(), 0, new Set(), 'x')).toEqual([]);
    expect(chooseProblems([], 5, 'x')).toEqual([]);
  });

  it('E-65 「もう N 問」の問題も同じ選び方: 足す前の最後の問題と同じ局を先頭にしない。残りが少なければ残りの数', () => {
    const daily = buildDailySet(problems, new Set(), 5, new Set(), '2026-11-09');
    const last = daily[daily.length - 1] as Problem;
    const answered = new Set(daily.map(problemId));
    const rest = restOfProblems(problems, answered, daily.map((p) => ({ sessionId: p.sessionId, key: p.key })));
    const more = chooseMoreProblems(rest, 5, '2026-11-09', daily.length, last);
    expect(more).toHaveLength(5);
    expect(problemGroup(more[0] as Problem)).not.toBe(problemGroup(last));
    expect(new Set(more.map(problemGroup)).size).toBe(5);
    expect(noNeighborsShareGroup(more)).toBe(true);
    expect(more.some((p) => answered.has(problemId(p)))).toBe(false);
    // 同じ日付・同じ長さからは同じ問題。長さが違えば（もう一度足すとき）種が変わる
    expect(chooseMoreProblems(rest, 5, '2026-11-09', daily.length, last).map(problemId)).toEqual(more.map(problemId));
    // 残りが少なければ残りの数
    expect(chooseMoreProblems(rest.slice(0, 3), 5, '2026-11-09', 5, last)).toHaveLength(3);
    expect(chooseMoreProblems([], 5, '2026-11-09', 5, last)).toEqual([]);
    // 足したあとの組は、足す前の組と重ならない
    const merged = [...daily, ...more].map(problemId);
    expect(new Set(merged).size).toBe(merged.length);
    // 足した 5 問を含めて、続けて足しても、前と重ならない
    const nextRest = restOfProblems(problems, new Set(), [...daily, ...more].map((p) => ({ sessionId: p.sessionId, key: p.key })));
    const again = chooseMoreProblems(nextRest, 5, '2026-11-09', merged.length, more[more.length - 1] as Problem);
    expect(again.some((p) => merged.includes(problemId(p)))).toBe(false);
    expect(problemGroup(again[0] as Problem)).not.toBe(problemGroup(more[more.length - 1] as Problem));
  });

  it('E-65 全部の問題から1つの局を指定したときも、その局の問題だけが残るときは先頭にしてよい（避けられない）', () => {
    const only = problems.filter((p) => problemGroup(p) === problemGroup(problems[0] as Problem)).slice(0, 2);
    const out = chooseMoreProblems(only, 5, '2026-11-09', 5, problems[0] as Problem);
    expect(out).toHaveLength(only.length);
  });
});

/** 組の名前の並びが、隣り合わせずに並べられるか（数だけで決まる）。 */
function arrangeableCount(groups: readonly string[]): boolean {
  const counts = new Map<string, number>();
  for (const g of groups) counts.set(g, (counts.get(g) ?? 0) + 1);
  return Math.max(...counts.values()) <= Math.ceil(groups.length / 2);
}

describe('E-64・U-63 試しのモードの候補: 僅差の局面を、実戦の打牌を問わず', () => {
  it('E-64 割合 1/4 は 76 の局面すべて（1位でない手を打った局面も）、1/2 は 43', () => {
    const quarter = listCloseCallProblems(sources, 0.25);
    expect(quarter).toHaveLength(76);
    expect(quarter.filter((p) => isPlayedTopCloseCall(p.decision, 0.25))).toHaveLength(39);
    expect(quarter.every((p) => p.kind === 'close' && isCloseCall(p.decision, 0.25))).toBe(true);
    expect(listCloseCallProblems(sources, 0.5)).toHaveLength(43);
    expect(new Set(quarter.map(problemId)).size).toBe(76);
    // 新しい半荘から
    for (let i = 1; i < quarter.length; i++) expect((quarter[i - 1] as Problem).startedMs >= (quarter[i] as Problem).startedMs).toBe(true);
  });

  it('U-63 seed は日付 + "close"。同じ日付・同じ候補なら同じ並びで、局は1問まで、隣り合わない', () => {
    const candidates = listCloseCallProblems(sources, 0.25);
    const seed = pickSeed('2026-11-09', 'close');
    expect(seed).toBe('2026-11-09/close');
    const batch = chooseProblems(candidates, 5, seed);
    expect(batch.map(problemId)).toEqual(chooseProblems(candidates, 5, seed).map(problemId));
    expect(new Set(batch.map(problemGroup)).size).toBe(5);
    expect(noNeighborsShareGroup(batch)).toBe(true);
    // 続きの N 問は、出した問題を除いた候補から、最後の問題の局を避けて選ぶ
    const shown = new Set(batch.map(problemId));
    const next = chooseProblems(
      candidates.filter((p) => !shown.has(problemId(p))),
      5,
      pickSeed('2026-11-09', 'close', 5),
      { previousGroup: problemGroup(batch[batch.length - 1] as Problem) },
    );
    expect(next).toHaveLength(5);
    expect(next.some((p) => shown.has(problemId(p)))).toBe(false);
    expect(problemGroup(next[0] as Problem)).not.toBe(problemGroup(batch[batch.length - 1] as Problem));
  });
});
