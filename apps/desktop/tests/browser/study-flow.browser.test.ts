// @vitest-environment node
/**
 * 実ブラウザで、リーチの出題（U-61）・続けて解く（U-62）・僅差の局面だけを解く（U-63）を検査する。
 * jsdom の試験（src/main/study の QuizScreen.test・StudyFlow.test）と同じふるまいを、実際の描画・キー・時計で確かめる。
 *
 * - U-61: リーチの判断の問題。手牌を押すとダマ。「リーチ」（aria-pressed）を押すと宣言牌を選ぶ段で、宣言牌の候補に無い牌は押せない（disabled）。
 *   もう一度押すとダマに戻る。宣言牌の局面が無い問題は「リーチ」だけで答えが決まり、答え合わせに 1 行の理由が出る。答え合わせに
 *   「リーチ x%・ダマ y%」が出る。前の形で保存した答え（ボタン「リーチ」）は、今までどおり開く。答える前は、`data-ai` を持つ要素が無い（U-1）
 * - U-62: 今日の組を全部答えると「もう N 問」と「解き直しを先に解く（N問）」が出る（N が 0 のボタンは出ない）。「もう N 問」で分母が増え、
 *   画面を読み直しても残る。「先に解く」は、期限が明日以降で、今日答えていない問題だけを、期限の近い順に出す
 * - U-63: 「僅差の局面だけを解く（試し）」で一覧が開き、答え合わせに「2位は1位の 0.xx 倍」が出る。設定「僅差の局面」を替えると、一覧の数が変わる
 * - どの状態も: 幅 390・1280px で横スクロールが出ない。axe の重大な違反が 0 件（ライト・ダーク）。Tab ですべての操作に届く。外へ通信しない。
 *   画面の誤り（pageerror・console.error）が無い
 */
import { importReportText, keyOfDecision, listCloseCallProblems, listProblems, type Decision, type ImportedGame } from '@jantama/engine';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { REPORT_TEXTS, local, seedSession } from '../fake-sessions';
import { fx4Ocr, fx4Session } from '../import-fixtures';
import {
  TINY_PNG,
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
  type Scenario,
  loadBundledFonts,
} from './harness';

const SCHEMES = ['light', 'dark'] as const;
type Scheme = (typeof SCHEMES)[number];

/** 試験の「いま」: 2026 年 10 月 9 日 22:00。 */
const NOW = new Date(2026, 9, 9, 22, 0, 0);
/** 今日の昼（今日答えた答えの時刻）と、ずっと前（今日答えていない答えの時刻）。 */
const NOON = local(2026, 10, 9, 12, 0, 0);
const LONG_AGO = local(2026, 10, 1, 12, 0, 0);
const TODAY = '2026-10-09';

const FX4_ID = '20261009-190953';
const FX1A_ID = '20261009-171200';
/** リーチの問題を持つ半荘（FX-1 d。エンジンの試験の 002c）。 */
const FX1D_ID = '20261009-150000';

const baseState = { status: 'idle', session_id: null, mark_count: 0, ratings: [], next_hand: 1, can_undo: false, error: null };
const baseSettings = {
  trigger: { kind: 'mouse_x1' },
  orientation: 'vertical',
  widget_position: null,
  sound: true,
  capture_keywords: ['雀魂', 'Mahjong Soul'],
  data_dir: 'C:\\Users\\someone\\JantamaReviewerData',
  daily_count: 5,
  close_call_ratio: 0.25,
  highlight_dora: false,
};

function importOk(text: string): ImportedGame {
  const imported = importReportText(text);
  if (!imported.ok) throw new Error('固定データを読めません');
  return imported.value;
}

const fx4Game = importOk(REPORT_TEXTS.fx4);
const fx1aGame = importOk(REPORT_TEXTS.fx1a);
const fx1dGame = importOk(REPORT_TEXTS.fx1d);

/** リーチの判断を、局の位置と局の中の番号で探して、判断の鍵にする。 */
function riichiKey(position: number, entryIndex: number): string {
  const found = fx1dGame.decisions.find((d: Decision) => d.kind === 'riichi' && d.kyokuPosition === position && d.entryIndex === entryIndex);
  if (found === undefined) throw new Error(`リーチの判断が見つかりません: ${position}/${entryIndex}`);
  return keyOfDecision(found);
}

/** 002c の南…（位置 3）の 5巡目。リーチ 99.5%・宣言牌の局面あり（8m 84.9%・5m 15.1%）。実戦はリーチ（宣言牌 8m）。 */
const WITH_DECLARATION = { session_id: FX1D_ID, decision_key: riichiKey(3, 5) };
/** 位置 2 の 8巡目。リーチ 0.17%・ダマの 1位は 7s。宣言牌の局面は無い。実戦はダマ。 */
const DAMA_BEST = { session_id: FX1D_ID, decision_key: riichiKey(2, 13) };
/** 位置 2 の 9巡目。リーチ 50.7%・ダマ 49.3%。宣言牌の局面は無い。実戦はダマ。 */
const COINFLIP = { session_id: FX1D_ID, decision_key: riichiKey(2, 14) };
/** f9da の位置 1 の 10巡目。実戦はリーチ。宣言牌の局面は無い（宣言牌の選択肢が 1 つだけ）。 */
const REACH_NO_DECLARATION = { session_id: FX1A_ID, decision_key: 'k1h0e10' };

/** FX-4 の今日の組（細かいミス（迷い 2）が先頭、あとは迷いの順）。 */
const FX4_DAILY = ['k1h0e12', 'k0h0e4', 'k1h1e7', 'k1h1e10', 'k2h1e6'].map((decision_key) => ({ session_id: FX4_ID, decision_key }));

function sessions() {
  return [
    fx4Session(FX4_ID, local(2026, 10, 9, 19, 9), { report_path: `C:\\data\\games\\${FX4_ID}\\report.json`, ocr: fx4Ocr() }),
    seedSession(local(2026, 10, 9, 17, 12), { id: FX1A_ID, report: 'fx1a' }).session,
    seedSession(local(2026, 10, 9, 15, 0), { id: FX1D_ID, report: 'fx1d' }).session,
  ];
}

/** 保存してある答え 1 行（前に書いた理由。足りない欄は、無難な値）。 */
function savedAnswer(id: number, ref: { session_id: string; decision_key: string }, patch: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    session_id: ref.session_id,
    decision_key: ref.decision_key,
    mode: 'quiz',
    shown_at: LONG_AGO,
    answered_at: LONG_AGO + id,
    choice: { type: 'dahai', tile: '1m' },
    reason: '前に書いた理由',
    duration_ms: 1000,
    reselect_count: 0,
    correct: false,
    causes: [],
    principle: '',
    maka_move: null,
    interval_days: 1,
    due_date: '2026-10-10',
    ...patch,
  };
}

/** 試験の場面の上書き（設定は、足りない項目だけ渡せる）。 */
type Overrides = Omit<Partial<Scenario>, 'settings'> & { settings?: Record<string, unknown> };

function scenario(overrides: Overrides = {}): Scenario {
  const { settings, ...rest } = overrides;
  return {
    label: 'main',
    state: baseState,
    settings: { ...baseSettings, ...settings },
    inputStatus: null,
    sessions: sessions(),
    reports: { [FX4_ID]: REPORT_TEXTS.fx4, [FX1A_ID]: REPORT_TEXTS.fx1a, [FX1D_ID]: REPORT_TEXTS.fx1d },
    thumb: TINY_PNG,
    answers: [],
    ...rest,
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

interface Opened {
  context: BrowserContext;
  page: Page;
  problems: string[];
  external: string[];
}

interface OpenOptions {
  width?: number;
  height?: number;
  scheme?: Scheme;
  scenario?: Scenario;
}

async function open(options: OpenOptions = {}): Promise<Opened> {
  const context = await browser.newContext({
    viewport: { width: options.width ?? 1280, height: options.height ?? 900 },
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
  await page.addInitScript(tauriMockScript(options.scenario ?? scenario()));
  await page.goto(new URL('index.html', server.url).toString());
  await loadBundledFonts(page);
  await waitForMainReady(page);
  // 出題のデータ（半荘の再生・答えの記録・今日の組）が読み終わると、サイドバーに数が出る
  await waitForSidebarCounts(page, 20_000);
  return { context, page, problems, external };
}

const sideButton = (page: Page, name: RegExp) => page.getByRole('navigation', { name: 'メイン' }).getByRole('button', { name });

/** 今日の出題の一覧を開く。 */
async function openToday(page: Page): Promise<void> {
  await ensureSidebar(page);
  await sideButton(page, /^今日の出題/).click();
  await page.getByRole('list', { name: '今日の出題' }).waitFor();
}

/** 今日の出題の n 行目（1 から）の問題を開く。 */
async function openRow(page: Page, n: number): Promise<void> {
  await openToday(page);
  await page.getByRole('list', { name: '今日の出題' }).getByRole('button').nth(n - 1).click();
  await page.locator('.qz').waitFor();
}

/** 答えを選んで（打牌は手牌の右端、ほかは 1 つ目のボタン）、理由を書いて、答え合わせまで進める。 */
async function answerCurrent(page: Page): Promise<void> {
  const hand = page.locator('.hand .tile-btn');
  if ((await hand.count()) > 0) await hand.last().click();
  else await page.getByRole('radio').first().click();
  await page.getByLabel('理由（1行）').fill('孤立牌を切って、受け入れを広く');
  await page.getByRole('button', { name: '答え合わせ' }).click();
  await page.locator('#reveal-h').waitFor({ state: 'attached' });
}

async function submit(page: Page, reason = 'リーチの出題の試験'): Promise<void> {
  await page.getByLabel('理由（1行）').fill(reason);
  await page.getByRole('button', { name: '答え合わせ' }).click();
  await page.locator('#reveal-h').waitFor({ state: 'attached' });
}

async function overflow(page: Page) {
  return page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
    body: document.body.scrollWidth,
  }));
}

const dataAiCount = (page: Page) => page.evaluate(() => document.querySelectorAll('[data-ai]').length);
const textOf = (page: Page, selector: string) => page.evaluate((s) => document.querySelector(s)?.textContent ?? null, selector);
const waitImages = (page: Page) => page.waitForFunction(() => Array.from(document.images).every((img) => img.complete));

interface StateDef {
  name: string;
  scenario: Scenario;
  run: (page: Page) => Promise<void>;
}

async function openState(state: StateDef, options: Omit<OpenOptions, 'scenario'> = {}): Promise<Opened> {
  const opened = await open({ ...options, scenario: state.scenario });
  await state.run(opened.page);
  await waitImages(opened.page);
  return opened;
}

/** どの状態も: 幅 390・1280px で横スクロールが出ない。axe の重大な違反が 0 件（ライト・ダーク）。外へ通信せず、画面の誤りも無い。 */
function describeStates(title: string, states: readonly StateDef[]): void {
  describe(title, () => {
    for (const state of states) {
      it(`${state.name}: 幅 390・1280px で横スクロールが出ない。axe の重大な違反が 0 件（ライト・ダーク）。外へ通信しない`, { timeout: 120_000 }, async () => {
        for (const width of [390, 1280]) {
          const { context, page, problems, external } = await openState(state, { width });
          try {
            const o = await overflow(page);
            expect(o.scroll, `${state.name} @${width}`).toBeLessThanOrEqual(o.client);
            expect(o.body, `${state.name} @${width} body`).toBeLessThanOrEqual(o.client);
            for (const scheme of SCHEMES) {
              const themed = scheme === 'light' ? { context, page } : await openState(state, { width, scheme });
              try {
                expect(seriousViolations(await runAxe(themed.page)), `${state.name} @${width} ${scheme}`).toEqual([]);
              } finally {
                if (scheme !== 'light') await themed.context.close();
              }
            }
            expect(problems).toEqual([]);
            expect(external).toEqual([]);
          } finally {
            await context.close();
          }
        }
      });
    }
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// U-61 リーチの出題
// ---------------------------------------------------------------------------------------------------------------------

/** 今日の組に、リーチの問題だけを入れた状態（1 行目: 宣言牌の局面あり、2: ダマが大きい、3: 宣言牌の局面なし・実戦ダマ、4: 宣言牌の局面なし・実戦リーチ）。 */
function riichiScenario(extra: Overrides = {}): Scenario {
  return scenario({ dailySets: { [TODAY]: [WITH_DECLARATION, DAMA_BEST, COINFLIP, REACH_NO_DECLARATION] }, ...extra });
}

/** 「リーチ」の切り替えボタン（aria-pressed）。 */
const toggle = (page: Page) => page.getByRole('button', { name: 'リーチ', exact: true });
const handTiles = (page: Page) => page.locator('.hand .tile-btn');
const enabledTiles = (page: Page) => page.locator('.hand .tile-btn:not([disabled])');

/** 手牌の牌を、読み上げの名前（例: 八萬）で押す。 */
async function pressTile(page: Page, name: string): Promise<void> {
  await page.locator(`.hand .tile-btn[aria-label^="${name}"]`).first().click();
}

const RIICHI_LINE = /^リーチ [<\d.]+%・ダマ [<\d.]+%$/;
const ROVING = '.hand .tile-btn, [role="radio"], [role="tab"]';

describe('U-61: リーチの出題（手牌を押すとダマ、「リーチ」を押すと宣言牌を選ぶ）', () => {
  it('答える前: 「リーチ」の切り替えは 1 つだけ（aria-pressed は false）。手牌は全部押せる。AI の情報（data-ai・確率の文字）は DOM に無い（U-1）', { timeout: 60_000 }, async () => {
    const { context, page, problems, external } = await open({ scenario: riichiScenario() });
    try {
      await openRow(page, 1);
      await page.locator('.qz[data-state="answering"]').waitFor();
      expect(await toggle(page).getAttribute('aria-pressed')).toBe('false');
      expect(await page.getByRole('radio').count()).toBe(0);
      expect(await page.getByRole('button', { name: 'しない' }).count()).toBe(0);
      expect(await handTiles(page).count()).toBe(14);
      expect(await page.locator('.hand .tile-btn[disabled]').count()).toBe(0);
      expect(await textOf(page, '#gate')).toBe('切る牌を選ぶか、「リーチ」を押すと押せます');
      expect(await page.getByRole('button', { name: '答え合わせ' }).isDisabled()).toBe(true);
      // 実戦の行動は、リーチ（宣言牌つき）
      expect(await page.locator('.q-chips .q-chip').allTextContents()).toContain('実戦：リーチ（打8m）');
      // U-1
      expect(await dataAiCount(page)).toBe(0);
      expect(await page.evaluate(() => ({ pct: /\d\s*%|Mortal/.test(document.body.textContent ?? ''), html: /data-ai|data-mark|data-ring/.test(document.body.innerHTML) }))).toEqual({
        pct: false,
        html: false,
      });
      expect(problems).toEqual([]);
      expect(external).toEqual([]);
    } finally {
      await context.close();
    }
  });

  it('手牌を押すとダマの答え。答え合わせに「リーチ x%・ダマ y%」の 1 行と、手牌の上のダマの棒、実戦がリーチなので宣言牌の候補が出る', { timeout: 60_000 }, async () => {
    const { context, page, problems } = await open({ scenario: riichiScenario() });
    try {
      await openRow(page, 1);
      await pressTile(page, '八萬');
      expect(await textOf(page, '.pick')).toBe('打8m');
      expect(await toggle(page).getAttribute('aria-pressed')).toBe('false');
      expect(await textOf(page, '#gate')).toBe('AIの評価が出ます。出したあとは答えを変えられません');
      await submit(page, 'ダマで十分');
      expect(await textOf(page, '[data-ai="riichi-line"]')).toMatch(RIICHI_LINE);
      expect(await textOf(page, '[data-ai="riichi-line"]')).toBe('リーチ 99.5%・ダマ 0.5%');
      expect(await page.locator('[data-ai="verdict"]').getAttribute('data-result')).toBe('ng');
      expect(await page.locator('.hand [data-ai="bar"]').count()).toBe(14);
      expect(await page.getByText('リーチしたときの宣言牌の候補').count()).toBe(1);
      expect(await textOf(page, '.what')).toBe('自分打8m');
      expect(problems).toEqual([]);
    } finally {
      await context.close();
    }
  });

  it('「リーチ」（aria-pressed）を押すと宣言牌を選ぶ段: 宣言牌の候補に無い牌は押せない（disabled・薄い）。もう一度押すとダマに戻って、全部押せる', { timeout: 60_000 }, async () => {
    const { context, page, problems } = await open({ scenario: riichiScenario() });
    try {
      await openRow(page, 1);
      await toggle(page).click();
      expect(await toggle(page).getAttribute('aria-pressed')).toBe('true');
      expect(await textOf(page, '#gate')).toBe('宣言牌を選ぶと押せます');
      expect(await textOf(page, '.pick')).toBe('宣言牌を選んでください');
      const enabled = await enabledTiles(page).count();
      expect(enabled).toBeGreaterThanOrEqual(1);
      expect(enabled).toBeLessThan(14);
      for (const label of await enabledTiles(page).evaluateAll((all) => all.map((b) => b.getAttribute('aria-label') ?? ''))) expect(label).toMatch(/^(八萬|五萬)/);
      // 押せない牌は、disabled で、薄く出す印（data-off）も付く。描かれた透明度も下がっている
      const off = await page.locator('.hand .tile-btn[disabled]').evaluateAll((all) =>
        all.map((b) => ({ off: b.getAttribute('data-off'), opacity: getComputedStyle(b).opacity })),
      );
      expect(off.length).toBe(14 - enabled);
      for (const tile of off) {
        expect(tile.off).toBe('1');
        expect(Number(tile.opacity)).toBeLessThan(1);
      }
      // Tab の止まり場所は、押せる牌の中に 1 つ
      expect(await page.locator('.hand .tile-btn:not([disabled])[tabindex="0"]').count()).toBe(1);
      // 押せない牌を押しても、答えは決まらない
      await page.locator('.hand .tile-btn[disabled]').first().click({ force: true });
      expect(await page.getByRole('button', { name: '答え合わせ' }).isDisabled()).toBe(true);
      // もう一度押すと、ダマに戻る
      await toggle(page).click();
      expect(await toggle(page).getAttribute('aria-pressed')).toBe('false');
      expect(await page.locator('.hand .tile-btn[disabled]').count()).toBe(0);
      expect(await textOf(page, '#gate')).toBe('切る牌を選ぶか、「リーチ」を押すと押せます');
      expect(problems).toEqual([]);
    } finally {
      await context.close();
    }
  });

  it('宣言牌を選んで答える: ダマで選んだあと「リーチ」で宣言牌（八萬）を選ぶと「リーチ 打8m」。一発正解ではない（選び直したため）が、リーチが大きい側で宣言牌も 1位なので正解', { timeout: 60_000 }, async () => {
    const { context, page, problems } = await open({ scenario: riichiScenario() });
    try {
      await openRow(page, 1);
      await pressTile(page, '五萬');
      await toggle(page).click();
      await pressTile(page, '八萬');
      expect(await textOf(page, '.pick')).toBe('リーチ 打8m');
      await submit(page, '良形の聴牌');
      expect(await page.locator('[data-ai="verdict"]').getAttribute('data-result')).toBe('ok');
      expect(await textOf(page, '.what')).toBe('自分リーチ（打8m）');
      expect(await textOf(page, '[data-ai="riichi-line"]')).toMatch(RIICHI_LINE);
      // 保存した答えの形: リーチの宣言牌つき
      const saved = await page.evaluate(
        () => (window as unknown as { __jrCalls: Array<{ cmd: string; args: { answer?: { choice: unknown; correct: boolean; reselect_count: number } } }> }).__jrCalls.filter((c) => c.cmd === 'record_answer').map((c) => c.args.answer),
      );
      expect(saved).toHaveLength(1);
      expect(saved[0]).toMatchObject({ choice: { type: 'riichi', tile: '8m' }, correct: true, reselect_count: 1 });
      expect(problems).toEqual([]);
    } finally {
      await context.close();
    }
  });

  it('宣言牌の局面が無い問題（実戦はダマ）: 「リーチ」だけで答えが決まる。答え合わせに「リーチ 50.7%・ダマ 49.3%」と、宣言牌の AI の評価が無いわけの 1 行', { timeout: 60_000 }, async () => {
    const { context, page, problems } = await open({ scenario: riichiScenario() });
    try {
      await openRow(page, 3);
      expect(await textOf(page, '#gate')).toBe('切る牌を選ぶか、「リーチ」を押すと押せます');
      await toggle(page).click();
      expect(await toggle(page).getAttribute('aria-pressed')).toBe('true');
      expect(await textOf(page, '.pick')).toBe('リーチ');
      // 牌は選ばなくても、答え合わせが押せる。手牌も押せる
      expect(await page.getByRole('button', { name: '答え合わせ' }).isEnabled()).toBe(true);
      expect(await page.locator('.hand .tile-btn[disabled]').count()).toBe(0);
      await submit(page, '五分五分ならリーチ');
      expect(await textOf(page, '[data-ai="riichi-line"]')).toBe('リーチ 50.7%・ダマ 49.3%');
      expect(await textOf(page, '[data-ai="riichi-note"]')).toBe('実戦ではリーチしなかったので、宣言牌の AI の評価はありません。');
      expect(await textOf(page, '.what')).toBe('自分リーチ');
      expect(await page.locator('[data-ai="verdict"]').getAttribute('data-result')).toBe('ok');
      expect(problems).toEqual([]);
    } finally {
      await context.close();
    }
  });

  it('実戦でリーチしたが宣言牌の局面が牌譜に無い問題: 一言は「宣言牌の選択肢が 1 つだけだった」こと', { timeout: 60_000 }, async () => {
    const { context, page, problems } = await open({ scenario: riichiScenario() });
    try {
      await openRow(page, 4);
      expect(await page.locator('.q-chips .q-chip').allTextContents()).toContain('実戦：リーチ');
      await toggle(page).click();
      await submit(page);
      expect(await textOf(page, '[data-ai="riichi-note"]')).toBe('実戦では宣言牌の選択肢が 1 つだけだったので、宣言牌の AI の評価はありません。');
      expect(problems).toEqual([]);
    } finally {
      await context.close();
    }
  });

  it('ダマが大きい側の問題: ダマの候補の 1位（七索）を切れば正解。宣言牌の候補・宣言牌の一言は出ない', { timeout: 60_000 }, async () => {
    const { context, page } = await open({ scenario: riichiScenario() });
    try {
      await openRow(page, 2);
      await pressTile(page, '七索');
      await submit(page);
      expect(await textOf(page, '[data-ai="riichi-line"]')).toBe('リーチ 0.2%・ダマ 99.8%');
      expect(await page.getByText('リーチしたときの宣言牌の候補').count()).toBe(0);
      expect(await page.locator('[data-ai="riichi-note"]').count()).toBe(0);
      expect(await page.locator('[data-ai="verdict"]').getAttribute('data-result')).toBe('ok');
    } finally {
      await context.close();
    }
  });

  it('前の形（ボタン「リーチ」「しない」）で保存した答えは、開くと今までどおり。保存した正誤のまま', { timeout: 60_000 }, async () => {
    for (const [choice, correct, what, result] of [
      [{ type: 'option', id: 'reach' }, true, '自分リーチ', 'ok'],
      [{ type: 'option', id: 'pass' }, false, '自分リーチしない', 'ng'],
    ] as const) {
      const { context, page, problems } = await open({
        scenario: riichiScenario({ answers: [savedAnswer(1, WITH_DECLARATION, { choice, correct, answered_at: NOON, due_date: '2026-10-10' })] }),
      });
      try {
        await openToday(page);
        await page.getByRole('list', { name: '今日の出題' }).getByRole('button').first().click();
        await page.locator('.qz[data-state="revealed"]').waitFor();
        expect(await textOf(page, '.what')).toBe(what);
        expect(await page.locator('[data-ai="verdict"]').getAttribute('data-result')).toBe(result);
        const labels = await page.locator('[data-ai="candidate"] .lab b').allTextContents();
        expect(labels).toEqual(expect.arrayContaining(['リーチ', 'しない']));
        // 新しい形の 1 行は出ない
        expect(await page.locator('[data-ai="riichi-line"]').count()).toBe(0);
        expect(problems).toEqual([]);
      } finally {
        await context.close();
      }
    }
  });

  it('キーボードだけで: 手牌の止まり場所から Tab で「リーチ」に届き、Space で入り、宣言牌を矢印キーと Space で選べる', { timeout: 60_000 }, async () => {
    const { context, page } = await open({ scenario: riichiScenario() });
    try {
      await openRow(page, 1);
      await toggle(page).focus();
      await page.keyboard.press('Space');
      expect(await toggle(page).getAttribute('aria-pressed')).toBe('true');
      // 手牌の止まり場所（押せる牌の 1 つ）へ
      await page.locator('.hand .tile-btn:not([disabled])[tabindex="0"]').focus();
      await page.keyboard.press('Space');
      await expect.poll(() => page.locator('.hand .tile-btn[aria-pressed="true"]').count()).toBe(1);
      expect(await textOf(page, '.pick')).toMatch(/^リーチ 打[58]m$/);
      expect(await page.getByRole('button', { name: '答え合わせ' }).isEnabled()).toBe(true);
      // Enter で「リーチ」を外すと、答えも外れる
      await toggle(page).focus();
      await page.keyboard.press('Enter');
      expect(await toggle(page).getAttribute('aria-pressed')).toBe('false');
      expect(await page.getByRole('button', { name: '答え合わせ' }).isDisabled()).toBe(true);
    } finally {
      await context.close();
    }
  });

  it('Tab ですべての操作に届く（答える前・「リーチ」を押した宣言牌の段・答え合わせのあと）。手牌の止まり場所は 1 つ', { timeout: 90_000 }, async () => {
    for (const run of [
      async (page: Page) => {
        await openRow(page, 1);
      },
      async (page: Page) => {
        await openRow(page, 1);
        await toggle(page).click();
      },
      async (page: Page) => {
        await openRow(page, 3);
        await toggle(page).click();
        await submit(page);
      },
    ]) {
      const { context, page } = await open({ scenario: riichiScenario() });
      try {
        await run(page);
        const reach = await unreachableByTab(page, { roving: ROVING });
        expect(reach.total).toBeGreaterThan(5);
        expect(reach.missed).toEqual([]);
        const stops = await page.evaluate(() => ({
          hand: document.querySelectorAll('.hand .tile-btn:not([disabled])[tabindex="0"]').length,
          handAll: document.querySelectorAll('.hand .tile-btn:not([disabled])').length,
        }));
        if (stops.handAll > 0) expect(stops.hand).toBe(1);
      } finally {
        await context.close();
      }
    }
  });
});

const riichiStates: StateDef[] = [
  { name: 'リーチの出題（答える前）', scenario: riichiScenario(), run: (page) => openRow(page, 1) },
  {
    name: 'リーチの出題（「リーチ」を押した。宣言牌を選ぶ段）',
    scenario: riichiScenario(),
    run: async (page) => {
      await openRow(page, 1);
      await toggle(page).click();
    },
  },
  {
    name: 'リーチの出題（ダマで答えた。答え合わせのあと）',
    scenario: riichiScenario(),
    run: async (page) => {
      await openRow(page, 1);
      await pressTile(page, '八萬');
      await submit(page);
    },
  },
  {
    name: 'リーチの出題（宣言牌つきのリーチで答えた。答え合わせのあと）',
    scenario: riichiScenario(),
    run: async (page) => {
      await openRow(page, 1);
      await toggle(page).click();
      await pressTile(page, '八萬');
      await submit(page);
    },
  },
  {
    name: 'リーチの出題（宣言牌の局面が無い。リーチで答えた。一言が出る）',
    scenario: riichiScenario(),
    run: async (page) => {
      await openRow(page, 3);
      await toggle(page).click();
      await submit(page);
    },
  },
  {
    name: 'リーチの出題（前の形で保存した答えを開いた）',
    scenario: riichiScenario({ answers: [savedAnswer(1, WITH_DECLARATION, { choice: { type: 'option', id: 'reach' }, correct: true, answered_at: NOON })] }),
    run: async (page) => {
      await openToday(page);
      await page.getByRole('list', { name: '今日の出題' }).getByRole('button').first().click();
      await page.locator('.qz[data-state="revealed"]').waitFor();
    },
  },
];

describeStates('U-61・U-4・U-5・U-6: リーチの出題の各状態の、幅・アクセシビリティ・テーマ', riichiStates);

// ---------------------------------------------------------------------------------------------------------------------
// U-62 続けて解く
// ---------------------------------------------------------------------------------------------------------------------

/** f9da の悪手の問題（今日の組に入っていない）の判断の鍵。確率の低い順。 */
const FX1A_BAD = listProblems([{ sessionId: FX1A_ID, startedMs: local(2026, 10, 9, 17, 12), game: fx1aGame, markKeys: [] }])
  .filter((problem) => problem.kind === 'disagreement')
  .map((problem) => ({ session_id: FX1A_ID, decision_key: problem.key }));

/** 今日の組を全部、今日のうちに答えた記録（期限は明日）。 */
const todaysAnswers = () => FX4_DAILY.map((ref, index) => savedAnswer(index + 1, ref, { answered_at: NOON + index, due_date: '2026-10-10' }));

/**
 * 組は全部答えた。f9da の問題を、昔に不正解で答えた記録（期限 10/11・10/10・10/13）と、今日答えた記録（期限 10/12。出ない）、
 * 期限が今日の記録（解き直しの側）を足す。先に解く問題は 3 つで、期限の近い順は 10/10 → 10/11 → 10/13。
 */
function aheadScenario(extra: Overrides = {}): { scenario: Scenario; order: string[] } {
  const [a, b, c, d, e] = FX1A_BAD as [(typeof FX1A_BAD)[number], (typeof FX1A_BAD)[number], (typeof FX1A_BAD)[number], (typeof FX1A_BAD)[number], (typeof FX1A_BAD)[number]];
  const answers = [
    ...todaysAnswers(),
    savedAnswer(11, a, { due_date: '2026-10-11' }),
    savedAnswer(12, b, { due_date: '2026-10-10' }),
    savedAnswer(13, c, { due_date: '2026-10-13' }),
    savedAnswer(14, d, { answered_at: NOON + 99, due_date: '2026-10-12' }),
    savedAnswer(15, e, { due_date: TODAY }),
  ];
  return {
    scenario: scenario({ answers, dailySets: { [TODAY]: FX4_DAILY }, persistStudy: true, ...extra }),
    order: [b.decision_key, a.decision_key, c.decision_key],
  };
}

const moreButton = (page: Page, n: number) => page.getByRole('button', { name: `もう ${n}問`, exact: true });
const nums = (page: Page) => textOf(page, '.nums');

describe('U-62: 続けて解く', () => {
  it('組を全部答えるまでは、「もう N 問」も「解き直しを先に解く」も出ない（出題を始めるボタンが主）', { timeout: 60_000 }, async () => {
    const { context, page, problems } = await open({ scenario: scenario({ dailySets: { [TODAY]: FX4_DAILY }, persistStudy: true }) });
    try {
      await openToday(page);
      expect(await nums(page)).toBe('0 / 5 問を解きました');
      expect(await page.getByRole('button', { name: '出題を始める' }).count()).toBe(1);
      expect(await page.getByRole('button', { name: /^もう \d+問$/ }).count()).toBe(0);
      expect(await page.getByRole('button', { name: /解き直しを先に解く/ }).count()).toBe(0);
      expect(problems).toEqual([]);
    } finally {
      await context.close();
    }
  });

  it('全部答えると、主な「もう 5問」と、副の「解き直しを先に解く（3問）」が出る。先に解く問題が無ければ、後者は出ない', { timeout: 60_000 }, async () => {
    const { scenario: withAhead } = aheadScenario();
    const first = await open({ scenario: withAhead });
    try {
      await openToday(first.page);
      expect(await nums(first.page)).toBe('5 / 5 問を解きました');
      const more = moreButton(first.page, 5);
      expect(await more.getAttribute('class')).toContain('primary');
      const ahead = first.page.getByRole('button', { name: '解き直しを先に解く（3問）', exact: true });
      expect(await ahead.count()).toBe(1);
      expect(await ahead.getAttribute('class')).not.toContain('primary');
      // 主なボタンは 1 つだけ。サイドバーの解き直しの数は、今日が期限の問題だけ（先に解く問題は数えない）
      expect(await first.page.locator('.q-top .btn.primary').count()).toBe(1);
      expect(await first.page.locator('nav[aria-label="メイン"] .nav-item', { hasText: '解き直し' }).locator('.count').textContent()).toBe('1');
      expect(first.problems).toEqual([]);
    } finally {
      await first.context.close();
    }
    // 先に解く問題が無い（答えは全部、今日答えたもの）
    const second = await open({ scenario: scenario({ answers: todaysAnswers(), dailySets: { [TODAY]: FX4_DAILY }, persistStudy: true }) });
    try {
      await openToday(second.page);
      expect(await moreButton(second.page, 5).count()).toBe(1);
      expect(await second.page.getByRole('button', { name: /解き直しを先に解く/ }).count()).toBe(0);
    } finally {
      await second.context.close();
    }
  });

  it('残りが無いとき（FX-4 の問題をすべて答えた）は、「もう N 問」も出ない', { timeout: 60_000 }, async () => {
    const problems = listProblems([{ sessionId: FX4_ID, startedMs: local(2026, 10, 9, 19, 9), game: fx4Game, markKeys: ['k0h0e4', 'k1h0e12', 'k1h1e7', 'k1h1e10', 'k2h1e6', null] }]);
    const refs = problems.map((problem) => ({ session_id: FX4_ID, decision_key: problem.key }));
    const answers = refs.map((ref, index) => savedAnswer(index + 1, ref, { answered_at: NOON + index }));
    const { context, page } = await open({
      scenario: scenario({
        sessions: [sessions()[0] as unknown],
        reports: { [FX4_ID]: REPORT_TEXTS.fx4 },
        answers,
        dailySets: { [TODAY]: refs },
        persistStudy: true,
      }),
    });
    try {
      await openToday(page);
      expect(await nums(page)).toBe(`${refs.length} / ${refs.length} 問を解きました`);
      expect(await page.getByRole('button', { name: /^もう \d+問$/ }).count()).toBe(0);
      expect(await page.getByRole('button', { name: /解き直しを先に解く/ }).count()).toBe(0);
      expect(await page.locator('details.qrest').count()).toBe(0);
    } finally {
      await context.close();
    }
  });

  it('「もう 5問」を押すと、組の後ろに足されて進み具合の分母が増える。続きのボタンへキーボードの位置が移る。画面を読み直しても、足したまま', { timeout: 90_000 }, async () => {
    const { scenario: base } = aheadScenario();
    const { context, page, problems } = await open({ scenario: base });
    try {
      await openToday(page);
      expect(await nums(page)).toBe('5 / 5 問を解きました');
      await moreButton(page, 5).click();
      await expect.poll(() => nums(page)).toBe('5 / 10 問を解きました');
      expect(await page.getByRole('list', { name: '今日の出題' }).getByRole('button').count()).toBe(10);
      // 足した問題は、まだ答えていない。続きから（6問目）が主で、「もう N 問」は消える
      const next = page.getByRole('button', { name: '続きから（6問目）' });
      expect(await next.getAttribute('class')).toContain('primary');
      await expect.poll(() => next.evaluate((el) => el === document.activeElement)).toBe(true);
      expect(await page.getByRole('button', { name: /^もう \d+問$/ }).count()).toBe(0);
      // 保存してある組（Rust 側の daily_sets）の後ろに足された呼び出し
      const appended = await page.evaluate(() =>
        (window as unknown as { __jrCalls: Array<{ cmd: string; args: { items?: unknown[] } }> }).__jrCalls.filter((c) => c.cmd === 'append_daily_set').map((c) => c.args.items?.length),
      );
      expect(appended).toEqual([5]);

      // 画面を読み直しても、足したまま（保存してある組と答えは、読み直しで消えない）
      await page.reload();
      await loadBundledFonts(page);
      await waitForMainReady(page);
      await waitForSidebarCounts(page, 20_000);
      await openToday(page);
      expect(await nums(page)).toBe('5 / 10 問を解きました');
      expect(await page.getByRole('list', { name: '今日の出題' }).getByRole('button').count()).toBe(10);
      expect(await page.getByRole('button', { name: '続きから（6問目）' }).count()).toBe(1);
      expect(problems).toEqual([]);
    } finally {
      await context.close();
    }
  });

  it('足した問題を解くと、進み具合が増える（6 / 10）。足した 5 問は、同じ局を隣り合わせない', { timeout: 90_000 }, async () => {
    const { scenario: base } = aheadScenario();
    const { context, page } = await open({ scenario: base });
    try {
      await openToday(page);
      await moreButton(page, 5).click();
      await page.getByRole('button', { name: '続きから（6問目）' }).click();
      await page.locator('.qz').waitFor();
      expect(await textOf(page, '.progress')).toBe('6 / 10');
      await answerCurrent(page);
      await openToday(page);
      expect(await nums(page)).toBe('6 / 10 問を解きました');
      // 足した 5 問の局（行の見出しの局名）が、隣り合っていない
      const kyokus = await page
        .getByRole('list', { name: '今日の出題' })
        .getByRole('button')
        .evaluateAll((rows) => rows.slice(4).map((row) => row.querySelector('.t')?.textContent?.replace(/\s*\d+巡目$/, '') ?? ''));
      expect(kyokus).toHaveLength(6);
      for (let i = 1; i < kyokus.length; i += 1) expect(kyokus[i], `${i}`).not.toBe(kyokus[i - 1]);
    } finally {
      await context.close();
    }
  });

  it('「解き直しを先に解く」: 期限が明日以降で今日答えていない問題だけを、期限の近い順に 1 問ずつ。解くと解き直しの答えとして記録され、その日は二度と出ない', { timeout: 120_000 }, async () => {
    const { scenario: base, order } = aheadScenario();
    const { context, page, problems } = await open({ scenario: base });
    try {
      await openToday(page);
      await page.getByRole('button', { name: '解き直しを先に解く（3問）', exact: true }).click();
      await page.locator('.qz').waitFor();
      expect(await textOf(page, '.kicker')).toBe('解き直し · 先に解く 3問');
      expect(await textOf(page, '.progress')).toBe('1 / 3');
      // 解き直しは、実戦の行動も AI の答えも、答え合わせまで出さない
      expect(await dataAiCount(page)).toBe(0);
      for (let n = 1; n <= 3; n += 1) {
        expect(await textOf(page, '.progress')).toBe(`${n} / 3`);
        await answerCurrent(page);
        if (n < 3) await page.locator('#next').click();
      }
      const recorded = await page.evaluate(() =>
        (window as unknown as { __jrCalls: Array<{ cmd: string; args: { answer?: { decision_key: string; mode: string; due_date: string; interval_days: number } } }> }).__jrCalls
          .filter((c) => c.cmd === 'record_answer')
          .map((c) => c.args.answer),
      );
      // 期限の近い順（10/10 → 10/11 → 10/13）。今日答えた問題（10/12）は入っていない
      expect(recorded.map((row) => row?.decision_key)).toEqual(order);
      expect(recorded.every((row) => row?.mode === 'review')).toBe(true);
      // 次の予定は、今日（10/9）から数える。間違えたら 1 日後、正解なら間隔が伸びる（1日 → 3日）
      for (const row of recorded) {
        const days = row?.interval_days ?? 0;
        expect([1, 3]).toContain(days);
        expect(row?.due_date).toBe(`2026-10-${String(9 + days).padStart(2, '0')}`);
      }
      // 今日答えた問題は、先に解くにも出ない（答えたので、ボタンは消える）
      await openToday(page);
      expect(await page.getByRole('button', { name: /解き直しを先に解く/ }).count()).toBe(0);
      expect(problems).toEqual([]);
    } finally {
      await context.close();
    }
  });
});

const finishedToday = (): StateDef => ({
  name: '今日の出題（組を全部答えた。もう N 問・解き直しを先に解く）',
  scenario: aheadScenario().scenario,
  run: openToday,
});

describeStates('U-62・U-4・U-5・U-6: 続けて解く各状態の、幅・アクセシビリティ・テーマ', [
  finishedToday(),
  {
    name: '今日の出題（足したあと。10 問）',
    scenario: aheadScenario().scenario,
    run: async (page) => {
      await openToday(page);
      await moreButton(page, 5).click();
      await page.getByRole('button', { name: '続きから（6問目）' }).waitFor();
    },
  },
  {
    name: '解き直しを先に解く（答える前）',
    scenario: aheadScenario().scenario,
    run: async (page) => {
      await openToday(page);
      await page.getByRole('button', { name: '解き直しを先に解く（3問）', exact: true }).click();
      await page.locator('.qz').waitFor();
    },
  },
]);

describe('U-62: 今日の出題の Tab・キーボード', () => {
  it('Tab ですべての操作に届く。「もう 5問」はキーボードで押せて、押したあとのキーボードの位置は、続きのボタンへ移る', { timeout: 90_000 }, async () => {
    const { context, page } = await open({ scenario: aheadScenario().scenario });
    try {
      await openToday(page);
      const reach = await unreachableByTab(page);
      expect(reach.total).toBeGreaterThan(5);
      expect(reach.missed).toEqual([]);
      await moreButton(page, 5).focus();
      await page.keyboard.press('Enter');
      await expect.poll(() => nums(page)).toBe('5 / 10 問を解きました');
      await expect.poll(() => page.evaluate(() => document.activeElement?.textContent ?? '')).toBe('続きから（6問目）');
    } finally {
      await context.close();
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// U-63 僅差の局面だけを解く（試し）
// ---------------------------------------------------------------------------------------------------------------------

const closeSources = [
  { sessionId: FX4_ID, startedMs: local(2026, 10, 9, 19, 9), game: fx4Game, markKeys: [] },
  { sessionId: FX1A_ID, startedMs: local(2026, 10, 9, 17, 12), game: fx1aGame, markKeys: [] },
  { sessionId: FX1D_ID, startedMs: local(2026, 10, 9, 15, 0), game: fx1dGame, markKeys: [] },
];
const closeCount = (ratio: number) => listCloseCallProblems(closeSources, ratio).length;

const closeLink = (page: Page) => page.getByRole('button', { name: '僅差の局面だけを解く（試し）' });
const closeRows = (page: Page) => page.getByRole('list', { name: '僅差の局面' }).getByRole('button');

async function openCloseCalls(page: Page): Promise<void> {
  await openToday(page);
  await closeLink(page).click();
  await page.getByRole('heading', { level: 1, name: '僅差の局面だけを解く' }).waitFor();
  await page.getByRole('list', { name: '僅差の局面' }).waitFor();
}

const fx4Scenario = (extra: Overrides = {}): Scenario => scenario({ dailySets: { [TODAY]: FX4_DAILY }, persistStudy: true, ...extra });

describe('U-63: 僅差の局面だけを解く（試し）', () => {
  it('今日の出題の一覧の下に、小さな副のボタンがある。押すと、僅差の局面の一覧が 1 日に出す数（5）だけ出る。「もう 5問」で続きが足される', { timeout: 90_000 }, async () => {
    const { context, page, problems } = await open({ scenario: fx4Scenario() });
    try {
      await openToday(page);
      const link = closeLink(page);
      expect(await link.getAttribute('class')).toContain('sm');
      expect(await link.getAttribute('class')).not.toContain('primary');
      await link.click();
      await page.getByRole('heading', { level: 1, name: '僅差の局面だけを解く' }).waitFor();
      await expect.poll(() => closeRows(page).count()).toBe(5);
      expect(await nums(page)).toBe('0 / 5 問を解きました');
      // 答える前の一覧に、AI の情報は出ない（U-1）
      expect(await dataAiCount(page)).toBe(0);
      await moreButton(page, 5).click();
      await expect.poll(() => closeRows(page).count()).toBe(10);
      expect(await nums(page)).toBe('0 / 10 問を解きました');
      // 今日の出題に戻ると、今日の組はそのまま
      await page.getByRole('button', { name: '今日の出題に戻る' }).click();
      await page.getByRole('list', { name: '今日の出題' }).waitFor();
      expect(await page.getByRole('list', { name: '今日の出題' }).getByRole('button').count()).toBe(5);
      expect(problems).toEqual([]);
    } finally {
      await context.close();
    }
  });

  it('解くと、答え合わせに「僅差の局面: 2位は1位の 0.xx 倍」が出る。答えは出題の答えとして記録され、次の問題は、その一覧の次', { timeout: 90_000 }, async () => {
    const { context, page, problems } = await open({ scenario: fx4Scenario() });
    try {
      await openCloseCalls(page);
      await page.getByRole('button', { name: '出題を始める' }).click();
      await page.locator('.qz[data-state="answering"]').waitFor();
      expect(await textOf(page, '.progress')).toBe('1 / 5');
      // 答える前は、一言も DOM に無い
      expect(await page.locator('[data-ai="close-call"]').count()).toBe(0);
      await answerCurrent(page);
      const note = await textOf(page, '[data-ai="close-call"]');
      expect(note).toMatch(/^僅差の局面: 2位は1位の [01]\.\d\d 倍$/);
      const ratio = Number(/(\d\.\d\d) 倍/.exec(note ?? '')?.[1]);
      expect(ratio).toBeGreaterThanOrEqual(0.25);
      expect(ratio).toBeLessThanOrEqual(1);
      const recorded = await page.evaluate(() =>
        (window as unknown as { __jrCalls: Array<{ cmd: string; args: { answer?: { mode: string } } }> }).__jrCalls.filter((c) => c.cmd === 'record_answer').map((c) => c.args.answer?.mode),
      );
      expect(recorded).toEqual(['quiz']);
      await page.locator('#next').click();
      await page.locator('.qz[data-state="answering"]').waitFor();
      await expect.poll(() => textOf(page, '.progress')).toBe('2 / 5');
      expect(problems).toEqual([]);
    } finally {
      await context.close();
    }
  });

  it('設定「僅差の局面」を、「2位が1位の 1/4 以上」と「半分以上」で替えると、一覧の数が変わる（1日に出す数を 50 にして、全部を出す）', { timeout: 120_000 }, async () => {
    const quarter = closeCount(0.25);
    const half = closeCount(0.5);
    expect(half).toBeLessThan(quarter);
    expect(half).toBeGreaterThan(0);
    expect(quarter).toBeLessThanOrEqual(50);
    const { context, page, problems } = await open({ scenario: fx4Scenario({ settings: { daily_count: 50 }, settingsLive: true }) });
    try {
      await openCloseCalls(page);
      await expect.poll(() => closeRows(page).count()).toBe(quarter);
      // 設定を、半分以上にする（押して選ぶ。その場で保存する）
      await ensureSidebar(page);
      await page.getByRole('button', { name: '設定', exact: true }).click();
      await page.getByRole('heading', { level: 1, name: '設定' }).waitFor();
      const group = page.getByRole('group', { name: '僅差の局面' });
      // 押して選ぶ（丸の入力が札の上に重なっているので、入力を押す）
      await group.getByRole('radio', { name: '2位が1位の半分以上' }).click();
      await expect.poll(() => group.getByRole('radio', { name: '2位が1位の半分以上' }).isChecked()).toBe(true);
      await openCloseCalls(page);
      await expect.poll(() => closeRows(page).count()).toBe(half);
      // 1/4 に戻すと、元の数
      await ensureSidebar(page);
      await page.getByRole('button', { name: '設定', exact: true }).click();
      await page.getByRole('group', { name: '僅差の局面' }).getByRole('radio', { name: '2位が1位の 1/4 以上' }).click();
      await openCloseCalls(page);
      await expect.poll(() => closeRows(page).count()).toBe(quarter);
      expect(problems).toEqual([]);
    } finally {
      await context.close();
    }
  });

  it('設定の「僅差の局面」は、1日に出す数の次に出る。キーボードの矢印で選べる', { timeout: 60_000 }, async () => {
    const { context, page } = await open({ scenario: fx4Scenario({ settingsLive: true }) });
    try {
      await ensureSidebar(page);
      await page.getByRole('button', { name: '設定', exact: true }).click();
      await page.getByRole('heading', { level: 1, name: '設定' }).waitFor();
      const legends = await page.locator('fieldset.pills-set legend').allTextContents();
      expect(legends.indexOf('僅差の局面')).toBe(legends.indexOf('1日に出す数') + 1);
      const group = page.getByRole('group', { name: '僅差の局面' });
      await group.getByRole('radio', { name: '2位が1位の 1/4 以上' }).focus();
      await page.keyboard.press('ArrowRight');
      expect(await group.getByRole('radio', { name: '2位が1位の半分以上' }).isChecked()).toBe(true);
    } finally {
      await context.close();
    }
  });
});

describeStates('U-63・U-4・U-5・U-6: 僅差の局面だけを解く各状態の、幅・アクセシビリティ・テーマ', [
  { name: '今日の出題（試しのモードへのボタン）', scenario: fx4Scenario(), run: openToday },
  { name: '僅差の局面の一覧（試し）', scenario: fx4Scenario(), run: openCloseCalls },
  {
    name: '僅差の局面の問題（答え合わせのあと。「2位は1位の 0.xx 倍」）',
    scenario: fx4Scenario(),
    run: async (page) => {
      await openCloseCalls(page);
      await page.getByRole('button', { name: '出題を始める' }).click();
      await page.locator('.qz').waitFor();
      await answerCurrent(page);
      await page.locator('[data-ai="close-call"]').waitFor();
    },
  },
]);

describe('U-63: 一覧・ボタンの Tab', () => {
  it('僅差の局面の一覧は、Tab ですべての操作に届く', { timeout: 60_000 }, async () => {
    const { context, page } = await open({ scenario: fx4Scenario() });
    try {
      await openCloseCalls(page);
      const reach = await unreachableByTab(page);
      expect(reach.total).toBeGreaterThan(5);
      expect(reach.missed).toEqual([]);
    } finally {
      await context.close();
    }
  });
});
