// @vitest-environment node
/**
 * 実ブラウザの偽物（harness の Tauri の偽物）が、Epsilon の解析（F26）の命令に、Rust 側と同じ決まりで答えることを確かめる。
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
import { epsilonPanelGeometry, epsilonVisible } from './epsilon-panel';
import { readsMockScript, type ReadsMockOptions } from './reads-mock';
import { epsilonScenario, richReads } from './tour-scenarios';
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
  loadBundledFonts,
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
  await loadBundledFonts(page);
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
  options: { width?: number; height?: number; scheme?: (typeof SCHEMES)[number]; row?: number; scenario?: Scenario; reads?: ReadsMockOptions } = {},
): Promise<{ page: Page; problems: string[]; close: () => Promise<void> }> {
  const context = await browser.newContext({
    viewport: { width: options.width ?? 1280, height: options.height ?? 900 },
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
  await page.addInitScript(tauriMockScript(options.scenario ?? quizScenario(epsilon)));
  if (options.reads !== undefined) await page.addInitScript(readsMockScript(options.reads));
  await page.goto(new URL('index.html', server.url).toString());
  await loadBundledFonts(page);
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
      // 欄は、Mortal の一覧と同じ書き方（名札・牌・棒・確率）。確率は 97.72% の書き方で、等級と損失は出ない
      const first = page.locator('[data-ai="epsilon-row"]').first();
      expect(await first.locator('.v').textContent()).toMatch(/^(\d{1,3}\.\d{2}%|<0\.01%)$/);
      expect(await first.locator('.track .fill').count()).toBe(1);
      expect(await page.locator('[data-ai="epsilon"]').textContent()).not.toMatch(/最善|ほぼ同等|やや損|悪手|損失/);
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

/** FX-4 の半荘のページを開く（サイドバーの 19:09）。 */
async function openFx4Page(
  epsilon: Scenario['epsilon'],
  options: { width?: number; height?: number; scheme?: (typeof SCHEMES)[number]; hidden?: boolean; scenario?: Scenario; reads?: ReadsMockOptions } = {},
): Promise<{ page: Page; problems: string[]; close: () => Promise<void> }> {
  const context = await browser.newContext({
    viewport: { width: options.width ?? 1280, height: options.height ?? 900 },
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
  await page.addInitScript(tauriMockScript(options.scenario ?? quizScenario(epsilon)));
  if (options.reads !== undefined) await page.addInitScript(readsMockScript(options.reads));
  if (options.hidden === true) await page.addInitScript(() => window.localStorage.setItem('jantama.aiHidden', '1'));
  await page.goto(new URL('index.html', server.url).toString());
  await loadBundledFonts(page);
  await waitForMainReady(page);
  await waitForSidebarCounts(page, 20_000);
  await ensureSidebar(page);
  await page.getByRole('navigation', { name: '半荘の一覧' }).getByText('19:09').click();
  await page.getByRole('heading', { level: 1, name: /19:09/ }).waitFor();
  return { page, problems, close: () => context.close() };
}

/** FX-4 の半荘のページを開いて、通して見る画面にする。 */
async function openReplayOf(
  epsilon: Scenario['epsilon'],
  options: { width?: number; height?: number; scheme?: (typeof SCHEMES)[number]; hidden?: boolean; scenario?: Scenario; reads?: ReadsMockOptions } = {},
): Promise<{ page: Page; problems: string[]; close: () => Promise<void> }> {
  const opened = await openFx4Page(epsilon, options);
  await opened.page.getByRole('button', { name: 'この半荘を通して見る' }).click();
  await opened.page.locator('.pbar').waitFor();
  return opened;
}

/** 「次の自分の判断」（→）で、答える場面でない鳴きの判断（右の欄に Mortal の一覧が出る手番）まで進む。 */
async function toBrowseCall(page: Page): Promise<void> {
  for (let count = 0; count < 60; count += 1) {
    await page.keyboard.press('ArrowRight');
    const here = await page.evaluate(() => ({
      browse: document.querySelector('.qz[data-state="browse"]') !== null,
      note: document.querySelector('.now-d')?.textContent ?? '',
      // Mortal の一覧（Epsilon の一覧も同じ ul.bars なので、data-ai="eval" の中だけ）
      list: document.querySelector('section.answer [data-ai="eval"] .bars') !== null,
    }));
    if (here.browse && here.list) return;
  }
  throw new Error('答える場面でない、Mortal の一覧が出る判断が見つからなかった');
}

/** 1 手ずつ進めて（Period）、自分の判断の手番でない手（「自分の判断の場面です」の行が無い手）まで行く。鳴きのあとの手は、すぐ自分の打牌の判断なので、1 手では離れない。 */
async function leaveDecision(page: Page): Promise<void> {
  for (let count = 0; count < 20; count += 1) {
    await page.keyboard.press('Period');
    if ((await page.locator('.now-d').count()) === 0) return;
  }
  throw new Error('自分の判断でない手まで進めなかった');
}

/** 「次の自分の判断」（→）で、答える場面でない打牌の判断（右の欄に Mortal の一覧が無い手番。手牌の上に棒が出る）まで進める。 */
async function toBrowseDiscard(page: Page): Promise<void> {
  for (let count = 0; count < 60; count += 1) {
    await page.keyboard.press('ArrowRight');
    const here = await page.evaluate(() => ({
      browse: document.querySelector('.qz[data-state="browse"]') !== null,
      note: document.querySelector('.now-d')?.textContent ?? '',
    }));
    if (here.browse && here.note.includes('打牌')) return;
  }
  throw new Error('答える場面でない打牌の判断が見つからなかった');
}

describe('F26 通して見る画面（実ブラウザ。答える場面でない判断）', () => {
  it('Mortal の一覧が出る手番は、その下に Epsilon の欄。名札は「実戦」で、札は無い。手番を離れると消える', { timeout: 120_000 }, async () => {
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
        const mortal = document.querySelector('section.answer [data-ai="eval"]')?.getBoundingClientRect();
        const eps = document.querySelector('[data-ai="epsilon"]')?.getBoundingClientRect();
        return { mortalBottom: mortal?.bottom ?? 0, epsTop: eps?.top ?? 0 };
      });
      expect(order.epsTop).toBeGreaterThanOrEqual(order.mortalBottom - 1);
      // 判断の手番を離れると、右の欄の Epsilon は消える（鳴きのあとの手は、すぐ自分の打牌の判断なので、判断でない手まで進める）
      await leaveDecision(page);
      await page.waitForFunction(() => document.querySelector('[data-ai="epsilon"]') === null);
      expect(problems).toEqual([]);
    } finally {
      await close();
    }
  });

  it('答える場面でない打牌の判断（9.2）: 右の欄に Epsilon の欄。Mortal の欄は右の欄に無く、手牌の上の棒はそのまま。名札は「実戦」で、札は無い。Mortal の一覧と同じ書き方', { timeout: 120_000 }, async () => {
    const { page, problems, close } = await openReplayOf({ results: READY });
    try {
      await toBrowseDiscard(page);
      await page.locator('[data-ai="epsilon"]').waitFor();
      await page.getByRole('heading', { level: 2, name: 'AIの評価（Epsilon）' }).waitFor();
      expect(await page.locator('section.answer [data-ai="eval"]').count()).toBe(0);
      expect(await page.locator('[data-ai="epsilon-verdict"]').count()).toBe(0);
      // 手牌の上の棒（Mortal の打牌の評価）は、これまでどおり出ている
      expect(await page.locator('.hand .ai-bar, .hand [data-ai]').count()).toBeGreaterThan(0);
      const tags = await page.locator('[data-ai="epsilon"] .btag').allTextContents();
      expect(tags.some((tag) => tag.startsWith('実戦'))).toBe(true);
      expect(tags.some((tag) => tag.includes('自分'))).toBe(false);
      const rows = await page.locator('[data-ai="epsilon-row"]').evaluateAll((list) =>
        list.map((row) => ({
          tile: row.querySelectorAll('.lab img').length,
          prob: row.querySelector('.v')?.textContent ?? '',
          fill: (row.querySelector('.track .fill') as HTMLElement | null)?.style.width ?? '',
        })),
      );
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.length).toBeLessThanOrEqual(6);
      for (const row of rows) {
        expect(row.tile).toBe(1);
        expect(row.prob).toMatch(/^(\d{1,3}\.\d{2}%|<0\.01%)$/);
        expect(row.fill).not.toBe('');
      }
      expect(await page.locator('[data-ai="epsilon"]').textContent()).not.toMatch(/最善|ほぼ同等|やや損|悪手|損失/);
      // 判断の手番を離れると、消える
      await leaveDecision(page);
      await page.waitForFunction(() => document.querySelector('[data-ai="epsilon"]') === null);
      expect(problems).toEqual([]);
    } finally {
      await close();
    }
  });

  it('答える場面でない打牌の判断で「AI を隠す」を入れているとき: Epsilon の文字・data-ai は DOM に無く、1 行と「出す」。「出す」で出る', { timeout: 120_000 }, async () => {
    const { page, problems, close } = await openReplayOf({ results: READY }, { hidden: true });
    try {
      await toBrowseDiscard(page);
      await page.locator('.ai-off-note').waitFor();
      const hidden = await page.evaluate(() => ({ text: document.body.textContent ?? '', html: document.body.innerHTML }));
      expect(hidden.text).not.toMatch(/Epsilon|ほぼ同等|やや損/);
      expect(hidden.html).not.toMatch(/data-ai="epsilon/);
      // 打牌の手番には、手牌の上の帯の「AI の評価を出す」もあるので、右の欄の 1 行の「出す」は、名前の全体で選ぶ
      await page.getByRole('button', { name: '出す', exact: true }).click();
      await page.locator('[data-ai="epsilon"]').waitFor();
      expect(await page.locator('.ai-off-note').count()).toBe(0);
      expect(problems).toEqual([]);
    } finally {
      await close();
    }
  });

  it('「AI を隠す」を入れているとき、Epsilon の文字・data-ai は DOM に無い。「出す」で両方が出る', { timeout: 120_000 }, async () => {
    const { page, problems, close } = await openReplayOf({ results: READY }, { hidden: true });
    try {
      // 打牌でない判断（Mortal の一覧が右の欄にある手番）まで進む。打牌の手番は、9.2 のあと、ここでも 1 行が出るので、別の試験（下）で確かめる
      for (let count = 0; count < 60; count += 1) {
        await page.keyboard.press('ArrowRight');
        const here = await page.evaluate(() => ({
          note: document.querySelector('.ai-off-note') !== null,
          discard: (document.querySelector('.now-d')?.textContent ?? '').includes('打牌'),
        }));
        if (here.note && !here.discard) break;
      }
      await page.locator('.ai-off-note').waitFor();
      expect(await page.locator('.now-d').textContent()).not.toContain('打牌');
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

// ---- 画面（答えたあとの Epsilon の欄の位置。docs/epsilon-ui.md の 9.3）----

/** 答えの欄の中で、Epsilon の欄が Mortal の一覧（この欄の中にあるとき）より後ろで、「自分の答え」の欄より前（打牌）か。 */
const panelOrder = (page: Page) =>
  page.evaluate(() => {
    const panel = document.querySelector('section.answer');
    const epsilon = panel?.querySelector('[data-ai="epsilon"]') ?? null;
    const mortal = panel?.querySelector('[data-ai="eval"]') ?? null;
    const mine = panel?.querySelector('#reveal-h')?.closest('.q-sec') ?? null;
    const before = (a: Element | null, b: Element | null) => a !== null && b !== null && (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    return {
      hasEpsilon: epsilon !== null,
      hasMortalList: mortal !== null,
      mortalBeforeEpsilon: before(mortal, epsilon),
      epsilonBeforeMine: before(epsilon, mine),
    };
  });

// 見て回り（tour.browser.test.ts の 17 の場面）と同じ、豊富な場面（メモ・読みなどで、答えの欄が長い）と Epsilon の結果で測る
const RICH = { scenario: epsilonScenario(true), reads: richReads(true) };

describe('F26 答えたあとの Epsilon の欄の位置（実ブラウザ。1280×800 の窓。docs/epsilon-ui.md の 9.3）', () => {
  for (const scheme of SCHEMES) {
    it(`通して見る画面の悪手の場面（打牌）: 答えたあと、欄をスクロールしなくても、見出しと最初の行が見える（${scheme}）`, { timeout: 120_000 }, async () => {
      const { page, problems, close } = await openReplayOf(undefined, { width: 1280, height: 800, scheme, ...RICH });
      try {
        await page
          .getByRole('group', { name: '悪手の場面へ飛ぶ' })
          .getByRole('button', { name: /^次の悪手へ/ })
          .click();
        await page.locator('.qz[data-state="answering"]').waitFor();
        await answer(page);
        await page.locator('[data-ai="epsilon"]').waitFor();
        const geometry = await epsilonPanelGeometry(page);
        console.log(`[9.3] 通して見る画面 ${scheme}: ${JSON.stringify(geometry)}`);
        expect(geometry.scrollTop).toBe(0);
        expect(geometry.rows).toBeGreaterThan(0);
        expect(epsilonVisible(geometry), JSON.stringify(geometry)).toBe(true);
        // Mortal の打牌の評価は手牌の上の棒で、この欄に一覧は無い。Epsilon は、判定のすぐ下（「自分の答え」の前）
        const order = await panelOrder(page);
        expect(order.hasMortalList).toBe(false);
        expect(order.epsilonBeforeMine).toBe(true);
        expect(problems).toEqual([]);
      } finally {
        await close();
      }
    });
  }

  it('今日の出題の答える前の 4 問（5 行目は、豊富な場面では答え済み）: 答えたあと、Mortal の一覧がこの欄にあるときは Mortal が先。打牌は、見出しと最初の行が、スクロールせずに見える', { timeout: 300_000 }, async () => {
    const seen: string[] = [];
    for (let row = 1; row <= DAILY.length - 1; row += 1) {
      const { page, problems, close } = await openQuiz(undefined, { height: 800, row, ...RICH });
      try {
        await answer(page);
        await page.locator('[data-ai="epsilon"]').waitFor();
        const geometry = await epsilonPanelGeometry(page);
        const order = await panelOrder(page);
        seen.push(`行${row}: ${JSON.stringify({ ...order, headingMargin: geometry.headingMargin, firstRowMargin: geometry.firstRowMargin })}`);
        expect(order.hasEpsilon, `行${row}`).toBe(true);
        if (order.hasMortalList) expect(order.mortalBeforeEpsilon, `行${row}: Mortal の一覧が先`).toBe(true);
        else {
          expect(order.epsilonBeforeMine, `行${row}: 判定のすぐ下`).toBe(true);
          expect(epsilonVisible(geometry), `行${row} ${JSON.stringify(geometry)}`).toBe(true);
        }
        expect(problems).toEqual([]);
      } finally {
        await close();
      }
    }
    console.log(`[9.3] 今日の出題: ${seen.join(' / ')}`);
  });
});

// ---- 画面（半荘のページの数の帯。docs/epsilon-ui.md の 5 章）----

const ENGINE_OK = { available: true, engineDir: 'C:\\engine', source: 'env' as const, model: { id: 'epsilon-prism', revision: 'v760', displayName: 'Epsilon-Prism', version: 'v760' }, reason: null };

/** 帯の欄（段階・Mortal の 3 つ・Epsilon・迷い）の、ラベルと値の文字。 */
const stripCells = (page: Page) =>
  page.evaluate(() =>
    Array.from(document.querySelectorAll('.session-strip .ms-cell')).map((cell) => (cell.textContent ?? '').replace(/\s+/g, ' ').trim()),
  );

/** 半荘のページの、AI の答えを出さない検査（hanchan.browser.test.ts の「U-1」と同じ 2 つの調べ方）。 */
const hanchanScan = (page: Page) =>
  page.evaluate(() => {
    const html = document.body.innerHTML
      .replace(/ src="[^"]*"/g, '')
      .replace(/<p class="tbl-note fit"[\s\S]*?<\/p>/g, '')
      .replace(/<div class="head-metrics">[\s\S]*?<\/div>/g, '')
      .replace(/<span class="infotip-pop"[^>]*>AI（Mortal）と比べた数です[\s\S]*?<\/span>/g, '');
    const attrs = Array.from(document.querySelectorAll('*')).flatMap((el) => el.getAttributeNames());
    return {
      dataAi: /data-ai/i.test(html) || attrs.some((a) => /^data-ai/i.test(a)),
      probability: /\d\s*[%％]|確率|順位|probab|\bprob\b|q_value/i.test(html),
    };
  });

describe('F26 半荘のページの帯（実ブラウザ）', () => {
  it('結果がある: Mortal の 3 つのあとに Epsilon 一致率・Epsilon 悪手率。説明は別のアイコン。AI を隠さない検査（data-ai・確率の文字）に引っかからない（説明を開いても）', { timeout: 90_000 }, async () => {
    const { page, problems, close } = await openFx4Page({ results: READY, status: ENGINE_OK });
    try {
      await page.getByRole('button', { name: 'Epsilon 一致率・悪手率の説明' }).waitFor();
      expect(await stripCells(page)).toEqual([
        expect.stringMatching(/^段階・Rating /),
        'AI 一致率 88.6%',
        '類似度 93.0',
        '悪手率 7.1%',
        'Epsilon 一致率 75.7%',
        'Epsilon 悪手率 5.7%',
        '迷い 1',
      ]);
      expect(await hanchanScan(page)).toEqual({ dataAi: false, probability: false });
      // 説明を開く（本文の下に描かれる重なりも、検査の対象）
      await page.getByRole('button', { name: 'Epsilon 一致率・悪手率の説明' }).click();
      const pop = page.getByRole('tooltip').filter({ hasText: 'Epsilon-Prism（v760）と比べた数です' });
      await pop.waitFor();
      expect(await pop.textContent()).toBe(
        'Epsilon-Prism（v760）と比べた数です。一致率は、自分の判断のうち、Epsilon の最善と同じだった割合（53/70）。悪手率は、実戦の手の損失が 0.005 以上だった判断の割合（4/70）。損失は、最善の手と比べた、着順の価値の差です。',
      );
      expect(await hanchanScan(page)).toEqual({ dataAi: false, probability: false });
      // div.head-metrics は class だけで、中に div が無い（検査が最初の </div> までを外すため）
      expect(
        await page.evaluate(() => {
          const box = document.querySelector('.head-metrics') as HTMLElement;
          return { attrs: box.getAttributeNames(), divs: box.querySelectorAll('div').length };
        }),
      ).toEqual({ attrs: ['class'], divs: 0 });
      // 1280px（サイドバーあり）では、7 つの欄が 1 行に並ぶ
      const tops = await page.evaluate(() => Array.from(document.querySelectorAll('.session-strip .ms-cell')).map((cell) => Math.round(cell.getBoundingClientRect().top)));
      expect(new Set(tops).size).toBe(1);
      expect(problems).toEqual([]);
    } finally {
      await close();
    }
  });

  it('結果が無いときの状態: 解析する（この半荘だけを頼む）→ 解析中 → 失敗ともう一度。使えないときは何も足さない', { timeout: 90_000 }, async () => {
    const waiting = await openFx4Page({ results: {}, status: ENGINE_OK });
    try {
      const { page } = waiting;
      const button = page.getByRole('button', { name: '解析する' });
      await button.waitFor();
      expect((await stripCells(page)).slice(4)).toEqual(['Epsilon 解析する', '迷い 1']);
      expect(await button.getAttribute('class')).toContain('quiet');
      expect(await hanchanScan(page)).toEqual({ dataAi: false, probability: false });
      await button.click();
      const calls = await page.evaluate(() =>
        (window as unknown as { __jrCalls: Array<{ cmd: string; args: unknown }> }).__jrCalls.filter((c) => c.cmd === 'epsilon_analyze'),
      );
      expect(calls).toEqual([{ cmd: 'epsilon_analyze', args: { sessionIds: [FX4.session.id] } }]);
      const emit = (state: string, done: number, total: number, error: string | null) =>
        page.evaluate(
          ([sessionId, st, d, t, err]) =>
            (window as unknown as { __jrEmit: (event: string, payload: unknown) => void }).__jrEmit('epsilon-progress', {
              sessionId,
              state: st,
              done: d,
              total: t,
              error: err,
            }),
          [FX4.session.id, state, done, total, error] as const,
        );
      await emit('queued', 0, 1, null);
      await page.waitForFunction(() => document.querySelector('.session-strip')?.textContent?.includes('解析中') === true);
      expect((await stripCells(page))[4]).toBe('Epsilon 解析中');
      await emit('failed', 1, 1, 'java が止まりました');
      const again = page.getByRole('button', { name: 'もう一度' });
      await again.waitFor();
      expect(await again.getAttribute('title')).toBe('java が止まりました');
      expect((await stripCells(page))[4]).toMatch(/^Epsilon 失敗/);
      expect(await hanchanScan(page)).toEqual({ dataAi: false, probability: false });
      await again.click();
      expect(
        await page.evaluate(() => (window as unknown as { __jrCalls: Array<{ cmd: string }> }).__jrCalls.filter((c) => c.cmd === 'epsilon_analyze').length),
      ).toBe(2);
      expect(waiting.problems).toEqual([]);
    } finally {
      await waiting.close();
    }
    for (const status of [{}, { ...ENGINE_OK, auto: false }, { supported: false }]) {
      const none = await openFx4Page({ results: {}, status });
      try {
        await none.page.locator('.session-strip .ms-label', { hasText: 'AI 一致率' }).waitFor();
        await none.page.waitForFunction(() => (window as unknown as { __jrCalls: Array<{ cmd: string }> }).__jrCalls.some((c) => c.cmd === 'epsilon_status'));
        expect((await stripCells(none.page)).map((cell) => cell.split(' ')[0])).toEqual(['段階・Rating', 'AI', '類似度', '悪手率', '迷い']);
        expect(await none.page.locator('.session-strip').getByRole('button').count()).toBe(1);
      } finally {
        await none.close();
      }
    }
  });

  for (const width of [390, 768, 1280]) {
    it(`幅 ${width}px: 帯が窓に収まり、横スクロールが出ない。Epsilon の欄・説明のアイコンは帯の中（ライト・ダーク。段階あり・なし。axe の重大な違反が 0 件）`, { timeout: 180_000 }, async () => {
      for (const scheme of SCHEMES) {
        for (const withoutGrade of [false, true]) {
          const { page, problems, close } = await openFx4Page({ results: READY, status: ENGINE_OK }, { width, scheme });
          try {
            await page.getByRole('button', { name: 'Epsilon 一致率・悪手率の説明' }).waitFor();
            // 段階が無い半荘の並びは、段階の欄を外して確かめる（`:has(> .head-score)` で並びが替わる）
            if (withoutGrade) await page.evaluate(() => document.querySelector('.session-strip .head-score')?.remove());
            const o = await page.evaluate(() => {
              const strip = document.querySelector('.session-strip') as HTMLElement;
              const box = strip.getBoundingClientRect();
              const inside = (el: Element) => {
                const r = el.getBoundingClientRect();
                return r.left >= box.left - 0.5 && r.right <= box.right + 0.5 && r.top >= box.top - 0.5 && r.bottom <= box.bottom + 0.5;
              };
              return {
                scroll: document.documentElement.scrollWidth,
                client: document.documentElement.clientWidth,
                cells: Array.from(strip.querySelectorAll('.ms-cell')).every(inside),
                tips: Array.from(strip.querySelectorAll('.infotip')).every(inside),
                valuesFit: Array.from(strip.querySelectorAll('.ms-cell')).every((cell) => cell.scrollWidth <= cell.clientWidth + 1),
              };
            });
            const name = `@${width} ${scheme}${withoutGrade ? ' 段階なし' : ''}`;
            expect(o.scroll, name).toBeLessThanOrEqual(o.client);
            expect(o.cells, `${name} 欄`).toBe(true);
            expect(o.tips, `${name} 説明のアイコン`).toBe(true);
            expect(o.valuesFit, `${name} 欄の中身`).toBe(true);
            if (!withoutGrade) expect(seriousViolations(await runAxe(page)), name).toEqual([]);
            expect(problems).toEqual([]);
          } finally {
            await close();
          }
        }
      }
    });
  }
});

// ---- 画面（設定のページの「Epsilon の解析」の欄。docs/epsilon-ui.md の 6 章）----

async function openSettings(
  epsilon: Scenario['epsilon'],
  options: { width?: number; scheme?: (typeof SCHEMES)[number]; platform?: unknown } = {},
): Promise<{ page: Page; problems: string[]; group: ReturnType<Page['getByRole']>; close: () => Promise<void> }> {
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
  await page.addInitScript(tauriMockScript(quizScenario(epsilon)));
  await page.goto(new URL('index.html', server.url).toString());
  await loadBundledFonts(page);
  await waitForMainReady(page);
  await ensureSidebar(page);
  await page.getByRole('button', { name: '設定' }).click();
  await page.getByRole('heading', { level: 1, name: '設定' }).waitFor();
  const group = page.getByRole('group', { name: 'Epsilon の解析' });
  await group.waitFor();
  await group.scrollIntoViewIfNeeded();
  return { page, problems, group, close: () => context.close() };
}

describe('F26 設定の「Epsilon の解析」の欄（実ブラウザ）', () => {
  it('使える・使えない・使えない OS の 3 つの状態の 1 行。使えるときは、フォルダ・自動のチェック・まとめての解析が出る', { timeout: 90_000 }, async () => {
    const usable = await openSettings({ status: ENGINE_OK });
    try {
      expect(await usable.group.textContent()).toContain('使えます: Epsilon-Prism v760（環境変数）');
      expect(await usable.group.getByRole('checkbox', { name: '取り込んだら Epsilon で解析する' }).isChecked()).toBe(true);
      expect(await usable.group.getByRole('button', { name: '結果の無い半荘を解析する' }).isEnabled()).toBe(true);
      expect(usable.problems).toEqual([]);
    } finally {
      await usable.close();
    }
    const missing = await openSettings({});
    try {
      expect(await missing.group.textContent()).toContain('使えません: Epsilon の解析エンジンが見つかりません');
      expect(await missing.group.getByRole('button', { name: '結果の無い半荘を解析する' }).isDisabled()).toBe(true);
      expect(await missing.group.getByRole('button', { name: 'フォルダを選ぶ' }).isEnabled()).toBe(true);
    } finally {
      await missing.close();
    }
    // Windows と macOS は使える（2026-12-09 から Mac も）。使えない OS の 1 行に「Windows だけ」は書かない
    const unsupported = await openSettings({ status: { supported: false, reason: 'この OS では使えません' } });
    try {
      expect(await unsupported.group.textContent()).toContain('この OS では使えません');
      expect(await unsupported.group.textContent()).not.toContain('Windows だけ');
      expect(await unsupported.group.getByRole('checkbox').count()).toBe(0);
    } finally {
      await unsupported.close();
    }
  });

  it('まとめての解析: 名前を渡さずに頼み、返り値の数を出す。解析中は進み具合と止めるが出る', { timeout: 90_000 }, async () => {
    const { page, group, problems, close } = await openSettings({ results: READY, status: ENGINE_OK });
    try {
      await group.getByRole('button', { name: '結果の無い半荘を解析する' }).click();
      await group.getByText(/^足した \d+・解析済み \d+・結果を取り込む前 \d+$/).waitFor();
      const calls = await page.evaluate(() =>
        (window as unknown as { __jrCalls: Array<{ cmd: string; args: unknown }> }).__jrCalls.filter((c) => c.cmd === 'epsilon_analyze'),
      );
      expect(calls).toEqual([{ cmd: 'epsilon_analyze', args: { sessionIds: null } }]);
      // 3 つの半荘: 結果のある FX-4（解析済み）、結果の無い 1 つ（足した）、結果を取り込んでいない 1 つ
      expect(await group.getByText(/^足した/).textContent()).toBe('足した 1・解析済み 1・結果を取り込む前 1');
      // 待ちに入ったので、「解析中」と「止める」が出て、解析のボタンは押せない。止めると消える
      await group.getByRole('button', { name: '止める' }).waitFor();
      expect(await group.getByRole('button', { name: '結果の無い半荘を解析する' }).isDisabled()).toBe(true);
      await group.getByRole('button', { name: '止める' }).click();
      await group.getByRole('button', { name: '止める' }).waitFor({ state: 'detached' });
      expect(await group.getByRole('button', { name: '結果の無い半荘を解析する' }).isEnabled()).toBe(true);
      expect(problems).toEqual([]);
    } finally {
      await close();
    }
  });

  for (const width of [390, 768, 1280]) {
    it(`幅 ${width}px: 欄が窓に収まり、横スクロールが出ない。axe の重大な違反が 0 件（ライト・ダーク。使える・使えない）`, { timeout: 180_000 }, async () => {
      for (const scheme of SCHEMES) {
        for (const epsilon of [{ status: ENGINE_OK }, {}] as const) {
          const { page, group, problems, close } = await openSettings(epsilon, { width, scheme });
          try {
            const o = await page.evaluate(() => {
              const box = document.querySelector('[aria-labelledby="epsilon-title"]')?.getBoundingClientRect();
              return {
                scroll: document.documentElement.scrollWidth,
                client: document.documentElement.clientWidth,
                left: box?.left ?? 0,
                right: box?.right ?? 0,
              };
            });
            const name = `@${width} ${scheme} ${epsilon.status === undefined ? '使えない' : '使える'}`;
            expect(o.scroll, name).toBeLessThanOrEqual(o.client);
            expect(o.left, `${name} 左`).toBeGreaterThanOrEqual(0);
            expect(o.right, `${name} 右`).toBeLessThanOrEqual(o.client);
            expect(await group.isVisible()).toBe(true);
            expect(seriousViolations(await runAxe(page)), name).toEqual([]);
            expect(problems).toEqual([]);
          } finally {
            await close();
          }
        }
      }
    });
  }
});

// ---- 画面（設定のページの「判定に使う AI」と「モデル」。docs/epsilon-ui.md の 10 章。確認シート 19 回目 R19-5・R19-6 で承認）----

const PRISM = { id: 'epsilon-prism', revision: 'v760', displayName: 'Epsilon-Prism', version: 'v760' };
const NEXT = { id: 'epsilon-prism', revision: 'v800', displayName: 'Epsilon-Prism', version: 'v800' };
const ONE_MODEL = { status: { ...ENGINE_OK, models: [PRISM], defaultModel: PRISM, modelNote: null } };
const TWO_MODELS = { status: { ...ENGINE_OK, models: [PRISM, NEXT], defaultModel: PRISM, modelNote: null } };

/** 偽物が受けた命令の呼び出し（命令の名前で絞る）。 */
const callsOf = (page: Page, cmd: string) =>
  page.evaluate(
    (name) => (window as unknown as { __jrCalls: Array<{ cmd: string; args: unknown }> }).__jrCalls.filter((c) => c.cmd === name).map((c) => c.args),
    cmd,
  );

describe('R19 設定の「判定に使う AI」と「モデル」（実ブラウザ）', () => {
  it('モデルが 1 つ: 使っているモデルを文字で出し、選ぶボタンは出ない。「判定に使う AI」の 2 択は、Mortal が選ばれている', { timeout: 90_000 }, async () => {
    const { group, problems, close } = await openSettings(ONE_MODEL);
    try {
      const row = group.getByRole('group', { name: 'モデル' });
      expect((await row.textContent())?.replace(/\s+/g, ' ').trim()).toBe('モデルEpsilon-Prism v760');
      expect(await row.getByRole('button').count()).toBe(0);
      const choices = group.getByRole('group', { name: '判定に使う AI' });
      expect(await choices.getByRole('radio').count()).toBe(2);
      expect(await choices.getByRole('radio', { name: /^Mortal（Epsilon/ }).isChecked()).toBe(true);
      expect(await choices.getByRole('radio', { name: /^Epsilon（Mortal/ }).isEnabled()).toBe(true);
      expect(problems).toEqual([]);
    } finally {
      await close();
    }
  });

  it('モデルが 2 つ: 選ぶボタンが出て、開くと 2 つ並ぶ。既定でないほうを選ぶと、設定 epsilon_model に「モデル@版」を保存する', { timeout: 90_000 }, async () => {
    const { page, group, problems, close } = await openSettings(TWO_MODELS);
    try {
      const button = group.getByRole('button', { name: 'モデル Epsilon-Prism v760' });
      expect(await button.textContent()).toBe('Epsilon-Prism v760');
      await button.click();
      const menu = page.getByRole('menu', { name: 'モデル' });
      await menu.waitFor();
      expect(await menu.getByRole('menuitemradio').allTextContents()).toEqual([expect.stringContaining('Epsilon-Prism v760'), 'Epsilon-Prism v800']);
      await menu.getByRole('menuitemradio', { name: 'Epsilon-Prism v800' }).click();
      await page.waitForFunction(() => (window as unknown as { __jrCalls: Array<{ cmd: string }> }).__jrCalls.some((c) => c.cmd === 'set_settings'));
      const saved = (await callsOf(page, 'set_settings')) as Array<{ settings: { epsilon_model?: string | null } }>;
      expect(saved.at(-1)?.settings.epsilon_model).toBe('epsilon-prism@v800');
      expect(problems).toEqual([]);
    } finally {
      await close();
    }
  });

  it('Epsilon を選ぶと、設定 main_ai に epsilon を保存する。使えないときは、2 つとも押せず、理由が出る', { timeout: 90_000 }, async () => {
    const usable = await openSettings(ONE_MODEL);
    try {
      await usable.group.getByRole('radio', { name: /^Epsilon（Mortal/ }).check();
      await usable.page.waitForFunction(() => (window as unknown as { __jrCalls: Array<{ cmd: string }> }).__jrCalls.some((c) => c.cmd === 'set_settings'));
      const saved = (await callsOf(usable.page, 'set_settings')) as Array<{ settings: { main_ai?: string } }>;
      expect(saved.at(-1)?.settings.main_ai).toBe('epsilon');
      expect(usable.problems).toEqual([]);
    } finally {
      await usable.close();
    }
    const missing = await openSettings({});
    try {
      const choices = missing.group.getByRole('group', { name: '判定に使う AI' });
      for (const radio of await choices.getByRole('radio').all()) expect(await radio.isDisabled()).toBe(true);
      expect(await choices.textContent()).toContain('Epsilon の解析エンジンが使えないので、選べません。（Epsilon の解析エンジンが見つかりません）');
      expect(await missing.group.getByRole('group', { name: 'モデル' }).count()).toBe(0);
    } finally {
      await missing.close();
    }
  });

  for (const width of [390, 1280]) {
    it(`幅 ${width}px: モデルの行と「判定に使う AI」が窓に収まり、横スクロールが出ない。axe の重大な違反が 0 件（ライト・ダーク。モデル 1 つ・2 つ・戻した理由つき）`, { timeout: 240_000 }, async () => {
      const note = '選んだモデル（old-model@v1）はエンジンの一覧に無いので、既定の Epsilon-Prism v760 を使います';
      const variants = [ONE_MODEL, TWO_MODELS, { status: { ...TWO_MODELS.status, modelNote: note } }];
      for (const scheme of SCHEMES) {
        for (const epsilon of variants) {
          const { page, group, problems, close } = await openSettings(epsilon, { width, scheme });
          try {
            const o = await page.evaluate(() => {
              const box = document.querySelector('[aria-labelledby="epsilon-title"]') as HTMLElement;
              const inside = (el: Element) => {
                const r = el.getBoundingClientRect();
                const b = box.getBoundingClientRect();
                return r.left >= b.left - 0.5 && r.right <= b.right + 0.5;
              };
              return {
                scroll: document.documentElement.scrollWidth,
                client: document.documentElement.clientWidth,
                rowInside: Array.from(box.querySelectorAll('.eps-model, .eps-model > *, .eps-sub, .eps-sub .pill')).every(inside),
              };
            });
            const name = `@${width} ${scheme} ${epsilon.status.modelNote ?? (epsilon.status.models.length > 1 ? '2 つ' : '1 つ')}`;
            expect(o.scroll, name).toBeLessThanOrEqual(o.client);
            expect(o.rowInside, `${name} 欄の中`).toBe(true);
            expect(await group.getByRole('group', { name: 'モデル' }).isVisible()).toBe(true);
            expect(seriousViolations(await runAxe(page)), name).toEqual([]);
            expect(problems).toEqual([]);
          } finally {
            await close();
          }
        }
      }
    });
  }
});
