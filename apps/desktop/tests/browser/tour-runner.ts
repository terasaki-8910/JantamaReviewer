/**
 * 画面の見て回り（tour.browser.test.ts）の、撮影の道具（試験の道具で、画面の部品ではない）。
 * 1 つの場面（Tauri の偽物のデータ）を、幅・ライトとダークごとに新しい窓で開き、順に操作して、画面の写真（PNG）を撮る。
 * 撮った写真の一覧（manifest.json）は、1 つの場面を終えるたびに書き直す（途中で止まっても、そこまでの分が残る）。
 * 失敗した場面は、理由を一覧に残して、次へ進む。ブラウザは 1 つだけ起動し、窓は 1 つずつ順に開く（並べて動かさない）。
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import type { Browser, BrowserContext, Page } from 'playwright-core';

import {
  launchBrowser,
  startPageServer,
  tauriMockScript,
  waitForMainReady,
  waitForSidebarCounts,
  type PageServer,
  type Scenario,
  loadBundledFonts,
} from './harness';
import { readsMockScript, type ReadsMockOptions } from './reads-mock';
import { NOW } from './tour-scenarios';

export type Scheme = 'light' | 'dark';

export interface Size {
  width: number;
  height: number;
}

/** 検討画面（メインの窓）の大きさ。 */
export const MAIN_SIZES: readonly Size[] = [
  { width: 1280, height: 800 },
  { width: 768, height: 1024 },
  { width: 390, height: 844 },
];

export const SCHEMES: readonly Scheme[] = ['light', 'dark'];

/** 窓の中の 1 回の操作を待つ上限（ミリ秒）。待ちきれない場面は、失敗として残して先へ進む。 */
const ACTION_TIMEOUT_MS = 15_000;

/** 全ページの写真にするときの、ページの高さの上限（これより高いと、ブラウザが写しきれない）。 */
const FULL_PAGE_MAX_HEIGHT = 16_000;

export interface TourOpen {
  scenario: Scenario;
  /** 開く窓。既定は検討画面（index.html）。 */
  file?: 'index.html' | 'widget.html';
  /** 読み（F23）の偽物を足すとき。 */
  reads?: ReadsMockOptions;
}

export interface ShotOptions {
  /**
   * 全ページの写真も撮るか。`auto`（既定）は、ページがスクロールするときだけ。`never` は、いまのスクロール位置の写真だけ
   * （スクロールした先を撮るとき・重ね表示を開いているとき）。
   */
  full?: 'auto' | 'never';
}

export interface StepContext {
  page: Page;
  size: Size;
  scheme: Scheme;
  /** 写真を撮る。`sub` は名前の後ろに足す印（無ければ空）、`title` は一覧に書く題（日本語）。 */
  shot(sub: string, title: string, options?: ShotOptions): Promise<void>;
  /** 一覧に残す注記（その場面に、見せたい物が無かったときなど）。 */
  note(text: string): void;
}

export interface TourStep {
  /** 番号（2 桁）。ファイル名の頭。 */
  no: string;
  /** 場面の名前（ファイル名に入る。英数字とハイフンだけ）。 */
  name: string;
  open: TourOpen;
  /** 撮る大きさ。既定は検討画面の 3 つ。 */
  sizes?: readonly Size[];
  /** 撮らない（大きさ・配色）の組。無ければ、すべての組を撮る（例: 幅 390px はライトだけ）。 */
  skip?: (size: Size, scheme: Scheme) => boolean;
  run(context: StepContext): Promise<void>;
}

export interface CaptureEntry {
  /** 写真の名前（番号と大きさ・配色を除く。全ページの写真は `-full` が付く）。 */
  step: string;
  /** 場面（番号と名前）。 */
  group: string;
  title: string;
  width: number;
  height: number;
  scheme: Scheme;
  file: string;
  full_page: boolean;
  /** 前の写真のあとに出た、画面の誤り（pageerror・console.error）と、外への通信。 */
  errors: string[];
}

export interface FailureEntry {
  group: string;
  width: number;
  scheme: Scheme;
  /** 失敗する前に、最後に撮れた写真の名前（無ければ null。窓を開く前に失敗した）。 */
  after: string | null;
  error: string;
}

export interface NoteEntry {
  group: string;
  width: number;
  scheme: Scheme;
  text: string;
}

export interface TourResult {
  captures: CaptureEntry[];
  failures: FailureEntry[];
  notes: NoteEntry[];
}

export interface TourEnv {
  server: PageServer;
  browser: Browser;
  outDir: string;
}

/** 開発サーバーとブラウザを起動して、写真の置き場を作る。 */
export async function startTour(outDir: string): Promise<TourEnv> {
  const resolved = resolve(outDir);
  mkdirSync(resolved, { recursive: true });
  const server = await startPageServer();
  try {
    const browser = await launchBrowser();
    return { server, browser, outDir: resolved };
  } catch (error) {
    await server.close();
    throw error;
  }
}

export async function stopTour(env: TourEnv | undefined): Promise<void> {
  await env?.browser.close();
  await env?.server.close();
}

/** 環境変数で、場面・幅・配色を絞る（調べ直しのとき）。`JR_TOUR_ONLY=03-quiz,05` のように、場面の頭の文字で選ぶ。 */
function selection() {
  const list = (name: string) =>
    (process.env[name] ?? '')
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item !== '');
  return { only: list('JR_TOUR_ONLY'), widths: list('JR_TOUR_WIDTHS').map(Number), schemes: list('JR_TOUR_SCHEMES') };
}

interface Opened {
  context: BrowserContext;
  page: Page;
  problems: string[];
}

async function openPage(env: TourEnv, open: TourOpen, size: Size, scheme: Scheme, note: (text: string) => void): Promise<Opened> {
  const context = await env.browser.newContext({
    viewport: size,
    colorScheme: scheme,
    reducedMotion: 'reduce',
    deviceScaleFactor: 1,
  });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(ACTION_TIMEOUT_MS);
    const problems: string[] = [];
    const origin = new URL(env.server.url).origin;
    page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
    page.on('console', (message) => {
      if (message.type() === 'error') problems.push(`console.error: ${message.text()}`);
    });
    page.on('request', (request) => {
      const url = request.url();
      if (!url.startsWith(origin) && !url.startsWith('data:') && !url.startsWith('blob:')) problems.push(`external request: ${url}`);
    });
    // 日付を固定する（週の集計・今日の出題・解き直しの期限が、いつ撮っても同じになる）
    await page.clock.setFixedTime(NOW);
    await page.addInitScript(tauriMockScript(open.scenario));
    if (open.reads !== undefined) await page.addInitScript(readsMockScript(open.reads));
    const file = open.file ?? 'index.html';
    await page.goto(new URL(file, env.server.url).toString());
    await loadBundledFonts(page);
    if (file === 'index.html') {
      await waitForMainReady(page);
      // 出題のデータ（半荘の再生・答えの記録・今日の組）を読み終えると、サイドバーに数が出る
      if (open.scenario.sessions.length > 0) {
        await waitForSidebarCounts(page, 30_000).catch(() => note('サイドバーの数が出る前に撮り始めた'));
      }
    }
    return { context, page, problems };
  } catch (error) {
    await context.close();
    throw error;
  }
}

/** 見た目が落ち着くのを待つ（文字・画面に出ている画像・描き直し）。 */
async function settle(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
  });
  await page
    .waitForFunction(() =>
      Array.from(document.images)
        .filter((img) => {
          const rect = img.getBoundingClientRect();
          return rect.width > 0 && rect.bottom > 0 && rect.top < window.innerHeight;
        })
        .every((img) => img.complete),
    )
    .catch(() => undefined);
  await page.waitForTimeout(150);
}

function errorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text.split('\n').slice(0, 4).join(' / ');
}

/** 場面を、幅・配色ごとに順に撮る。1 つの場面を終えるたびに、一覧を書き直す。 */
export async function runTour(env: TourEnv, steps: readonly TourStep[]): Promise<TourResult> {
  const result: TourResult = { captures: [], failures: [], notes: [] };
  const chosen = selection();
  const writeManifest = () => {
    const body = { generated_at: new Date().toISOString(), now: NOW.toISOString(), out_dir: env.outDir, ...result };
    writeFileSync(join(env.outDir, 'manifest.json'), `${JSON.stringify(body, null, 2)}\n`, 'utf8');
  };
  const started = Date.now();

  for (const step of steps) {
    const group = `${step.no}-${step.name}`;
    if (chosen.only.length > 0 && !chosen.only.some((prefix) => group.startsWith(prefix))) continue;
    for (const size of step.sizes ?? MAIN_SIZES) {
      if (chosen.widths.length > 0 && !chosen.widths.includes(size.width)) continue;
      for (const scheme of SCHEMES) {
        if (chosen.schemes.length > 0 && !chosen.schemes.includes(scheme)) continue;
        if (step.skip?.(size, scheme) === true) continue;
        const where = { group, width: size.width, scheme };
        const note = (text: string) => result.notes.push({ ...where, text });
        let lastShot: string | null = null;
        let opened: Opened | undefined;
        try {
          opened = await openPage(env, step.open, size, scheme, note);
          const { page, problems } = opened;
          const shot: StepContext['shot'] = async (sub, title, options = {}) => {
            await settle(page);
            const name = sub === '' ? step.name : `${step.name}-${sub}`;
            const file = `${step.no}-${name}-${size.width}-${scheme}.png`;
            await page.screenshot({ path: join(env.outDir, file), animations: 'disabled' });
            result.captures.push({
              step: name,
              group,
              title,
              width: size.width,
              height: size.height,
              scheme,
              file,
              full_page: false,
              errors: problems.splice(0),
            });
            lastShot = name;
            if ((options.full ?? 'auto') !== 'auto') return;
            const { scrollHeight, clientHeight } = await page.evaluate(() => ({
              scrollHeight: document.documentElement.scrollHeight,
              clientHeight: document.documentElement.clientHeight,
            }));
            if (scrollHeight <= clientHeight + 1) return;
            if (scrollHeight > FULL_PAGE_MAX_HEIGHT) {
              note(`${name}: ページが高すぎる（${scrollHeight}px）ので、全ページの写真は撮らなかった`);
              return;
            }
            const fullFile = `${step.no}-${name}-full-${size.width}-${scheme}.png`;
            await page.screenshot({ path: join(env.outDir, fullFile), fullPage: true, animations: 'disabled' });
            result.captures.push({
              step: `${name}-full`,
              group,
              title: `${title}（全ページ）`,
              width: size.width,
              height: scrollHeight,
              scheme,
              file: fullFile,
              full_page: true,
              errors: problems.splice(0),
            });
          };
          await step.run({ page, size, scheme, shot, note });
        } catch (error) {
          result.failures.push({ ...where, after: lastShot, error: errorText(error) });
          console.log(`[tour] 失敗 ${group} ${size.width} ${scheme}: ${errorText(error)}`);
        } finally {
          await opened?.context.close().catch(() => undefined);
        }
      }
    }
    writeManifest();
    console.log(`[tour] ${group} 済み（写真 ${result.captures.length} 枚・失敗 ${result.failures.length} 件・${Math.round((Date.now() - started) / 1000)} 秒）`);
  }
  writeManifest();
  return result;
}
