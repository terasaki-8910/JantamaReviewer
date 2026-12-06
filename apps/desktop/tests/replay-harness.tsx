/**
 * 半荘を通して見る画面（`ReplayScreen`）を、試験で開くための小さな道具（F26 の画面の試験が使う。Epsilon が使えない画面の HTML の比べと、使える画面の試験）。
 * 読み込み済みの勉強の状態（`StudyValue`）と、場面になる判断・ならない自分の判断の取り分け。
 */
import {
  buildReplayTimeline,
  keyOfDecision,
  listReplayScenes,
  type Decision,
  type ImportedGame,
} from '@jantama/engine';

import type { AnswerRow } from '../src/api/types';
import type { StudyValue } from '../src/main/study/StudyProvider';
import type { StudyModel } from '../src/main/study/studyModel';
import { answerRow, gameOf } from './fake-study';
import type { ReportKey } from './fake-sessions';

const EMPTY_MODEL: StudyModel = {
  problems: [],
  today: { items: [], answered: 0, unanswered: 0, resolvedOnly: 0, rest: [], undecidedMarks: 0, sessionCount: 0, moreCount: 0 },
  due: [],
  ahead: [],
  nextDue: null,
};

const noopAsync = async () => undefined;

export function studyValue(sessionId: string, answers: AnswerRow[]): StudyValue {
  return {
    ready: true,
    error: null,
    studyDay: '2026-10-09',
    threshold: 0.05,
    dailyCount: 5,
    closeCallRatio: 0.25,
    highlightDora: false,
    resolvedIds: new Set<string>(),
    doubtOnly: false,
    answers,
    model: EMPTY_MODEL,
    todayUnanswered: 0,
    dueCount: 0,
    locate: () => null,
    gameState: () => undefined,
    session: () => undefined,
    reloadSessions: noopAsync,
    appendMore: async () => null,
    closeCalls: { items: [], answered: 0, unanswered: 0, remaining: 0, moreCount: 0, start: () => undefined, showMore: () => undefined },
    retryQueue: [],
    addRetry: () => undefined,
    settleRetry: () => undefined,
    setResolved: noopAsync,
    recordAnswer: async (answer) => answerRow({ ...answer, id: 100, causes: answer.causes ?? [], principle: answer.principle ?? '', maka_move: answer.maka_move ?? null }),
    updateNotes: async (id) => answerRow({ id, session_id: sessionId, decision_key: 'x' }),
  };
}

export const SESSION_ID = 'sess-replay';
const games = new Map<ReportKey, ImportedGame>();
export const gameFor = (report: ReportKey) => {
  const found = games.get(report) ?? gameOf(report);
  games.set(report, found);
  return found;
};

/** 場面（悪手の場面）になる判断と、ならない自分の判断。 */
export function partition(report: ReportKey, includeAll: boolean) {
  const game = gameFor(report);
  const timeline = buildReplayTimeline(game);
  const scenes = listReplayScenes(timeline, game.decisions, { markKeys: [], includeAll, resolvedKeys: new Set() });
  const sceneKeys = new Set(scenes.map((scene) => scene.key));
  const first = (predicate: (decision: Decision) => boolean) => game.decisions.find(predicate);
  return {
    game,
    scene: (kind: Decision['kind']) => first((d) => d.kind === kind && sceneKeys.has(keyOfDecision(d))),
    browse: (kind: Decision['kind']) => first((d) => d.kind === kind && !sceneKeys.has(keyOfDecision(d))),
  };
}

