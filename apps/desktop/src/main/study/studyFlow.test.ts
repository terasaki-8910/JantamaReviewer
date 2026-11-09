/**
 * 続けて解く・解き直しの絞り込み・試しのモードの、画面が使うデータ（F25。E-64〜E-66、U-62・U-63）。
 * 選び方そのものはエンジンの試験（packages/engine/tests）。ここは、半荘・答えの記録・設定から画面のデータを作る組み立てを確かめる。
 */
import {
  chooseMoreProblems,
  findDecisionByKey,
  isCloseCall,
  problemGroup,
  problemId,
  topChoice,
  type Problem,
  type QuizChoice,
} from '@jantama/engine';
import { describe, expect, it } from 'vitest';

import { local, seedSession } from '../../../tests/fake-sessions';
import { answerRow, gameOf } from '../../../tests/fake-study';
import { fx4Ocr, fx4Session } from '../../../tests/import-fixtures';
import type { AnswerRow, SessionRecord, StoredProblemRef } from '../../api/types';
import type { GameMap } from './gameStore';
import { buildStudyModel, collectProblems, nextCloseCalls, openCloseCalls, plannedSet } from './studyModel';

const FX4_ID = '20261009-190953';
const FX1A_ID = '20261009-171200';
const TODAY = '2026-10-09';
/** 「今日」の昼に答えた時刻と、昔に答えた時刻。 */
const NOON = local(2026, 10, 9, 12, 0, 0);
const LONG_AGO = local(2026, 10, 1, 12, 0, 0);

function sessions(): SessionRecord[] {
  return [
    fx4Session(FX4_ID, local(2026, 10, 9, 19, 9), { report_path: 'C:\\data\\fx4\\report.json', ocr: fx4Ocr() }),
    seedSession(local(2026, 10, 9, 17, 12), { id: FX1A_ID, report: 'fx1a' }).session,
  ];
}

function games(): GameMap {
  return new Map([
    [FX4_ID, { status: 'ready' as const, game: gameOf('fx4') }],
    [FX1A_ID, { status: 'ready' as const, game: gameOf('fx1a') }],
  ]);
}

const refOf = (problem: Problem): StoredProblemRef => ({ session_id: problem.sessionId, decision_key: problem.key });

/** 一発正解の答え（AI の1位で、選び直しなし）。 */
function firstTry(problem: Problem, patch: Partial<AnswerRow> = {}): AnswerRow {
  const choice = topChoice(problem.decision) as QuizChoice;
  return answerRow({ session_id: problem.sessionId, decision_key: problem.key, correct: true, reselect_count: 0, choice, ...patch });
}

describe('U-62 もう N 問: 組を全部答えたときだけ、1 日に出す数と残りの数の小さいほう', () => {
  const collected = collectProblems(sessions(), games());
  const daily = plannedSet(collected.problems, [], 5, undefined, TODAY);
  const base = { sessions: sessions(), games: games(), answers: [] as AnswerRow[], threshold: 0.05, daily, today: TODAY };
  const answersFor = (refs: readonly StoredProblemRef[]) =>
    refs.map((ref, index) => answerRow({ id: index + 1, session_id: ref.session_id, decision_key: ref.decision_key, mode: 'quiz', answered_at: NOON, due_date: '2026-10-10' }));

  it('組を全部答えていない間は 0（ボタンを出さない）', () => {
    expect(buildStudyModel(base, collected).today.moreCount).toBe(0);
    expect(buildStudyModel({ ...base, answers: answersFor(daily.slice(0, 4)) }, collected).today.moreCount).toBe(0);
  });

  it('全部答えると、1 日に出す数（既定 5）。1 日に出す数を替えると、その数。残りが少なければ残りの数', () => {
    const answers = answersFor(daily);
    const all = buildStudyModel({ ...base, answers }, collected);
    expect(all.today.unanswered).toBe(0);
    expect(all.today.moreCount).toBe(5);
    expect(buildStudyModel({ ...base, answers, dailyCount: 10 }, collected).today.moreCount).toBe(10);
    expect(buildStudyModel({ ...base, answers, dailyCount: 1000 }, collected).today.moreCount).toBe(all.today.rest.length);
    expect(all.today.rest.length).toBeGreaterThan(10);
  });

  it('残りが無ければ 0（組がすべての問題のとき）。組が無い（まだ作っていない）ときも 0', () => {
    const everything = collected.problems.map(refOf);
    const answers = answersFor(everything);
    expect(buildStudyModel({ ...base, daily: everything, answers }, collected).today.moreCount).toBe(0);
    expect(buildStudyModel({ ...base, daily: null }, collected).today.moreCount).toBe(0);
  });

  it('答えないまま解決した問題は、解いた数に数えない: 残りが解決だけなら、全部答えた扱い', () => {
    const [first, ...others] = daily;
    if (first === undefined) throw new Error('組が無い');
    const answers = answersFor(others);
    const resolved = new Set([problemId({ sessionId: first.session_id, key: first.decision_key })]);
    const model = buildStudyModel({ ...base, answers, resolved }, collected);
    expect(model.today.unanswered).toBe(0);
    expect(model.today.resolvedOnly).toBe(1);
    expect(model.today.moreCount).toBe(5);
  });

  it('足す問題の選び方: 足す前の最後の問題と同じ局を先頭にしない。足すと進み具合の分母が増える', () => {
    const answers = answersFor(daily);
    const model = buildStudyModel({ ...base, answers }, collected);
    const last = model.today.items[model.today.items.length - 1]?.problem as Problem;
    const more = chooseMoreProblems(model.today.rest, model.today.moreCount, TODAY, daily.length, last);
    expect(more).toHaveLength(5);
    expect(problemGroup(more[0] as Problem)).not.toBe(problemGroup(last));
    // 保存した組に足したあとのモデル: 組は 10 問で、足した問題はまだ答えていない
    const grown = buildStudyModel({ ...base, daily: [...daily, ...more.map(refOf)], answers }, collected);
    expect(grown.today.items).toHaveLength(10);
    expect(grown.today.answered).toBe(5);
    expect(grown.today.unanswered).toBe(5);
    expect(grown.today.moreCount).toBe(0);
    // 足した問題は、残りから消える
    expect(grown.today.rest).toHaveLength(model.today.rest.length - 5);
  });
});

describe('E-66 解き直しに出す問題: 一発正解でない答えがある問題と、僅差の局面の問題だけ', () => {
  const collected = collectProblems(sessions(), games());
  const base = { sessions: sessions(), games: games(), threshold: 0.05, daily: null, today: TODAY };
  /** 僅差でなく、答えのボタンが決まっている問題（FX-4 の迷い 4: 東をポン）。 */
  const plain = collected.problems.find((p) => p.sessionId === FX4_ID && p.key === 'k1h1e10') as Problem;
  /** 割合 1/4 では僅差だが、1/2 では僅差でない問題。 */
  const closeQuarter = collected.closeCalls.find((p) => isCloseCall(p.decision, 0.25) && !isCloseCall(p.decision, 0.5)) as Problem;

  it('前提の問題が見つかる', () => {
    expect(plain.decision.kind).toBe('call');
    expect(closeQuarter).toBeDefined();
  });

  it('答えがすべて一発正解で、僅差でない問題は、期限が来ても出さない。次の解き直しの日にも数えない', () => {
    const model = buildStudyModel({ ...base, answers: [firstTry(plain, { due_date: TODAY, answered_at: LONG_AGO })] }, collected);
    expect(model.due).toEqual([]);
    expect(model.nextDue).toBeNull();
    const later = buildStudyModel({ ...base, answers: [firstTry(plain, { due_date: '2026-10-20', answered_at: LONG_AGO })] }, collected);
    expect(later.nextDue).toBeNull();
    expect(later.ahead).toEqual([]);
  });

  it('不正解・選び直した正解・1位でない正解のどれかが、一度でもあれば出す（最後の答えが一発正解でも）', () => {
    const wrong = answerRow({ id: 1, session_id: plain.sessionId, decision_key: plain.key, correct: false, answered_at: LONG_AGO, due_date: '2026-10-02' });
    const reselected = firstTry(plain, { id: 2, reselect_count: 1, answered_at: LONG_AGO, due_date: TODAY });
    const notTop = firstTry(plain, { id: 3, choice: { type: 'option', id: 'pass' }, answered_at: LONG_AGO, due_date: TODAY });
    for (const row of [wrong, reselected, notTop]) {
      const model = buildStudyModel({ ...base, answers: [{ ...row, due_date: TODAY }] }, collected);
      expect(model.due.map((entry) => entry.key), String(row.id)).toEqual([plain.key]);
    }
    // 前の答えが不正解なら、最後の答えが一発正解でも出す（最後の答えの期限で決まる）
    const model = buildStudyModel({ ...base, answers: [wrong, firstTry(plain, { id: 4, mode: 'review', answered_at: LONG_AGO + 1_000, due_date: TODAY })] }, collected);
    expect(model.due.map((entry) => entry.key)).toEqual([plain.key]);
  });

  it('僅差の局面（設定の割合）の問題は、答えがすべて一発正解でも出す。割合を替えると、出る問題が替わる', () => {
    const answers = [firstTry(closeQuarter, { due_date: TODAY, answered_at: LONG_AGO })];
    const quarter = buildStudyModel({ ...base, answers, closeCallRatio: 0.25 }, collectProblems(sessions(), games(), 0.25));
    expect(quarter.due.map((entry) => entry.key)).toEqual([closeQuarter.key]);
    const half = buildStudyModel({ ...base, answers, closeCallRatio: 0.5 }, collectProblems(sessions(), games(), 0.5));
    expect(half.due).toEqual([]);
    expect(half.nextDue).toBeNull();
  });

  it('並びは、期限の古い順を保ちつつ、同じ局の問題を隣り合わせない', () => {
    // 同じ局の問題 2 つ（FX-4 の東2局1本場の迷い 3 と 4）を、間に別の局を挟まない期限で並べる
    const a = collected.problems.find((p) => p.key === 'k1h1e7') as Problem;
    const b = collected.problems.find((p) => p.key === 'k1h1e10') as Problem;
    const c = collected.problems.find((p) => p.key === 'k0h0e4') as Problem;
    expect(problemGroup(a)).toBe(problemGroup(b));
    const wrongRow = (problem: Problem, id: number, due: string) =>
      answerRow({ id, session_id: problem.sessionId, decision_key: problem.key, correct: false, answered_at: LONG_AGO + id, due_date: due });
    const answers = [wrongRow(a, 1, '2026-10-01'), wrongRow(b, 2, '2026-10-02'), wrongRow(c, 3, '2026-10-03')];
    const model = buildStudyModel({ ...base, answers }, collected);
    // 期限の古い順は a, b, c。a と b は同じ局なので、c を間に入れる
    expect(model.due.map((entry) => entry.key)).toEqual([a.key, c.key, b.key]);
  });
});

describe('U-62 解き直しを先に解く: 期限が明日以降で、今日答えていない、解き直しに出す問題を、期限の近い順に', () => {
  const collected = collectProblems(sessions(), games());
  const base = { sessions: sessions(), games: games(), threshold: 0.05, daily: null, today: TODAY };
  const [p1, p2, p3, p4] = collected.problems.filter((p) => p.kind === 'disagreement') as [Problem, Problem, Problem, Problem];
  const wrong = (problem: Problem, id: number, due: string, answeredAt = LONG_AGO) =>
    answerRow({ id, session_id: problem.sessionId, decision_key: problem.key, correct: false, answered_at: answeredAt, due_date: due });

  it('期限の近い順に並ぶ。期限が今日までの問題は入らない（解き直しの側）', () => {
    const answers = [wrong(p1, 1, '2026-10-12'), wrong(p2, 2, '2026-10-10'), wrong(p3, 3, '2026-10-09'), wrong(p4, 4, '2026-10-11')];
    const model = buildStudyModel({ ...base, answers }, collected);
    expect(model.ahead.map((entry) => entry.key)).toEqual([p2.key, p4.key, p1.key]);
    expect(model.due.map((entry) => entry.key)).toEqual([p3.key]);
    // 先に解く問題は、答えの記録（最後の答え）を持つ。次の予定は、答えたときに今日から数える
    expect(model.ahead[0]?.answer.due_date).toBe('2026-10-10');
  });

  it('今日答えた問題は出ない（出題でも解き直しでも）。解決した問題も出ない', () => {
    const answers = [wrong(p1, 1, '2026-10-12', NOON), wrong(p2, 2, '2026-10-10'), wrong(p3, 3, '2026-10-14')];
    const model = buildStudyModel({ ...base, answers, resolved: new Set([problemId(p3)]) }, collected);
    expect(model.ahead.map((entry) => entry.key)).toEqual([p2.key]);
    // 午前 4 時より前に答えた問題は、前の日の答え（今日答えたことにならない）
    const lateNight = local(2026, 10, 10, 2, 0, 0);
    const earlier = buildStudyModel({ ...base, today: '2026-10-09', answers: [wrong(p1, 1, '2026-10-12', lateNight)] }, collected);
    expect(earlier.ahead).toEqual([]);
  });

  it('解き直しに出す条件に当たらない問題（一発正解だけで、僅差でない）は出ない', () => {
    const plain = collected.problems.find((p) => p.sessionId === FX4_ID && p.key === 'k1h1e10') as Problem;
    const answers = [firstTry(plain, { due_date: '2026-10-12', answered_at: LONG_AGO }), wrong(p1, 2, '2026-10-12')];
    const model = buildStudyModel({ ...base, answers }, collected);
    expect(model.ahead.map((entry) => entry.key)).toEqual([p1.key]);
  });
});

describe('U-63 試しのモード: 僅差の局面を、実戦の打牌を問わず、今日の組と同じ選び方で', () => {
  const collected = collectProblems(sessions(), games());
  const candidates = collected.closeCalls;

  it('候補は、割合 1/4 の僅差の局面すべて（実戦が1位でないものも）。1/2 のほうが少ない', () => {
    expect(candidates.length).toBeGreaterThan(0);
    expect(candidates.every((p) => p.kind === 'close' && isCloseCall(p.decision, 0.25))).toBe(true);
    expect(candidates.some((p) => !collected.problems.some((q) => problemId(q) === problemId(p)))).toBe(true);
    const half = collectProblems(sessions(), games(), 0.5).closeCalls;
    expect(half.length).toBeLessThan(candidates.length);
    expect(half.length).toBeGreaterThan(0);
  });

  it('最初の N 問は、同じ日付なら同じ。局は 1 問まで。答えた問題・解決した問題は入らない', () => {
    const none = new Set<string>();
    const first = nextCloseCalls(candidates, none, none, [], 5, TODAY, null);
    expect(first).toHaveLength(5);
    expect(nextCloseCalls(candidates, none, none, [], 5, TODAY, null).map(problemId)).toEqual(first.map(problemId));
    expect(new Set(first.map(problemGroup)).size).toBe(5);
    const answered = new Set([problemId(first[0] as Problem)]);
    const resolved = new Set([problemId(first[1] as Problem)]);
    const again = nextCloseCalls(candidates, answered, resolved, [], 5, TODAY, null);
    expect(again.some((p) => answered.has(problemId(p)) || resolved.has(problemId(p)))).toBe(false);
  });

  it('続きの N 問は、出した問題を除き、最後の問題の局を先頭にしない。候補が尽きたら、あるだけ', () => {
    const none = new Set<string>();
    const first = nextCloseCalls(candidates, none, none, [], 5, TODAY, null);
    const shown = first.map((p) => ({ sessionId: p.sessionId, key: p.key }));
    const last = first[first.length - 1] as Problem;
    const next = nextCloseCalls(candidates, none, none, shown, 5, TODAY, last);
    expect(next).toHaveLength(Math.min(5, candidates.length - 5));
    expect(next.some((p) => shown.some((s) => s.key === p.key && s.sessionId === p.sessionId))).toBe(false);
    expect(problemGroup(next[0] as Problem)).not.toBe(problemGroup(last));
    // 候補が尽きるまで続けると、全部を 1 度ずつ出して止まる
    let shownAll = [...shown];
    let tail: Problem = last;
    for (let round = 0; round < 20; round++) {
      const batch = nextCloseCalls(candidates, none, none, shownAll, 5, TODAY, tail);
      if (batch.length === 0) break;
      shownAll = [...shownAll, ...batch.map((p) => ({ sessionId: p.sessionId, key: p.key }))];
      tail = batch[batch.length - 1] as Problem;
    }
    expect(shownAll).toHaveLength(candidates.length);
    expect(openCloseCalls(candidates, none, none, shownAll)).toEqual([]);
  });

  it('割合の設定で候補の数が変わる: 1/4 より 1/2 のほうが少ない', () => {
    const quarter = collectProblems(sessions(), games(), 0.25).closeCalls.length;
    const half = collectProblems(sessions(), games(), 0.5).closeCalls.length;
    expect(quarter).toBe(candidates.length);
    expect(half).toBeLessThan(quarter);
    // 実際の判断を引ける（鍵から判断が見つかる）
    const sample = candidates[0] as Problem;
    expect(findDecisionByKey(gameOf(sample.sessionId === FX4_ID ? 'fx4' : 'fx1a'), sample.key)).toBeDefined();
  });
});
