import { describe, expect, it } from 'vitest';

import type { Decision } from '../src/decision';
import { actualProbability } from '../src/disagreement';
import { isFineMiss } from '../src/fine-miss';
import { type ImportedGame, importReportText } from '../src/import';
import { findDecisionByKey } from '../src/problems';
import {
  actualButtonChoice,
  actualChoice,
  actualText,
  answerOptions,
  choiceProbability,
  choiceText,
  discardCandidates,
  discardProbability,
  isCorrectChoice,
  judgeRiichi,
  matchesTopChoice,
  riichiProbabilities,
  riichiTopSide,
  sameChoice,
  topButton,
  topButtonChoice,
  topChoice,
  topProbability,
} from '../src/quiz-choice';
import { FX1_IDS, FX4_ID, loadReportText } from './helpers/fixtures';

function load(id: string): ImportedGame {
  const r = importReportText(loadReportText(id));
  if (!r.ok) throw new Error(`${id}: ${r.error.message}`);
  return r.value;
}

const fx4 = load(FX4_ID);
const all = [...FX1_IDS, FX4_ID].map(load);
const decisions: Decision[] = all.flatMap((g) => g.decisions);

describe('U-16 出題の答え: 打牌以外は雀魂と同じ並びのボタンで答え、どの答えも AI の候補の確率に当たる', () => {
  it('U-16 FX-4 の東2局1本場 8巡目の「東をポン」の判断: ポン → スルー の順（AI の順ではなく、雀魂の並び）', () => {
    const d = findDecisionByKey(fx4, 'k1h1e10');
    expect(d?.kind).toBe('call');
    if (!d) return;
    const options = answerOptions(d);
    expect(options.map((o) => o.id)).toEqual(['pon', 'pass']);
    expect(options.map((o) => o.label)).toEqual(['ポン', 'スルー']);
    expect(options[0]?.text).toBe('東をポン');
    expect(options[0]?.called).toBe('E');
    expect(options[0]?.use).toEqual(['E', 'E']);
    expect(actualChoice(d)).toEqual({ type: 'option', id: 'pon' });
    expect(actualText(d)).toBe('東をポン');
    // 答えが指す確率は、結果 JSON の実戦の行動の確率と同じ（ポン）。スルーは「何もしない」の候補の確率
    expect(choiceProbability(d, actualChoice(d))).toBeCloseTo(actualProbability(d.entry), 12);
    const none = d.entry.details.find((x) => x.action.type === 'none');
    expect(choiceProbability(d, { type: 'option', id: 'pass' })).toBeCloseTo(none?.prob ?? NaN, 12);
  });

  it('U-16 打牌の判断: 切る牌の確率が答えの確率。実戦の牌は、実戦の行動の確率と同じ', () => {
    const d = findDecisionByKey(fx4, 'k1h1e9');
    expect(d?.kind).toBe('discard');
    if (!d) return;
    expect(actualChoice(d)).toEqual({ type: 'dahai', tile: '4p' });
    expect(actualText(d)).toBe('打4p');
    expect(choiceProbability(d, actualChoice(d))).toBeCloseTo(actualProbability(d.entry), 12);
    const candidates = discardCandidates(d.entry);
    expect(candidates.length).toBeGreaterThan(5);
    // AI の 1 位の打牌は、候補の先頭
    const top = topChoice(d);
    expect(top).toEqual({ type: 'dahai', tile: candidates[0]?.tile });
    expect(choiceProbability(d, top ?? { type: 'dahai', tile: '' })).toBeCloseTo(candidates[0]?.probability ?? NaN, 12);
    // 手牌に無い牌（候補に無い牌）は 0
    expect(discardProbability(d.entry, 'C')).toBe(0);
  });

  it('E-57 AI の 1 位と同じ答えだけが一致する（赤五と普通の五は同じ牌。1 位が無ければ一致しない）', () => {
    const decisions = fx4.decisions.filter((d) => d.kind === 'discard');
    const differs = decisions.find((d) => {
      const top = topChoice(d);
      return top !== null && !sameChoice(actualChoice(d), top);
    });
    if (!differs) throw new Error('実戦が AI の 1 位と違う打牌の判断がありません');
    const top = topChoice(differs);
    if (top === null) throw new Error('AI の 1 位がありません');
    expect(matchesTopChoice(differs, top)).toBe(true);
    expect(matchesTopChoice(differs, actualChoice(differs))).toBe(false);
    const noTop = { ...differs, entry: { ...differs.entry, details: [] } };
    expect(matchesTopChoice(noTop, top)).toBe(false);
    const red = { ...differs, entry: { ...differs.entry, details: [{ ...differs.entry.details[0], action: { type: 'dahai', actor: 0, pai: '5mr', tsumogiri: false } }] } } as typeof differs;
    expect(matchesTopChoice(red, { type: 'dahai', tile: '5m' })).toBe(true);
  });

  it('U-16 赤五と普通の五は、同じ牌の答えとして扱う（候補が普通の五だけでも、赤五を選んだ答えが当たる）', () => {
    const base = fx4.decisions.find((d) => d.kind === 'discard');
    if (!base) throw new Error('打牌の判断がありません');
    const entry = {
      details: [
        { action: { type: 'dahai' as const, actor: 0 as const, pai: '5p', tsumogiri: false }, q_value: 1, prob: 0.7 },
        { action: { type: 'dahai' as const, actor: 0 as const, pai: '9s', tsumogiri: false }, q_value: 0, prob: 0.3 },
      ],
    };
    expect(discardProbability(entry, '5pr')).toBeCloseTo(0.7, 12);
    expect(discardProbability(entry, '5p')).toBeCloseTo(0.7, 12);
    expect(sameChoice({ type: 'dahai', tile: '5pr' }, { type: 'dahai', tile: '5p' })).toBe(true);
    expect(sameChoice({ type: 'dahai', tile: '5p' }, { type: 'dahai', tile: '9s' })).toBe(false);
    expect(sameChoice({ type: 'option', id: 'pon' }, { type: 'option', id: 'pon' })).toBe(true);
    expect(sameChoice({ type: 'option', id: 'pon' }, { type: 'dahai', tile: '5p' })).toBe(false);
  });

  it('U-16 同じ牌の打牌の候補（ツモ切りか手出しかの違い）は 1 つにまとめる', () => {
    const merged = discardCandidates({
      details: [
        { action: { type: 'dahai', actor: 0, pai: '3m', tsumogiri: true }, q_value: 1, prob: 0.4 },
        { action: { type: 'dahai', actor: 0, pai: '3m', tsumogiri: false }, q_value: 0.5, prob: 0.2 },
        { action: { type: 'dahai', actor: 0, pai: '4m', tsumogiri: false }, q_value: 0, prob: 0.1 },
      ],
    });
    expect(merged.map((c) => [c.tile, Math.round(c.probability * 10)])).toEqual([
      ['3m', 6],
      ['4m', 1],
    ]);
  });

  it('U-16 FX-1・FX-4 の全判断: 打牌以外の判断のボタンは、候補の確率を合計して 1 になり、実戦の行動と AI の 1 位がボタンの中にある', () => {
    const kinds = new Set<string>();
    let checked = 0;
    for (const d of decisions) {
      if (d.kind === 'discard') {
        const cands = discardCandidates(d.entry);
        const sum = cands.reduce((s, c) => s + c.probability, 0);
        // 打牌の候補だけの確率（九種九牌の候補が混じる判断は、1 に満たない）
        expect(sum).toBeLessThanOrEqual(1 + 1e-6);
        if (d.entry.actual.type === 'dahai') {
          const actual = actualChoice(d);
          expect(actual.type).toBe('dahai');
          expect(choiceProbability(d, actual), `${d.kyokuLabel} ${d.junme}巡目`).toBeCloseTo(actualProbability(d.entry), 9);
        }
        continue;
      }
      const options = answerOptions(d);
      kinds.add(d.kind);
      const where = `${d.kyokuLabel} ${d.junme}巡目 ${d.kind}`;
      expect(new Set(options.map((o) => o.id)).size, where).toBe(options.length);
      expect(options.at(-1)?.id, where).toBe('pass');
      expect(options.length, where).toBeGreaterThanOrEqual(2);
      const sum = options.reduce((s, o) => s + o.probability, 0);
      expect(sum, where).toBeCloseTo(1, 4);
      // リーチの判断の実戦・1位は、リーチ・ダマと牌の答え（E-63）。ここでは前の形のボタンで確かめる
      const actual = d.kind === 'riichi' ? actualButtonChoice(d) : actualChoice(d);
      expect(actual.type).toBe('option');
      expect(options.some((o) => actual.type === 'option' && o.id === actual.id), where).toBe(true);
      // 実戦の行動の確率は、実戦の行動に当たるボタンの確率の一部（同じ行動はまとめるので、同じか大きい）
      expect(choiceProbability(d, actual) + 1e-9, where).toBeGreaterThanOrEqual(actualProbability(d.entry));
      const top = d.kind === 'riichi' ? topButtonChoice(d) : topChoice(d);
      expect(top?.type, where).toBe('option');
      // ボタンの並びは、チー → ポン → カン → リーチ → ツモ・ロン → パス
      const order = ['chi', 'pon', 'kan', 'reach', 'hora', 'pass'];
      const ranks = options.map((o) => order.indexOf(o.kind));
      expect(ranks, where).toEqual([...ranks].sort((a, b) => a - b));
      checked++;
    }
    expect(checked).toBeGreaterThan(250);
    expect(kinds).toEqual(new Set(['call', 'riichi', 'win', 'kan']));
  });

  it('U-16 リーチ・和了・カンの判断も、雀魂と同じ並びのボタンで答える（リーチ／しない、ツモ・ロン／スキップ、カン／しない）', () => {
    const by = (kind: Decision['kind']) => decisions.find((d) => d.kind === kind);
    const riichi = by('riichi');
    const win = by('win');
    const kan = by('kan');
    expect(riichi && answerOptions(riichi).map((o) => o.label)).toEqual(expect.arrayContaining(['リーチ', 'しない']));
    expect(win && answerOptions(win).map((o) => o.label).at(-1)).toBe('スキップ');
    expect(win && answerOptions(win).some((o) => o.label === 'ツモ' || o.label === 'ロン')).toBe(true);
    expect(kan && answerOptions(kan).map((o) => o.label)).toEqual(expect.arrayContaining(['カン', 'しない']));
    // 「しない」は、何もしない候補が無いので、ほかの候補（ふつうの打牌）の確率の合計。リーチ + しない = 1
    if (riichi) {
      const options = answerOptions(riichi);
      const reach = options.find((o) => o.kind === 'reach');
      const pass = options.find((o) => o.kind === 'pass');
      expect((reach?.probability ?? 0) + (pass?.probability ?? 0)).toBeCloseTo(1, 4);
      expect(choiceText(riichi, { type: 'option', id: 'pass' })).toBe('リーチしない');
    }
  });

  it('U-16 チーは、手牌から出す組み合わせごとに別のボタン（小さい組み合わせから）。見出し「6sをチー（4s 5s）」の形', () => {
    const chiCall = decisions.find((d) => d.kind === 'call' && answerOptions(d).filter((o) => o.kind === 'chi').length >= 2);
    expect(chiCall).toBeDefined();
    if (!chiCall) return;
    const chis = answerOptions(chiCall).filter((o) => o.kind === 'chi');
    expect(new Set(chis.map((o) => o.id)).size).toBe(chis.length);
    for (const o of chis) {
      expect(o.id).toMatch(/^chi:/);
      expect(o.use).toHaveLength(2);
      expect(o.text).toMatch(/^.+をチー（.+）$/);
      expect(o.called).toBe(chiCall.entry.tile);
    }
  });
});

describe('E-59 正解の決まり（AI の1位と同じか、1位の確率の半分以上）', () => {
  it('E-59 FX-1・FX-4 の全判断: 1位の答えはいつも正解。打牌（と前の形のリーチのボタン）の答えは、確率が 1位の半分以上のときだけ正解。鳴き・和了・カンは、確率が最大のボタンだけ（E-62）', () => {
    let checked = 0;
    for (const d of decisions) {
      const top = topChoice(d);
      if (top !== null) {
        expect(isCorrectChoice(d, top)).toBe(true);
        expect(choiceProbability(d, top)).toBeCloseTo(topProbability(d), 12);
      }
      // 前の形（ボタン）のリーチの答えは、ボタンの中の最大の確率を1位として、前の決まりで判定する
      const topProb = d.kind === 'riichi' ? (topButton(d)?.probability ?? 0) : topProbability(d);
      const options =
        d.kind === 'discard'
          ? discardCandidates(d.entry).map((c) => ({ type: 'dahai' as const, tile: c.tile }))
          : answerOptions(d).map((o) => ({ type: 'option' as const, id: o.id }));
      for (const choice of options) {
        const prob = choiceProbability(d, choice);
        // 1位の確率は、どの答えの確率よりも小さくない
        expect(topProb + 1e-12).toBeGreaterThanOrEqual(prob);
        const expected =
          d.kind === 'discard' || d.kind === 'riichi'
            ? matchesTopChoice(d, choice) || (prob > 0 && prob >= topProb / 2 - 1e-12)
            : prob >= topProb - 1e-12;
        expect(isCorrectChoice(d, choice)).toBe(expected);
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThan(2000);
  });

  it('E-59 7半荘の打牌の判断の実戦の手で数えると、AI の1位と違う手のうち正解は 215 のうち 43（前の決まりの 5% 以上では 121）。鳴き・リーチ・カンの実戦の手は E-62・E-63 で数える（合わせて 240 のうち 44）', () => {
    const games = [...FX1_IDS, FX4_ID, '5b821c8a048ff791', '20261011-153540'].filter((id, i, list) => list.indexOf(id) === i);
    let differs = 0;
    let correct = 0;
    let legacy = 0;
    let otherDiffers = 0;
    let otherCorrect = 0;
    for (const id of games) {
      for (const d of load(id).decisions) {
        const actual = actualChoice(d);
        if (d.kind !== 'discard') {
          if (!matchesTopChoice(d, actual)) {
            otherDiffers += 1;
            if (isCorrectChoice(d, actual)) otherCorrect += 1;
          }
          continue;
        }
        if (matchesTopChoice(d, actual)) continue;
        differs += 1;
        if (isCorrectChoice(d, actual)) correct += 1;
        if (choiceProbability(d, actual) >= 0.05) legacy += 1;
      }
    }
    expect(games).toHaveLength(7);
    expect([differs, correct, legacy]).toEqual([215, 43, 121]);
    expect([otherDiffers, otherCorrect]).toEqual([25, 1]);
  });

  it('E-59 打牌の判断で 1位が打牌でない（九種九牌など）ときの 1位の確率は、その行動の確率', () => {
    const base = fx4.decisions.find((d) => d.kind === 'discard');
    if (!base) throw new Error('打牌の判断がありません');
    const entry = {
      ...base.entry,
      details: [
        { action: { type: 'ryukyoku' as const, actor: 0 as const }, q_value: 1, prob: 0.6 },
        { action: { type: 'dahai' as const, actor: 0 as const, pai: '9s', tsumogiri: false }, q_value: 0.9, prob: 0.25 },
        { action: { type: 'dahai' as const, actor: 0 as const, pai: '1m', tsumogiri: false }, q_value: 0.5, prob: 0.15 },
      ],
    } as typeof base.entry;
    const d = { ...base, entry };
    expect(topChoice(d)).toBeNull();
    expect(topProbability(d)).toBeCloseTo(0.6, 12);
    expect(isCorrectChoice(d, { type: 'dahai', tile: '9s' })).toBe(false);
    expect(isCorrectChoice(d, { type: 'dahai', tile: '1m' })).toBe(false);
    const close = { ...d, entry: { ...entry, details: [entry.details[0], { ...entry.details[1], prob: 0.31 }] } } as typeof d;
    expect(isCorrectChoice(close, { type: 'dahai', tile: '9s' })).toBe(true);
  });
});

/** 取り込んだ半荘の中の、局の位置（0 から）と局の中の判断の番号で判断を探す。 */
function decisionAt(id: string, kyokuPosition: number, entryIndex: number): Decision {
  const found = load(id).decisions.find((d) => d.kyokuPosition === kyokuPosition && d.entryIndex === entryIndex);
  if (!found) throw new Error(`判断が無い: ${id} ${kyokuPosition}局目 e${entryIndex}`);
  return found;
}

/** 判断の候補の確率を、行動の種類ごとに置き換えた判断（確率の合計は 1 に直さない。ボタンの確率の比べ方を確かめる試験用）。 */
function withProbabilities(base: Decision, probabilities: Record<string, number>): Decision {
  const details = base.entry.details.map((detail) => ({ ...detail, prob: probabilities[detail.action.type] ?? detail.prob }));
  return { ...base, entry: { ...base.entry, details } };
}

describe('E-62 鳴き・カン・和了の正解: 確率が最大のボタンだけが正解（同じ確率なら、どれも正解）', () => {
  it('E-62 固定データの東3局1本場 1巡目: ポン 55.8%・スルー 44.2% → ポンだけが正解で、一発正解。前の決まり（半分以上）ならスルーも正解だった', () => {
    const d = decisionAt('f9da87cbcd7af5e9', 4, 1);
    expect(d.kind).toBe('call');
    const pon = { type: 'option', id: 'pon' } as const;
    const pass = { type: 'option', id: 'pass' } as const;
    expect(choiceProbability(d, pon)).toBeCloseTo(0.558, 3);
    expect(choiceProbability(d, pass)).toBeCloseTo(0.442, 3);
    expect(isCorrectChoice(d, pon)).toBe(true);
    expect(matchesTopChoice(d, pon)).toBe(true);
    expect(isCorrectChoice(d, pass)).toBe(false);
    expect(matchesTopChoice(d, pass)).toBe(false);
    expect(choiceProbability(d, pass)).toBeGreaterThanOrEqual(choiceProbability(d, pon) / 2);
  });

  it('E-62 スルー 55%・ポン 45% なら、スルーは正解（1位）、ポンは不正解', () => {
    const base = decisionAt('f9da87cbcd7af5e9', 4, 1);
    const d = withProbabilities(base, { pon: 0.45, none: 0.55 });
    expect(topChoice(d)).toEqual({ type: 'option', id: 'pass' });
    expect(isCorrectChoice(d, { type: 'option', id: 'pass' })).toBe(true);
    expect(matchesTopChoice(d, { type: 'option', id: 'pass' })).toBe(true);
    expect(isCorrectChoice(d, { type: 'option', id: 'pon' })).toBe(false);
    expect(matchesTopChoice(d, { type: 'option', id: 'pon' })).toBe(false);
  });

  it('E-62 確率が同じボタンが 2 つなら、どちらも正解。一発正解になる（1位とする）のは、ボタンの並びの先のポン', () => {
    const base = decisionAt('f9da87cbcd7af5e9', 4, 1);
    const d = withProbabilities(base, { pon: 0.5, none: 0.5 });
    expect(answerOptions(d).map((o) => o.id)).toEqual(['pon', 'pass']);
    expect(isCorrectChoice(d, { type: 'option', id: 'pon' })).toBe(true);
    expect(isCorrectChoice(d, { type: 'option', id: 'pass' })).toBe(true);
    expect(topChoice(d)).toEqual({ type: 'option', id: 'pon' });
    expect(matchesTopChoice(d, { type: 'option', id: 'pon' })).toBe(true);
    expect(matchesTopChoice(d, { type: 'option', id: 'pass' })).toBe(false);
  });

  it('E-62 チーが 2 通りあるときは、確率が最大の組み合わせだけが正解（2位が半分以上でも不正解）', () => {
    const d = decisionAt('be0a2a523fdd7758', 0, 9);
    const options = answerOptions(d);
    expect(options.map((o) => o.id)).toEqual(['chi:4m+5m', 'chi:5m+7m', 'pass']);
    expect(options[1]?.probability ?? 0).toBeGreaterThan((options[0]?.probability ?? 1) / 2);
    expect(options.map((o) => isCorrectChoice(d, { type: 'option', id: o.id }))).toEqual([true, false, false]);
  });

  it('E-62 カンの判断（カン 52.6%・しない 47.4%）も、最大のボタンだけが正解。和了の判断も同じ決まり', () => {
    const kan = decisionAt('f9da87cbcd7af5e9', 7, 9);
    expect(kan.kind).toBe('kan');
    expect(isCorrectChoice(kan, { type: 'option', id: 'kan' })).toBe(true);
    expect(isCorrectChoice(kan, { type: 'option', id: 'pass' })).toBe(false);
    const win = decisions.find((d) => d.kind === 'win');
    if (!win) throw new Error('和了の判断がありません');
    const best = topButton(win);
    for (const o of answerOptions(win)) {
      expect(isCorrectChoice(win, { type: 'option', id: o.id }), o.id).toBe(o.probability >= (best?.probability ?? 0) - 1e-12);
    }
  });

  it('E-62 固定データの全ての鳴き・カン・和了の判断: 正解のボタンは確率が最大のものだけで、一発正解は先頭の 1 つ', () => {
    let checked = 0;
    for (const d of decisions) {
      if (d.kind !== 'call' && d.kind !== 'kan' && d.kind !== 'win') continue;
      const options = answerOptions(d);
      const max = Math.max(...options.map((o) => o.probability));
      const correct = options.filter((o) => isCorrectChoice(d, { type: 'option', id: o.id }));
      expect(correct.length, `${d.kyokuLabel} ${d.junme}巡目`).toBeGreaterThanOrEqual(1);
      for (const o of correct) expect(o.probability).toBeCloseTo(max, 9);
      const firstTry = options.filter((o) => matchesTopChoice(d, { type: 'option', id: o.id }));
      expect(firstTry.map((o) => o.id)).toEqual([correct[0]?.id]);
      checked += 1;
    }
    expect(checked).toBe(228);
  });
});

describe('E-63 リーチの正解: リーチかダマかは確率の大きいほう、切る牌はその側の候補の1位の半分以上', () => {
  // 002c: 位置3（局の並びの 4 番目）の 5巡目。リーチ 99.5%・宣言牌の局面あり（8m 84.9%・5m 15.1%）
  const reachWithDeclaration = decisionAt('002ca97adccc486d', 3, 5);
  // 002c: 位置2 の 8巡目。リーチ 0.17%（ダマで 7s 93.5%・1s 6.2%）。実戦はダマ
  const reachRare = decisionAt('002ca97adccc486d', 2, 13);
  // 002c: 位置2 の 9巡目。リーチ 50.7%・ダマ 49.3%。実戦はダマ
  const reachCoinflip = decisionAt('002ca97adccc486d', 2, 14);

  it('E-63 宣言牌の局面は、実戦でリーチしたときだけ、リーチの判断に結びつく（すぐ次の判断が at_self_riichi のとき）', () => {
    let withDeclaration = 0;
    for (const id of [...FX1_IDS, FX4_ID, '20261011-153540']) {
      const game = load(id);
      for (const d of game.decisions) {
        if (d.kind !== 'riichi') {
          expect(d.declaration).toBeUndefined();
          continue;
        }
        const next = game.decisions[d.index + 1];
        const expected = next !== undefined && next.kyokuPosition === d.kyokuPosition && next.entry.at_self_riichi ? next.entry : undefined;
        expect(d.declaration).toBe(expected);
        if (d.declaration !== undefined) {
          withDeclaration += 1;
          expect(d.entry.actual.type).toBe('reach');
        }
      }
    }
    expect(withDeclaration).toBe(7);
  });

  it('E-63 リーチ 99.5%・宣言牌の局面あり: 実戦はリーチ（宣言牌 8m）で一発正解。ダマの答えは牌が合っていても不正解', () => {
    const d = reachWithDeclaration;
    expect(d.kind).toBe('riichi');
    const probabilities = riichiProbabilities(d.entry);
    expect(probabilities.reach).toBeCloseTo(0.9954, 3);
    expect(actualChoice(d)).toEqual({ type: 'riichi', tile: '8m' });
    expect(topChoice(d)).toEqual({ type: 'riichi', tile: '8m' });
    expect(actualText(d)).toBe('リーチ（打8m）');
    expect(isCorrectChoice(d, { type: 'riichi', tile: '8m' })).toBe(true);
    expect(matchesTopChoice(d, { type: 'riichi', tile: '8m' })).toBe(true);
    // 宣言牌が 1位の半分に届かない（15.1% < 84.9% の半分）
    expect(isCorrectChoice(d, { type: 'riichi', tile: '5m' })).toBe(false);
    expect(judgeRiichi(d, { type: 'riichi', tile: '5m' })).toMatchObject({ sideCorrect: true, tileCorrect: false, matchesTop: false });
    // 宣言牌の局面の候補に無い牌は、確率 0
    expect(isCorrectChoice(d, { type: 'riichi', tile: '1s' })).toBe(false);
    // ダマは、リーチの確率のほうが大きいので不正解（ダマの打牌の候補の1位でも）
    const damaTop = discardCandidates(d.entry)[0]?.tile ?? '';
    expect(isCorrectChoice(d, { type: 'dahai', tile: damaTop })).toBe(false);
    expect(judgeRiichi(d, { type: 'dahai', tile: damaTop })).toMatchObject({ sideCorrect: false, matchesTop: false });
    expect(choiceText(d, { type: 'riichi', tile: '5m' })).toBe('リーチ（打5m）');
    expect(choiceText(d, { type: 'riichi', tile: null })).toBe('リーチ');
    expect(choiceText(d, { type: 'dahai', tile: '8m' })).toBe('打8m');
  });

  it('E-63 答えが指す確率: リーチは「リーチの確率 × 宣言牌の局面での牌の確率」、ダマは判断の打牌の確率', () => {
    const d = reachWithDeclaration;
    const decl = d.declaration;
    if (!decl) throw new Error('宣言牌の局面がありません');
    const reach = riichiProbabilities(d.entry).reach;
    expect(choiceProbability(d, { type: 'riichi', tile: '8m' })).toBeCloseTo(reach * discardProbability(decl, '8m'), 12);
    expect(choiceProbability(d, { type: 'riichi', tile: null })).toBeCloseTo(reach, 12);
    expect(choiceProbability(d, { type: 'dahai', tile: '8m' })).toBeCloseTo(discardProbability(d.entry, '8m'), 12);
    expect(topProbability(d)).toBeCloseTo(reach * discardProbability(decl, '8m'), 12);
  });

  it('E-63 リーチ 0.17%（実戦はダマ）: ダマの打牌が正解の側。候補の1位は一発正解、1位の半分に届かない牌は不正解、リーチは不正解', () => {
    const d = reachRare;
    expect(riichiProbabilities(d.entry).reach).toBeCloseTo(0.0017, 4);
    expect(d.declaration).toBeUndefined();
    expect(actualChoice(d)).toEqual({ type: 'dahai', tile: '7s' });
    expect(actualText(d)).toBe('打7s');
    expect(isCorrectChoice(d, { type: 'dahai', tile: '7s' })).toBe(true);
    expect(matchesTopChoice(d, { type: 'dahai', tile: '7s' })).toBe(true);
    // 1s は 6.2%（1位 93.5% の半分に届かない）
    expect(isCorrectChoice(d, { type: 'dahai', tile: '1s' })).toBe(false);
    expect(isCorrectChoice(d, { type: 'riichi', tile: null })).toBe(false);
    expect(matchesTopChoice(d, { type: 'riichi', tile: null })).toBe(false);
  });

  it('E-63 ダマの打牌は、ダマの候補の1位の確率の半分以上なら正解（1位でなければ一発正解にはならない）。ちょうど半分も正解', () => {
    const d = decisionAt('002ca97adccc486d', 15, 10);
    const [first, second] = discardCandidates(d.entry);
    expect(riichiProbabilities(d.entry).reach).toBeLessThan(0.05);
    expect(second?.probability ?? 0).toBeGreaterThanOrEqual((first?.probability ?? 1) / 2);
    expect(isCorrectChoice(d, { type: 'dahai', tile: second?.tile ?? '' })).toBe(true);
    expect(matchesTopChoice(d, { type: 'dahai', tile: second?.tile ?? '' })).toBe(false);
    // 候補の確率を、ちょうど半分に置き換える
    const details = d.entry.details.map((detail) =>
      detail.action.type === 'dahai' && detail.action.pai === second?.tile ? { ...detail, prob: (first?.probability ?? 0) / 2 } : detail,
    );
    const half = { ...d, entry: { ...d.entry, details } };
    expect(isCorrectChoice(half, { type: 'dahai', tile: second?.tile ?? '' })).toBe(true);
  });

  it('E-63 リーチ 50.7%・ダマ 49.3%（実戦はダマ）: 大きいのはリーチ。ダマの答えは、実戦と同じ牌でも不正解。宣言牌の局面が無いリーチは、リーチかどうかだけで決まり、一発正解', () => {
    const d = reachCoinflip;
    const { reach, dama } = riichiProbabilities(d.entry);
    expect(reach).toBeCloseTo(0.5068, 3);
    expect(dama).toBeCloseTo(0.4932, 3);
    expect(d.declaration).toBeUndefined();
    expect(actualChoice(d)).toEqual({ type: 'dahai', tile: 'N' });
    const top = discardCandidates(d.entry)[0]?.tile ?? '';
    expect(isCorrectChoice(d, { type: 'dahai', tile: top })).toBe(false);
    expect(isCorrectChoice(d, actualChoice(d))).toBe(false);
    expect(topChoice(d)).toEqual({ type: 'riichi', tile: null });
    expect(isCorrectChoice(d, { type: 'riichi', tile: null })).toBe(true);
    expect(matchesTopChoice(d, { type: 'riichi', tile: null })).toBe(true);
  });

  it('E-63 実戦でリーチしたが宣言牌の局面が牌譜に無い場面: 実戦の答えは tile が null のリーチ', () => {
    const d = decisionAt('3a36dac7c7fc18ce', 1, 14);
    expect(d.entry.actual.type).toBe('reach');
    expect(d.declaration).toBeUndefined();
    expect(actualChoice(d)).toEqual({ type: 'riichi', tile: null });
    expect(actualText(d)).toBe('リーチ');
    expect(isCorrectChoice(d, actualChoice(d))).toBe(true);
    expect(matchesTopChoice(d, actualChoice(d))).toBe(true);
  });

  it('E-63 リーチとダマの確率が同じなら、どちらの側も正解（一発正解の側はリーチ）', () => {
    const base = reachWithDeclaration;
    const details = base.entry.details.map((detail) => {
      if (detail.action.type === 'reach') return { ...detail, prob: 0.5 };
      if (detail.action.type === 'dahai') return { ...detail, prob: detail.action.pai === '8m' ? 0.5 : 0 };
      return detail;
    });
    const d = { ...base, entry: { ...base.entry, details } };
    expect(riichiProbabilities(d.entry)).toEqual({ reach: 0.5, dama: 0.5 });
    expect(isCorrectChoice(d, { type: 'dahai', tile: '8m' })).toBe(true);
    expect(isCorrectChoice(d, { type: 'riichi', tile: '8m' })).toBe(true);
    expect(riichiTopSide(d.entry)).toBe('riichi');
    expect(matchesTopChoice(d, { type: 'riichi', tile: '8m' })).toBe(true);
    expect(matchesTopChoice(d, { type: 'dahai', tile: '8m' })).toBe(false);
  });

  it('E-63 宣言牌の局面の候補は、1位の半分以上なら正解（赤五と普通の五は同じ牌として1位に当たる）', () => {
    const base = reachWithDeclaration;
    const decl = base.declaration;
    if (!decl) throw new Error('宣言牌の局面がありません');
    const details = decl.details.map((detail) =>
      detail.action.type === 'dahai' && detail.action.pai === '5m' ? { ...detail, prob: 0.45 } : detail.action.type === 'dahai' ? { ...detail, prob: 0.55 } : detail,
    );
    const d = { ...base, declaration: { ...decl, details } };
    expect(isCorrectChoice(d, { type: 'riichi', tile: '5m' })).toBe(true);
    expect(matchesTopChoice(d, { type: 'riichi', tile: '5m' })).toBe(false);
    expect(isCorrectChoice(d, { type: 'riichi', tile: '8m' })).toBe(true);
    expect(sameChoice({ type: 'riichi', tile: '5mr' }, { type: 'riichi', tile: '5m' })).toBe(true);
    expect(sameChoice({ type: 'riichi', tile: null }, { type: 'riichi', tile: '5m' })).toBe(false);
    expect(sameChoice({ type: 'riichi', tile: null }, { type: 'riichi', tile: null })).toBe(true);
    expect(sameChoice({ type: 'riichi', tile: '5m' }, { type: 'dahai', tile: '5m' })).toBe(false);
  });

  it('E-63 前の形（ボタン「リーチ」「しない」）で保存した答えは、前のとおり読める（言い方・確率・前の決まりでの判定）', () => {
    const d = reachWithDeclaration;
    expect(choiceText(d, { type: 'option', id: 'reach' })).toBe('リーチ');
    expect(choiceText(d, { type: 'option', id: 'pass' })).toBe('リーチしない');
    const reach = answerOptions(d).find((o) => o.id === 'reach');
    expect(choiceProbability(d, { type: 'option', id: 'reach' })).toBeCloseTo(reach?.probability ?? NaN, 12);
    expect(isCorrectChoice(d, { type: 'option', id: 'reach' })).toBe(true);
    expect(matchesTopChoice(d, { type: 'option', id: 'reach' })).toBe(true);
    expect(isCorrectChoice(d, { type: 'option', id: 'pass' })).toBe(false);
    expect(matchesTopChoice(d, { type: 'option', id: 'pass' })).toBe(false);
  });

  it('E-63 リーチの判断の細かいミス（E-46）は、前と同じく、リーチするかどうかだけで決まる（宣言牌では決まらない）', () => {
    for (const d of decisions) {
      if (d.kind !== 'riichi') continue;
      const topSide = topButton(d)?.id;
      const actualSide = d.entry.actual.type === 'reach' ? 'reach' : 'pass';
      expect(isFineMiss(d), `${d.kyokuLabel} ${d.junme}巡目`).toBe(topSide !== actualSide);
    }
  });
});
