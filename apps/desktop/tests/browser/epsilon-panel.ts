/**
 * 答えの欄（右の欄）の中の「AIの評価（Epsilon）」の位置を測る（docs/epsilon-ui.md の 9 章）。
 * 欄は、幅 760px 以上では `.answer-scroll` がスクロールする（高さは窓で決まる）。「欄をスクロールしていない状態で、見出しと最初の行が欄の見える範囲に入るか」を、
 * 見えている範囲（欄の上端と、欄・窓の下端の小さいほう）と比べて返す。実ブラウザの試験（epsilon.browser.test.ts）と、見て回り（tour.browser.test.ts）が使う。
 */
import type { Page } from 'playwright-core';

export interface EpsilonPanelGeometry {
  /** 欄のスクロール位置（0 なら、スクロールしていない）。 */
  scrollTop: number;
  /** 欄の中身が、欄の高さより長いか（スクロールできるか）。 */
  scrolls: boolean;
  /** 見えている範囲（窓にも欄にも入る部分）の上端と下端。 */
  visibleTop: number;
  visibleBottom: number;
  /** Epsilon の欄が無ければ null。 */
  headingTop: number | null;
  headingBottom: number | null;
  /** 最初の行（`[data-ai="epsilon-row"]`）。無ければ null。 */
  firstRowTop: number | null;
  firstRowBottom: number | null;
  /** 行の数。 */
  rows: number;
  /** 見出しの上端から、欄の見えている範囲の下端までの距離（px。正なら見出しは見える）。 */
  headingMargin: number | null;
  /** 最初の行の下端から、欄の見えている範囲の下端までの距離（px。正なら最初の行は見える）。 */
  firstRowMargin: number | null;
}

/** 欄をスクロールしていない状態の位置を測る。`scrollTo` で先頭へ戻してから測る。 */
export async function epsilonPanelGeometry(page: Page): Promise<EpsilonPanelGeometry> {
  return page.evaluate(() => {
    const scroller = document.querySelector<HTMLElement>('section.answer .answer-scroll');
    if (scroller !== null) scroller.scrollTop = 0;
    const box = scroller?.getBoundingClientRect();
    const heading = document.querySelector('section.answer [data-ai="epsilon"] h2')?.getBoundingClientRect() ?? null;
    const rows = Array.from(document.querySelectorAll('section.answer [data-ai="epsilon-row"]'));
    const first = rows[0]?.getBoundingClientRect() ?? null;
    const visibleTop = Math.max(box?.top ?? 0, 0);
    const visibleBottom = Math.min(box?.bottom ?? window.innerHeight, window.innerHeight);
    const round = (value: number) => Math.round(value * 10) / 10;
    return {
      scrollTop: scroller?.scrollTop ?? 0,
      scrolls: scroller !== null && scroller !== undefined && scroller.scrollHeight > scroller.clientHeight + 1,
      visibleTop: round(visibleTop),
      visibleBottom: round(visibleBottom),
      headingTop: heading === null ? null : round(heading.top),
      headingBottom: heading === null ? null : round(heading.bottom),
      firstRowTop: first === null ? null : round(first.top),
      firstRowBottom: first === null ? null : round(first.bottom),
      rows: rows.length,
      headingMargin: heading === null ? null : round(visibleBottom - heading.bottom),
      firstRowMargin: first === null ? null : round(visibleBottom - first.bottom),
    };
  });
}

/** 見出しと最初の行が、どちらも欄の見えている範囲に入っているか。 */
export function epsilonVisible(geometry: EpsilonPanelGeometry): boolean {
  return (
    geometry.headingTop !== null &&
    geometry.firstRowTop !== null &&
    geometry.headingTop >= geometry.visibleTop &&
    geometry.headingMargin !== null &&
    geometry.headingMargin >= 0 &&
    geometry.firstRowMargin !== null &&
    geometry.firstRowMargin >= 0
  );
}
