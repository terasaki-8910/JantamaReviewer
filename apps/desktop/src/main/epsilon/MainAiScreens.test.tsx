/**
 * R19 「Epsilon を主にする」設定（main_ai = "epsilon"）が替える、半荘のページの帯と通して見る画面（docs/epsilon-ui.md の 10 章）。
 * - 帯: Epsilon の結果があるときだけ、Epsilon の 2 つの欄が、段階・Rating のあと（AI 一致率の前）に並ぶ。値は変わらない。結果が無いとき・既定のときは、いままでの並び
 * - 通して見る画面: 場面の一覧（悪手・細かいミスの場面）は Epsilon の判定で決まる。答える場面でない鳴きの判断は、Epsilon の一覧が Mortal の一覧の前
 * 既定（Mortal）のときの画面が変わらないことは、既存の試験（`EpsilonStrip.test.tsx`・`EpsilonReplay.test.tsx` ほか）がそのまま確かめる。
 */
import { buildReplayTimeline, keyOfDecision, listReplayScenes } from '@jantama/engine';
import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { epsilonTextOf } from '../../../tests/epsilon-fixtures';
import { FakeSessionStore, REPORT_TEXTS, local, seedSession } from '../../../tests/fake-sessions';
import { SESSION_ID, gameFor, partition, studyValue } from '../../../tests/replay-harness';
import { baseSettings, installTauriMock } from '../../../tests/tauri-mock';
import { SettingsLinkProvider } from '../reads/settingsLink';
import { ReplayScreen } from '../replay/ReplayScreen';
import { AI_HIDDEN_KEY } from '../replay/useAiHidden';
import { SessionPage } from '../SessionPage';
import { summarizeReportText } from '../sessionSummaries';
import { mainStateOf, type EpsilonMainState } from '../study/epsilonMainStore';
import { StudyProvider, type StudyValue } from '../study/StudyProvider';
import { UndoProvider } from '../undo/UndoProvider';
import { EpsilonScope } from './EpsilonScope';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), convertFileSrc: (path: string) => `asset://localhost/${encodeURIComponent(path)}` }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn() }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn() }));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 9, 9, 22, 0, 0));
  window.localStorage.setItem(AI_HIDDEN_KEY, '0');
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  window.localStorage.removeItem(AI_HIDDEN_KEY);
});

const MODEL = { id: 'epsilon-prism', revision: 'v760', displayName: 'Epsilon-Prism', version: 'v760' };
const STATUS = { supported: true, available: true, engineDir: 'C:/engine', source: 'env', model: MODEL, reason: null, auto: true, running: false, busy: 0 };
const stored = { fileName: 'epsilon-prism@v760.json.gz', text: epsilonTextOf('fx4') };

function mainValue(sessionId: string, ai: 'mortal' | 'epsilon', state?: EpsilonMainState): StudyValue {
  return {
    ...studyValue(sessionId, []),
    mainAi: ai,
    mainFor: () => state ?? { status: 'none', reason: null },
  };
}

describe('R19 半荘の帯: Epsilon を主にすると、Epsilon の 2 つの欄が先に並ぶ', () => {
  const SESSION = seedSession(local(2026, 10, 9, 19, 9), { id: 'g-fx4', report: 'fx4' }).session;

  function renderStrip(ai: 'mortal' | 'epsilon', handlers: Record<string, (args: unknown) => unknown>) {
    const store = new FakeSessionStore([{ session: SESSION, report: 'fx4' }]);
    installTauriMock({ handlers: { ...store.handlers, epsilon_status: () => STATUS, ...handlers } });
    render(
      <UndoProvider>
        <StudyProvider value={mainValue(SESSION.id, ai)}>
          <SessionPage session={SESSION} summary={summarizeReportText(REPORT_TEXTS.fx4)} />
        </StudyProvider>
      </UndoProvider>,
    );
  }

  const labels = () =>
    Array.from(document.querySelectorAll('.session-strip .ms-cell')).map((cell) => cell.querySelector('.ms-label')?.textContent ?? '');
  const texts = () =>
    Array.from(document.querySelectorAll('.session-strip .ms-cell')).map((cell) => (cell.textContent ?? '').replace(/\s+/g, ' ').trim());

  it('Epsilon を主にして結果がある: 段階・Rating → Epsilon 一致率 → Epsilon 悪手率 → AI 一致率 → 類似度 → 悪手率 → 迷い。値は、既定と同じ', async () => {
    renderStrip('epsilon', { read_epsilon_result: () => stored });
    await waitFor(() => expect(labels()).toHaveLength(7));
    expect(labels()).toEqual(['段階・Rating', 'Epsilon 一致率', 'Epsilon 悪手率', 'AI 一致率', '類似度', '悪手率', '迷い']);
    const first = texts();
    cleanup();
    renderStrip('mortal', { read_epsilon_result: () => stored });
    await waitFor(() => expect(labels()).toHaveLength(7));
    expect(labels()).toEqual(['段階・Rating', 'AI 一致率', '類似度', '悪手率', 'Epsilon 一致率', 'Epsilon 悪手率', '迷い']);
    // 同じ欄が、順だけ替わる（Mortal の値は、どちらの設定でも 88.6%・93.0・7.1%）
    expect([...first].sort()).toEqual([...texts()].sort());
    expect(first).toContain('AI 一致率 88.6%');
    expect(first).toContain('類似度 93.0');
    expect(first).toContain('悪手率 7.1%');
    expect(first).toContain('Epsilon 一致率 75.7%');
    expect(first).toContain('Epsilon 悪手率 5.7%');
  });

  it('箱の作りは変わらない: div.head-metrics は class だけで、中に div が無い。説明のアイコンは Epsilon のが Epsilon 悪手率のあと、Mortal のが悪手率のあと', async () => {
    renderStrip('epsilon', { read_epsilon_result: () => stored });
    await waitFor(() => expect(labels()).toHaveLength(7));
    const box = document.querySelector('.head-metrics') as HTMLElement;
    expect(box.getAttributeNames()).toEqual(['class']);
    expect(box.querySelectorAll('div')).toHaveLength(0);
    const kids = Array.from(box.children).map((child) => (child.classList.contains('infotip') ? `tip:${child.querySelector('button')?.getAttribute('aria-label')}` : child.querySelector('.ms-label')?.textContent));
    expect(kids).toEqual([
      'Epsilon 一致率',
      'Epsilon 悪手率',
      'tip:Epsilon 一致率・悪手率の説明',
      'AI 一致率',
      '類似度',
      '悪手率',
      'tip:AI 一致率・類似度・悪手率の説明',
    ]);
    expect(box.querySelector(':scope > .eps-ready:first-child')).not.toBeNull();
  });

  it('Epsilon を主にしても、結果が無いときは、いままでの並び（Mortal の 3 つのあとに Epsilon の欄）。数が無いので先に出さない', async () => {
    renderStrip('epsilon', { read_epsilon_result: () => null });
    await waitFor(() => expect(labels()).toHaveLength(6));
    expect(labels().slice(0, 4)).toEqual(['段階・Rating', 'AI 一致率', '類似度', '悪手率']);
    expect(document.querySelector('.head-metrics > .eps-ready:first-child')).toBeNull();
  });
});

describe('R19 通して見る画面: 場面の一覧と右の欄の順', () => {
  function open(ai: 'mortal' | 'epsilon', startKey?: string) {
    const part = partition('fx4', false);
    const state = mainStateOf(part.game, stored);
    if (state.status !== 'ready') throw new Error('結果を読めません');
    installTauriMock({
      handlers: {
        get_settings: () => baseSettings,
        epsilon_status: () => STATUS,
        read_epsilon_result: () => stored,
      },
    });
    const session = seedSession(local(2026, 10, 9, 19, 9), { id: SESSION_ID, report: 'fx4' }).session;
    render(
      <UndoProvider>
        <StudyProvider value={mainValue(SESSION_ID, ai, state)}>
          <SettingsLinkProvider value={null}>
            <EpsilonScope sessionId={SESSION_ID} game={part.game}>
              <ReplayScreen session={session} game={part.game} {...(startKey === undefined ? {} : { startKey })} />
            </EpsilonScope>
          </SettingsLinkProvider>
        </StudyProvider>
      </UndoProvider>,
    );
    return { part, state };
  }

  const sceneKeys = () => Array.from(document.querySelectorAll<HTMLElement>('ol.scenes .sc-row')).map((row) => row.dataset.key);

  it('場面の一覧（悪手・細かいミスの場面）は、Epsilon の判定で決まる。既定は Mortal の判定のまま', async () => {
    const game = gameFor('fx4');
    const timeline = buildReplayTimeline(game);
    const base = { markKeys: [], includeAll: false, resolvedKeys: new Set<string>() };
    const mortal = listReplayScenes(timeline, game.decisions, base).map((scene) => scene.key);
    const { state } = open('mortal');
    await waitFor(() => expect(sceneKeys().length).toBeGreaterThan(0));
    expect(sceneKeys()).toEqual(mortal);
    cleanup();
    open('epsilon');
    if (state.status !== 'ready') throw new Error('結果を読めません');
    const epsilon = listReplayScenes(timeline, game.decisions, { ...base, main: state.judge }).map((scene) => scene.key);
    await waitFor(() => expect(sceneKeys().length).toBeGreaterThan(0));
    expect(sceneKeys()).toEqual(epsilon);
    expect(epsilon).not.toEqual(mortal);
  });

  it('答える場面でない鳴きの判断: Epsilon を主にすると Epsilon の一覧が Mortal の一覧の前。既定は Mortal の一覧のあと', async () => {
    const decision = partition('fx4', false).browse('call');
    if (decision === undefined) throw new Error('場面でない鳴きの判断が無い');
    const orderOf = async () => {
      await waitFor(() => {
        expect(document.querySelector('section.answer [data-ai="epsilon"]')).not.toBeNull();
        expect(document.querySelector('section.answer [data-ai="eval"]')).not.toBeNull();
      });
      const mortal = document.querySelector('section.answer [data-ai="eval"]') as HTMLElement;
      const epsilon = document.querySelector('section.answer [data-ai="epsilon"]') as HTMLElement;
      return mortal.compareDocumentPosition(epsilon);
    };
    open('epsilon', keyOfDecision(decision));
    expect((await orderOf()) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
    cleanup();
    open('mortal', keyOfDecision(decision));
    expect((await orderOf()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
