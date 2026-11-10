/**
 * 卓の大きさ（U-65。F25）を測る道具。出題と通して見る画面で共通。
 * 卓の列に卓・手牌と右の欄が横に並ぶ配置で、卓の牌の幅は、卓を置く場所（.table-area）の残りの高さと幅から決まる。
 * 文書はスクロールせず、手牌の帯（棒の帯・読みの帯・印の行を含む .hand-wrap）の下端から、作業の面（.work）の下端までの空きは 24px 以下。
 * ただし、卓の牌が上限の大きさ（46px）のとき、と、列の幅で決まるとき（卓が置く場所の幅いっぱい）は、空きが出てよい（卓と手牌の間に出る）。
 */
import { expect } from 'vitest';
import type { Page } from 'playwright-core';

export interface FitMeasure {
  documentHeight: number;
  windowHeight: number;
  windowWidth: number;
  /** 作業の面（.work）の下端。 */
  workBottom: number;
  /** 手牌の帯（.hand-wrap）の下端と上端。 */
  handBottom: number;
  handTop: number;
  /** 卓を置く場所と、卓。 */
  area: { top: number; bottom: number; width: number; height: number };
  table: { top: number; bottom: number; width: number; height: number };
  /** 卓の列の幅。 */
  columnWidth: number;
  /** 河の牌（どれか 1 枚）の幅（px）。河がすべて空（半荘の頭）なら null。 */
  riverTile: number | null;
  /** 卓の段の数（--rows）とリーチ宣言牌の余白（--ri）。 */
  rows: number;
  riichi: number;
  /** 卓の列を狭くした配置か（data-compact）。 */
  compact: boolean;
  /** 卓を置く場所が高さを持つ枠か（横に並ぶ配置）。 */
  sized: boolean;
}

export async function measureFit(page: Page): Promise<FitMeasure> {
  return page.evaluate(() => {
    const rect = (selector: string) => {
      const el = document.querySelector(selector);
      if (el === null) throw new Error(`${selector} が描かれていません`);
      return el.getBoundingClientRect();
    };
    const area = rect('.table-area');
    const table = rect('.table');
    const tableEl = document.querySelector('.table') as HTMLElement;
    // 河の牌（どの席のでもよい。半荘の頭は、どの河も空なので、無い）
    const riverTile = document.querySelector('.zone .rt .tile');
    return {
      documentHeight: document.documentElement.scrollHeight,
      windowHeight: window.innerHeight,
      windowWidth: window.innerWidth,
      workBottom: rect('.work').bottom,
      handBottom: rect('.hand-wrap').bottom,
      handTop: rect('.hand-wrap').top,
      area: { top: area.top, bottom: area.bottom, width: area.width, height: area.height },
      table: { top: table.top, bottom: table.bottom, width: table.width, height: table.height },
      columnWidth: rect('.board-col').width,
      riverTile: riverTile === null ? null : riverTile.getBoundingClientRect().width,
      rows: Number(tableEl.style.getPropertyValue('--rows')),
      riichi: Number(tableEl.style.getPropertyValue('--ri')),
      compact: document.querySelector('[data-compact="1"]') !== null,
      sized: getComputedStyle(document.querySelector('.table-area') as Element).containerType === 'size',
    };
  });
}

/** 卓の牌の幅の上限（quiz.css の --rw の 46px）。 */
export const RIVER_TILE_CAP = 46;

/**
 * 空きの検査。文書がスクロールしない。手牌の下端から作業の面の下端までの空きが 24px 以下。
 * 卓の牌が上限、または幅いっぱいのときを除き、卓が置く場所の高さをほぼ使い切る（置く場所の高さと卓の高さの差が 2px 以下）。
 */
export function expectFits(m: FitMeasure, where: string): void {
  expect(m.sized, `${where}: 卓を置く場所が高さを持つ枠（卓の列と答えの欄が横に並ぶ配置）`).toBe(true);
  expect(m.documentHeight, `${where}: 文書がスクロールしない`).toBeLessThanOrEqual(m.windowHeight);
  const gap = m.workBottom - m.handBottom;
  const capped = m.riverTile !== null && m.riverTile >= RIVER_TILE_CAP - 0.5;
  const widthLimited = m.area.width - m.table.width <= 2;
  if (!capped && !widthLimited) {
    expect(gap, `${where}: 手牌の帯の下端から作業の面の下端までの空き（${gap}px）`).toBeLessThanOrEqual(24);
    expect(m.area.height - m.table.height, `${where}: 卓が置く場所の高さを使い切る（置く場所 ${m.area.height}px・卓 ${m.table.height}px）`).toBeLessThanOrEqual(2);
  }
  // 卓は、置く場所からはみ出さない（手牌に重ならない）。置く場所が足りないときは、狭くした配置になっているはず
  expect(m.table.bottom, `${where}: 卓が手牌の帯に重ならない`).toBeLessThanOrEqual(m.handTop + 1);
}

/**
 * 直す前（2026-11-09 の main）の、河の牌の幅（px）。通して見る画面の狭くした配置（卓の列が 639px 以下）で、決め打ちの卓の外の高さ 486px から
 * 求めた式（quiz.css の --rw-h = (100vh - 486px - --kwy) / --cwy。--kwy は枠の余白 6px・隙間 4px のとき 2×6 + 4×4 + 2×rows + 3 + 4、--cwy は 6 + rows×8/3 + ri/3 + 0.76×4/3）。
 */
export function baselineRiverTile(windowHeight: number, rows: number, riichi: number): number {
  const kwy = 2 * 6 + 4 * 4 + 2 * rows + 3 + 4;
  const cwy = 6 + (rows * 8) / 3 + riichi / 3 + (0.76 * 4) / 3;
  return Math.max(14, Math.min(RIVER_TILE_CAP, (windowHeight - 486 - kwy) / cwy));
}
