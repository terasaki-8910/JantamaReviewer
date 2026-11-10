import { describe, expect, it } from 'vitest';

import { isCloseCall } from '../src/close-call';
import type { Decision } from '../src/decision';
import { type ImportedGame, importReportText } from '../src/import';
import { type AnswerLike, dueAnswers, latestAnswers, problemId } from '../src/problems';
import { discardCandidates, isCorrectChoice, matchesTopChoice, topChoice, type QuizChoice } from '../src/quiz-choice';
import { aheadAnswers, answeredOnDay, belongsInReview, isFirstTryAnswer, type AnswerOutcome } from '../src/review-list';
import { spreadStable } from '../src/seeded-pick';
import { FX1_IDS, FX4_ID, loadReportText } from './helpers/fixtures';

function load(id: string): ImportedGame {
  const r = importReportText(loadReportText(id));
  if (!r.ok) throw new Error(`${id}: ${r.error.message}`);
  return r.value;
}

const decisions: Decision[] = [...FX1_IDS, FX4_ID].map(load).flatMap((game) => game.decisions);

/** 僅差でない打牌の判断（1/2 でも 1/4 でもない）。 */
const plain = decisions.find((d) => d.kind === 'discard' && d.entry.junme >= 7 && !isCloseCall(d, 0.25) && topChoice(d) !== null) as Decision;
/** 僅差（1/4）だが、1/2 ではない判断。 */
const closeQuarter = decisions.find((d) => isCloseCall(d, 0.25) && !isCloseCall(d, 0.5)) as Decision;
/** 2 位が 1 位の半分以上の判断（2 位の牌を選んでも正解）。 */
const closeHalf = decisions.find((d) => isCloseCall(d, 0.5)) as Decision;

const top = (d: Decision): QuizChoice => topChoice(d) as QuizChoice;
const firstTry = (d: Decision): AnswerOutcome => ({ correct: true, reselectCount: 0, choice: top(d) });

describe('E-66 解き直しに出す問題: 一発正解でない答えがある問題と、僅差の局面の問題だけ', () => {
  it('E-66 前提の判断が見つかる（固定データ）', () => {
    expect(plain).toBeDefined();
    expect(closeQuarter).toBeDefined();
    expect(closeHalf).toBeDefined();
  });

  it('E-66 答えがすべて一発正解で、僅差でない問題は出さない', () => {
    expect(belongsInReview(plain, [firstTry(plain)], 0.25)).toBe(false);
    expect(belongsInReview(plain, [firstTry(plain), firstTry(plain)], 0.25)).toBe(false);
    expect(isFirstTryAnswer(plain, firstTry(plain))).toBe(true);
  });

  it('E-66 不正解の答え・選び直した正解・1位でない正解がひとつでもあれば出す', () => {
    const wrongTile = discardCandidates(plain.entry).at(-1)?.tile as string;
    const wrong: AnswerOutcome = { correct: false, reselectCount: 0, choice: { type: 'dahai', tile: wrongTile } };
    expect(belongsInReview(plain, [wrong], 0.25)).toBe(true);
    const reselected: AnswerOutcome = { correct: true, reselectCount: 1, choice: top(plain) };
    expect(belongsInReview(plain, [reselected], 0.25)).toBe(true);
    // 1位の半分以上で正解でも、1位でない手
    const second = discardCandidates(closeHalf.entry)[1]?.tile as string;
    const notTop: AnswerOutcome = { correct: true, reselectCount: 0, choice: { type: 'dahai', tile: second } };
    expect(isCorrectChoice(closeHalf, notTop.choice)).toBe(true);
    expect(matchesTopChoice(closeHalf, notTop.choice)).toBe(false);
    expect(isFirstTryAnswer(closeHalf, notTop)).toBe(false);
    // 前の答えが不正解で、あとの答えが一発正解でも、一度でも一発正解でなければ出す
    expect(belongsInReview(plain, [wrong, firstTry(plain)], 0.25)).toBe(true);
    expect(belongsInReview(plain, [firstTry(plain), reselected], 0.25)).toBe(true);
    // 答えが無い判断の扱い: 答えが空なら、僅差かどうかだけ
    expect(belongsInReview(plain, [], 0.25)).toBe(false);
  });

  it('E-66 僅差の局面（設定の割合）の問題は、答えがすべて一発正解でも出す', () => {
    expect(belongsInReview(closeQuarter, [firstTry(closeQuarter)], 0.25)).toBe(true);
    // 割合が 1/2 のとき、1/4 だけの僅差は出さない
    expect(belongsInReview(closeQuarter, [firstTry(closeQuarter)], 0.5)).toBe(false);
    expect(belongsInReview(closeHalf, [firstTry(closeHalf)], 0.5)).toBe(true);
  });

  it('E-66 判断が見つからないときは、出す', () => {
    expect(belongsInReview(null, [firstTry(plain)], 0.25)).toBe(true);
  });
});

interface Row extends AnswerLike {
  group: string;
}

const row = (key: string, dueDate: string, answeredAt: number, group = key): Row => ({
  sessionId: 's',
  key,
  dueDate,
  answeredAt,
  intervalDays: 1,
  group,
});

describe('E-66 解き直しの並び: 期限の古い順を保ちつつ、同じ局を隣り合わせない', () => {
  it('E-66 期限の古い順の列を、同じ局が隣り合わないように動かす（動かすのは最小限）', () => {
    const due = dueAnswers(
      latestAnswers([row('a', '2026-11-01', 1, 'X'), row('b', '2026-11-01', 2, 'X'), row('c', '2026-11-02', 3, 'Y'), row('d', '2026-11-03', 4, 'Z')]),
      '2026-11-09',
    );
    expect(due.map((r) => r.key)).toEqual(['a', 'b', 'c', 'd']);
    const spread = spreadStable(due, (r) => r.group);
    expect(spread.map((r) => r.key)).toEqual(['a', 'c', 'b', 'd']);
    expect(spread.every((r, i) => i === 0 || r.group !== (spread[i - 1] as Row).group)).toBe(true);
    // すでに隣り合っていなければ、そのまま
    const apart = [row('a', '2026-11-01', 1, 'X'), row('b', '2026-11-02', 2, 'Y'), row('c', '2026-11-03', 3, 'X')];
    expect(spreadStable(apart, (r) => r.group)).toEqual(apart);
  });
});

describe('E-66 「解き直しを先に解く」の一覧: 期限が明日以降で、今日答えていない問題を、期限の近い順に', () => {
  const today = '2026-11-09';
  const latest = [
    row('due-today', '2026-11-09', 1),
    row('past', '2026-11-05', 2),
    row('d3', '2026-11-12', 3),
    row('d1', '2026-11-10', 4),
    row('d1b', '2026-11-10', 2),
    row('answered-today', '2026-11-12', 5),
    row('resolved', '2026-11-11', 6),
    row('d7', '2026-11-16', 7),
  ];

  it('E-66 期限が今日以前・今日答えた・解決した問題は入らない。期限の近い順（同じなら答えた時刻の古い順）', () => {
    const ahead = aheadAnswers(latest, today, new Set(['s/answered-today']), new Set(['s/resolved']));
    expect(ahead.map((r) => r.key)).toEqual(['d1b', 'd1', 'd3', 'd7']);
  });

  it('E-66 今日答えた問題の集まりは、答えた時刻の日付（午前 4 時までは前の日）で決める', () => {
    const at = (y: number, m: number, d: number, h: number) => new Date(y, m - 1, d, h, 30).getTime();
    const ids = answeredOnDay(
      [
        { sessionId: 's', key: 'early', answeredAt: at(2026, 11, 10, 3) },
        { sessionId: 's', key: 'noon', answeredAt: at(2026, 11, 9, 12) },
        { sessionId: 's', key: 'night', answeredAt: at(2026, 11, 9, 23) },
        { sessionId: 's', key: 'yesterday', answeredAt: at(2026, 11, 8, 12) },
      ],
      '2026-11-09',
    );
    expect([...ids].sort()).toEqual(['s/early', 's/night', 's/noon']);
    expect(ids.has(problemId({ sessionId: 's', key: 'yesterday' }))).toBe(false);
  });
});
