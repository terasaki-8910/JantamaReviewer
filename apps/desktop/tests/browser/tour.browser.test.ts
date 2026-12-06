// @vitest-environment node
/**
 * 画面の見て回り（見た目を一新する前と後を、同じ手順で撮り比べるための道具）。
 *
 * 環境変数 `JR_TOUR_OUT`（写真を置くフォルダ）があるときだけ動く。無ければ、この試験は飛ばす（`pnpm test` には影響しない）。
 * 1 つの豊富な場面（取り込み済みの 8 半荘・10 週ぶんの答え・今日の組・読み）を、実ブラウザで順に操作して、
 * 幅 1280・768・390px のライトとダークの写真（PNG）と、一覧（manifest.json）を、そのフォルダに書く。
 * 写真の名前は `<番号>-<場面>-<幅>-<配色>.png`。ページがスクロールするときは、全ページの写真も `<番号>-<場面>-full-<幅>-<配色>.png` に撮る。
 * 失敗した場面は、理由を一覧に残して先へ進む。1 枚も撮れなかったときだけ、この試験は失敗する。
 *
 * 動かし方（apps/desktop で。ブラウザは 1 つずつ順に開くので、1 ワーカーで）:
 *   JR_TOUR_OUT=<フォルダ> pnpm exec vitest run tests/browser/tour.browser.test.ts --maxWorkers=1
 * 調べ直しのときは、`JR_TOUR_ONLY=03,05-replay`（場面の頭の文字）、`JR_TOUR_WIDTHS=1280`、`JR_TOUR_SCHEMES=light` で絞れる。
 * 本物のデータ（JantamaReviewerData）には触れない。通信は 127.0.0.1 だけ。画面の見本のデータは tour-scenarios.ts、撮影の道具は tour-runner.ts。
 */
import type { Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { FX4_ID as FX4_REPORT_ID } from '../import-fixtures';
import { epsilonPanelGeometry } from './epsilon-panel';
import { ensureSidebar } from './harness';
import { MAIN_SIZES, startTour, stopTour, runTour, type TourEnv, type TourStep } from './tour-runner';
import {
  COPIED,
  ERROR_STATE,
  FX4_ID,
  IMPORT_DONE,
  LONG_CANDIDATES,
  LONG_REASON,
  NO_LINK,
  RECORDING_STATE,
  epsilonScenario,
  firstLaunchScenario,
  importScenario,
  noStudyScenario,
  richReads,
  richScenario,
  riichiStep,
  widgetScenario,
} from './tour-scenarios';

// ---- 画面を動かす小さな手順（役割・名前・id を使う。既存の試験が頼っている物と同じ）----

const mainNav = (page: Page) => page.getByRole('navigation', { name: 'メイン' });

/** サイドバーの行き先（今日の出題・解き直し・ログ・週の集計・成績）を開く。細い窓では、引き出しを開いてから押す。 */
async function goTo(page: Page, label: string): Promise<void> {
  await ensureSidebar(page);
  await mainNav(page).getByRole('button', { name: label }).click();
}

async function openToday(page: Page): Promise<void> {
  await goTo(page, '今日の出題');
  await page.getByRole('list', { name: '今日の出題' }).waitFor();
}

/** 今日の出題の n 行目（1 から）の問題を開く（答える前の画面）。 */
async function openRow(page: Page, n: number): Promise<void> {
  await openToday(page);
  await page.getByRole('list', { name: '今日の出題' }).getByRole('button').nth(n - 1).click();
  await page.getByRole('button', { name: '答え合わせ' }).waitFor();
}

/** 答えを選んで（打牌は手牌の右端、ほかは 1 つ目の選択肢）、理由を 1 行書いて、答え合わせまで進める。 */
async function answerCurrent(page: Page): Promise<void> {
  const hand = page.locator('.hand .tile-btn');
  if ((await hand.count()) > 0) await hand.last().click();
  else await page.getByRole('radio').first().click();
  await page.getByLabel('理由（1行）', { exact: true }).fill('孤立牌を切って、受け入れを広く');
  await page.getByRole('button', { name: '答え合わせ' }).click();
  await page.locator('#reveal-h').waitFor({ state: 'attached' });
}

async function scrollToEnd(page: Page): Promise<void> {
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
}

/** 半荘のページ（いちばん新しい半荘）が開くのを待つ。 */
async function waitHanchan(page: Page): Promise<void> {
  await page.getByRole('table', { name: '局の評価' }).waitFor();
}

/** 半荘のページから、半荘を通して見る画面を開く。 */
async function openReplay(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'この半荘を通して見る' }).click();
  await page.locator('.pbar').waitFor();
}

/** Tab を押して、キーボードの位置が本文（main）の中に入るまで進める。 */
async function tabIntoMain(page: Page): Promise<void> {
  for (let count = 0; count < 80; count += 1) {
    await page.keyboard.press('Tab');
    if (await page.evaluate(() => document.activeElement?.closest('main') != null)) return;
  }
  throw new Error('Tab を 80 回押しても、本文の中に入れなかった');
}

async function pressTab(page: Page, times: number): Promise<void> {
  for (let count = 0; count < times; count += 1) await page.keyboard.press('Tab');
}

/** 取り込みのページ（サイドバーの「検討結果を取り込む」）を開く。 */
async function openImportPage(page: Page): Promise<void> {
  await ensureSidebar(page);
  await page.getByRole('button', { name: '検討結果を取り込む', exact: true }).click();
  await page.getByRole('heading', { level: 1, name: '検討結果を取り込む' }).waitFor();
}

/** 見出しの名前を待つ（空の状態の画面は、見出しだけで開いたと分かる）。 */
async function waitTitle(page: Page, title: string): Promise<void> {
  await page.getByRole('heading', { level: 1, name: title }).waitFor();
}

// ---- 場面の一覧 ----

function buildSteps(): TourStep[] {
  const rich = richScenario();
  const reads = richReads(true);
  const readsOff = richReads(false);

  return [
    {
      no: '01',
      name: 'hanchan',
      open: { scenario: rich, reads },
      async run({ page, shot }) {
        await waitHanchan(page);
        await shot('top', '半荘のページ（FX-4。見出しと迷いのカード）');
        await page.getByRole('table', { name: '局の評価' }).evaluate((table) => table.scrollIntoView({ block: 'start' }));
        await shot('table', '半荘のページ（局の評価の表）', { full: 'never' });
      },
    },
    {
      no: '02',
      name: 'today',
      open: { scenario: rich, reads },
      async run({ page, shot }) {
        await openToday(page);
        await shot('', '今日の出題の一覧（1 問は答え済み）');
      },
    },
    {
      no: '03',
      name: 'quiz',
      open: { scenario: rich, reads },
      async run({ page, shot, note }) {
        await openRow(page, 1);
        await shot('before', '出題（答える前。他家のリーチ中の聴牌の打牌）');
        await answerCurrent(page);
        await shot('after', '出題（答え合わせのあと。「受け入れ・役」のタブ）');

        const yaku = page.locator('[data-ai="yaku-box"]').getByRole('button', { name: '役', exact: true });
        if ((await yaku.count()) > 0) {
          if ((await yaku.getAttribute('aria-expanded')) === 'false') await yaku.click();
          await page.locator('[data-ai="yaku-box"] .yk').waitFor();
          await shot('yaku', '出題（答え合わせのあと。役の欄を開いた）');
        } else {
          note('役の欄が出なかった');
        }

        const ukeire = page.locator('.uk-open').first();
        if ((await ukeire.count()) > 0) {
          await ukeire.scrollIntoViewIfNeeded();
          await ukeire.click();
          await page.locator('#ukpop').waitFor();
          await shot('ukeire', '出題（受け入れ枚数の小窓を開いた）', { full: 'never' });
          await page.keyboard.press('Escape');
        } else {
          note('受け入れ枚数の行が出なかった');
        }

        for (const [tab, sub, title] of [
          ['待ちと打点', 'waits', '出題（タブ「待ちと打点」）'],
          ['守備', 'danger', '出題（タブ「守備」。読みの数も出る）'],
        ] as const) {
          const button = page.getByRole('tab', { name: tab });
          if ((await button.count()) === 0) {
            note(`タブ「${tab}」が出なかった`);
            continue;
          }
          await button.click();
          await shot(sub, title);
        }
      },
    },
    {
      no: '04',
      name: 'retry',
      // 解き直しの問題は、FX-4 以外の半荘にもある。読みは FX-4 だけの物なので、この場面は切にしておく
      open: { scenario: rich, reads: readsOff },
      async run({ page, shot }) {
        await goTo(page, '解き直し');
        await page.getByRole('button', { name: '答え合わせ' }).waitFor();
        await shot('before', '解き直し（答える前。1 問ずつ解く画面）');
        await answerCurrent(page);
        await shot('after', '解き直し（答え合わせのあと）');
      },
    },
    {
      no: '05',
      name: 'replay',
      open: { scenario: rich, reads },
      async run({ page, shot }) {
        await waitHanchan(page);
        await openReplay(page);
        await shot('initial', '半荘を通して見る（最初）');
        await page
          .getByRole('group', { name: '悪手の場面へ飛ぶ' })
          .getByRole('button', { name: /^次の悪手へ/ })
          .click();
        await page.locator('.qz[data-state="answering"]').waitFor();
        await shot('mismatch', '半荘を通して見る（次の悪手へ飛んだ。答える前）');
        await page
          .getByRole('group', { name: '自分の迷いの場面へ飛ぶ' })
          .getByRole('button', { name: /^次の迷いへ/ })
          .click();
        await page.locator('.qz[data-state="answering"]').waitFor();
        await shot('doubt', '半荘を通して見る（次の迷いへ飛んだ。答える前）');
        await answerCurrent(page);
        await shot('answer', '半荘を通して見る（答え合わせのあと。答えの欄）');
      },
    },
    {
      no: '05',
      name: 'replay-reads',
      open: { scenario: rich, reads },
      async run({ page, shot, note }) {
        await waitHanchan(page);
        await openReplay(page);
        for (let count = 0; count < riichiStep(); count += 1) await page.keyboard.press('Period');
        await page.locator('.rd-cell').first().waitFor({ timeout: 8_000 }).catch(() => note('読みの数が出なかった'));
        await shot('riichi', '半荘を通して見る（上家のリーチ中。他家の読みの数）');
      },
    },
    {
      no: '06',
      name: 'log',
      open: { scenario: rich, reads },
      async run({ page, shot }) {
        await goTo(page, 'ログ');
        await page.getByRole('heading', { level: 1, name: 'ログ' }).waitFor();
        await page.locator('button.lrow').first().waitFor();
        await shot('list', 'ログ（絞り込み前。既定は今週）');
        const filters = page.getByRole('group', { name: '絞り込み' });
        await filters.getByRole('button', { name: /^結果/ }).click();
        await page.getByRole('menuitemcheckbox', { name: /^不正解/ }).click();
        await page.getByRole('menu', { name: '結果' }).waitFor();
        await shot('menu', 'ログ（絞り込み「結果 = 不正解」のメニューを開いた）', { full: 'never' });
        await page.keyboard.press('Escape');
        await shot('filtered', 'ログ（結果 = 不正解で絞り込んだ）');
        await page.getByRole('checkbox', { name: '答えを出す' }).check();
        await shot('answers', 'ログ（絞り込んだうえで、答えを出す）');
      },
    },
    {
      no: '07',
      name: 'week',
      open: { scenario: rich, reads },
      async run({ page, shot }) {
        await goTo(page, '週の集計');
        await waitTitle(page, '週の集計');
        await page.locator('.wk-tile').first().waitFor({ timeout: 30_000 });
        await page.getByRole('textbox', { name: '来週の重点（任意。1〜3行）' }).waitFor();
        await shot('top', '週の集計（上）');
        await scrollToEnd(page);
        await shot('bottom', '週の集計（下）', { full: 'never' });
      },
    },
    {
      no: '08',
      name: 'stats',
      open: { scenario: rich, reads },
      async run({ page, shot }) {
        await goTo(page, '成績');
        await waitTitle(page, '成績');
        await page.waitForFunction(() => /半荘・/.test(document.querySelector('.st-span')?.textContent ?? ''), undefined, { timeout: 30_000 });
        await shot('top', '成績（はじめ。直近の半荘）');
        await page.getByRole('button', { name: /^半荘ごとに見る/ }).click();
        await page.getByRole('table', { name: '取り込んだ半荘ごとの成績' }).waitFor();
        await shot('games', '成績（半荘ごとに見るを開いた）');
      },
    },
    {
      no: '09',
      name: 'settings',
      open: { scenario: rich, reads },
      async run({ page, shot }) {
        await ensureSidebar(page);
        await page.getByRole('button', { name: '設定', exact: true }).click();
        await waitTitle(page, '設定');
        await page.getByRole('button', { name: 'ボタンを登録' }).waitFor();
        await shot('top', '設定（上）');
        await scrollToEnd(page);
        await shot('bottom', '設定（下）', { full: 'never' });
      },
    },
    {
      no: '10',
      name: 'import-empty',
      open: { scenario: importScenario(NO_LINK) },
      async run({ page, shot }) {
        await openImportPage(page);
        await page.getByRole('heading', { name: '牌譜リンクがありません' }).waitFor();
        await shot('', '取り込み（牌譜リンクが無い。空の状態）');
      },
    },
    {
      no: '10',
      name: 'import-link',
      open: { scenario: importScenario(COPIED) },
      async run({ page, shot }) {
        await openImportPage(page);
        await page.getByRole('heading', { name: 'コピーした牌譜リンクを見つけました' }).waitFor();
        await shot('', '取り込み（牌譜リンクを見つけた）');
      },
    },
    {
      no: '10',
      name: 'import-done',
      open: { scenario: importScenario(IMPORT_DONE) },
      async run({ page, shot }) {
        await openImportPage(page);
        await page.getByRole('button', { name: 'mjai で検討する' }).click();
        await page.getByRole('heading', { name: 'mjai の窓で Submit を押してください' }).waitFor();
        await shot('waiting', '取り込み（mjai の窓で Submit を待つ）');
        await page.evaluate(
          (id) => (window as unknown as { __jrEmit: (event: string, payload: unknown) => void }).__jrEmit('mjai-window', { kind: 'report_found', id }),
          FX4_REPORT_ID,
        );
        await page.getByRole('heading', { name: '取り込みました' }).waitFor();
        await shot('done', '取り込み（取り込みました）');
      },
    },
    {
      no: '11',
      name: 'search',
      open: { scenario: rich, reads },
      async run({ page, shot, note }) {
        await page.getByRole('button', { name: '検索' }).click();
        await page.getByRole('dialog', { name: '検索' }).waitFor();
        await shot('open', '検索の重ね表示（検索語なし）', { full: 'never' });
        await page.getByRole('combobox', { name: '半荘と問題を検索' }).fill('東4局');
        await page.getByRole('option').first().waitFor({ timeout: 8_000 }).catch(() => note('検索の結果が出なかった'));
        await shot('results', '検索の重ね表示（「東4局」の結果）', { full: 'never' });
      },
    },
    {
      no: '12',
      name: 'empty-first',
      open: { scenario: firstLaunchScenario() },
      async run({ page, shot }) {
        await shot('main', '初めて開いたとき（半荘が無い）');
        await goTo(page, '今日の出題');
        await waitTitle(page, '今日の出題');
        await shot('today', '初めて開いたとき（今日の出題）');
        await goTo(page, '解き直し');
        await waitTitle(page, '解き直し');
        await shot('retry', '初めて開いたとき（解き直し）');
        await goTo(page, 'ログ');
        await waitTitle(page, 'ログ');
        await shot('log', '初めて開いたとき（ログ）');
        await goTo(page, '週の集計');
        await waitTitle(page, '週の集計');
        await shot('week', '初めて開いたとき（週の集計）');
        await goTo(page, '成績');
        await waitTitle(page, '成績');
        await shot('stats', '初めて開いたとき（成績）');
      },
    },
    {
      no: '12',
      name: 'empty-nostudy',
      open: { scenario: noStudyScenario() },
      async run({ page, shot }) {
        await shot('main', '結果を取り込む前の半荘だけがある（半荘のページ）');
        await goTo(page, '今日の出題');
        await waitTitle(page, '今日の出題');
        await shot('today', '出す問題が無い（今日の出題）');
        await goTo(page, '解き直し');
        await waitTitle(page, '解き直し');
        await shot('retry', '今日が期限の解き直しが無い');
        await goTo(page, 'ログ');
        await waitTitle(page, 'ログ');
        await shot('log', '答えた問題が無い（ログ）');
      },
    },
    {
      no: '13',
      name: 'drawer',
      open: { scenario: rich, reads },
      sizes: [{ width: 390, height: 844 }],
      async run({ page, shot }) {
        await waitHanchan(page);
        await ensureSidebar(page);
        await shot('', '狭い窓（390px）でサイドバーの引き出しを開いた', { full: 'never' });
      },
    },
    {
      no: '14',
      name: 'widget-vertical',
      open: { scenario: widgetScenario(RECORDING_STATE, { orientation: 'vertical' }), file: 'widget.html' },
      sizes: [{ width: 76, height: 336 }],
      async run({ page, shot }) {
        await page.getByRole('group', { name: '終わった局の評価' }).waitFor();
        await shot('', 'ウィジェット（縦長。記録中）', { full: 'never' });
      },
    },
    {
      no: '14',
      name: 'widget-horizontal',
      open: { scenario: widgetScenario(RECORDING_STATE, { orientation: 'horizontal' }), file: 'widget.html' },
      sizes: [{ width: 340, height: 64 }],
      async run({ page, shot }) {
        await page.getByRole('group', { name: '終わった局の評価' }).waitFor();
        await shot('', 'ウィジェット（横長。記録中）', { full: 'never' });
      },
    },
    {
      no: '14',
      name: 'widget-vertical-error',
      open: { scenario: widgetScenario(ERROR_STATE, { orientation: 'vertical' }), file: 'widget.html' },
      sizes: [{ width: 76, height: 336 }],
      async run({ page, shot }) {
        await page.getByRole('group', { name: '終わった局の評価' }).waitFor();
        await shot('', 'ウィジェット（縦長。エラー）', { full: 'never' });
      },
    },
    {
      no: '14',
      name: 'widget-horizontal-error',
      open: { scenario: widgetScenario(ERROR_STATE, { orientation: 'horizontal' }), file: 'widget.html' },
      sizes: [{ width: 340, height: 64 }],
      async run({ page, shot }) {
        await page.getByRole('group', { name: '終わった局の評価' }).waitFor();
        await shot('', 'ウィジェット（横長。エラー）', { full: 'never' });
      },
    },
    {
      no: '14',
      name: 'widget-square',
      open: { scenario: widgetScenario(RECORDING_STATE, { doubtOnly: true }), file: 'widget.html' },
      sizes: [{ width: 48, height: 48 }],
      async run({ page, shot }) {
        await page.getByRole('button', { name: /^迷い/ }).waitFor();
        await shot('', 'ウィジェット（迷いだけを記録する設定。48px 角）', { full: 'never' });
      },
    },
    {
      no: '15',
      name: 'long',
      open: { scenario: rich, reads },
      async run({ page, shot }) {
        // 欄は 1 行の入力欄で、上限（候補 40 文字・理由 80 文字）を超えては入らない。上限のすぐ手前の長さで書く
        expect(Array.from(LONG_CANDIDATES).length).toBeLessThanOrEqual(40);
        expect(Array.from(LONG_REASON).length).toBeLessThanOrEqual(80);
        await waitHanchan(page);
        const card = page.getByRole('article', { name: '迷い1' });
        const memo = card.getByRole('group', { name: '迷い1のメモ' });
        await memo.getByLabel('候補', { exact: true }).fill(LONG_CANDIDATES);
        const reason = memo.getByLabel('理由（1行）', { exact: true });
        await reason.fill(LONG_REASON);
        await reason.press('Enter');
        await page.waitForFunction(() => (window as unknown as { __jrCalls: Array<{ cmd: string }> }).__jrCalls.some((call) => call.cmd === 'set_memo'));
        await card.scrollIntoViewIfNeeded();
        await shot('card', '迷いのカード（長い候補と理由を入れたメモの欄）', { full: 'never' });
        // 迷い 1 の問題（今日の出題の 3 行目）は、答え合わせのあとに、書いたメモを文として出す
        await openRow(page, 3);
        await answerCurrent(page);
        await page.locator('[data-memo="shown"]').scrollIntoViewIfNeeded();
        await shot('quiz', '出題の答え合わせのあと（長いメモの文）');
      },
    },
    {
      no: '16',
      name: 'keyboard-hanchan',
      open: { scenario: rich, reads },
      async run({ page, shot }) {
        await waitHanchan(page);
        await pressTab(page, 4);
        await shot('start', '半荘のページ（Tab を 4 回。最初の方の止まり場所）', { full: 'never' });
        await tabIntoMain(page);
        await shot('main', '半荘のページ（Tab で本文に入った）', { full: 'never' });
        await pressTab(page, 4);
        await shot('later', '半荘のページ（本文でさらに Tab を 4 回）', { full: 'never' });
      },
    },
    {
      no: '16',
      name: 'keyboard-quiz',
      open: { scenario: rich, reads },
      async run({ page, shot }) {
        await openRow(page, 1);
        await tabIntoMain(page);
        await shot('main', '出題（Tab で本文に入った）', { full: 'never' });
        await pressTab(page, 3);
        await shot('later', '出題（本文でさらに Tab を 3 回）', { full: 'never' });
      },
    },
    ...epsilonSteps(reads),
    ...epsilonListSteps(reads),
  ];
}

/** Epsilon（F26）の場面。幅 1280 のライトとダーク、幅 390 のライトだけ（docs/epsilon-ui.md の 7 章）。Epsilon を足した豊富な場面で撮る。 */
function epsilonSteps(reads: ReturnType<typeof richReads>): TourStep[] {
  const withResult = epsilonScenario(true);
  const sizes = MAIN_SIZES.filter((size) => size.width !== 768);
  const skip: TourStep['skip'] = (size, scheme) => size.width === 390 && scheme === 'dark';
  return [
    {
      no: '17',
      name: 'epsilon-quiz',
      open: { scenario: withResult, reads },
      sizes,
      skip,
      async run({ page, shot }) {
        await openRow(page, 1);
        await answerCurrent(page);
        await page.locator('[data-ai="epsilon"]').waitFor();
        await shot('after', '出題の答え合わせのあと（判定の欄の 2 つの AI の判定の札と、「AIの評価（Epsilon）」の欄）');
        await page.locator('[data-ai="epsilon"]').scrollIntoViewIfNeeded();
        await shot('after-eps', '出題の答え合わせのあと（Epsilon の欄まで進めた）', { full: 'never' });
      },
    },
    {
      no: '17',
      name: 'epsilon-replay',
      open: { scenario: withResult, reads },
      sizes,
      skip,
      async run({ page, shot, note }) {
        await waitHanchan(page);
        await openReplay(page);
        // 答える場面でない自分の判断（鳴きなど。右の欄に Mortal の一覧が出る手番）まで進める
        let found = false;
        for (let count = 0; count < 60 && !found; count += 1) {
          await page.keyboard.press('ArrowRight');
          found = await page.evaluate(
            () => document.querySelector('.qz[data-state="browse"]') !== null && document.querySelector('section.answer [data-ai="eval"] .bars') !== null,
          );
        }
        if (found) {
          await page.locator('[data-ai="epsilon"]').waitFor();
          await shot('browse', '半荘を通して見る（答える場面でない鳴きの判断。Mortal の一覧の下に Epsilon の欄）');
        } else {
          note('答える場面でない、Mortal の一覧が出る判断が見つからなかった');
        }
        await page
          .getByRole('group', { name: '悪手の場面へ飛ぶ' })
          .getByRole('button', { name: /^次の悪手へ/ })
          .click();
        await page.locator('.qz[data-state="answering"]').waitFor();
        await answerCurrent(page);
        await page.locator('[data-ai="epsilon"]').waitFor();
        await shot('answer', '半荘を通して見る（悪手の場面の答え合わせのあと。札と Epsilon の欄）');
        // 欄をスクロールしていない状態の、Epsilon の見出しと最初の行の位置（9 章の測り。manifest.json の notes に残る）
        note(`answer の位置: ${JSON.stringify(await epsilonPanelGeometry(page))}`);
        await page.locator('[data-ai="epsilon"]').scrollIntoViewIfNeeded();
        await shot('answer-eps', '半荘を通して見る（悪手の場面の答え合わせのあと。Epsilon の欄まで進めた）', { full: 'never' });
      },
    },
    {
      no: '17',
      name: 'epsilon-hanchan',
      open: { scenario: withResult, reads },
      sizes,
      skip,
      async run({ page, shot }) {
        await waitHanchan(page);
        await page.getByRole('button', { name: 'Epsilon 一致率・悪手率の説明' }).waitFor();
        await shot('top', '半荘のページ（見出しの数の帯に Epsilon 一致率・Epsilon 悪手率）', { full: 'never' });
        await page.getByRole('button', { name: 'Epsilon 一致率・悪手率の説明' }).click();
        await page.getByRole('tooltip').filter({ hasText: 'Epsilon-Prism（v760）と比べた数です' }).waitFor();
        await shot('tip', '半荘のページ（Epsilon の説明のアイコンを開いた）', { full: 'never' });
      },
    },
    {
      no: '17',
      name: 'epsilon-hanchan-ask',
      open: { scenario: epsilonScenario(false), reads },
      sizes,
      skip,
      async run({ page, shot }) {
        await waitHanchan(page);
        await page.getByRole('button', { name: '解析する' }).waitFor();
        await shot('ask', '半荘のページ（結果が無く、エンジンが使えるとき。帯に「解析する」）', { full: 'never' });
        await page.getByRole('button', { name: '解析する' }).click();
        await page.evaluate(
          (sessionId) =>
            (window as unknown as { __jrEmit: (event: string, payload: unknown) => void }).__jrEmit('epsilon-progress', {
              sessionId,
              state: 'running',
              done: 0,
              total: 1,
              error: null,
            }),
          FX4_ID,
        );
        await page.getByText('解析中', { exact: true }).first().waitFor();
        await shot('running', '半荘のページ（解析中。帯の Epsilon の欄が「解析中」）', { full: 'never' });
      },
    },
    {
      no: '17',
      name: 'epsilon-settings',
      open: { scenario: withResult, reads },
      sizes,
      skip,
      async run({ page, shot }) {
        await ensureSidebar(page);
        await page.getByRole('button', { name: '設定', exact: true }).click();
        await waitTitle(page, '設定');
        const group = page.getByRole('group', { name: 'Epsilon の解析' });
        await group.waitFor();
        await group.scrollIntoViewIfNeeded();
        await shot('', '設定（「Epsilon の解析」の欄。使える状態）', { full: 'never' });
      },
    },
  ];
}

/** 通して見る画面で、答える場面でない判断（打牌・打牌以外）まで進める。`want` が `discard` なら打牌、`other` なら Mortal の一覧が右の欄に出る判断。 */
async function toBrowseDecision(page: Page, want: 'discard' | 'other'): Promise<boolean> {
  for (let count = 0; count < 60; count += 1) {
    await page.keyboard.press('ArrowRight');
    const found = await page.evaluate((kind) => {
      if (document.querySelector('.qz[data-state="browse"]') === null) return false;
      if (kind === 'discard') return (document.querySelector('.now-d')?.textContent ?? '').includes('打牌');
      return document.querySelector('section.answer [data-ai="eval"] .bars') !== null;
    }, want);
    if (found) return true;
  }
  return false;
}

/**
 * 確認シート 18 回目 R18-4 の直し（docs/epsilon-ui.md の 9 章。確認シート 19 回目 R19-1・R19-3・R19-4 で承認）の場面。幅 1280 のライトとダーク、幅 390 のライト。
 * - 18-epsilon-list-quiz: 出題の答え合わせのあと（Mortal の書き方になった一覧）
 * - 18-epsilon-list-rows: 今日の出題の 4 問（答える前の問題。打牌・鳴き・リーチなど）を答えたあと。1280 のライトだけ
 * - 18-epsilon-list-replay: 通して見る画面。答える場面でない打牌（9.2）・鳴き、悪手の場面を答えたあと（9.3。欄の位置を note に残す）
 */
function epsilonListSteps(reads: ReturnType<typeof richReads>): TourStep[] {
  const withResult = epsilonScenario(true);
  const sizes = MAIN_SIZES.filter((size) => size.width !== 768);
  const skip: TourStep['skip'] = (size, scheme) => size.width === 390 && scheme === 'dark';
  return [
    {
      no: '18',
      name: 'epsilon-list-quiz',
      open: { scenario: withResult, reads },
      sizes,
      skip,
      async run({ page, size, shot, note }) {
        await openRow(page, 1);
        await answerCurrent(page);
        await page.locator('[data-ai="epsilon"]').waitFor();
        await shot('after', '出題の答え合わせのあと（Epsilon の欄が Mortal の書き方）');
        if (size.width >= 760) note(`quiz の位置: ${JSON.stringify(await epsilonPanelGeometry(page))}`);
        await page.locator('[data-ai="epsilon"]').scrollIntoViewIfNeeded();
        await shot('after-eps', '出題の答え合わせのあと（Epsilon の欄まで進めた）', { full: 'never' });
      },
    },
    {
      no: '18',
      name: 'epsilon-list-rows',
      open: { scenario: withResult, reads },
      sizes: sizes.filter((size) => size.width === 1280),
      skip: (_size, scheme) => scheme === 'dark',
      async run({ page, shot, note }) {
        for (let row = 1; row <= 4; row += 1) {
          await openRow(page, row);
          await answerCurrent(page);
          await page.locator('[data-ai="epsilon"]').waitFor();
          const kind = await page.evaluate(() => ({
            riichi: document.querySelector('[data-ai="epsilon-line"]') !== null,
            mortalList: document.querySelector('section.answer [data-ai="eval"]') !== null,
            rows: document.querySelectorAll('[data-ai="epsilon-row"]').length,
          }));
          note(`row${row}: ${JSON.stringify(kind)} 位置 ${JSON.stringify(await epsilonPanelGeometry(page))}`);
          await shot(`row${row}`, `出題 ${row} 問目の答え合わせのあと（Epsilon の欄）`);
        }
      },
    },
    {
      no: '18',
      name: 'epsilon-list-replay',
      open: { scenario: withResult, reads },
      sizes,
      skip,
      async run({ page, size, shot, note }) {
        await waitHanchan(page);
        await openReplay(page);
        // 答える場面でない打牌（9.2。右の欄の Epsilon の一覧。Mortal の棒は手牌の上）
        if (await toBrowseDecision(page, 'discard')) {
          await page.locator('[data-ai="epsilon"]').waitFor();
          await shot('browse-discard', '半荘を通して見る（答える場面でない打牌。右の欄に Epsilon の一覧）');
        } else note('答える場面でない打牌の判断が見つからなかった');
        // 答える場面でない鳴き（Mortal の一覧の下に、同じ書き方の Epsilon の一覧）
        if (await toBrowseDecision(page, 'other')) {
          await page.locator('[data-ai="epsilon"]').waitFor();
          await shot('browse-call', '半荘を通して見る（答える場面でない鳴きなど。Mortal の一覧の下に Epsilon の一覧）');
        } else note('答える場面でない、Mortal の一覧が出る判断が見つからなかった');
        await page
          .getByRole('group', { name: '悪手の場面へ飛ぶ' })
          .getByRole('button', { name: /^次の悪手へ/ })
          .click();
        await page.locator('.qz[data-state="answering"]').waitFor();
        await answerCurrent(page);
        await page.locator('[data-ai="epsilon"]').waitFor();
        await shot('answer', '半荘を通して見る（悪手の場面の答え合わせのあと。Epsilon の欄を上へ移した）');
        if (size.width >= 760) note(`answer の位置: ${JSON.stringify(await epsilonPanelGeometry(page))}`);
      },
    },
  ];
}

describe.skipIf(!process.env.JR_TOUR_OUT)('画面の見て回り（JR_TOUR_OUT があるときだけ）', () => {
  let env: TourEnv | undefined;

  beforeAll(async () => {
    env = await startTour(process.env.JR_TOUR_OUT as string);
  }, 180_000);

  afterAll(async () => {
    await stopTour(env);
  });

  it('場面を順に開いて、写真と一覧を書く（失敗した場面は一覧に残して先へ進む）', { timeout: 4 * 60 * 60 * 1000 }, async () => {
    const result = await runTour(env as TourEnv, buildSteps());
    console.log(`[tour] 写真 ${result.captures.length} 枚。出力: ${(env as TourEnv).outDir}`);
    if (result.failures.length > 0) {
      console.log(`[tour] 失敗した場面 ${result.failures.length} 件:`);
      for (const failure of result.failures) {
        console.log(`  ${failure.group} ${failure.width} ${failure.scheme}（直前の写真: ${failure.after ?? '無し'}）: ${failure.error}`);
      }
    }
    const withErrors = result.captures.filter((capture) => capture.errors.length > 0);
    if (withErrors.length > 0) console.log(`[tour] 画面の誤りが出た写真 ${withErrors.length} 枚（manifest.json の errors）`);
    expect(result.captures.length, '1 枚も撮れなかった').toBeGreaterThan(0);
  });
});
