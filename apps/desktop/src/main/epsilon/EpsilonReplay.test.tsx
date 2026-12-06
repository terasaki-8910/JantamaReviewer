/**
 * F26 半荘を通して見る画面の、答える場面でない自分の判断の右の欄（docs/epsilon-ui.md の 4 章）。Mortal の評価（`Evaluation`）が出る手番だけ、その下に
 * 「AIの評価（Epsilon）」の欄を出す。札（3.1）は出さない。「AI を隠す」の設定（`useAiHidden`）に、Mortal の評価と同じに従う。
 * 打牌の判断は、Mortal の評価も手牌の上の棒で、右の欄には出さない（設計の 4 章どおり。打牌には Epsilon を出さない。8 章）。
 */
import { keyOfDecision, type Decision } from '@jantama/engine';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { epsilonTextOf } from '../../../tests/epsilon-fixtures';
import { local, seedSession, type ReportKey } from '../../../tests/fake-sessions';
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

const MODEL = { id: 'epsilon-prism', revision: 'v760', displayName: 'Epsilon-Prism', version: 'v760' };
const STATUS = { supported: true, available: true, engineDir: 'C:/engine', source: 'env', model: MODEL, reason: null, auto: true, running: false, busy: 0 };

beforeEach(() => {
  window.localStorage.setItem(AI_HIDDEN_KEY, '0');
});

afterEach(() => {
  cleanup();
  window.localStorage.removeItem(AI_HIDDEN_KEY);
});

function open(report: ReportKey, decision: Decision, handlers: Record<string, (args: unknown) => unknown> = {}) {
  const part = partition(report, false);
  const key = keyOfDecision(decision);
  installTauriMock({
    handlers: {
      get_settings: () => baseSettings,
      epsilon_status: () => STATUS,
      read_epsilon_result: () => ({ fileName: 'epsilon-prism@v760.json.gz', text: epsilonTextOf(report) }),
      ...handlers,
    },
  });
  const session = seedSession(local(2026, 10, 9, 19, 9), { id: SESSION_ID, report }).session;
  render(
    <UndoProvider>
      <StudyProvider value={studyValue(SESSION_ID, [])}>
        <SettingsLinkProvider value={null}>
          <EpsilonScope sessionId={SESSION_ID} game={part.game}>
            <ReplayScreen session={session} game={part.game} startKey={key} />
          </EpsilonScope>
        </SettingsLinkProvider>
      </StudyProvider>
    </UndoProvider>,
  );
  return part;
}

const panel = () => document.querySelector('section.answer') as HTMLElement;
const epsilon = () => panel().querySelector('[data-ai="epsilon"]');

describe('F26 通して見る画面: 答える場面でない判断の Epsilon の欄', () => {
  it('鳴きの判断: Mortal の評価の下に、「AIの評価（Epsilon）」。名札は「実戦」で、「自分」は無い。札（2 つの AI の判定）は出さない', async () => {
    const part = partition('fx4', false);
    const decision = part.browse('call');
    if (decision === undefined) throw new Error('場面でない鳴きの判断が無い');
    open('fx4', decision);
    await waitFor(() => expect(epsilon()).not.toBeNull());
    const section = within(epsilon() as HTMLElement);
    expect(section.getByRole('heading', { name: 'AIの評価（Epsilon）' })).toBeInTheDocument();
    const rows = Array.from((epsilon() as HTMLElement).querySelectorAll('[data-ai="epsilon-row"]'));
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.length).toBeLessThanOrEqual(5);
    const tags = Array.from((epsilon() as HTMLElement).querySelectorAll('.btag')).map((tag) => tag.textContent);
    expect(tags.some((tag) => tag?.startsWith('実戦'))).toBe(true);
    expect(tags.some((tag) => tag?.includes('自分'))).toBe(false);
    expect(panel().querySelector('[data-ai="epsilon-verdict"]')).toBeNull();
    // Mortal の評価（Evaluation）の下にある。2 つの一覧は同じ部品（ul.bars）なので、Mortal の欄は data-ai="eval" で選ぶ
    const evaluation = panel().querySelector('[data-ai="eval"]');
    expect(evaluation).not.toBeNull();
    expect((evaluation as HTMLElement).compareDocumentPosition(epsilon() as HTMLElement) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('リーチの判断・カンの判断にも出る（リーチは、Mortal の一覧と同じ「リーチ」「しない」の 2 行）', async () => {
    const part = partition('fx5', false);
    const riichi = part.browse('riichi');
    if (riichi === undefined) throw new Error('場面でないリーチの判断が無い');
    open('fx5', riichi);
    await waitFor(() => expect(epsilon()).not.toBeNull());
    const labels = Array.from((epsilon() as HTMLElement).querySelectorAll('[data-ai="epsilon-row"] .lab')).map((label) => label.textContent);
    expect(labels).toEqual(expect.arrayContaining(['リーチ', 'しない']));
    cleanup();
    const kan = part.browse('kan');
    if (kan === undefined) throw new Error('場面でないカンの判断が無い');
    open('fx5', kan);
    await waitFor(() => expect(epsilon()).not.toBeNull());
  });

  it('打牌の判断には、右の欄の Epsilon は出ない（Mortal の評価も、手牌の上の棒で、右の欄には無い）', async () => {
    const part = partition('fx4', false);
    const decision = part.browse('discard');
    if (decision === undefined) throw new Error('場面でない打牌の判断が無い');
    open('fx4', decision);
    await waitFor(() => expect(document.querySelector('.qz[data-state="browse"]')).not.toBeNull());
    await new Promise((done) => setTimeout(done, 30));
    expect(document.querySelector('[data-ai="epsilon"]')).toBeNull();
    expect(document.body.textContent).not.toContain('Epsilon');
  });

  it('「AI を隠す」を入れているとき、Epsilon の欄は、DOM に無い（Mortal の一覧と同じ）。「出す」で、両方が出る', async () => {
    const part = partition('fx4', false);
    const decision = part.browse('call');
    if (decision === undefined) throw new Error('場面でない鳴きの判断が無い');
    window.localStorage.setItem(AI_HIDDEN_KEY, '1');
    open('fx4', decision);
    await screen.findByText(/AI の評価を隠しています/);
    await new Promise((done) => setTimeout(done, 30));
    expect(document.querySelector('[data-ai="epsilon"]')).toBeNull();
    expect(document.body.textContent).not.toContain('Epsilon');
    await userEvent.setup().click(screen.getByRole('button', { name: '出す' }));
    await waitFor(() => expect(epsilon()).not.toBeNull());
    expect(panel().querySelector('[data-ai="eval"]')).not.toBeNull();
  });

  it('解析を待っている間は、静かな 1 行（欄は出ない）。結果が無く待ちにも入っていないときは、何も出ない', async () => {
    const part = partition('fx4', false);
    const decision = part.browse('call');
    if (decision === undefined) throw new Error('場面でない鳴きの判断が無い');
    open('fx4', decision, {
      epsilon_status: () => ({ ...STATUS, running: true, busy: 1 }),
      read_epsilon_result: () => null,
    });
    await new Promise((done) => setTimeout(done, 60));
    expect(document.querySelector('[data-ai="epsilon-row"]')).toBeNull();
  });
});
