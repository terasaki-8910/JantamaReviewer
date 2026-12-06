/**
 * Epsilon が使えないとき、半荘を通して見る画面（答える場面の答え合わせのあと・答える場面でない自分の判断）の HTML は、
 * Epsilon の部品を足す前と同じ（F26 の画面。設計 1 章）。比べる元（`__baseline__/replay-*.txt`）は、Epsilon の部品を足す前の画面から取った。
 * 使えない状態は 4 つ（unavailable-quiz.test.tsx と同じ）。「AI を隠す」を入れている画面も確かめる。
 */
import { actualChoice, keyOfDecision, type Decision } from '@jantama/engine';
import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { local, seedSession, type ReportKey } from '../../../tests/fake-sessions';
import { answerRow } from '../../../tests/fake-study';
import { normalizedBodyHtml } from '../../../tests/html-baseline';
import { SESSION_ID, partition, studyValue } from '../../../tests/replay-harness';
import { installTauriMock, baseSettings } from '../../../tests/tauri-mock';
import { SettingsLinkProvider } from '../reads/settingsLink';
import { ReplayScreen } from '../replay/ReplayScreen';
import { AI_HIDDEN_KEY } from '../replay/useAiHidden';
import { StudyProvider } from '../study/StudyProvider';
import { UndoProvider } from '../undo/UndoProvider';
import { EpsilonScope } from './EpsilonScope';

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
