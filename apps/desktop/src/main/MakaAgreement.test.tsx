/**
 * 段階の区切りと MAKA の評価の一致（ACCEPTANCE の U-31、R11-13。E-13 の値）の、画面の試験。
 * アプリ全体（App）を、半荘の保存先の偽物の上で動かして、使う人と同じ操作で確かめる。
 * 一致の計算・基礎の記録は、packages/engine（maka-agreement.test.ts）と makaAgreement.test.ts（単体）が確かめる。
 * 実ブラウザでの見え方（横スクロール・axe・Tab・幅 390px）は、tests/browser/hanchan.browser.test.ts が確かめる。
 */
import { RATING_LINK_VERSION, makaAgreement, percentOf, type Grade } from '@jantama/engine';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FakeSessionStore, REPORT_TEXTS, local, seedSession } from '../../tests/fake-sessions';
import { FX4_TEXT, fx4Ocr, fx4Session } from '../../tests/import-fixtures';
import { installTauriMock } from '../../tests/tauri-mock';
import type { Links, SessionRecord } from '../api/types';
import { App } from './App';
import { summarizeReportText } from './sessionSummaries';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
  convertFileSrc: (path: string) => `asset://localhost/${encodeURIComponent(path)}`,
}));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn() }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn() }));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 9, 9, 22, 0, 0));
});
afterEach(() => {
  vi.useRealTimers();
});

const ID = '20261009-190953';
const FX1A_ID = '20261009-171200';
const LOAD = { timeout: 20_000 };
/** 取り込みが保存するとおりの結びつけ（当てはめ方の版つき。版が古いと、半荘のページを開いたとき、当てはめ直される）。 */
const LINKS: Links = {
  marks: {},
  ratings: { '7': 'k0h0', '8': 'k1h0', '9': 'k1h1', '10': 'k2h0', '11': 'k2h1' },
  ratings_version: RATING_LINK_VERSION,
};

/** 取り込み済みの FX-4 の半荘（5 局。基礎には無い半荘）。 */
function fx4(overrides: Partial<SessionRecord> = {}): SessionRecord {
  return fx4Session(ID, local(2026, 10, 9, 19, 9), {
    report_path: `C:\\data\\games\\${ID}\\report.json`,
    ocr: fx4Ocr(),
    links: LINKS,
    ...overrides,
  });
}

function setup(sessions: Array<{ session: SessionRecord; report: 'fx4' | 'fx1a' }>) {
  const store = new FakeSessionStore(sessions);
  installTauriMock({ handlers: store.handlers });
  const user = userEvent.setup();
  render(<App />);
  return { store, user };
}

const LINE_TAIL = '（区切りは決まった表です。MAKA の評価を入れると、その局も比べます）';
const lineOf = (count: number, exact: number | null, near: number | null) =>
  `段階の区切りと MAKA の評価 ${count}局: ぴったり ${exact}%・±1段階以内 ${near}%${LINE_TAIL}`;
const FIT_LINE_START = lineOf(67, 43, 67);

const fitLine = () => (document.getElementById('fit-line')?.textContent ?? '').replace(/\s+/g, ' ').trim();
const tableOf = () => screen.findByRole('table', { name: '局の評価' });

/** 表の「局」の行の、AI 基準の段階（バッジの文字）。 */
function aiGradeOf(table: HTMLElement, label: string): string | undefined {
  const row = within(table).getByRole('rowheader', { name: label }).closest('tr') as HTMLElement;
  return row.querySelector('td[data-label="AI 基準"] .grade')?.textContent ?? undefined;
}

/** 半荘の結果の、点数のある局（画面と同じ入力）。 */
function kyokusOf(text: string) {
  const state = summarizeReportText(text);
  if (state.status !== 'ready') throw new Error('読めない');
  return state.summary.kyokus.map((k) => ({ label: k.label, score: (k.rating as number) * 100 }));
}

/** 1 局に MAKA の評価を入れたときの一致（エンジンで数えた値。画面と同じ入力から）。 */
function expectedAfter(sessionId: string, text: string, label: string, grade: Grade) {
  const kyokus = kyokusOf(text);
  const target = kyokus.find((k) => k.label === label);
  if (target === undefined) throw new Error(label);
  const agreement = makaAgreement([{ sessionId, ...target, grade }], [{ sessionId, kyokus }]);
  return { agreement, line: lineOf(agreement.recordCount, percentOf(agreement.exact), percentOf(agreement.withinOne)) };
}

describe('U-31 局の評価の表の下の、段階の区切りと MAKA の評価の一致', () => {
  it('MAKA の評価を入れていないと、67局・ぴったり 43%・±1段階以内 67%（E-13）。区切りの表は説明のアイコンにある', async () => {
    setup([{ session: fx4(), report: 'fx4' }]);
    const table = await tableOf();
    expect(fitLine()).toBe(FIT_LINE_START);
    // 表の下（旗の説明のあと）にあり、区切りの表を出す説明のアイコンが前に付く
    const line = document.getElementById('fit-line') as HTMLElement;
    expect(table.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const tip = within(line).getByRole('button', { name: 'AI 基準の区切りの説明' });
    expect(tip.querySelector('svg')).not.toBeNull();
    expect(line.querySelectorAll('svg')).toHaveLength(1);
    expect(screen.queryByText('合わせ直しました')).toBeNull();
    // 数字（局数・割合）は太字
    expect([...line.querySelectorAll('b')].map((b) => b.textContent)).toEqual(['67', '43%', '67%']);
  });

  it('説明のアイコンには、区切りの表（S+ 95 以上〜E 50 未満）が出る', async () => {
    const { user } = setup([{ session: fx4(), report: 'fx4' }]);
    await tableOf();
    const line = document.getElementById('fit-line') as HTMLElement;
    await user.click(within(line).getByRole('button', { name: 'AI 基準の区切りの説明' }));
    const tip = await screen.findByRole('tooltip');
    expect(tip).toHaveTextContent('S+ 95 以上、S 90〜95、S- 87〜90、A+ 83〜87、A 80〜83、A- 77〜80');
    expect(tip).toHaveTextContent('D 50〜57、E 50 未満');
    expect(tip).toHaveTextContent('MAKA の評価を入れても、区切りは変わりません');
  });

  it('MAKA の評価を 1 つ入れると、数字が数え直した値に替わる。AI 基準の段階（局ごとも、半荘全体も、一覧も）は替わらない', async () => {
    const { user, store } = setup([{ session: fx4(), report: 'fx4' }]);
    const table = await tableOf();
    const sidebarRow = () => within(screen.getByRole('navigation', { name: '半荘の一覧' })).getByRole('button', { name: /^19:09/ });
    // 半荘全体 93.0 は S。局ごとは 100.0・91.6・86.5・94.6・91.6 で S+・S・A+・S・S
    expect(document.querySelector('.head-score .grade')?.textContent).toBe('S');
    expect(sidebarRow().querySelector('.grade')?.textContent).toBe('S');
    const before = ['東1局', '東2局', '東2局1本場', '東3局', '東3局1本場'].map((label) => aiGradeOf(table, label));
    expect(before).toEqual(['S+', 'S', 'A+', 'S', 'S']);

    // 東2局（Rating 91.6。区切りでは S）の MAKA を S+ と入れる（±1段階以内の局が 1 つ増える）
    await user.click(within(table).getByRole('button', { name: '東2局の MAKA を入力' }));
    await user.click(screen.getByRole('menuitemradio', { name: 'S+' }));
    const expected = expectedAfter(ID, FX4_TEXT, '東2局', 'S+');
    expect([expected.agreement.recordCount, percentOf(expected.agreement.exact), percentOf(expected.agreement.withinOne)]).toEqual([68, 43, 68]);
    await waitFor(() => expect(fitLine()).toBe(expected.line), LOAD);
    expect(store.session(ID).maka.kyokus).toEqual({ k1h0: 'S+' });
    expect(screen.queryByText('合わせ直しました')).toBeNull();

    // 段階は、決まった区切りのまま
    expect(['東1局', '東2局', '東2局1本場', '東3局', '東3局1本場'].map((label) => aiGradeOf(table, label))).toEqual(before);
    expect(document.querySelector('.head-score .grade')?.textContent).toBe('S');
    expect(within(table).getByRole('row', { name: /半荘全体/ }).querySelector('td[data-label="AI 基準"] .grade')?.textContent).toBe('S');
    expect(sidebarRow().querySelector('.grade')?.textContent).toBe('S');
    expect(document.querySelector('.head-score .rate-num')?.textContent).toBe('93.0');
  });

  it('評価を替える・消す・取り消す（Ctrl+Z）たびに、数字が数え直した値になる。消すと基礎の 67局に戻る', async () => {
    const { user, store } = setup([{ session: fx4(), report: 'fx4' }]);
    const table = await tableOf();
    await user.click(within(table).getByRole('button', { name: '東2局の MAKA を入力' }));
    await user.click(screen.getByRole('menuitemradio', { name: 'S+' }));
    await waitFor(() => expect(fitLine()).toContain('MAKA の評価 68局'), LOAD);
    // 同じ局の評価を E に替える: 局数は同じ 68局で、数字が替わる（ぴったり 43%・±1段階以内 66%）
    await user.click(within(table).getByRole('button', { name: '東2局の MAKA S+' }));
    await user.click(screen.getByRole('menuitemradio', { name: 'E' }));
    const changed = expectedAfter(ID, FX4_TEXT, '東2局', 'E');
    expect([percentOf(changed.agreement.exact), percentOf(changed.agreement.withinOne)]).toEqual([43, 66]);
    await waitFor(() => expect(fitLine()).toBe(changed.line), LOAD);
    // 消す（「なし」）と、基礎の 67局
    await user.click(within(table).getByRole('button', { name: '東2局の MAKA E' }));
    await user.click(screen.getByRole('menuitemradio', { name: 'なし' }));
    await waitFor(() => expect(fitLine()).toBe(FIT_LINE_START), LOAD);
    expect(store.session(ID).maka.kyokus).toEqual({});
    expect(document.querySelector('.head-score .grade')?.textContent).toBe('S');
    // Ctrl+Z で、消す前（E）に戻る
    await user.keyboard('{Control>}z{/Control}');
    await waitFor(() => expect(fitLine()).toBe(changed.line), LOAD);
  });

  it('入れてある評価は、開き直したときの数に入る（67局 + 入れた局数）', async () => {
    const session = fx4({ maka: { kyokus: { k0h0: 'S', k1h0: 'A' } } });
    setup([{ session, report: 'fx4' }]);
    await tableOf();
    await waitFor(() => expect(fitLine()).toContain('段階の区切りと MAKA の評価 69局'), LOAD);
  });

  it('基礎と同じ半荘（f9da…）の局に入れた評価は、基礎の記録を置き換える: 局数は 67局のまま、数字だけが替わる', async () => {
    const own = seedSession(local(2026, 10, 9, 17, 12), { id: FX1A_ID, report: 'fx1a' }).session;
    const { user } = setup([{ session: own, report: 'fx1a' }]);
    const table = await tableOf();
    expect(fitLine()).toBe(FIT_LINE_START);
    // 東2局の MAKA は、基礎では S（区切りでは S+）。D と入れ直す
    await user.click(within(table).getByRole('button', { name: '東2局の MAKA を入力' }));
    await user.click(screen.getByRole('menuitemradio', { name: 'D' }));
    const expected = expectedAfter(FX1A_ID, REPORT_TEXTS.fx1a, '東2局', 'D');
    expect([expected.agreement.recordCount, expected.agreement.replacedCount]).toEqual([67, 1]);
    await waitFor(() => expect(fitLine()).toBe(expected.line), LOAD);
    expect(fitLine()).toBe(lineOf(67, 43, 66));
  });

  it('消した半荘（ごみ箱の中）の評価は、数に入らない', async () => {
    const withGrade = fx4({ maka: { kyokus: { k0h0: 'S' } } });
    const other = seedSession(local(2026, 10, 8, 21, 40), { id: '20261008-214000', report: 'fx1b' }).session;
    const store = new FakeSessionStore([
      { session: withGrade, report: 'fx4' },
      { session: other, report: 'fx1b' },
    ]);
    installTauriMock({ handlers: store.handlers });
    const user = userEvent.setup();
    render(<App />);
    await tableOf();
    await waitFor(() => expect(fitLine()).toContain('MAKA の評価 68局'), LOAD);
    // 評価を入れた半荘を消す（確認で「削除」）
    const list = screen.getByRole('navigation', { name: '半荘の一覧' });
    await user.click(within(list).getByRole('button', { name: /19:09 の半荘のメニュー/ }));
    await user.click(screen.getByRole('menuitem', { name: '削除' }));
    await user.click(await screen.findByRole('button', { name: '削除' }));
    await waitFor(() => expect(screen.queryByRole('heading', { level: 1, name: /19:09/ })).toBeNull(), LOAD);
    // 開いた別の半荘（評価なし）の一致は、基礎の 67局
    await screen.findByRole('table', { name: '局の評価' });
    await waitFor(() => expect(fitLine()).toBe(FIT_LINE_START), LOAD);
  });
});
