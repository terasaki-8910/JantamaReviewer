/**
 * Epsilon が使えないとき、半荘のページの HTML（見出しの数の帯を含む）は、Epsilon の部品を足す前と同じ（F26 の画面。設計 1 章・5 章）。
 * 比べる元（`__baseline__/hanchan-*.txt`）は、Epsilon の部品を足す前の画面から取った。使えない状態は 4 つ（unavailable-quiz.test.tsx と同じ）。
 * 「結果が無く、エンジンが使え、自動も入」のときだけは、帯に「解析する」の欄が出る（設計 5 章。ここでは確かめない。EpsilonCells の試験が確かめる）。
 */
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FakeSessionStore, local, seedSession, type ReportKey } from '../../../tests/fake-sessions';
import { normalizedBodyHtml } from '../../../tests/html-baseline';
import { installTauriMock } from '../../../tests/tauri-mock';
import { SessionPage } from '../SessionPage';
import { summarizeReportText } from '../sessionSummaries';
import { UndoProvider } from '../undo/UndoProvider';
import { REPORT_TEXTS } from '../../../tests/fake-sessions';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), convertFileSrc: (path: string) => `asset://localhost/${encodeURIComponent(path)}` }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn() }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn() }));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 9, 9, 22, 0, 0));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const STATUS = { supported: true, available: false, engineDir: null, source: null, model: null, reason: 'Epsilon の解析エンジンが見つかりません', auto: true, running: false, busy: 0 };

const UNAVAILABLE: Record<string, Record<string, (args: unknown) => unknown>> = {
  '命令に答えが無い': {},
  'この OS で使えない（Mac）': { epsilon_status: () => ({ ...STATUS, supported: false, reason: 'この OS では使えません' }), read_epsilon_result: () => null },
  'エンジンが無く、自動も切': { epsilon_status: () => ({ ...STATUS, auto: false }), read_epsilon_result: () => null },
  'エンジンはあるが、自動が切で、結果が無い': {
    epsilon_status: () => ({ ...STATUS, available: true, auto: false, engineDir: 'C:/engine', source: 'env', reason: null }),
    read_epsilon_result: () => null,
  },
};

const PAGES: Array<{ name: string; report: ReportKey | null; marks?: number }> = [
  { name: 'fx4', report: 'fx4' },
  { name: 'fx1a-marks', report: 'fx1a', marks: 2 },
  { name: 'not-imported', report: null, marks: 2 },
];

describe('F26 Epsilon が使えないとき、半荘のページは、Epsilon を足す前と同じ HTML', () => {
  for (const page of PAGES) {
    for (const [state, handlers] of Object.entries(UNAVAILABLE)) {
      it(`${page.name}: ${state}`, async () => {
        const session = seedSession(local(2026, 10, 9, 19, 9), {
          id: `g-${page.name}`,
          ...(page.report === null ? {} : { report: page.report }),
          ...(page.marks === undefined ? {} : { marks: page.marks }),
        }).session;
        const store = new FakeSessionStore([{ session, ...(page.report === null ? {} : { report: page.report }) }]);
        const mock = installTauriMock({ handlers: { ...store.handlers, ...handlers } });
        const summary = page.report === null ? undefined : summarizeReportText(REPORT_TEXTS[page.report]);
        render(
          <UndoProvider>
            <SessionPage session={session} summary={summary} />
          </UndoProvider>,
        );
        if (page.report !== null) {
          await waitFor(() => expect(mock.count('read_report')).toBeGreaterThan(0));
          await waitFor(() => expect(document.querySelector('.head-metrics')).not.toBeNull());
        }
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 30));
        });
        await expect(normalizedBodyHtml()).toMatchFileSnapshot(`./__baseline__/hanchan-${page.name}.txt`);
      });
    }
  }
});
