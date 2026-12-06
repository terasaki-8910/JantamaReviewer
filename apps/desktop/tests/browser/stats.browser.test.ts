// @vitest-environment node
/**
 * 実ブラウザで、成績の画面（U-59。U-4・U-5・U-6 も）を検査する。
 *
 * - U-4: 幅 390・768・1280px で、成績の画面の各状態（はじめ・「表で見る」・半荘ごとに見る）に横スクロールが出ない。図の入れ物ははみ出さない
 * - U-5・U-6: axe の重大な違反が 0 件（色のコントラストを含む。ライトとダーク）。Tab で、すべての操作と図（1 つの止まり場所）に届く
 * - 範囲の切り替え: 本物のキー（矢印キー）で範囲を動かすと、その場で数え直す。選んだ範囲は、開き直しても残る
 * - 吹き出し: 順位の推移を Tab で選ぶと、窓の中に吹き出しが出る。Esc で消える
 * - 図の約束（dataviz）: 点は 8px 以上で面の色の輪つき、線は 2px、棒は 24px 以下
 * 見本のデータは、週の集計の検査と同じ（week-fixtures.ts の imported: 今週の 7 半荘と、9 月 2 日の f9da）。
 */
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  ensureSidebar,
  launchBrowser,
  runAxe,
  seriousViolations,
  startPageServer,
  tauriMockScript,
  unreachableByTab,
  waitForMainReady,
  waitForSidebarCounts,
  type PageServer,
  loadBundledFonts,
} from './harness';
import { NOW, scenario } from './week-fixtures';

const SCHEMES = ['light', 'dark'] as const;
type Scheme = (typeof SCHEMES)[number];

let server: PageServer;
let browser: Browser;

beforeAll(async () => {
  server = await startPageServer();
  browser = await launchBrowser();
});

afterAll(async () => {
  await browser?.close();
  await server?.close();
});

interface Opened {
  context: BrowserContext;
  page: Page;
  problems: string[];
  external: string[];
}

async function open(options: { width?: number; scheme?: Scheme } = {}): Promise<Opened> {
  const context = await browser.newContext({
    viewport: { width: options.width ?? 1280, height: 800 },
    colorScheme: options.scheme ?? 'light',
    reducedMotion: 'reduce',
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  const problems: string[] = [];
  const external: string[] = [];
  const origin = new URL(server.url).origin;
  page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(`console.error: ${message.text()}`);
  });
  page.on('request', (request) => {
    const url = request.url();
    if (!url.startsWith(origin) && !url.startsWith('data:') && !url.startsWith('blob:')) external.push(url);
  });
  await page.clock.setFixedTime(NOW);
  await page.addInitScript(tauriMockScript(scenario({ imported: true })));
  await page.goto(new URL('index.html', server.url).toString());
  await loadBundledFonts(page);
  await waitForMainReady(page);
  await waitForSidebarCounts(page, 30_000);
  return { context, page, problems, external };
}

/** 成績の画面を開く（サイドバーの「成績」）。8 半荘（今週の 7 半荘と 9 月 2 日の 1 半荘）の数が出るまで待つ。 */
async function openStats(page: Page): Promise<void> {
  await ensureSidebar(page);
  await page.getByRole('navigation', { name: 'メイン' }).getByRole('button', { name: '成績' }).click();
  await page.getByRole('heading', { level: 1, name: '成績' }).waitFor();
  await page.waitForFunction(() => /^8半荘・/.test(document.querySelector('.st-span')?.textContent ?? ''), undefined, { timeout: 30_000 });
}

const spanText = (page: Page) => page.evaluate(() => (document.querySelector('.st-span')?.textContent ?? '').trim());

interface StateDef {
  name: string;
  run: (page: Page) => Promise<void>;
}

const STATES: StateDef[] = [
  { name: 'はじめ（直近100半荘）', run: async () => undefined },
  {
    name: '表で見る（すべての図）',
    run: async (page) => {
      while ((await page.getByRole('button', { name: '表で見る' }).count()) > 0) await page.getByRole('button', { name: '表で見る' }).first().click();
    },
  },
  {
    name: '半荘ごとに見る',
    run: async (page) => {
      await page.getByRole('button', { name: /^半荘ごとに見る/ }).click();
      await page.getByRole('table', { name: '取り込んだ半荘ごとの成績' }).waitFor();
    },
  },
];

describe('U-59・U-4・U-5・U-6: 成績の画面の各状態の、幅・アクセシビリティ・テーマ', () => {
  for (const state of STATES) {
    it(`${state.name}: 幅 390・768・1280px で横スクロールが出ない。axe の重大な違反が 0 件（ライト・ダーク）`, { timeout: 240_000 }, async () => {
      for (const width of [390, 768, 1280]) {
        for (const scheme of SCHEMES) {
          const { context, page, problems, external } = await open({ width, scheme });
          try {
            await openStats(page);
            await state.run(page);
            const where = `${state.name} @${width} ${scheme}`;
            const f = await page.evaluate(() => ({
              scroll: document.documentElement.scrollWidth,
              client: document.documentElement.clientWidth,
              figs: [...document.querySelectorAll<HTMLElement>('.wk-chart, .wk-bars, .wk-tiles, .st-range')].filter((el) => el.scrollWidth > el.clientWidth + 1).length,
              bars: [...document.querySelectorAll<HTMLElement>('.wk-bar')].map((bar) => {
                const nm = bar.querySelector<HTMLElement>('.nm') as HTMLElement;
                const val = bar.querySelector<HTMLElement>('.val') as HTMLElement;
                return nm.scrollWidth > nm.clientWidth + 1 || val.scrollWidth > val.clientWidth + 1;
              }),
            }));
            expect(f.scroll, where).toBeLessThanOrEqual(f.client);
            expect(f.figs, `${where} 図の入れ物がはみ出す`).toBe(0);
            expect(f.bars.filter(Boolean), `${where} 横棒の名前か数字が切れる`).toEqual([]);
            const axe = await runAxe(page);
            expect(seriousViolations(axe), where).toEqual([]);
            expect(problems, where).toEqual([]);
            expect(external, where).toEqual([]);
          } finally {
            await context.close();
          }
        }
      }
    });
  }
});

describe('U-59: Tab と本物のキー', () => {
  it('幅 1280・390px: 範囲の切り替え・説明のアイコン・「表で見る」・図・半荘ごとに見る のすべてに、Tab だけで届く', { timeout: 120_000 }, async () => {
    for (const width of [1280, 390]) {
      const { context, page } = await open({ width });
      try {
        await openStats(page);
        const reach = await unreachableByTab(page);
        expect(reach.total, `@${width}`).toBeGreaterThan(5);
        expect(reach.missed, `@${width}`).toEqual([]);
      } finally {
        await context.close();
      }
    }
  });

  it('範囲は矢印キーで動かせて、その場で数え直す。1か月は 9月10日から（9 月 2 日の半荘は入らない）。開き直しても、選んだ範囲のまま', { timeout: 90_000 }, async () => {
    const { context, page } = await open({ width: 1280 });
    try {
      await openStats(page);
      expect(await spanText(page)).toMatch(/^8半荘・.*（9月2日〜10月9日）$/);
      await page.getByRole('radio', { name: '直近100半荘' }).focus();
      // 直近100半荘 → すべて → 1か月
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('ArrowRight');
      expect(await page.getByRole('radio', { name: '1か月' }).isChecked()).toBe(true);
      await page.waitForFunction(() => /^7半荘・/.test(document.querySelector('.st-span')?.textContent ?? ''));
      expect(await spanText(page)).toMatch(/（10月5日〜10月9日）$/);
      // ほかの画面へ移って、戻る
      await page.getByRole('navigation', { name: 'メイン' }).getByRole('button', { name: 'ログ' }).click();
      await page.getByRole('heading', { level: 1, name: 'ログ' }).waitFor();
      await page.getByRole('navigation', { name: 'メイン' }).getByRole('button', { name: '成績' }).click();
      await page.getByRole('heading', { level: 1, name: '成績' }).waitFor();
      expect(await page.getByRole('radio', { name: '1か月' }).isChecked()).toBe(true);
      await page.waitForFunction(() => /^7半荘・/.test(document.querySelector('.st-span')?.textContent ?? ''));
    } finally {
      await context.close();
    }
  });

  for (const width of [1280, 390]) {
    it(`幅 ${width}px: 順位の推移を Tab で選ぶと、いちばん新しい半荘の吹き出し。← で前の半荘。窓の中に収まる。Esc で消える`, { timeout: 60_000 }, async () => {
      const { context, page } = await open({ width });
      try {
        await openStats(page);
        const plot = page.getByRole('group', { name: '順位の推移（矢印キーで半荘を選ぶ）' });
        await plot.scrollIntoViewIfNeeded();
        await plot.focus();
        const read = () =>
          page.evaluate(() => {
            const tip = document.querySelector<HTMLElement>('.wk-tip');
            if (tip === null || tip.hidden) return null;
            const rect = tip.getBoundingClientRect();
            return {
              value: tip.querySelector('.wk-tip-v')?.textContent ?? '',
              label: tip.querySelector('.wk-tip-l')?.textContent ?? '',
              inside: rect.left >= 0 && rect.top >= 0 && rect.right <= window.innerWidth && rect.bottom <= window.innerHeight,
            };
          });
        const first = await read();
        expect(first?.value).toMatch(/^4位（直近10半荘の平均 \d\.\d\d位）$/);
        expect(first?.label).toMatch(/^10月9日.*の半荘$/);
        expect(first?.inside).toBe(true);
        await page.keyboard.press('ArrowLeft');
        expect((await read())?.label).toMatch(/^10月8日.*の半荘$/);
        await page.keyboard.press('Home');
        expect((await read())?.label).toMatch(/^9月2日.*の半荘$/);
        await page.keyboard.press('Escape');
        expect(await read()).toBeNull();
      } finally {
        await context.close();
      }
    });
  }
});

describe('UI の一新 5.7: 数の段は、ラベルつきの帯 3 本（順位 3 欄・局 5 欄・AI との比較 3 欄）', () => {
  /** 帯ごとの、1 行目の欄の数と、欄の幅（px）。 */
  const readStrips = (page: Page) =>
    page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('.metric-strip')].map((strip) => {
        const cells = [...strip.querySelectorAll<HTMLElement>('.ms-cell')].map((cell) => cell.getBoundingClientRect());
        const first = cells[0] as DOMRect;
        const box = strip.getBoundingClientRect();
        return {
          label: document.getElementById(strip.getAttribute('aria-labelledby') ?? '')?.textContent ?? '',
          cells: cells.length,
          perRow: cells.filter((rect) => Math.abs(rect.top - first.top) < 2).length,
          width: Math.round(cells[0]?.width ?? 0),
          // 欄の中身（数・もとの数）が欄からはみ出さない
          overflow: [...strip.querySelectorAll<HTMLElement>('.ms-cell')].filter((cell) => cell.scrollWidth > cell.clientWidth + 1).length,
          inside: box.left >= 0 && box.right <= window.innerWidth,
        };
      }),
    );

  it('幅 1280px: 帯は 3 本（順位・局・AI との比較）。どの帯も 1 行で、欄の幅が同じ（縦の罫が帯をまたいでそろう）', { timeout: 60_000 }, async () => {
    const { context, page } = await open({ width: 1280 });
    try {
      await openStats(page);
      const strips = await readStrips(page);
      expect(strips.map((s) => [s.label, s.cells, s.perRow])).toEqual([
        ['順位', 3, 3],
        ['局', 5, 5],
        ['AI との比較', 3, 3],
      ]);
      expect(Math.abs((strips[0] as { width: number }).width - (strips[1] as { width: number }).width)).toBeLessThanOrEqual(2);
      expect(Math.abs((strips[2] as { width: number }).width - (strips[1] as { width: number }).width)).toBeLessThanOrEqual(2);
      expect(strips.every((s) => s.overflow === 0 && s.inside)).toBe(true);
    } finally {
      await context.close();
    }
  });

  it('幅 768px 以下: 帯の欄は 2〜3 列に折り返す（768px は、どの帯も 3 列。390px は 2 列）。欄の中身は欄からはみ出さない', { timeout: 90_000 }, async () => {
    for (const [width, columns] of [
      [768, [3, 3, 3]],
      [390, [2, 2, 2]],
    ] as const) {
      const { context, page } = await open({ width });
      try {
        await openStats(page);
        const strips = await readStrips(page);
        expect(strips.map((s) => s.perRow), `@${width}`).toEqual(columns);
        expect(
          strips.every((s) => s.perRow >= 2 && s.perRow <= 3),
          `@${width} 2〜3 列`,
        ).toBe(true);
        expect(strips.every((s) => s.overflow === 0 && s.inside), `@${width} はみ出し`).toBe(true);
      } finally {
        await context.close();
      }
    }
  });
});

describe('U-59: 図の約束（dataviz。ライト・ダーク）', () => {
  for (const scheme of SCHEMES) {
    it(`${scheme}: 順位の点は 8px 以上で面の色の輪つき。平均の線は 2px で丸い。横棒は 24px 以下で、色は 1 色`, { timeout: 60_000 }, async () => {
      const { context, page } = await open({ scheme });
      try {
        await openStats(page);
        const r = await page.evaluate(() => {
          const cs = (el: Element) => getComputedStyle(el);
          const pt = document.querySelector('.st-trend .st-pt') as HTMLElement;
          const ln = document.querySelector('.st-trend .lc-svg .ln') as Element;
          const fill = document.querySelector('.st-bars .wk-fill') as HTMLElement;
          return {
            points: document.querySelectorAll('.st-trend .st-pt').length,
            dot: pt.getBoundingClientRect().width,
            ring: cs(pt).boxShadow,
            lineWidth: cs(ln).strokeWidth,
            lineCap: cs(ln).strokeLinecap,
            barH: fill.getBoundingClientRect().height,
            fills: [...new Set([...document.querySelectorAll('.st-bars .wk-fill')].map((e) => cs(e).backgroundColor))].length,
          };
        });
        expect(r.points).toBe(8);
        expect(r.dot).toBeGreaterThanOrEqual(8);
        expect(r.ring).toMatch(/0px 0px 0px 2px/);
        expect(r.lineWidth).toBe('2px');
        expect(r.lineCap).toBe('round');
        expect(r.barH).toBeLessThanOrEqual(24);
        expect(r.fills).toBe(1);
      } finally {
        await context.close();
      }
    });
  }
});
