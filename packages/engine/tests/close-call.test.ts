import { describe, expect, it } from 'vitest';

import {
  CLOSE_CALL_MIN_JUNME,
  CLOSE_CALL_RATIOS,
  DEFAULT_CLOSE_CALL_RATIO,
  closeCallRatioOf,
  isCloseCall,
  isPlayedTopCloseCall,
  normalizeCloseCallRatio,
} from '../src/close-call';
import type { Decision, DecisionKind } from '../src/decision';
import { type ImportedGame, importReportText } from '../src/import';
import { actualChoice, matchesTopChoice } from '../src/quiz-choice';
import type { Tile } from '../src/tiles';
import { FX1_IDS, FX4_ID, FX5_ID, loadReportText } from './helpers/fixtures';

function load(id: string): ImportedGame {
  const r = importReportText(loadReportText(id));
  if (!r.ok) throw new Error(`${id}: ${r.error.message}`);
  return r.value;
}

/** 固定データの 7 半荘（FX-1 の 5 半荘、FX-4、FX-5）。 */
const decisions: Decision[] = [...FX1_IDS, FX4_ID, FX5_ID].map(load).flatMap((game) => game.decisions);

/** 確率だけを持つ打牌の判断（巡目と種類は渡す）。 */
function fake(
  probabilities: ReadonlyArray<readonly [Tile, number]>,
  options: { junme?: number; kind?: DecisionKind } = {},
): Pick<Decision, 'kind' | 'entry'> {
  return {
    kind: options.kind ?? 'discard',
    entry: {
      junme: options.junme ?? 7,
      details: probabilities.map(([pai, prob], index) => ({
        action: { type: 'dahai', actor: 0, pai, tsumogiri: false },
        q_value: -index,
        prob,
      })),
    },
  } as unknown as Pick<Decision, 'kind' | 'entry'>;
}

describe('E-64 僅差の局面: 巡目 7 以上の打牌で、2位の確率が 1位の割合以上', () => {
  it('E-64 固定データの 7 半荘で、割合 1/4 は 76（うち実戦が AI の1位のもの 39）、1/2 は 43（同 18）', () => {
    expect(decisions.length).toBeGreaterThan(1000);
    const counts = CLOSE_CALL_RATIOS.map((ratio) => ({
      ratio,
      close: decisions.filter((d) => isCloseCall(d, ratio)).length,
      playedTop: decisions.filter((d) => isPlayedTopCloseCall(d, ratio)).length,
    }));
    expect(counts).toEqual([
      { ratio: 0.25, close: 76, playedTop: 39 },
      { ratio: 0.5, close: 43, playedTop: 18 },
    ]);
  });

  it('E-64 実戦が1位のもの = 僅差で、実戦の打牌が AI の1位（赤五と普通の五は同じ）に当たる判断', () => {
    for (const ratio of CLOSE_CALL_RATIOS) {
      const expected = decisions.filter((d) => isCloseCall(d, ratio) && matchesTopChoice(d, actualChoice(d)));
      expect(decisions.filter((d) => isPlayedTopCloseCall(d, ratio))).toEqual(expected);
    }
    // 割合が小さいほうが、大きいほうを含む
    expect(decisions.filter((d) => isCloseCall(d, 0.5)).every((d) => isCloseCall(d, 0.25))).toBe(true);
  });

  it('E-64 僅差の局面はすべて、打牌の判断で、巡目が 7 以上、打牌の候補が 2 つ以上', () => {
    const found = decisions.filter((d) => isCloseCall(d, 0.25));
    expect(found.every((d) => d.kind === 'discard' && d.entry.junme >= CLOSE_CALL_MIN_JUNME)).toBe(true);
    expect(found.every((d) => d.entry.details.filter((x) => x.action.type === 'dahai').length >= 2)).toBe(true);
  });

  it('E-64 割合ちょうどは含む（2位 = 1位 × 割合）。わずかに下回れば含まない', () => {
    expect(isCloseCall(fake([['1m', 0.4], ['2m', 0.1]]), 0.25)).toBe(true);
    expect(isCloseCall(fake([['1m', 0.6], ['2m', 0.3]]), 0.5)).toBe(true);
    expect(isCloseCall(fake([['1m', 0.6], ['2m', 0.3 - 1e-6]]), 0.5)).toBe(false);
    expect(isCloseCall(fake([['1m', 0.8], ['2m', 0.2 - 1e-6]]), 0.25)).toBe(false);
    // 小数の誤差があっても、ちょうどの組は含む（比べる式は 2位 ≥ 1位 × 割合 - 微小な幅）
    expect(isCloseCall(fake([['1m', 0.7], ['2m', 0.175]]), 0.25)).toBe(true);
  });

  it('E-64 巡目が 7 より前・打牌以外の判断・打牌の候補が 1 つ・1位の確率が 0 は、僅差ではない', () => {
    const near = [['1m', 0.5] as const, ['2m', 0.4] as const];
    expect(isCloseCall(fake(near, { junme: 7 }))).toBe(true);
    expect(isCloseCall(fake(near, { junme: 6 }))).toBe(false);
    expect(isCloseCall(fake(near, { kind: 'call' }))).toBe(false);
    expect(isCloseCall(fake([['1m', 1]]))).toBe(false);
    expect(isCloseCall(fake([['1m', 0], ['2m', 0]]))).toBe(false);
    expect(closeCallRatioOf(fake(near, { junme: 6 }))).toBeNull();
    expect(closeCallRatioOf(fake(near, { kind: 'riichi' }))).toBeNull();
  });

  it('E-64 同じ牌の候補は 1 つにまとめて数える（2 つ目の候補は、別の牌）', () => {
    // 1m が 2 つ（ツモ切りと手出し）→ 合わせて 0.6、2 つ目の候補は 2m の 0.2
    const decision = fake([['1m', 0.4], ['1m', 0.2], ['2m', 0.2], ['3m', 0.2]]);
    expect(closeCallRatioOf(decision)).toBeCloseTo(0.2 / 0.6, 12);
    expect(isCloseCall(decision, 0.25)).toBe(true);
    expect(isCloseCall(decision, 0.5)).toBe(false);
  });

  it('E-64 2位が1位の何倍かは、2位 / 1位（答え合わせの「2位は1位の 0.42 倍」）', () => {
    expect(closeCallRatioOf(fake([['1m', 0.5], ['2m', 0.21], ['3m', 0.1]]))).toBeCloseTo(0.42, 12);
    // 実データでも、僅差の局面の倍率は割合以上、1 以下
    for (const d of decisions.filter((x) => isCloseCall(x, 0.25))) {
      const found = closeCallRatioOf(d);
      expect(found).not.toBeNull();
      expect(found ?? 0).toBeGreaterThanOrEqual(0.25 - 1e-9);
      expect(found ?? 2).toBeLessThanOrEqual(1 + 1e-9);
    }
  });

  it('E-64 割合の設定は 1/4（既定）と 1/2 だけ。ほかの値・数でない値は 1/4 になる', () => {
    expect([...CLOSE_CALL_RATIOS]).toEqual([0.25, 0.5]);
    expect(DEFAULT_CLOSE_CALL_RATIO).toBe(0.25);
    expect(normalizeCloseCallRatio(0.5)).toBe(0.5);
    expect(normalizeCloseCallRatio(0.25)).toBe(0.25);
    for (const bad of [0.3, 0, 1, '0.5', null, undefined, NaN]) expect(normalizeCloseCallRatio(bad)).toBe(0.25);
  });
});
