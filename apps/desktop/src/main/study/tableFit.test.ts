/**
 * 卓の列を狭くした配置にするかの決め方（tableFit.ts。F25、U-65）の試験。
 * 卓を置く場所の高さが足りるか（牌の幅 36px の大きい配置が収まるか）と、行き来を繰り返さないための余裕を確かめる。
 */
import { describe, expect, it } from 'vitest';

import { COMPACT_RELEASE_PX, TABLE_HAND_BAND, TABLE_TILE_MIN_PX, nextCompact, tableNeedsHeight } from './tableFit';

describe('卓が大きい配置のときに必要な、卓を置く場所の高さ（式は quiz.css の --kwy・--cwy と同じ）', () => {
  it('定数: 他家の手牌の帯は河の牌の幅の 0.76 × 4/3 倍、牌の幅の下限は 36px', () => {
    expect(TABLE_HAND_BAND).toBeCloseTo(1.0133, 3);
    expect(TABLE_TILE_MIN_PX).toBe(36);
  });

  it('河の段の数とリーチ宣言牌の有無で決まる（見積りの高さを含まない: 窓の高さではなく、卓の分だけ）', () => {
    // rows=3・リーチ宣言牌なし: --kwhy = 24 + 3×8 + 6 + 5 = 59、--cwy = 6+8+1.0133 = 15.0133 → 59 + 36 × 15.0133 = 599.5
    expect(tableNeedsHeight(3, false)).toBe(600);
    expect(tableNeedsHeight(3, true)).toBe(612);
    expect(tableNeedsHeight(2, false)).toBe(Math.ceil(57 + 36 * (6 + 16 / 3 + TABLE_HAND_BAND)));
    expect(tableNeedsHeight(4, false)).toBeGreaterThan(tableNeedsHeight(3, false));
    expect(tableNeedsHeight(5, false)).toBeGreaterThan(tableNeedsHeight(4, false));
  });
});

describe('狭くした配置にするか（nextCompact）', () => {
  const needs = tableNeedsHeight(3, false);

  it('大きい配置のまま: 足りていれば（needs 以上）そのまま。足りなければ狭くする', () => {
    expect(nextCompact(false, needs, 3, false)).toBe(false);
    expect(nextCompact(false, needs + 200, 3, false)).toBe(false);
    expect(nextCompact(false, needs - 1, 3, false)).toBe(true);
    expect(nextCompact(false, 0, 3, false)).toBe(true);
  });

  it('狭くした配置からは、余裕（32px）を足した高さまで戻さない（狭くした配置は手牌が小さく、置く場所が約 20px 高くなるため、戻した途端に足りなくなって行き来するのを防ぐ）', () => {
    expect(COMPACT_RELEASE_PX).toBeGreaterThanOrEqual(24);
    expect(nextCompact(true, needs, 3, false)).toBe(true);
    expect(nextCompact(true, needs + COMPACT_RELEASE_PX - 1, 3, false)).toBe(true);
    expect(nextCompact(true, needs + COMPACT_RELEASE_PX, 3, false)).toBe(false);
  });

  it('行き来しない: 狭くした配置で測った高さが戻す高さちょうどでも、大きい配置に戻したあと（置く場所が約 20px 低くなる）、また狭くならない', () => {
    // 戻した直後の高さ = 戻す高さ − 手牌・操作の段の差（20px）
    const releaseAt = needs + COMPACT_RELEASE_PX;
    const afterRelease = releaseAt - 20;
    expect(nextCompact(true, releaseAt, 3, false)).toBe(false);
    expect(nextCompact(false, afterRelease, 3, false)).toBe(false);
  });

  it('段の数が多い局は、より高い置く場所が要る', () => {
    expect(nextCompact(false, tableNeedsHeight(3, false), 4, false)).toBe(true);
    expect(nextCompact(false, tableNeedsHeight(4, true), 4, true)).toBe(false);
  });
});
