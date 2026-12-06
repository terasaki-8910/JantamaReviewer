// @vitest-environment node
/**
 * 実ブラウザの偽物（harness の Tauri の偽物）が、Epsilon の解析（F26。下書き）の命令に、Rust 側と同じ決まりで答えることを確かめる。
 * 画面の部品は、まだ Epsilon を使わない（見た目はあとで決める）ので、ここで見るのは、偽物の答えと、画面が何も変わらないことだけ。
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
import { TINY_PNG, launchBrowser, startPageServer, tauriMockScript, waitForMainReady, type PageServer, type Scenario } from './harness';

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
