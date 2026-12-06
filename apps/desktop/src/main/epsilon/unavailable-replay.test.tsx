/**
 * Epsilon が使えないとき、半荘を通して見る画面（答える場面の答え合わせのあと・答える場面でない自分の判断）の HTML は、
 * Epsilon の部品を足す前と同じ（F26 の画面。設計 1 章）。比べる元（`__baseline__/replay-*.txt`）は、Epsilon の部品を足す前の画面から取った。
 * 使えない状態は 4 つ（unavailable-quiz.test.tsx と同じ）。「AI を隠す」を入れている画面も確かめる。
 */
import {
  buildReplayTimeline,
  actualChoice,
  keyOfDecision,
  listReplayScenes,
  problemId,
  type Decision,
  type ImportedGame,
} from '@jantama/engine';
import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { REPORT_TEXTS, local, seedSession, type ReportKey } from '../../../tests/fake-sessions';
import { answerRow, gameOf } from '../../../tests/fake-study';
import { normalizedBodyHtml } from '../../../tests/html-baseline';
import { installTauriMock, baseSettings } from '../../../tests/tauri-mock';
import { SettingsLinkProvider } from '../reads/settingsLink';
import { ReplayScreen } from '../replay/ReplayScreen';
import { EpsilonScope } from './EpsilonScope';
import { AI_HIDDEN_KEY } from '../replay/useAiHidden';
import { StudyProvider, type StudyValue } from '../study/StudyProvider';
import type { StudyModel } from '../study/studyModel';
import { UndoProvider } from '../undo/UndoProvider';
import type { AnswerRow } from '../../api/types';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), convertFileSrc: (path: string) => path }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn() }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn() }));

afterEach(() => {
  cleanup();
});

const STATUS = { supported: true, available: false, engineDir: null, source: null, model: null, reason: 'Epsilon の解析エンジンが見つかりません', auto: true, running: false, busy: 0 };

const UNAVAILABLE: Record<string, Record<string, (args: unknown) => unknown>> = {
  '命令に答えが無い': {},
  'この OS で使えない（Mac）': { epsilon_status: () => ({ ...STATUS, supported: false, reason: 'この OS では使えません' }), read_epsilon_result: () => null },
  'エンジンが無く、自動も切': { epsilon_status: () => ({ ...STATUS, auto: false }), read_epsilon_result: () => null },
  'エンジンはあるが、結果が無く、待ちにも入っていない': {
    epsilon_status: () => ({ ...STATUS, available: true, engineDir: 'C:\\engine', source: 'env', reason: null }),
    read_epsilon_result: () => null,
  },
};

const EMPTY_MODEL: StudyModel = {
  problems: [],
  today: { items: [], answered: 0, unanswered: 0, resolvedOnly: 0, rest: [], undecidedMarks: 0, sessionCount: 0, moreCount: 0 },
  due: [],
  ahead: [],
  nextDue: null,
};

const noopAsync = async () => undefined;

function studyValue(sessionId: string, answers: AnswerRow[]): StudyValue {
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

const SESSION_ID = 'sess-replay';
const games = new Map<ReportKey, ImportedGame>();
const gameFor = (report: ReportKey) => {
  const found = games.get(report) ?? gameOf(report);
  games.set(report, found);
  return found;
};

/** 場面（悪手の場面）になる判断と、ならない自分の判断。 */
function partition(report: ReportKey, includeAll: boolean) {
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

interface Scenario {
  name: string;
  report: ReportKey;
  /** 場面なら、答え済みの形で開く。 */
  answered: boolean;
  kind: Decision['kind'];
  hidden?: boolean;
}

const SCENARIOS: Scenario[] = [
  { name: 'scene-discard', report: 'fx4', answered: true, kind: 'discard' },
  { name: 'scene-call', report: 'fx1a', answered: true, kind: 'call' },
  { name: 'scene-riichi', report: 'fx5', answered: true, kind: 'riichi' },
  { name: 'browse-discard', report: 'fx4', answered: false, kind: 'discard' },
  { name: 'browse-call', report: 'fx4', answered: false, kind: 'call' },
  { name: 'browse-call-hidden', report: 'fx4', answered: false, kind: 'call', hidden: true },
  { name: 'browse-riichi', report: 'fx5', answered: false, kind: 'riichi' },
  { name: 'browse-kan', report: 'fx5', answered: false, kind: 'kan' },
];

describe('F26 Epsilon が使えないとき、通して見る画面は、Epsilon を足す前と同じ HTML', () => {
  for (const scenario of SCENARIOS) {
    for (const [state, handlers] of Object.entries(UNAVAILABLE)) {
      it(`${scenario.name}: ${state}`, async () => {
        const part = partition(scenario.report, scenario.answered);
        const decision = scenario.answered ? part.scene(scenario.kind) : part.browse(scenario.kind);
        if (decision === undefined) throw new Error(`該当する判断が無い: ${scenario.name}`);
        const key = keyOfDecision(decision);
        const answers = scenario.answered
          ? [answerRow({ id: 9, session_id: SESSION_ID, decision_key: key, mode: 'quiz', choice: actualChoice(decision), correct: true, reason: '試験の理由' })]
          : [];
        window.localStorage.setItem(AI_HIDDEN_KEY, scenario.hidden === true ? '1' : '0');
        installTauriMock({ handlers: { get_settings: () => ({ ...baseSettings, show_all_mismatches: scenario.answered }), ...handlers } });
        const session = seedSession(local(2026, 10, 9, 19, 9), { id: SESSION_ID, report: scenario.report }).session;
        void REPORT_TEXTS;
        void problemId;
        render(
          <UndoProvider>
            <StudyProvider value={studyValue(SESSION_ID, answers)}>
              <SettingsLinkProvider value={null}>
                <EpsilonScope sessionId={SESSION_ID} game={part.game}>
                  <ReplayScreen session={session} game={part.game} startKey={key} />
                </EpsilonScope>
              </SettingsLinkProvider>
            </StudyProvider>
          </UndoProvider>,
        );
        await waitFor(() => expect(document.querySelector('.qz')).not.toBeNull());
        if (scenario.answered) await waitFor(() => expect(document.querySelector('[data-state="revealed"]')).not.toBeNull());
        await new Promise((done) => setTimeout(done, 30));
        await expect(normalizedBodyHtml()).toMatchFileSnapshot(`./__baseline__/replay-${scenario.name}.txt`);
      });
    }
  }
});
