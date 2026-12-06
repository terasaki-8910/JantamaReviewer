// @vitest-environment node
/**
 * 実ブラウザの偽物（harness の Tauri の偽物）が、Epsilon の解析（F26。下書き）の命令に、Rust 側と同じ決まりで答えることを確かめる。
 * 偽物の答えのあとの節（「F26 答えの欄」以降）は、画面の部品が Epsilon の評価を出す様子を、実ブラウザで確かめる（docs/epsilon-ui.md の 3 章）。
 *
 * - 結果のある半荘は `read_epsilon_result` が文書の文字を返し、その文字は、エンジンの読み取りと当てはめを通る。無い半荘は null
 * - 解析は待ちに足すだけ。「結果の無い半荘すべて」は、取り込んでいない半荘と結果のある半荘を足さず数える。名前を指すと、待っている半荘・知らない
 *   半荘は足さず、結果のある半荘は解析し直す。取り消すと待ちが空になる（Rust 側の `epsilon_analyze` と同じ決まり）
 * - 設定を付けなければ、エンジンは見つからず、結果は 1 つも無い（これまでの画面の試験は、何も変わらない）
 */
import { alignEpsilon, importReportText, readEpsilonResultText } from '@jantama/engine';
import type { Browser, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { fx4EpsilonText } from '../epsilon-fixtures';
import { REPORT_TEXTS, local, seedSession } from '../fake-sessions';
import {
  TINY_PNG,
  ensureSidebar,
  launchBrowser,
  runAxe,
  seriousViolations,
  startPageServer,
  tauriMockScript,
  waitForMainReady,
  waitForSidebarCounts,
  type PageServer,
  type Scenario,
} from './harness';

const idleState = {
  status: 'idle',
  session_id: null,
  mark_count: 0,
  ratings: [],
  next_hand: 1,
  can_undo: false,
  error: null,
};

const settings = {
  trigger: { kind: 'mouse_x1' },
  orientation: 'vertical',
  widget_position: null,
  sound: true,
  doubt_only: false,
  capture_keywords: ['雀魂', 'Mahjong Soul'],
  data_dir: 'C:\\Users\\someone\\JantamaReviewerData',
};

const inputStatus = {
  registering: false,
  probe_ms: null,
  hook: 'in_process',
  helper: { installed: false, running: false, busy: null, error: null },
  message: null,
};

const FX4 = seedSession(local(2026, 10, 9, 19, 9, 53), { report: 'fx4', marks: 1 });
const OTHER = seedSession(local(2026, 10, 11, 15, 35, 40), { report: 'fx5', marks: 1 });
const NOT_IMPORTED = seedSession(local(2026, 10, 12, 9, 0, 0), { marks: 1 });
const FILE_NAME = 'epsilon-prism@v760.json.gz';

function scenario(overrides: Partial<Scenario> = {}): Scenario {
  return {
    label: 'main',
    state: idleState,
    settings,
    inputStatus,
    sessions: [FX4.session, OTHER.session, NOT_IMPORTED.session],
    reports: { [FX4.session.id]: REPORT_TEXTS.fx4, [OTHER.session.id]: REPORT_TEXTS.fx5 },
    thumb: TINY_PNG,
    ...overrides,
  };
}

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

async function open(overrides: Partial<Scenario> = {}): Promise<{ page: Page; problems: string[]; close: () => Promise<void> }> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce', deviceScaleFactor: 1 });
  const page = await context.newPage();
  const problems: string[] = [];
  page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(`console.error: ${message.text()}`);
  });
  await page.addInitScript(tauriMockScript(scenario(overrides)));
  await page.goto(new URL('index.html', server.url).toString());
  await waitForMainReady(page);
  return { page, problems, close: () => context.close() };
}

function invoke<T>(page: Page, cmd: string, args: Record<string, unknown> = {}): Promise<T> {
  return page.evaluate(
    ([name, parameters]) =>
      (window as unknown as { __TAURI_INTERNALS__: { invoke: (cmd: string, args: unknown) => Promise<unknown> } }).__TAURI_INTERNALS__.invoke(
        name as string,
        parameters,
      ) as Promise<unknown>,
    [cmd, args] as const,
  ) as Promise<T>;
}

describe('Epsilon の偽物（F26）', () => {
  it('結果のある半荘は文書の文字を返し、その文字は、エンジンの読み取りと当てはめを通る。無い半荘は null', async () => {
    const { page, problems, close } = await open({
      epsilon: { results: { [FX4.session.id]: { fileName: FILE_NAME, text: fx4EpsilonText() } } },
    });
    try {
      const found = await invoke<{ fileName: string; text: string } | null>(page, 'read_epsilon_result', { sessionId: FX4.session.id });
      expect(found?.fileName).toBe(FILE_NAME);
      const read = readEpsilonResultText(found?.text ?? '');
      expect(read.ok).toBe(true);
      const game = importReportText(REPORT_TEXTS.fx4);
      expect(game.ok && read.ok).toBe(true);
      if (game.ok && read.ok) {
        const alignment = alignEpsilon(game.value, read.value);
        expect(alignment.judgements).toHaveLength(70);
        expect(alignment.unaligned).toEqual([]);
        expect(alignment.problems).toEqual([]);
      }
      expect(await invoke(page, 'read_epsilon_result', { sessionId: OTHER.session.id })).toBeNull();
      expect(problems).toEqual([]);
    } finally {
      await close();
    }
  });

  it('解析は待ちに足すだけ: すべて頼むと取り込んでいない半荘・結果のある半荘は数えるだけ。名前を指すと待っている半荘は足さない。取り消すと待ちが空になる', async () => {
    const { page, close } = await open({
      epsilon: {
        status: { available: true, engineDir: 'C:\\engine', source: 'env', reason: null, model: { id: 'epsilon-prism', revision: 'v760', displayName: 'Epsilon-Prism', version: 'v760' } },
        results: { [FX4.session.id]: { fileName: FILE_NAME, text: '{}' } },
      },
    });
    try {
      type Queued = { queued: string[]; alreadyQueued: number; alreadyDone: number; withoutReport: number; unknown: string[] };
      const first = await invoke<Queued>(page, 'epsilon_analyze', { sessionIds: null });
      // 結果のある FX-4 は足さず、取り込んでいない半荘は数えるだけ。残りの 1 つ（FX-5）を足す
      expect(first).toEqual({ queued: [OTHER.session.id], alreadyQueued: 0, alreadyDone: 1, withoutReport: 1, unknown: [] });
      // 名前を指したときは、待っているものは足さず、知らない名前は unknown。結果があっても、指せば解析し直す（待ちに足す）
      const second = await invoke<Queued>(page, 'epsilon_analyze', { sessionIds: [OTHER.session.id, FX4.session.id, 'nothing'] });
      expect(second).toMatchObject({ queued: [FX4.session.id], alreadyQueued: 1, unknown: ['nothing'] });
      expect(await invoke(page, 'epsilon_status')).toMatchObject({ available: true, running: true, busy: 2 });
      await invoke(page, 'epsilon_cancel');
      expect(await invoke(page, 'epsilon_status')).toMatchObject({ running: false, busy: 0 });
    } finally {
      await close();
    }
  });

  it('設定を付けなければ、エンジンは見つからず、結果は 1 つも無い。フォルダを選べば、選んだフォルダが状態に出る', async () => {
    const { page, problems, close } = await open();
    try {
      expect(await invoke(page, 'epsilon_status')).toMatchObject({ supported: true, available: false, engineDir: null, auto: true, busy: 0 });
      expect(await invoke(page, 'read_epsilon_result', { sessionId: FX4.session.id })).toBeNull();
      expect(await invoke(page, 'choose_epsilon_engine_dir', { path: 'C:\\engine' })).toMatchObject({ engineDir: 'C:\\engine', source: 'setting' });
      expect(problems).toEqual([]);
    } finally {
      await close();
    }
  });

  it('使えないフォルダを選ぶと、理由が返る', async () => {
    const { page, close } = await open({ epsilon: { chooseError: 'java.exe がありません' } });
    try {
      await expect(invoke(page, 'choose_epsilon_engine_dir', { path: 'C:\\nothing' })).rejects.toThrow('java.exe がありません');
    } finally {
      await close();
    }
  });
});


// ---- 画面（答えの欄）----

/** 今日の出題の組（FX-4 の判断の鍵）。3 行目（k0h0e4）は迷い 1 の判断。 */
const DAILY = ['k1h0e12', 'k0h0e4', 'k1h1e7', 'k1h1e10', 'k2h1e6'];
const TODAY = '2026-10-09';
const NOW = new Date(2026, 9, 9, 22, 0, 0);
const READY = { [FX4.session.id]: { fileName: FILE_NAME, text: fx4EpsilonText() } };
const SCHEMES = ['light', 'dark'] as const;

function quizScenario(epsilon: Scenario['epsilon']): Scenario {
  return scenario({
    settings: { ...settings, daily_count: 5, highlight_dora: false },
    dailySets: { [TODAY]: DAILY.map((decision_key) => ({ session_id: FX4.session.id, decision_key })) },
    epsilon,
  });
}

async function openQuiz(
  epsilon: Scenario['epsilon'],
  options: { width?: number; scheme?: (typeof SCHEMES)[number]; row?: number } = {},
): Promise<{ page: Page; problems: string[]; close: () => Promise<void> }> {
  const context = await browser.newContext({
    viewport: { width: options.width ?? 1280, height: 900 },
    colorScheme: options.scheme ?? 'light',
    reducedMotion: 'reduce',
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  const problems: string[] = [];
  page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(`console.error: ${message.text()}`);
  });
  await page.clock.setFixedTime(NOW);
  await page.addInitScript(tauriMockScript(quizScenario(epsilon)));
  await page.goto(new URL('index.html', server.url).toString());
  await waitForMainReady(page);
  await waitForSidebarCounts(page, 20_000);
  await ensureSidebar(page);
  await page.getByRole('navigation', { name: 'メイン' }).getByRole('button', { name: /^今日の出題/ }).click();
  await page.getByRole('list', { name: '今日の出題' }).waitFor();
  await page.getByRole('list', { name: '今日の出題' }).getByRole('button').nth((options.row ?? 1) - 1).click();
  await page.getByRole('button', { name: '答え合わせ' }).waitFor();
  return { page, problems, close: () => context.close() };
}

async function answer(page: Page): Promise<void> {
  const hand = page.locator('.hand .tile-btn');
  if ((await hand.count()) > 0) await hand.last().click();
  else await page.getByRole('radio').first().click();
  await page.getByLabel('理由（1行）', { exact: true }).fill('孤立牌を切って、受け入れを広く');
  await page.getByRole('button', { name: '答え合わせ' }).click();
  await page.locator('#reveal-h').waitFor({ state: 'attached' });
}

const epsilonCalls = (page: Page) =>
  page.evaluate(() => (window as unknown as { __jrCalls: Array<{ cmd: string }> }).__jrCalls.filter((c) => c.cmd === 'read_epsilon_result').length);

describe('F26 答えの欄（実ブラウザ。docs/epsilon-ui.md の 3 章）', () => {
  it('答える前: 結果は読まず、Epsilon の文字・data-ai・等級の言葉は、どこにも無い（結果が置いてあっても）。答えたあとに、札と欄が出る', { timeout: 90_000 }, async () => {
    const { page, problems, close } = await openQuiz({ results: READY });
    try {
      const before = await page.evaluate(() => ({
        text: document.body.textContent ?? '',
        html: document.body.innerHTML,
        ai: document.querySelectorAll('[data-ai]').length,
      }));
      expect(before.ai).toBe(0);
      expect(before.html).not.toMatch(/data-ai|data-mark|data-ring|epsilon|eps-/i);
      expect(before.text).not.toMatch(/Epsilon|両AI|AIで判定|ほぼ同等|やや損|最善|損失/);
      expect(before.text).not.toMatch(/\d\s*%|確率|順位|rank/i);
      expect(await epsilonCalls(page)).toBe(0);
      // 答えを選んだだけ・理由を書いただけでも、同じ
      await page.locator('.hand .tile-btn').last().click();
      await page.getByLabel('理由（1行）', { exact: true }).fill('孤立牌を切って、受け入れを広く');
      expect(await page.evaluate(() => document.querySelectorAll('[data-ai]').length)).toBe(0);
      expect(await epsilonCalls(page)).toBe(0);
      await page.getByRole('button', { name: '答え合わせ' }).click();
      await page.locator('#reveal-h').waitFor({ state: 'attached' });
      await page.locator('[data-ai="epsilon"]').waitFor();
      expect(await epsilonCalls(page)).toBe(1);
      await page.getByRole('heading', { level: 2, name: 'AIの評価（Epsilon）' }).waitFor();
      // 判定の欄の中に、2 つの AI の判定の札が 1 つ
      const labels = await page.locator('[data-ai="verdict"] [data-ai="epsilon-verdict"] .tag').allTextContents();
      expect(labels).toHaveLength(1);
      expect(['両AIとも正解', '両AIとも不正解', 'AIで判定が割れた']).toContain(labels[0]);
      // 欄は、最善（損失 0）の行から始まる
      const first = page.locator('[data-ai="epsilon-row"]').first();
      expect(await first.locator('.eps-grade').textContent()).toBe('最善');
      expect(await first.locator('.v').textContent()).toBe('0');
      expect(problems).toEqual([]);
    } finally {
      await close();
    }
  });

  it('結果が無く、解析を待っている間は、欄の代わりに 1 行（進み具合つき）。結果も待ちも無ければ、何も出さない', { timeout: 90_000 }, async () => {
    const waiting = await openQuiz({});
    try {
      await answer(waiting.page);
      await waiting.page.waitForFunction(() => document.getElementById('reveal-h') !== null);
      await waiting.page.waitForFunction(() => (window as unknown as { __jrCalls: Array<{ cmd: string }> }).__jrCalls.some((c) => c.cmd === 'read_epsilon_result'));
      expect(await waiting.page.locator('[data-ai="epsilon"]').count()).toBe(0);
      expect(await waiting.page.evaluate(() => document.body.textContent ?? '')).not.toMatch(/Epsilon/);
      // 待ちに入った知らせ（途中）。進み具合は、画面を開いたままでも変わる
      await waiting.page.evaluate(() =>
        (window as unknown as { __jrEmit: (event: string, payload: unknown) => void }).__jrEmit('epsilon-progress', {
          sessionId: '20261009-190953',
          done: 3,
          total: 12,
          state: 'running',
          error: null,
        }),
      );
      await waiting.page.locator('[data-ai="epsilon"]').waitFor();
      expect(await waiting.page.locator('[data-ai="epsilon"]').textContent()).toBe('Epsilon の評価は、解析が終わると出ます（3/12）');
      expect(await waiting.page.locator('[data-ai="epsilon-row"]').count()).toBe(0);
      expect(waiting.problems).toEqual([]);
    } finally {
      await waiting.close();
    }
  });

  for (const row of [1, 3]) {
    it(`今日の出題の ${row} 行目: 幅 390・768・1280px で横スクロールが出ない。欄は窓の中。axe の重大な違反が 0 件（ライト・ダーク）`, { timeout: 180_000 }, async () => {
      for (const width of [390, 768, 1280]) {
        for (const scheme of SCHEMES) {
          const { page, problems, close } = await openQuiz({ results: READY }, { width, scheme, row });
          try {
            await answer(page);
            await page.locator('[data-ai="epsilon"]').waitFor();
            await page.waitForFunction(() => Array.from(document.images).every((img) => img.complete));
            const o = await page.evaluate(() => {
              const box = document.querySelector('[data-ai="epsilon"]')?.getBoundingClientRect();
              const client = document.documentElement.clientWidth;
              return { scroll: document.documentElement.scrollWidth, client, left: box?.left ?? 0, right: box?.right ?? 0 };
            });
            expect(o.scroll, `@${width} ${scheme}`).toBeLessThanOrEqual(o.client);
            expect(o.left, `@${width} ${scheme} 左`).toBeGreaterThanOrEqual(0);
            expect(o.right, `@${width} ${scheme} 右`).toBeLessThanOrEqual(o.client);
            expect(seriousViolations(await runAxe(page)), `@${width} ${scheme}`).toEqual([]);
            expect(problems).toEqual([]);
          } finally {
            await close();
          }
        }
      }
    });
  }
});

// ---- 画面（通して見る画面の、答える場面でない判断。docs/epsilon-ui.md の 4 章）----

/** FX-4 の半荘のページを開いて、通して見る画面にする。 */
async function openReplayOf(
  epsilon: Scenario['epsilon'],
  options: { width?: number; scheme?: (typeof SCHEMES)[number]; hidden?: boolean } = {},
): Promise<{ page: Page; problems: string[]; close: () => Promise<void> }> {
  const context = await browser.newContext({
    viewport: { width: options.width ?? 1280, height: 900 },
    colorScheme: options.scheme ?? 'light',
    reducedMotion: 'reduce',
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  const problems: string[] = [];
  page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(`console.error: ${message.text()}`);
  });
  await page.clock.setFixedTime(NOW);
  await page.addInitScript(tauriMockScript(quizScenario(epsilon)));
  if (options.hidden === true) await page.addInitScript(() => window.localStorage.setItem('jantama.aiHidden', '1'));
  await page.goto(new URL('index.html', server.url).toString());
  await waitForMainReady(page);
  await waitForSidebarCounts(page, 20_000);
  await ensureSidebar(page);
  await page.getByRole('navigation', { name: '半荘の一覧' }).getByText('19:09').click();
  await page.getByRole('heading', { level: 1, name: /19:09/ }).waitFor();
  await page.getByRole('button', { name: 'この半荘を通して見る' }).click();
  await page.locator('.pbar').waitFor();
  return { page, problems, close: () => context.close() };
}

/** 「次の自分の判断」（→）で、答える場面でない鳴きの判断（右の欄に Mortal の一覧が出る手番）まで進む。 */
async function toBrowseCall(page: Page): Promise<void> {
  for (let count = 0; count < 60; count += 1) {
    await page.keyboard.press('ArrowRight');
    const here = await page.evaluate(() => ({
      browse: document.querySelector('.qz[data-state="browse"]') !== null,
      note: document.querySelector('.now-d')?.textContent ?? '',
      list: document.querySelector('section.answer .q-sec .bars') !== null,
    }));
    if (here.browse && here.list) return;
  }
  throw new Error('答える場面でない、Mortal の一覧が出る判断が見つからなかった');
}

describe('F26 通して見る画面（実ブラウザ。答える場面でない判断）', () => {
  it('Mortal の一覧が出る手番だけ、その下に Epsilon の欄。名札は「実戦」で、札は無い。打牌の手番には出ない', { timeout: 120_000 }, async () => {
    const { page, problems, close } = await openReplayOf({ results: READY });
    try {
      // 半荘の頭（自分の判断の前）には、無い
      expect(await page.locator('[data-ai="epsilon"]').count()).toBe(0);
      await toBrowseCall(page);
      await page.locator('[data-ai="epsilon"]').waitFor();
      await page.getByRole('heading', { level: 2, name: 'AIの評価（Epsilon）' }).waitFor();
      expect(await page.locator('[data-ai="epsilon-verdict"]').count()).toBe(0);
      const tags = await page.locator('[data-ai="epsilon"] .btag').allTextContents();
      expect(tags.some((tag) => tag.startsWith('実戦'))).toBe(true);
      expect(tags.some((tag) => tag.includes('自分'))).toBe(false);
      // Mortal の一覧の下にある（縦の位置が、Mortal の一覧より下）
      const order = await page.evaluate(() => {
        const mortal = document.querySelector('section.answer .q-sec:has(.bars)')?.getBoundingClientRect();
        const eps = document.querySelector('[data-ai="epsilon"]')?.getBoundingClientRect();
        return { mortalBottom: mortal?.bottom ?? 0, epsTop: eps?.top ?? 0 };
      });
      expect(order.epsTop).toBeGreaterThanOrEqual(order.mortalBottom - 1);
      // 打牌の手番へ進むと、右の欄の Epsilon は消える
      await page.keyboard.press('Period');
      await page.waitForFunction(() => document.querySelector('[data-ai="epsilon"]') === null);
      expect(problems).toEqual([]);
    } finally {
      await close();
    }
  });

  it('「AI を隠す」を入れているとき、Epsilon の文字・data-ai は DOM に無い。「出す」で両方が出る', { timeout: 120_000 }, async () => {
    const { page, problems, close } = await openReplayOf({ results: READY }, { hidden: true });
    try {
      for (let count = 0; count < 60; count += 1) {
        await page.keyboard.press('ArrowRight');
        if ((await page.locator('.ai-off-note').count()) > 0) break;
      }
      await page.locator('.ai-off-note').waitFor();
      const hidden = await page.evaluate(() => ({ text: document.body.textContent ?? '', html: document.body.innerHTML }));
      expect(hidden.text).not.toMatch(/Epsilon|ほぼ同等|やや損/);
      expect(hidden.html).not.toMatch(/data-ai="epsilon|eps-/);
      await page.getByRole('button', { name: '出す' }).click();
      await page.locator('[data-ai="epsilon"]').waitFor();
      expect(problems).toEqual([]);
    } finally {
      await close();
    }
  });

  for (const width of [390, 768, 1280]) {
    it(`幅 ${width}px: 横スクロールが出ない。欄は窓の中。axe の重大な違反が 0 件（ライト・ダーク）`, { timeout: 180_000 }, async () => {
      for (const scheme of SCHEMES) {
        const { page, problems, close } = await openReplayOf({ results: READY }, { width, scheme });
        try {
          await toBrowseCall(page);
          await page.locator('[data-ai="epsilon"]').waitFor();
          const o = await page.evaluate(() => {
            const box = document.querySelector('[data-ai="epsilon"]')?.getBoundingClientRect();
            return {
              scroll: document.documentElement.scrollWidth,
              client: document.documentElement.clientWidth,
              left: box?.left ?? 0,
              right: box?.right ?? 0,
            };
          });
          expect(o.scroll, `@${width} ${scheme}`).toBeLessThanOrEqual(o.client);
          expect(o.left, `@${width} ${scheme} 左`).toBeGreaterThanOrEqual(0);
          expect(o.right, `@${width} ${scheme} 右`).toBeLessThanOrEqual(o.client);
          expect(seriousViolations(await runAxe(page)), `@${width} ${scheme}`).toEqual([]);
          expect(problems).toEqual([]);
        } finally {
          await close();
        }
      }
    });
  }
});
