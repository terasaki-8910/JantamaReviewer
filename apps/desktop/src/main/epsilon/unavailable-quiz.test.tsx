/**
 * Epsilon が使えないとき、答え合わせのあとの答えの欄（今日の出題・解き直し）の HTML は、Epsilon の部品を足す前と同じ（F26 の画面。設計 1 章）。
 * 比べる元（`__baseline__/quiz-*.txt`）は、Epsilon の部品を足す前の画面から取った。使えない状態は 4 つ:
 * エンジンの命令に答えが無い（古い試験の偽物）・この OS で使えない（Mac）・エンジンが見つからない（自動も切）・エンジンはあるが、この半荘の結果が無く、待ちにも入っていない。
 */
import { actualChoice, keyOfDecision, type Decision } from '@jantama/engine';
import { cleanup, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { answerRow } from '../../../tests/fake-study';
import { normalizedBodyHtml } from '../../../tests/html-baseline';
import { installTauriMock } from '../../../tests/tauri-mock';
import { revealed } from '../../../tests/reveal';
import { decisionOf, renderQuiz } from '../../../tests/study-harness';
import type { ReportKey } from '../../../tests/fake-sessions';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), convertFileSrc: (path: string) => path }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn() }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn() }));

afterEach(() => {
  cleanup();
});

const STATUS = { supported: true, available: false, engineDir: null, source: null, model: null, reason: 'Epsilon の解析エンジンが見つかりません', auto: true, running: false, busy: 0 };

/** 使えない状態ごとの、エンジンの命令への答え。 */
const UNAVAILABLE: Record<string, Record<string, (args: unknown) => unknown>> = {
  '命令に答えが無い': {},
  'この OS で使えない（Mac）': { epsilon_status: () => ({ ...STATUS, supported: false, reason: 'この OS では使えません' }), read_epsilon_result: () => null },
  'エンジンが無く、自動も切': { epsilon_status: () => ({ ...STATUS, auto: false }), read_epsilon_result: () => null },
  'エンジンはあるが、結果が無く、待ちにも入っていない': {
    epsilon_status: () => ({ ...STATUS, available: true, engineDir: 'C:/engine', source: 'env', reason: null }),
    read_epsilon_result: () => null,
  },
};

interface Scenario {
  name: string;
  report: ReportKey;
  find: (decision: Decision) => boolean;
  mode?: 'quiz' | 'review';
}

const SCENARIOS: Scenario[] = [
  { name: 'discard', report: 'fx4', find: (d) => d.kind === 'discard' && d.entryIndex > 5 },
  { name: 'call', report: 'fx4', find: (d) => d.kind === 'call' },
  { name: 'win', report: 'fx5', find: (d) => d.kind === 'win' },
  { name: 'kan', report: 'fx5', find: (d) => d.kind === 'kan' },
  { name: 'riichi', report: 'fx1a', find: (d) => d.kind === 'riichi' },
  { name: 'riichi-declared', report: 'fx5', find: (d) => d.kind === 'riichi' && d.declaration !== undefined },
  { name: 'retry-call', report: 'fx4', find: (d) => d.kind === 'call', mode: 'review' },
];

describe('F26 Epsilon が使えないとき、答え合わせのあとの答えの欄は、Epsilon を足す前と同じ HTML', () => {
  for (const scenario of SCENARIOS) {
    for (const [state, handlers] of Object.entries(UNAVAILABLE)) {
      it(`${scenario.name}: ${state}`, async () => {
        installTauriMock({ handlers });
        const decision = decisionOf(scenario.report, { find: scenario.find });
        const existing = answerRow({
          id: 7,
          session_id: 'sess',
          decision_key: keyOfDecision(decision),
          mode: scenario.mode ?? 'quiz',
          choice: actualChoice(decision),
          correct: true,
          reason: '試験の理由',
        });
        renderQuiz({ report: scenario.report, find: (d) => d.index === decision.index, mode: scenario.mode ?? 'quiz', existing });
        await revealed();
        // 結果を読む命令が返るまで待つ（返ったあとも、画面は変わらない）
        await waitFor(() => expect(document.querySelector('[data-state="revealed"]')).not.toBeNull());
        await new Promise((done) => setTimeout(done, 20));
        await expect(normalizedBodyHtml()).toMatchFileSnapshot(`./__baseline__/quiz-${scenario.name}.txt`);
      });
    }
  }
});
