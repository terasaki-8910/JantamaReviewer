import { describe, expect, it } from 'vitest';

import { listDisagreements } from '../src/disagreement';
import { isFineMiss } from '../src/fine-miss';
import { type ImportedGame, importReportText } from '../src/import';
import {
  type Problem,
  type ProblemSource,
  buildDailySet,
  findDecisionByKey,
  keyOfDecision,
  listProblems,
  problemGroup,
  problemId,
  problemTier,
  restOfProblems,
} from '../src/problems';
import { FX4_ID, loadReportText } from './helpers/fixtures';
import { actualText, choiceText, topChoice } from '../src/quiz-choice';

function load(id: string): ImportedGame {
  const r = importReportText(loadReportText(id));
  if (!r.ok) throw new Error(`${id}: ${r.error.message}`);
  return r.value;
}

const fx4 = load(FX4_ID);
const f9da = load('f9da87cbcd7af5e9');

/** FX-4 の迷い 1〜6 が結びつく判断（ACCEPTANCE E-17・E-27。迷い 6 はユーザーが手で選んだ 東3局1本場 11巡目 の打3m）。 */
const FX4_MARKS = ['k0h0e4', 'k1h0e12', 'k1h1e7', 'k1h1e10', 'k2h1e6', 'k2h1e14'];

const source = (sessionId: string, startedMs: number, game: ImportedGame, markKeys: Array<string | null>): ProblemSource => ({
  sessionId,
  startedMs,
  game,
  markKeys,
});

/** 僅差の段（E-64）を除いた問題（E-24・E-49 の昔の数え方のまま確かめるため）。 */
const withoutClose = (problems: readonly Problem[]): Problem[] => problems.filter((problem) => problem.kind !== 'close');

describe('E-24・E-49 今日の出題: 細かいミス、ほかの迷い、悪手の順に、1日に出す数まで', () => {
  it('E-24・E-65 FX-4 だけを取り込んだ状態では、今日の 5 問は迷いの局面になる（細かいミスの迷い 2 は必ず入る。迷い 6 のどれかが残り）', () => {
    const problems = listProblems([source('s4', 1000, fx4, FX4_MARKS)]);
    const daily = buildDailySet(problems, new Set(), 5, new Set(), '2026-11-09');
    // FX-4 の迷いは 4 つの局（東1局・東2局・東2局1本場・東3局1本場）にあるので、1 局 1 問では 4 問。5 問目は 2 問目を入れる（迷いが先）
    expect(daily).toHaveLength(5);
    expect(daily.every((p) => p.kind === 'mark')).toBe(true);
    expect(daily.map((p) => p.key)).toContain('k1h0e12');
    expect(daily.map((p) => p.key)).toContain('k0h0e4');
    // 局ごとの数: 4 局に 1 問ずつ + どれか 1 局に 2 問目
    const perGroup = new Map<string, number>();
    for (const p of daily) perGroup.set(problemGroup(p), (perGroup.get(problemGroup(p)) ?? 0) + 1);
    expect(perGroup.size).toBe(4);
    expect([...perGroup.values()].sort()).toEqual([1, 1, 1, 2]);
    const rest = restOfProblems(problems, new Set(), daily);
    // 残りは、問題の一覧の並び（迷い → 悪手 → 僅差）のまま
    const order = ['mark', 'disagreement', 'close'];
    expect(rest.map((p) => order.indexOf(p.kind))).toEqual([...rest.map((p) => order.indexOf(p.kind))].sort((a, b) => a - b));
    expect(rest.filter((p) => p.kind === 'mark')).toHaveLength(1);
    expect(rest).toHaveLength(problems.length - 5);
  });

  it('E-24 迷いと悪手の両方に当たる判断は、1 問（迷いの問題）として数える', () => {
    const problems = listProblems([source('s4', 1000, fx4, FX4_MARKS)]);
    // FX-4 の悪手は 5 つ。そのうち迷い 2（k1h0e12）は迷いの問題の側に入る
    expect(listDisagreements(fx4.decisions).total).toBe(5);
    expect(problems.filter((p) => p.key === 'k1h0e12')).toHaveLength(1);
    expect(problems.find((p) => p.key === 'k1h0e12')?.kind).toBe('mark');
    expect(withoutClose(problems)).toHaveLength(6 + 4);
    expect(new Set(problems.map(problemId)).size).toBe(problems.length);
  });

  it('E-24 同じ判断に迷いマークが 2 つ結びついていても 1 問（先の迷い）。結びつけが決まっていない迷い（null）は問題にならない', () => {
    const problems = listProblems([source('s4', 1000, fx4, ['k0h0e4', null, 'k0h0e4', 'k1h1e7', null])]);
    const marks = problems.filter((p) => p.kind === 'mark');
    expect(marks.map((p) => [p.key, p.markNumber])).toEqual([
      ['k0h0e4', 1],
      ['k1h1e7', 4],
    ]);
    // この結果に無い鍵は、問題にならない
    expect(listProblems([source('s4', 1000, fx4, ['k9h9e9'])]).filter((p) => p.kind === 'mark')).toEqual([]);
  });

  it('E-24 迷いの問題は、新しい半荘から、迷いの順。そのあと、悪手が確率の低い順（同じなら新しい半荘から）', () => {
    const older = source('older', 1000, fx4, FX4_MARKS);
    const newer = source('newer', 2000, f9da, [keyOfDecision(f9da.decisions[3] as never), null, keyOfDecision(f9da.decisions[1] as never)]);
    const problems = listProblems([older, newer]);
    const markPart = problems.filter((p) => p.kind === 'mark');
    const firstOther = markPart.findIndex((problem) => !problem.fineMiss);
    expect(markPart.slice(0, firstOther).every((problem) => problem.fineMiss)).toBe(true);
    expect(markPart.slice(firstOther).every((problem) => !problem.fineMiss)).toBe(true);
    for (const group of [markPart.slice(0, firstOther), markPart.slice(firstOther)]) {
      for (let i = 1; i < group.length; i++) {
        const previous = group[i - 1]!;
        const current = group[i]!;
        expect(previous.startedMs >= current.startedMs).toBe(true);
        if (previous.startedMs === current.startedMs) expect((previous.markNumber ?? 0) < (current.markNumber ?? 0)).toBe(true);
      }
    }
    // 迷いの問題がすべて先で、悪手が後ろ、僅差が最後
    const firstDisagreement = problems.findIndex((p) => p.kind === 'disagreement');
    expect(problems.slice(0, firstDisagreement).every((p) => p.kind === 'mark')).toBe(true);
    const firstClose = problems.findIndex((p) => p.kind === 'close');
    expect(problems.slice(firstDisagreement, firstClose).every((p) => p.kind === 'disagreement')).toBe(true);
    expect(problems.slice(firstClose).every((p) => p.kind === 'close')).toBe(true);
    const disagreements = problems.slice(firstDisagreement, firstClose);
    for (let i = 1; i < disagreements.length; i++) {
      const a = disagreements[i - 1];
      const b = disagreements[i];
      if (!a || !b) continue;
      expect(a.probability <= b.probability, `${i}`).toBe(true);
      if (a.probability === b.probability) expect(a.startedMs >= b.startedMs).toBe(true);
    }
    // 2 つの半荘の悪手（19 + 5。迷いにしたものは除く）が、確率だけで混ざって並ぶ
    const sessionsInOrder = new Set(disagreements.map((p) => p.sessionId));
    expect(sessionsInOrder).toEqual(new Set(['older', 'newer']));
    expect(disagreements.length).toBeLessThanOrEqual(19 + 5);
  });

  it('E-24 迷いの無い半荘では、悪手が確率の低い順に並び、先頭は 東4局13巡目 の打3m（E-4）', () => {
    const problems = withoutClose(listProblems([source('f', 1000, f9da, [])]));
    expect(problems).toHaveLength(19);
    const first = problems[0];
    expect(first?.decision.kyokuLabel).toBe('東4局');
    expect(first?.decision.junme).toBe(13);
    expect(problems.map((p) => p.key)).toEqual(listDisagreements(f9da.decisions, { limit: 100 }).items.map((it) => keyOfDecision(it.decision)));
  });

  it('E-24 答えた問題は入らない。1日に出す数（既定 5）まで入り、足りなければ、あるだけ', () => {
    const problems = listProblems([source('s4', 1000, fx4, FX4_MARKS)]);
    const answered = new Set(['k0h0e4', 'k1h0e12'].map((key) => problemId({ sessionId: 's4', key })));
    const set = buildDailySet(problems, answered, 5, new Set(), '2026-11-09');
    expect(set).toHaveLength(5);
    expect(set.some((p) => answered.has(problemId(p)))).toBe(false);
    expect(buildDailySet(problems, new Set(), 3, new Set(), '2026-11-09')).toHaveLength(3);
    expect(buildDailySet(problems, new Set(), 100, new Set(), '2026-11-09')).toHaveLength(problems.length);
    expect(buildDailySet(problems, new Set(), 0)).toEqual([]);
    expect(buildDailySet([], new Set(), 5)).toEqual([]);
  });

  it('E-46 FX-4 の迷い1〜5は、review の実戦行動と details 先頭の行動から細かいミスを決める', () => {
    const expected = [
      ['k0h0e4', '打5p', '打5p', false],
      ['k1h0e12', '打8p', '打9p', true],
      ['k1h1e7', '打南', '打南', false],
      ['k1h1e10', '東をポン', '東をポン', false],
      ['k2h1e6', '打9m', '打9m', false],
    ] as const;
    for (const [key, actual, top, fineMiss] of expected) {
      const decision = findDecisionByKey(fx4, key)!;
      const choice = topChoice(decision);
      expect(actualText(decision), key).toBe(actual);
      expect(choice && choiceText(decision, choice), key).toBe(top);
      expect(isFineMiss(decision), key).toBe(fineMiss);
    }
    const problems = listProblems([source('s4', 1000, fx4, FX4_MARKS)]);
    expect(problems.filter((problem) => problem.kind === 'mark').map((problem) => [problem.markNumber, problem.fineMiss])).toEqual([
      [2, true],
      [1, false],
      [3, false],
      [4, false],
      [5, false],
      [6, false],
    ]);
  });

  it('E-49 FX-4 と f9da は、細かいミス、ほかの迷い、悪手の順で、判断が重複しない', () => {
    const problems = listProblems([
      source('s4', 1000, fx4, FX4_MARKS),
      source('f9da', 2000, f9da, []),
    ]);
    expect(new Set(problems.map(problemId)).size).toBe(problems.length);
    expect(problems.map(problemTier)).toEqual([...problems.map(problemTier)].sort((a, b) => a - b));
    expect(new Set(problems.map((problem) => problem.kind))).toEqual(new Set(['mark', 'disagreement', 'close']));
    expect(withoutClose(problems).filter((problem) => problem.sessionId === 's4')).toHaveLength(10);
    expect(withoutClose(problems).filter((problem) => problem.sessionId === 'f9da')).toHaveLength(19);
  });

  it('E-45 今日の出題と残りから、解決した問題を除く', () => {
    const problems = listProblems([source('s4', 1000, fx4, FX4_MARKS)]);
    const resolved = new Set([problemId(problems[0]!), problemId(problems[5]!)]);
    expect(buildDailySet(problems, new Set(), 100, resolved, '2026-11-09')).not.toContain(problems[0]);
    expect(restOfProblems(problems, new Set(), [], resolved)).not.toContain(problems[5]);
  });

  it('E-24 消した半荘の問題は、その半荘を渡さなければ入らない（残りの半荘だけで組む）', () => {
    const both = listProblems([source('older', 1000, fx4, FX4_MARKS), source('newer', 2000, f9da, [])]);
    const without = listProblems([source('older', 1000, fx4, FX4_MARKS)]);
    expect(both.some((p) => p.sessionId === 'newer')).toBe(true);
    expect(without.some((p) => p.sessionId === 'newer')).toBe(false);
    expect(buildDailySet(without, new Set(), 5, new Set(), '2026-11-09').map((p) => p.sessionId)).toEqual(['older', 'older', 'older', 'older', 'older']);
  });

  it('E-24 その日の組が決まったあとに取り込んだ半荘の問題は、その日は「残り」に入る（組は変わらない）', () => {
    const before = listProblems([source('older', 1000, fx4, FX4_MARKS)]);
    const daily = buildDailySet(before, new Set(), 5, new Set(), '2026-11-09');
    const after = listProblems([source('older', 1000, fx4, FX4_MARKS), source('newer', 2000, f9da, [keyOfDecision(f9da.decisions[0] as never)])]);
    // 組は保存してあるものを使うので、あとからの再計算では変えない。新しい半荘の問題は、組に入っていないので、残りに出る
    const rest = restOfProblems(after, new Set(), daily);
    expect(rest.some((p) => p.sessionId === 'newer')).toBe(true);
    expect(rest.every((p) => !daily.some((d) => problemId(d) === problemId(p)))).toBe(true);
    // 細かいミスの段は、半荘の新しさより先に選ばれる（新しい半荘の迷いが別の段でも、古い半荘の細かいミスは必ず入る）
    expect(buildDailySet(after, new Set(), 5, new Set(), '2026-11-09').map((p) => p.key)).toContain('k1h0e12');
  });

  it('E-24 判断の鍵から判断を引ける。鍵は、局の通し番号・本場・局の中の番号', () => {
    for (const key of FX4_MARKS) {
      const d = findDecisionByKey(fx4, key);
      expect(d, key).toBeDefined();
      expect(d && keyOfDecision(d)).toBe(key);
    }
  });
});


