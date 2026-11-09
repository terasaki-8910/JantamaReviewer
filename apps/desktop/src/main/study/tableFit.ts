/**
 * 卓の大きさ（出題と通して見る画面。卓の列に、卓・手牌と、右の欄が横に並ぶ配置）。純粋な関数と定数（画面にも Tauri にも依存しない）。
 *
 * 卓の牌の幅は、卓を置く場所（`.table-area`。卓の列から、卓の上の行と手牌を除いた残り）の高さと幅から、CSS が決める（quiz.css の `--rw`）。
 * 決め打ちの見積り（`--chrome-h`）は使わない。ここは、その場所の高さが、卓が大きい配置（牌の幅が `TABLE_TILE_MIN_PX` 以上）に足りるかを決める。
 * 足りなければ、卓の列を狭くした配置（`data-compact`）にする。大きい配置は牌の幅が小さくなると、卓の中央の文字が重なるため。
 */

/**
 * 他家の手牌の帯（対面の手牌の上の段）の厚さ（河の牌の幅の何倍か）。quiz.css の `--hk`（`--hf` × 4 / 3）と同じ値。
 * 卓の高さは、この帯 1 本と、その隙間（`--g`）の分だけ高くなる（左右の帯は、幅だけに足す）。
 */
export const TABLE_HAND_BAND = (0.76 * 4) / 3;

/** 大きい配置の卓の、牌の幅の下限（px）。これより小さくなると、卓の中央の文字が重なる（quiz.css の `--rw` の下限と同じ）。 */
export const TABLE_TILE_MIN_PX = 36;

/**
 * 卓が大きい配置（枠の余白 12px・隙間 8px）のとき、牌の幅が `TABLE_TILE_MIN_PX` になる卓の高さ（px）。
 * `rows` は河の段の数（6 枚で折り返す。最低 2）、`riichiAny` はリーチ宣言牌（横向き）の分の余白があるか（quiz.css の `--kwhy`・`--cwy` と同じ式）。
 * 卓を置く場所の高さがこれより低いと、大きい配置は収まらない。
 */
export function tableNeedsHeight(rows: number, riichiAny: boolean): number {
  // 高さ: --kwhy = 2 × 枠の余白 + 隙間 3 本 + 河の段の間の線 + 5px、--cwy = --cw + --hk（手牌の帯）
  const kw = 2 * 12 + 3 * 8 + 2 * rows + 5;
  const cw = 6 + (rows * 8) / 3 + (riichiAny ? 1 / 3 : 0) + TABLE_HAND_BAND;
  return Math.ceil(kw + TABLE_TILE_MIN_PX * cw);
}

/**
 * 狭くした配置から大きい配置へ戻すときに足す余裕（px）。狭くした配置は、手牌の牌が小さくなる・操作の段の余白を詰めるので、卓を置く場所が
 * その分（約 20px）高くなる。余裕なしで戻すと、戻した途端に足りなくなって、また狭くなる（行き来を繰り返す）。
 */
export const COMPACT_RELEASE_PX = 32;

/**
 * 卓を置く場所の高さ `area`（px）から、狭くした配置にするかを決める。`compact` は、いまの配置。
 * 大きい配置のままなら、足りなくなったとき（`needs` 未満）に狭くする。狭くした配置からは、`needs` に余裕を足した高さまで戻さない。
 */
export function nextCompact(compact: boolean, area: number, rows: number, riichiAny: boolean): boolean {
  const needs = tableNeedsHeight(rows, riichiAny);
  return compact ? area < needs + COMPACT_RELEASE_PX : area < needs;
}
