/**
 * F26 半荘のページの数の帯の Epsilon の欄（docs/epsilon-ui.md の 5 章）。結果のコマンドの偽物の上で、4 つの状態（結果がある・解析中・解析する・失敗）と、
 * 何も足さない状態、`div.head-metrics` の作りの決まり（class・中に div が無い・data-ai が無い）、説明の文が隠す検査の文字の探し方に引っかからないことを確かめる。
 * Epsilon が使えないとき帯の HTML が変わらないことは、`unavailable-hanchan.test.tsx`。
 */
import { epsilonMetrics, EPSILON_AUTHOR_BAD_MOVE_RULE, formatRatePercent, alignEpsilon, importReportText, readEpsilonResultText } from '@jantama/engine';
import { listen } from '@tauri-apps/api/event';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { epsilonTextOf } from '../../../tests/epsilon-fixtures';
import { FakeSessionStore, REPORT_TEXTS, local, seedSession } from '../../../tests/fake-sessions';
import { installTauriMock } from '../../../tests/tauri-mock';
import { SessionPage } from '../SessionPage';
import { summarizeReportText } from '../sessionSummaries';
import { UndoProvider } from '../undo/UndoProvider';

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

const MODEL = { id: 'epsilon-prism', revision: 'v760', displayName: 'Epsilon-Prism', version: 'v760' };
const STATUS = { supported: true, available: true, engineDir: 'C:/engine', source: 'env', model: MODEL, reason: null, auto: true, running: false, busy: 0 };
const stored = { fileName: 'epsilon-prism@v760.json.gz', text: epsilonTextOf('fx4') };
const SESSION = seedSession(local(2026, 10, 9, 19, 9), { id: 'g-fx4', report: 'fx4' }).session;

function setup(handlers: Record<string, (args: unknown) => unknown>) {
  const store = new FakeSessionStore([{ session: SESSION, report: 'fx4' }]);
  const mock = installTauriMock({ handlers: { ...store.handlers, ...handlers } });
  render(
    <UndoProvider>
      <SessionPage session={SESSION} summary={summarizeReportText(REPORT_TEXTS.fx4)} />
    </UndoProvider>,
  );
  return mock;
}

const metrics = () => document.querySelector<HTMLElement>('.head-metrics');
const cellTexts = () =>
  Array.from(metrics()?.querySelectorAll(':scope > .ms-cell') ?? []).map((cell) => (cell.textContent ?? '').replace(/\s+/g, ' ').trim());

async function ready() {
  await waitFor(() => expect(metrics()).not.toBeNull());
}

/** 帯が進み具合の知らせを聞き始めるまで待つ（聞く前に送った知らせは届かない。重い時に落ちないように）。 */
async function listening() {
  await waitFor(() => expect(vi.mocked(listen).mock.calls.some(([event]) => event === 'epsilon-progress')).toBe(true));
}

/** FX-4 の Epsilon の数（エンジンの計算）。画面の文字は、この値を書いたもの。 */
function fx4Numbers() {
  const game = importReportText(REPORT_TEXTS.fx4);
  const read = readEpsilonResultText(stored.text);
  if (!game.ok || !read.ok) throw new Error('FX-4 を読めません');
  return epsilonMetrics(alignEpsilon(game.value, read.value).judgements, EPSILON_AUTHOR_BAD_MOVE_RULE);
}

describe('F26 半荘の帯: 結果がある', () => {
  it('Mortal の 3 つの欄のあとに、「Epsilon 一致率」「Epsilon 悪手率」の 2 つの欄（小数第 1 位の %）。既存の欄と並びは変わらない', async () => {
    setup({ epsilon_status: () => STATUS, read_epsilon_result: () => stored });
    await waitFor(() => expect(cellTexts()).toHaveLength(5));
    const m = fx4Numbers();
    expect(m).toMatchObject({ decisions: 70, agreed: 53, badMoves: 4 });
    const texts = cellTexts();
    expect(texts.slice(0, 3)).toEqual(['AI 一致率 88.6%', '類似度 93.0', '悪手率 7.1%']);
    expect(texts[3]).toBe(`Epsilon 一致率 ${formatRatePercent(m.agreementRate as number)}`);
    expect(texts[4]).toBe(`Epsilon 悪手率 ${formatRatePercent(m.badMoveRate as number)}`);
    expect(texts[3]).toBe('Epsilon 一致率 75.7%');
    expect(texts[4]).toBe('Epsilon 悪手率 5.7%');
    // 帯の欄の並び: 段階・Rating → Mortal の 3 つ → Epsilon の 2 つ → 迷い
    const strip = document.querySelector('.session-strip') as HTMLElement;
    const all = Array.from(strip.querySelectorAll('.ms-cell')).map((cell) => (cell.querySelector('.ms-label')?.textContent ?? ''));
    expect(all).toEqual(['段階・Rating', 'AI 一致率', '類似度', '悪手率', 'Epsilon 一致率', 'Epsilon 悪手率', '迷い']);
  });

  it('Epsilon の説明のアイコンは、Mortal の説明とは別。文は、モデルの名前・版と、数（a/b）と、損失の基準 0.005', async () => {
    setup({ epsilon_status: () => STATUS, read_epsilon_result: () => stored });
    const tip = await screen.findByRole('button', { name: 'Epsilon 一致率・悪手率の説明' });
    expect(screen.getByRole('button', { name: 'AI 一致率・類似度・悪手率の説明' })).toBeInTheDocument();
    const hint = document.getElementById(tip.getAttribute('aria-describedby') ?? '') as HTMLElement;
    expect(hint.textContent).toBe(
      'Epsilon-Prism（v760）と比べた数です。一致率は、自分の判断のうち、Epsilon の最善と同じだった割合（53/70）。悪手率は、実戦の手の損失が 0.005 以上だった判断の割合（4/70）。損失は、最善の手と比べた、着順の価値の差です。',
    );
  });

  it('説明の文は、body の下に描かれて隠す検査の対象になる: 確率・順位・rank・prob・数字のすぐあとの % を含まない。data-ai も、帯のどこにも無い', async () => {
    setup({ epsilon_status: () => STATUS, read_epsilon_result: () => stored });
    await screen.findByRole('button', { name: 'Epsilon 一致率・悪手率の説明' });
    // Mortal の説明の重なり（検査が名指しで外すもの）を除いたあとの、画面全体の HTML
    const html = document.body.innerHTML
      .replace(/ src="[^"]*"/g, '')
      .replace(/<p class="tbl-note fit"[\s\S]*?<\/p>/g, '')
      .replace(/<div class="head-metrics">[\s\S]*?<\/div>/g, '')
      .replace(/<span class="infotip-pop"[^>]*>AI（Mortal）と比べた数です[\s\S]*?<\/span>/g, '');
    expect(/\d\s*[%％]|確率|順位|probab|\bprob\b|q_value|rank/i.test(html)).toBe(false);
    expect(/data-ai/i.test(html)).toBe(false);
    // 検査は、要素の属性もすべて調べる: 帯の中の欄・ボタンにも data-ai は無い
    const attrs = Array.from(document.querySelectorAll('*')).flatMap((element) => element.getAttributeNames());
    expect(attrs.some((name) => /^data-ai/i.test(name))).toBe(false);
  });

  it('div.head-metrics は class が head-metrics だけで、中に div が無い（span とボタンだけ）', async () => {
    setup({ epsilon_status: () => STATUS, read_epsilon_result: () => stored });
    await screen.findByRole('button', { name: 'Epsilon 一致率・悪手率の説明' });
    const box = metrics() as HTMLElement;
    expect(box.getAttributeNames()).toEqual(['class']);
    expect(box.className).toBe('head-metrics');
    expect(box.querySelectorAll('div')).toHaveLength(0);
    expect(Array.from(box.querySelectorAll('*')).every((element) => ['SPAN', 'BUTTON', 'svg', 'path', 'circle', 'line', 'rect'].includes(element.tagName))).toBe(true);
  });

  it('帯の欄が 7 つになっても、結果を取り込む前の半荘には、Epsilon の欄は出ない', async () => {
    const recorded = seedSession(local(2026, 10, 9, 16, 12), { id: 'g-none', marks: 2, ratings: 1 }).session;
    const store = new FakeSessionStore([{ session: recorded }]);
    installTauriMock({ handlers: { ...store.handlers, epsilon_status: () => STATUS, read_epsilon_result: () => stored } });
    render(
      <UndoProvider>
        <SessionPage session={recorded} summary={undefined} />
      </UndoProvider>,
    );
    await new Promise((done) => setTimeout(done, 30));
    expect(document.querySelector('.session-strip')).toBeNull();
    expect(document.body.textContent).not.toMatch(/Epsilon/);
  });
});

describe('F26 半荘の帯: 結果が無いときの状態', () => {
  it('解析を待っている間は、1 つの欄「Epsilon」と値「解析中」。終わったら 2 つの欄になる', async () => {
    const mock = setup({ epsilon_status: () => STATUS, read_epsilon_result: () => null });
    await ready();
    // 状態が届くと、結果が無く自動が入なので、まず 1 つの欄「Epsilon 解析する」（届く前の一瞬は Epsilon の欄が無いので、それを待たない）
    await waitFor(() => expect(cellTexts()[3]).toBe('Epsilon 解析する'));
    await listening();
    act(() => mock.emit('epsilon-progress', { sessionId: SESSION.id, done: 1, total: 4, state: 'running', error: null }));
    await waitFor(() => expect(cellTexts()[3]).toBe('Epsilon 解析中'));
    expect(cellTexts()).toHaveLength(4);
    expect(metrics()?.querySelectorAll('.eps-state')).toHaveLength(1);
  });

  it('結果が無く、エンジンが使え、自動も入のとき、「解析する」。押すと、この半荘だけ解析を頼み、「解析中」になる', async () => {
    const analyze = vi.fn(() => ({ queued: [SESSION.id], alreadyQueued: 0, alreadyDone: 0, withoutReport: 0, unknown: [] }));
    const mock = setup({ epsilon_status: () => STATUS, read_epsilon_result: () => null, epsilon_analyze: analyze });
    const button = await screen.findByRole('button', { name: '解析する' });
    expect(button.className).toContain('quiet');
    expect(cellTexts()[3]).toBe('Epsilon 解析する');
    await userEvent.setup().click(button);
    expect(mock.calls().filter((call) => call.cmd === 'epsilon_analyze')).toEqual([{ cmd: 'epsilon_analyze', args: { sessionIds: [SESSION.id] } }]);
    await listening();
    act(() => mock.emit('epsilon-progress', { sessionId: SESSION.id, done: 0, total: 1, state: 'queued', error: null }));
    await waitFor(() => expect(cellTexts()[3]).toBe('Epsilon 解析中'));
  });

  it('エンジンが使えない・自動が切・Mac のときは、何も足さない', async () => {
    for (const status of [
      { ...STATUS, available: false, reason: 'エンジンが見つかりません' },
      { ...STATUS, auto: false },
      { ...STATUS, supported: false, available: false },
    ]) {
      const mock = setup({ epsilon_status: () => status, read_epsilon_result: () => null });
      await ready();
      await waitFor(() => expect(mock.count('epsilon_status')).toBeGreaterThan(0));
      await new Promise((done) => setTimeout(done, 20));
      expect(cellTexts()).toHaveLength(3 + 0);
      cleanup();
    }
  });

  it('失敗したときは、「失敗」と静かなボタン「もう一度」。理由は title に。押すと、もう一度頼む', async () => {
    const analyze = vi.fn(() => ({ queued: [SESSION.id], alreadyQueued: 0, alreadyDone: 0, withoutReport: 0, unknown: [] }));
    const mock = setup({ epsilon_status: () => STATUS, read_epsilon_result: () => null, epsilon_analyze: analyze });
    await ready();
    await waitFor(() => expect(mock.count('read_epsilon_result')).toBeGreaterThan(0));
    await listening();
    act(() => mock.emit('epsilon-progress', { sessionId: SESSION.id, done: 1, total: 1, state: 'failed', error: 'java が止まりました' }));
    const again = await screen.findByRole('button', { name: 'もう一度' });
    expect(again.getAttribute('title')).toBe('java が止まりました');
    expect(cellTexts()[3]).toMatch(/^Epsilon 失敗/);
    await userEvent.setup().click(again);
    expect(mock.calls().filter((call) => call.cmd === 'epsilon_analyze')).toHaveLength(1);
  });
});
