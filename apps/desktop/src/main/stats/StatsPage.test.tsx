/**
 * 成績の画面（ACCEPTANCE の U-59。F8。2026-11-03 の答え「サイドバーに「成績」」）の、画面の試験。
 * アプリ全体（App）を、半荘の保存先の偽物と、答えの記録の偽物の上で動かして、使う人と同じ操作で確かめる。
 * 範囲ごとにどの半荘が入るかは statsModel.test.ts、数え方そのものは、エンジンの hanchan-stats.test.ts と週の集計の importedStats.test.ts。
 * 実ブラウザでの見え方（横スクロール・axe・Tab・幅 390px・ライトとダーク）は tests/browser/stats.browser.test.ts。
 */
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FakeSessionStore, local, seedSession, type ReportKey } from '../../../tests/fake-sessions';
import { FakeStudyStore } from '../../../tests/fake-study';
import { installTauriMock } from '../../../tests/tauri-mock';
import { App } from '../App';
import { STATS_HINT } from './StatsPage';
import { STATS_RANGE_KEY } from './useStatsRange';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
  convertFileSrc: (path: string) => path,
}));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn() }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn() }));

/** 試験の「いま」: 2026 年 10 月 9 日（金）22:00。1か月は 9 月 10 日から、6か月は 4 月 10 日から。 */
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 9, 9, 22, 0, 0));
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  window.localStorage.clear();
});

const LOAD = { timeout: 20_000 };

type Seed = { session: ReturnType<typeof seedSession>['session']; report?: ReportKey };

/** 固定データの 7 半荘を、10/5 から 10/9 に置く（FX-4 は 10/9 19:09）。 */
function recent(): Seed[] {
  return [
    seedSession(local(2026, 10, 5, 10, 0), { id: 'g-fx1a', report: 'fx1a' }),
    seedSession(local(2026, 10, 6, 11, 0), { id: 'g-fx1b', report: 'fx1b' }),
    seedSession(local(2026, 10, 6, 12, 0), { id: 'g-fx1c', report: 'fx1c' }),
    seedSession(local(2026, 10, 7, 13, 0), { id: 'g-fx1d', report: 'fx1d' }),
    seedSession(local(2026, 10, 7, 14, 0), { id: 'g-fx1e', report: 'fx1e' }),
    seedSession(local(2026, 10, 8, 15, 35), { id: 'g-fx5', report: 'fx5' }),
    seedSession(local(2026, 10, 9, 19, 9), { id: 'g-fx4', report: 'fx4' }),
  ];
}

function setup(sessions: Seed[] = recent()) {
  const store = new FakeSessionStore(sessions);
  const study = new FakeStudyStore();
  installTauriMock({ handlers: { ...store.handlers, ...study.handlers } });
  const user = userEvent.setup();
  render(<App />);
  return { store, study, user };
}

const textOf = (element: Element | null) => (element?.textContent ?? '').replace(/\s+/g, ' ').trim();
const span = () => textOf(document.querySelector('.st-span'));
/** 数の段の 3 本の帯（UI の一新 3.3）。名前は、帯の上のラベル。 */
const STRIPS = ['順位', '局', 'AI との比較'] as const;
const strip = (name: (typeof STRIPS)[number]) => within(screen.getByRole('list', { name })).getAllByRole('listitem').map((li) => textOf(li));
/** 3 本の帯の欄を、上から順に並べたもの（これまでの 11 枚の札の並びと同じ）。 */
const tiles = () => STRIPS.flatMap((name) => strip(name));
const rangeGroup = () => screen.getByRole('group', { name: '範囲' });
const checkedRange = () => (within(rangeGroup()).getAllByRole('radio') as HTMLInputElement[]).find((radio) => radio.checked);
const figure = (id: string) => document.querySelector<HTMLElement>(`figure[data-fig="${id}"]`) as HTMLElement;
const cells = (row: HTMLElement) => [...row.querySelectorAll('th, td')].map((cell) => textOf(cell));

/** サイドバーの「成績」を押して、数が出るまで待つ（`count` 半荘ぶん）。 */
async function openStats(user: ReturnType<typeof userEvent.setup>, count = 7) {
  await screen.findByRole('navigation', { name: '半荘の一覧' });
  await user.click(screen.getByRole('button', { name: '成績' }));
  await screen.findByRole('heading', { level: 1, name: '成績' });
  if (count > 0) await waitFor(() => expect(span()).toMatch(new RegExp(`^${count}半荘・`)), LOAD);
}

describe('U-59 成績の画面: サイドバーの「成績」から開く', () => {
  it('サイドバーの「週の集計」の下に「成績」がある。押すと開き、いまの行き先の印が付く', async () => {
    const { user } = setup();
    await screen.findByRole('navigation', { name: '半荘の一覧' });
    const nav = screen.getByRole('navigation', { name: 'メイン' });
    const labels = within(nav).getAllByRole('button').map((button) => textOf(button).replace(/\d+$/, ''));
    expect(labels.slice(-2)).toEqual(['週の集計', '成績']);
    await openStats(user);
    expect(within(nav).getByRole('button', { name: '成績' })).toHaveAttribute('aria-current', 'page');
    expect(within(nav).getByRole('button', { name: '週の集計' })).not.toHaveAttribute('aria-current');
    expect(screen.getByRole('button', { name: '成績の数え方の説明' })).toHaveAccessibleDescription(STATS_HINT);
  });

  it('範囲は 直近50半荘・直近100半荘・すべて・1か月・6か月。既定は直近100半荘', async () => {
    const { user } = setup();
    await openStats(user);
    expect(within(rangeGroup()).getAllByRole('radio').map((radio) => textOf(radio.closest('label')))).toEqual([
      '直近50半荘',
      '直近100半荘',
      'すべて',
      '1か月',
      '6か月',
    ]);
    expect(checkedRange()?.value).toBe('last100');
    expect(span()).toBe('7半荘・82局（10月5日〜10月9日）');
  });

  it('数の段: 平均順位・1位率・4位率・和了率・放銃率・立直率・副露率・平均和了点・AI 一致率・類似度・悪手率と、もとの数（固定データの 7 半荘の値）', async () => {
    const { user } = setup();
    await openStats(user);
    expect(tiles()).toEqual([
      '平均順位2.71位順位の合計 19 / 7半荘',
      '1位率14.3%1 / 7半荘',
      '4位率28.6%2 / 7半荘',
      '和了率19.5%16 / 82局',
      '放銃率11.0%9 / 82局',
      '立直率19.5%16 / 82局',
      '副露率29.3%24 / 82局',
      '平均和了点6,925点和了 16回',
      'AI 一致率79.4%920 / 1159判断',
      '類似度88.91159判断',
      '悪手率8.8%102 / 1159判断（確率 5% 未満）',
    ]);
  });

  it('数の段は、ラベルつきの帯 3 本: 順位（3 欄）・局（5 欄）・AI との比較（3 欄）。カードの格子ではなく、帯 1 本が 1 枚の面。数・もとの数・並びは U-59 のまま', async () => {
    const { user } = setup();
    await openStats(user);
    const labels = (name: (typeof STRIPS)[number]) => [...screen.getByRole('list', { name }).querySelectorAll('.ms-label')].map((label) => textOf(label));
    expect(labels('順位')).toEqual(['平均順位', '1位率', '4位率']);
    expect(labels('局')).toEqual(['和了率', '放銃率', '立直率', '副露率', '平均和了点']);
    expect(labels('AI との比較')).toEqual(['AI 一致率', '類似度', '悪手率']);
    expect(strip('順位')).toHaveLength(3);
    expect(strip('局')).toHaveLength(5);
    expect(strip('AI との比較')).toHaveLength(3);
    const lists = STRIPS.map((name) => screen.getByRole('list', { name }));
    for (const list of lists) {
      expect(list).toHaveClass('metric-strip');
      for (const cell of list.querySelectorAll('li')) expect([...cell.children].map((child) => child.className)).toEqual(['ms-label', 'ms-value', 'ms-sub']);
    }
    // 帯のラベルは、「主な数」の下の小見出し。順位の割合・推移の「順位」の節（h2）とは別
    expect(screen.getByRole('heading', { level: 2, name: '主な数' })).toBeInTheDocument();
    expect([...document.querySelectorAll('.page h3')].map((h) => textOf(h))).toEqual([...STRIPS]);
    expect(document.querySelectorAll('.metric-strip')).toHaveLength(3);
  });

  it('順位の割合（横棒）と、順位の推移（点と線）。どちらも「表で見る」で同じ数の表になる', async () => {
    const { user } = setup();
    await openStats(user);
    const bars = within(figure('ranks')).getAllByRole('listitem').map((li) => textOf(li));
    expect(bars).toEqual(['1位14.3%（1半荘）', '2位28.6%（2半荘）', '3位28.6%（2半荘）', '4位28.6%（2半荘）']);
    await user.click(within(figure('ranks')).getByRole('button', { name: '表で見る' }));
    const table = within(figure('ranks')).getByRole('table', { name: '順位の割合' });
    expect(within(table).getAllByRole('row').map(cells)).toEqual([
      ['順位', '半荘', '割合'],
      ['1位', '1', '14.3%'],
      ['2位', '2', '28.6%'],
      ['3位', '2', '28.6%'],
      ['4位', '2', '28.6%'],
    ]);

    // 推移: 点は 7 つ（半荘ごと）、線は 1 本（直近 10 半荘の平均）
    expect(figure('trend').querySelectorAll('.st-pt')).toHaveLength(7);
    expect(figure('trend').querySelectorAll('polyline.ln')).toHaveLength(1);
    expect(textOf(figure('trend').querySelector('.wk-cap'))).toBe('順位の推移点は半荘、線は直近10半荘の平均');
    await user.click(within(figure('trend')).getByRole('button', { name: '表で見る' }));
    const trend = within(figure('trend')).getByRole('table', { name: '順位の推移（半荘ごと）' });
    const lines = within(trend).getAllByRole('row').map(cells);
    expect(lines[0]).toEqual(['半荘', '順位', '直近10半荘の平均']);
    expect(lines).toHaveLength(8);
    // 最後の半荘（FX-4。4 位）の平均は、7 半荘の平均順位と同じ
    expect(lines[7]?.slice(1)).toEqual(['4位', '2.71位']);
  });

  it('順位の推移は、矢印キーで半荘を選ぶと、吹き出しに順位と平均と半荘の名前が出る', async () => {
    const { user } = setup();
    await openStats(user);
    const plot = within(figure('trend')).getByRole('group', { name: '順位の推移（矢印キーで半荘を選ぶ）' });
    plot.focus();
    const tip = () => textOf(document.querySelector('.wk-tip-v')) + ' | ' + textOf(document.querySelector('.wk-tip-l'));
    await waitFor(() => expect(tip()).toMatch(/^4位（直近10半荘の平均 2\.71位） \| 10月9日/));
    await user.keyboard('{Home}');
    await waitFor(() => expect(tip()).toMatch(/位（直近10半荘の平均 \d\.\d\d位） \| 10月5日/));
  });

  it('範囲を切り替えると、その範囲の半荘だけを数える。1か月は 9月10日から、6か月は 4月10日から。選んだ範囲は覚える', async () => {
    const seeds = [
      ...recent(),
      seedSession(local(2026, 9, 9, 21, 0), { id: 'g-old1', report: 'fx1a' }),
      seedSession(local(2026, 9, 10, 21, 0), { id: 'g-edge', report: 'fx1b' }),
      seedSession(local(2026, 4, 9, 21, 0), { id: 'g-old6', report: 'fx1c' }),
    ];
    const { user } = setup(seeds);
    await openStats(user, 10);
    await user.click(within(rangeGroup()).getByRole('radio', { name: '1か月' }));
    // 9月9日の半荘は入らず、9月10日の半荘（f738 の 13 局）は入る
    await waitFor(() => expect(span()).toBe('8半荘・95局（9月10日〜10月9日）'));
    await user.click(within(rangeGroup()).getByRole('radio', { name: '6か月' }));
    await waitFor(() => expect(span()).toMatch(/^9半荘・.*（9月9日〜10月9日）$/));
    await user.click(within(rangeGroup()).getByRole('radio', { name: 'すべて' }));
    await waitFor(() => expect(span()).toMatch(/^10半荘・.*（4月9日〜10月9日）$/));
    expect(window.localStorage.getItem(STATS_RANGE_KEY)).toBe('all');
    // 開き直しても、選んだ範囲のまま
    cleanup();
    const again = setup(seeds);
    await openStats(again.user, 10);
    expect(checkedRange()?.value).toBe('all');
  });

  it('範囲に半荘が無いときは 1 行だけ。取り込んだ半荘がまったく無いときは、取り込むと出ることを書く', async () => {
    const { user } = setup([seedSession(local(2026, 5, 1, 21, 0), { id: 'g-old', report: 'fx4' })]);
    await openStats(user, 1);
    await user.click(within(rangeGroup()).getByRole('radio', { name: '1か月' }));
    expect(await screen.findByText('この範囲に取り込んだ半荘はありません。')).toBeInTheDocument();
    for (const name of STRIPS) expect(screen.queryByRole('list', { name })).toBeNull();
    cleanup();
    const none = setup([seedSession(local(2026, 10, 9, 19, 0), { id: 'g-raw' })]);
    await openStats(none.user, 0);
    expect(await screen.findByText('取り込んだ半荘がありません。検討結果を取り込むと、ここに成績が出ます。')).toBeInTheDocument();
    // 範囲を選んでも何も変わらないので、切り替えは出さない（空の画面に、働く相手の無い操作を残さない）
    expect(screen.queryByRole('group', { name: '範囲' })).toBeNull();
  });

  it('「半荘ごとに見る（7半荘）」で、範囲の半荘ごとの表（週の集計と同じ列）が開く', async () => {
    const { user } = setup();
    await openStats(user);
    const toggle = screen.getByRole('button', { name: '半荘ごとに見る（7半荘）' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await user.click(toggle);
    const table = screen.getByRole('table', { name: '取り込んだ半荘ごとの成績' });
    expect(within(table).getAllByRole('columnheader').map((cell) => textOf(cell))).toEqual([
      '半荘',
      '順位',
      '局数',
      '和了',
      '放銃',
      '立直',
      '副露',
      '平均和了点',
      'AI 一致率',
      '類似度',
      '悪手率',
    ]);
    expect(within(table).getAllByRole('row')).toHaveLength(8);
  });

  it('消した半荘（ごみ箱の中）は数えない（D-3）', async () => {
    const { user } = setup();
    await openStats(user);
    await user.click(within(screen.getByRole('navigation', { name: '半荘の一覧' })).getByRole('button', { name: /19:09 の半荘のメニュー/ }));
    await user.click(screen.getByRole('menuitem', { name: '削除' }));
    await user.click(await screen.findByRole('button', { name: '削除' }));
    await waitFor(() => expect(span()).toBe('6半荘・77局（10月5日〜10月8日）'), LOAD);
  });
});
