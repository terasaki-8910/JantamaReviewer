import { describe, expect, it } from 'vitest';

import {
  type ActionEvent,
  type EpsilonCandidateRow,
  type EpsilonDecisionStep,
  type EpsilonResult,
  DEFAULT_EPSILON_BAD_MOVE_RULE,
  alignEpsilon,
  epsilonActionKey,
  epsilonActionOf,
  epsilonCandidatesOf,
  epsilonDisplayProbabilities,
  epsilonMetrics,
  importReportText,
  readEpsilonResult,
  readEpsilonResultText,
  readEpsilonResultV6,
  readEpsilonResultV7,
  splitKyokus,
} from '../src/index';
import { EPSILON_FIXTURE_IDS, loadEpsilonText } from './helpers/epsilon-fixtures';
import { loadReportText } from './helpers/fixtures';

// Epsilon-Prism の結果文書（形の番号 6。Epsilon AI Reviewer v760 の解析エンジンが書いたもの）と、JantamaReviewer の判断の当てはめ（F26）。

function loadGame(id: string) {
  const imported = importReportText(loadReportText(id));
  if (!imported.ok) throw new Error(imported.error.message);
  return imported.value;
}

function loadResult(id: string): EpsilonResult {
  const read = readEpsilonResultText(loadEpsilonText(id));
  if (!read.ok) throw new Error(read.error.message);
  return read.value;
}

describe('Epsilon: 7 つの半荘の結果文書（形の番号 6）', () => {
  for (const id of EPSILON_FIXTURE_IDS) {
    describe(id, () => {
      const game = loadGame(id);
      const result = loadResult(id);
      const alignment = alignEpsilon(game, result);

      it('局の最初の出来事の位置が、取り込んだ局の start_kyoku の位置と同じで、出来事の種類が牌譜と 1 つずつ合う', () => {
        expect(result.format).toBe(6);
        expect(result.model).toMatchObject({ modelId: 'epsilon-prism', revision: 'v760' });
        expect(result.rounds.map((round) => round.firstEvent)).toEqual(game.kyokus.map((kyoku) => kyoku.startIndex));
        const log = game.report.mjai_log;
        let events = 0;
        for (const round of result.rounds) {
          let position = round.firstEvent;
          for (const step of round.steps) {
            if (!('event' in step)) continue;
            expect(log[position]?.type, `${position} 番目`).toBe(step.event);
            position += 1;
            events += 1;
          }
        }
        // 出来事の数は、局ごとに牌譜の局の出来事の数と同じ（最後の局だけ、end_game がもう 1 つ続く）
        const kyokus = splitKyokus(log);
        const counts = result.rounds.map((round) => round.steps.filter((step) => 'event' in step).length);
        expect(counts.slice(0, -1)).toEqual(kyokus.slice(0, -1).map((kyoku) => kyoku.events.length));
        expect(counts[counts.length - 1]).toBe((kyokus[kyokus.length - 1]?.events.length ?? 0) + 1);
        expect(events).toBe(counts.reduce((sum, count) => sum + count, 0));
        expect(log[log.length - 1]?.type).toBe('end_game');
        expect(alignment.problems).toEqual([]);
      });

      it('どの判断も当てはまる（当てはまらない判断が 0）', () => {
        expect(game.decisions.length).toBeGreaterThan(50);
        expect(alignment.unaligned).toEqual([]);
        expect(alignment.judgements).toHaveLength(game.decisions.length);
        expect(alignment.judgements.map((j) => j.decisionIndex)).toEqual(game.decisions.map((d) => d.index));
      });

      it('実戦の行動は、どの判断でも Epsilon の候補の中にある', () => {
        const missing = alignment.judgements.filter((j) => j.loggedIndex === null).map((j) => j.decisionIndex);
        expect(missing).toEqual([]);
        for (const j of alignment.judgements) {
          const logged = j.candidates[j.loggedIndex as number] as { action: ActionEvent };
          expect(epsilonActionKey(logged.action)).toBe(epsilonActionKey(j.logged));
        }
      });

      it('Epsilon の chosen（牌譜で選んだ候補）と、結果 JSON の実戦の行動が食い違う判断が無い', () => {
        const differ = alignment.judgements.filter((j) => j.chosenMatches === false).map((j) => j.decisionIndex);
        expect(differ).toEqual([]);
        expect(alignment.judgements.some((j) => j.chosenMatches === true)).toBe(true);
      });

      it('候補は最善が先で、確率は足して 1、損失は 0 以上で、最善の損失は 0', () => {
        for (const j of alignment.judgements) {
          const losses = j.candidates.map((c) => c.loss as number);
          expect(losses[0]).toBe(0);
          expect([...losses].sort((a, b) => a - b)).toEqual(losses);
          expect(losses.every((loss) => loss >= 0)).toBe(true);
          const total = j.candidates.reduce((sum, c) => sum + c.prob, 0);
          expect(total).toBeCloseTo(1, 4);
          expect(j.best).toBe(j.candidates[0]);
          expect(j.loggedRank).not.toBeNull();
          expect(j.agrees).toBe(j.loggedRank === 1);
        }
      });

      it('候補の行動の鍵は、1 つの判断の中で重ならない（打牌のツモ切りと手出しは 1 つにまとまっている）', () => {
        for (const j of alignment.judgements) {
          const keys = j.candidates.map((c) => epsilonActionKey(c.action));
          expect(new Set(keys).size).toBe(keys.length);
        }
      });
    });
  }

  it('リーチの分かれ目: 実戦でリーチを宣言した判断が実際にあり、リーチの損失と宣言牌の局面の損失が、文書の行から決まる', () => {
    let declared = 0;
    for (const id of EPSILON_FIXTURE_IDS) {
      const game = loadGame(id);
      const result = loadResult(id);
      const alignment = alignEpsilon(game, result);
            for (const decision of game.decisions) {
        if (!decision.entry.at_self_riichi) continue;
        declared += 1;
        const declaration = alignment.byDecision.get(decision.index);
        expect(declaration?.declaration).toBe(true);
        // 直前の判断（リーチするかどうか）は、1 つ前のリーチの判断
        const before = game.decisions[decision.index - 1];
        expect(before?.kind).toBe('riichi');
        expect(before?.entry.actual.type).toBe('reach');
        const normal = alignment.byDecision.get((before as { index: number }).index);
        expect(normal?.declaration).toBe(false);
        // 文書の行から求める（判断の位置は、局の出来事を 1 つずつ数えて、テストの中で別に求める）
        const step = findStep(result, game.playerId, (before as { eventIndex: number }).eventIndex);
        const rows = (step?.candidates ?? []) as unknown as [number, number][];
        const riichiRows = rows.filter(([id2]) => id2 >= 294 && id2 <= 367);
        expect(riichiRows.length).toBeGreaterThan(0);
        const minRiichi = Math.min(...riichiRows.map((row) => row[1]));
        const reach = normal?.candidates.find((c) => c.action.type === 'reach');
        expect(reach?.loss).toBe(minRiichi);
        // 宣言牌の局面: 候補はすべて打牌で、損失は、リーチ宣言つきの打牌の中の最善で引き直したもの
        expect(declaration?.candidates.every((c) => c.action.type === 'dahai')).toBe(true);
        expect(declaration?.candidates[0]?.loss).toBe(0);
        const distinct = new Set(riichiRows.map(([actionId]) => epsilonActionOf(actionId).tile));
        expect(declaration?.candidates).toHaveLength(distinct.size);
        const best = declaration?.candidates[0]?.action as { pai: string };
        const bestRows = riichiRows.filter(([actionId]) => epsilonActionOf(actionId).tile === best.pai);
        expect(Math.min(...bestRows.map((row) => row[1]))).toBe(minRiichi);
        expect(declaration?.candidates.reduce((sum, c) => sum + c.prob, 0)).toBeCloseTo(1, 6);
      }
    }
    // 7 つの半荘の中に、実戦でリーチを宣言した判断（宣言牌の局面）が 7 つある（3・1・1・0・1・1・0。固定のデータなので、数も固定）
    expect(declared).toBe(7);
  });

  it('悪手や一致の指標は、数えた判断の数と合い、基準を替えると悪手の数が変わる', () => {
    for (const id of EPSILON_FIXTURE_IDS) {
      const alignment = alignEpsilon(loadGame(id), loadResult(id));
      const placeholder = epsilonMetrics(alignment.judgements, DEFAULT_EPSILON_BAD_MOVE_RULE);
      expect(placeholder.decisions).toBe(alignment.judgements.length);
      expect(placeholder.agreed).toBe(alignment.judgements.filter((j) => j.agrees).length);
      expect(placeholder.agreementRate).toBeCloseTo(placeholder.agreed / placeholder.decisions, 12);
      expect(placeholder.meanLoss).toBeGreaterThanOrEqual(0);
      const strict = epsilonMetrics(alignment.judgements, { kind: 'prob', below: 0.2 });
      const lenient = epsilonMetrics(alignment.judgements, { kind: 'prob', below: 0.001 });
      expect(strict.badMoves).toBeGreaterThanOrEqual(placeholder.badMoves);
      expect(placeholder.badMoves).toBeGreaterThanOrEqual(lenient.badMoves);
      const byLoss = epsilonMetrics(alignment.judgements, { kind: 'loss', atLeast: 0.01 });
      expect(byLoss.badMoves).toBe(alignment.judgements.filter((j) => (j.loggedLoss as number) >= 0.01).length);
    }
  });

  it('結果文書と牌譜が合わないときは、何も当てずに理由を返す（近くの判断へ当てない）', () => {
    const game = loadGame('5b821c8a048ff791');
    const result = loadResult('5b821c8a048ff791');
    const shifted: EpsilonResult = { ...result, rounds: result.rounds.map((round, i) => (i === 0 ? { ...round, firstEvent: round.firstEvent + 1 } : round)) };
    const alignment = alignEpsilon(game, shifted);
    expect(alignment.judgements).toEqual([]);
    expect(alignment.unaligned).toHaveLength(game.decisions.length);
    expect(alignment.problems[0]).toContain('rounds[0].steps[0]');
    // 同じ席の判断が同じ出来事に 2 つあるときも、上書きせずに断る
    const steps = result.rounds[0]?.steps ?? [];
    const firstDecision = steps.findIndex((step) => 'seat' in step);
    const duplicated: EpsilonResult = {
      ...result,
      rounds: result.rounds.map((round, i) => (i === 0 ? { ...round, steps: [...steps.slice(0, firstDecision + 1), steps[firstDecision] as (typeof steps)[number], ...steps.slice(firstDecision + 1)] } : round)),
    };
    const dup = alignEpsilon(game, duplicated);
    expect(dup.judgements).toEqual([]);
    expect(dup.problems.join('\n')).toContain('2 つあります');
  });
});

/** (席, cause) の判断を、文書から探す。cause は、明示があればそれ、無ければ直前の出来事の位置。 */
function findStep(result: EpsilonResult, seat: number, cause: number): EpsilonDecisionStep | undefined {
  for (const round of result.rounds) {
    let position = round.firstEvent;
    for (const step of round.steps) {
      if ('event' in step) {
        position += 1;
        continue;
      }
      if (step.seat === seat && (step.cause ?? position - 1) === cause) return step;
    }
  }
  return undefined;
}

describe('Epsilon: 候補を結果 JSON の行動の言葉にする', () => {
  const dahaiContext = { seat: 0 as const, cause: { type: 'tsumo' as const, actor: 0 as const, pai: '3p' } };

  function step(rows: EpsilonCandidateRow[], extra: Partial<EpsilonDecisionStep> = {}): EpsilonDecisionStep {
    return { seat: 0, candidates: rows, ...extra };
  }

  it('行動 ID の並び: 打牌 0..73（手出し・ツモ切り・赤）、鳴き、カン、リーチ宣言つきの打牌 294..367、和了・見送り・九種九牌・北抜き', () => {
    expect(epsilonActionOf(0)).toEqual({ type: 'DAHAI', tsumogiri: false, tile: '1m' });
    expect(epsilonActionOf(33)).toEqual({ type: 'DAHAI', tsumogiri: false, tile: 'C' });
    expect(epsilonActionOf(34)).toEqual({ type: 'DAHAI', tsumogiri: true, tile: '1m' });
    expect(epsilonActionOf(67)).toEqual({ type: 'DAHAI', tsumogiri: true, tile: 'C' });
    expect(epsilonActionOf(68)).toEqual({ type: 'DAHAI', tsumogiri: false, tile: '5mr' });
    expect(epsilonActionOf(70)).toEqual({ type: 'DAHAI', tsumogiri: false, tile: '5sr' });
    expect(epsilonActionOf(71)).toEqual({ type: 'DAHAI', tsumogiri: true, tile: '5mr' });
    expect(epsilonActionOf(73)).toEqual({ type: 'DAHAI', tsumogiri: true, tile: '5sr' });
    expect(epsilonActionOf(74).type).toBe('CHI');
    expect(epsilonActionOf(154).type).toBe('CHI');
    expect(epsilonActionOf(155).type).toBe('PON');
    expect(epsilonActionOf(191).type).toBe('PON');
    expect(epsilonActionOf(192).type).toBe('DAIMINKAN');
    expect(epsilonActionOf(225).type).toBe('DAIMINKAN');
    expect(epsilonActionOf(226).type).toBe('ANKAN');
    expect(epsilonActionOf(259).type).toBe('ANKAN');
    expect(epsilonActionOf(260).type).toBe('KAKAN');
    expect(epsilonActionOf(293).type).toBe('KAKAN');
    expect(epsilonActionOf(294)).toEqual({ type: 'RIICHI_DAHAI', tsumogiri: false, tile: '1m' });
    expect(epsilonActionOf(367)).toEqual({ type: 'RIICHI_DAHAI', tsumogiri: true, tile: '5sr' });
    expect(['TSUMO_AGARI', 'RON_AGARI', 'PASS', 'KYUSHU_KYUHAI', 'NUKI']).toEqual([368, 369, 370, 371, 372].map((id) => epsilonActionOf(id).type));
    expect(() => epsilonActionOf(373)).toThrow(RangeError);
    expect(() => epsilonActionOf(-1)).toThrow(RangeError);
  });

  it('打牌は、ツモ切りと手出しを牌ごとに 1 つにまとめる（損失は小さいほう、確率は和）。赤の 5 は別の牌', () => {
    const rows: EpsilonCandidateRow[] = [
      [34 + 2, 0], // 3m ツモ切り
      [2, 0.001], // 3m 手出し
      [4, 0.002], // 5m
      [68, 0.0004], // 5m 赤 手出し
    ];
    const out = epsilonCandidatesOf(step(rows), 0.002, dahaiContext);
    expect(out.map((c) => epsilonActionKey(c.action))).toEqual(['dahai:3m', 'dahai:5mr', 'dahai:5m']);
    const three = out[0];
    expect(three?.loss).toBe(0);
    expect(three?.action).toMatchObject({ type: 'dahai', pai: '3m', tsumogiri: true });
    const expectedProbs = epsilonDisplayProbabilities([0, 0.001, 0.002, 0.0004], 0.002);
    expect(three?.prob).toBeCloseTo((expectedProbs[0] as number) + (expectedProbs[1] as number), 12);
    expect(out.reduce((sum, c) => sum + c.prob, 0)).toBeCloseTo(1, 6);
  });

  it('リーチの判断: reach はリーチ宣言つきの打牌の最小の損失、宣言牌の局面は宣言つきの打牌だけを最善で引き直す', () => {
    const rows: EpsilonCandidateRow[] = [
      [294 + 6, 0.001], // リーチ 7m
      [294 + 4, 0.0035], // リーチ 5m
      [6, 0], // ダマ 7m
      [4, 0.01], // ダマ 5m
    ];
    const normal = epsilonCandidatesOf(step(rows), 0.002, dahaiContext);
    expect(normal.map((c) => c.action.type)).toEqual(['dahai', 'reach', 'dahai']);
    expect(normal[1]?.loss).toBe(0.001);
    // 宣言牌の局面
    const declaration = epsilonCandidatesOf(step(rows), 0.002, dahaiContext, true);
    expect(declaration.map((c) => epsilonActionKey(c.action))).toEqual(['dahai:7m', 'dahai:5m']);
    expect(declaration[0]?.loss).toBe(0);
    expect(declaration[1]?.loss).toBeCloseTo(0.0025, 12);
    expect(declaration[0]?.prob).toBeCloseTo(1 / (1 + Math.exp(-0.0025 / 0.002)), 4);
    expect(declaration.reduce((sum, c) => sum + c.prob, 0)).toBeCloseTo(1, 12);
  });

  it('鳴き・カン・和了・見送り・九種九牌を、結果 JSON の言葉にする', () => {
    const dahai = { seat: 0 as const, cause: { type: 'dahai' as const, actor: 3 as const, pai: '7m', tsumogiri: false } };
    const rows: EpsilonCandidateRow[] = [
      [370, 0], // 見送り
      [94, 0.01, ['7m', '8m', '9m']], // チー
      [160, 0.02, ['7m', '7m', '7m']], // ポン
      [200, 0.03, ['7m', '7m', '7m', '7m']], // 大明槓
      [369, 0.5], // ロン
    ];
    const out = epsilonCandidatesOf(step(rows), 0.002, dahai);
    const byKey = new Map(out.map((c) => [epsilonActionKey(c.action), c.action]));
    expect(byKey.get('none')).toEqual({ type: 'none' });
    expect(byKey.get('chi:7m,8m,9m')).toEqual({ type: 'chi', actor: 0, target: 3, pai: '7m', consumed: ['8m', '9m'] });
    expect(byKey.get('pon:7m,7m,7m')).toEqual({ type: 'pon', actor: 0, target: 3, pai: '7m', consumed: ['7m', '7m'] });
    expect(byKey.get('kan:7m,7m,7m,7m')).toEqual({ type: 'ankan', actor: 0, consumed: ['7m', '7m', '7m', '7m'] });
    expect(byKey.get('hora')).toEqual({ type: 'hora', actor: 0, target: 3 });
    // 自分のツモ番: ツモ和了・九種九牌・暗槓・加槓
    const own = epsilonCandidatesOf(
      step([
        [368, 0],
        [371, 0.1],
        [240, 0.2, ['P', 'P', 'P', 'P']],
        [270, 0.3, ['5pr', '5p', '5p', '5p']],
      ]),
      0.002,
      dahaiContext,
    );
    const ownByKey = new Map(own.map((c) => [epsilonActionKey(c.action), c.action]));
    expect(ownByKey.get('hora')).toEqual({ type: 'hora', actor: 0, target: 0 });
    expect(ownByKey.get('ryukyoku')).toEqual({ type: 'ryukyoku' });
    expect(ownByKey.get('kan:P,P,P,P')).toBeDefined();
    expect(ownByKey.get('kan:5pr,5p,5p,5p')).toBeDefined();
  });

  it('結果 JSON の実戦の行動と鍵が合う: 大明槓・加槓・暗槓は 4 枚の組、鳴きは pai と consumed の全部', () => {
    const daiminkan: ActionEvent = { type: 'daiminkan', actor: 0, target: 3, pai: '7m', consumed: ['7m', '7m', '7m'] };
    const kakan: ActionEvent = { type: 'kakan', actor: 0, pai: '7m', consumed: ['7m', '7m', '7m'] };
    const ankan: ActionEvent = { type: 'ankan', actor: 0, consumed: ['7m', '7m', '7m', '7m'] };
    expect(new Set([daiminkan, kakan, ankan].map(epsilonActionKey)).size).toBe(1);
    expect(epsilonActionKey({ type: 'chi', actor: 0, target: 3, pai: '8m', consumed: ['9m', '7m'] })).toBe('chi:7m,8m,9m');
    expect(epsilonActionKey({ type: 'dahai', actor: 0, pai: '5pr', tsumogiri: true })).toBe('dahai:5pr');
    expect(epsilonActionKey({ type: 'dahai', actor: 0, pai: '5p', tsumogiri: true })).not.toBe('dahai:5pr');
  });

  it('format 6 の判断が probabilities を持つときは、それを使う。温度が無い文書は、値がそのまま確率で、損失は null', () => {
    const rows: EpsilonCandidateRow[] = [
      [2, 0],
      [3, 0.01],
    ];
    const withProbabilities = epsilonCandidatesOf(step(rows, { probabilities: [0.7, 0.3] }), 0.002, dahaiContext);
    expect(withProbabilities.map((c) => c.prob)).toEqual([0.7, 0.3]);
    expect(withProbabilities.map((c) => c.loss)).toEqual([0, 0.01]);
    const noTemperature = epsilonCandidatesOf(step([[2, 0.8], [3, 0.2]]), undefined, dahaiContext);
    expect(noTemperature.map((c) => [c.prob, c.loss])).toEqual([
      [0.8, null],
      [0.2, null],
    ]);
    // 損失の無い文書でも、最善が先（確率の大きい順）
    const unsorted = epsilonCandidatesOf(step([[2, 0.2], [3, 0.8]]), undefined, dahaiContext);
    expect(unsorted.map((c) => c.prob)).toEqual([0.8, 0.2]);
  });

  it('指標は、損失の無い判断を平均から除き、実戦の手が候補に無い判断を数えない', () => {
    const judgement = (overrides: Record<string, unknown>) =>
      ({ decisionIndex: 0, declaration: false, candidates: [], logged: { type: 'none' }, loggedIndex: 0, loggedLoss: 0, loggedProb: 0.5, loggedRank: 1, best: {}, agrees: true, chosenMatches: null, ...overrides }) as never;
    const metrics = epsilonMetrics(
      [
        judgement({}),
        judgement({ loggedLoss: 0.02, loggedProb: 0.01, loggedRank: 3, agrees: false }),
        judgement({ loggedLoss: null, loggedProb: 0.9 }),
        judgement({ loggedIndex: null, loggedLoss: null, loggedProb: null, loggedRank: null, agrees: false }),
      ],
      { kind: 'prob', below: 0.05 },
    );
    expect(metrics).toMatchObject({ decisions: 3, agreed: 2, badMoves: 1 });
    expect(metrics.meanLoss).toBeCloseTo(0.01, 12);
    expect(metrics.agreementRate).toBeCloseTo(2 / 3, 12);
    expect(metrics.badMoveRate).toBeCloseTo(1 / 3, 12);
    expect(epsilonMetrics([], { kind: 'loss', atLeast: 0.01 })).toEqual({ decisions: 0, agreed: 0, agreementRate: null, meanLoss: null, badMoves: 0, badMoveRate: null });
    // 基準が損失のとき: 損失の無い判断は悪手に数えない
    expect(epsilonMetrics([judgement({ loggedLoss: 0.02 }), judgement({ loggedLoss: null })], { kind: 'loss', atLeast: 0.02 }).badMoves).toBe(1);
  });
});

/** 合成の文書（判断 1 つ）。format 7 の読み取りと、断る場合の試験に使う。 */
interface SyntheticDocument {
  format: number;
  rounds: ({ steps: Record<string, unknown>[] } & Record<string, unknown>)[];
  [key: string]: unknown;
}

function syntheticDocument(format: number, extra: Record<string, unknown> = {}): SyntheticDocument {
  const steps: Record<string, unknown>[] = [
    { event: 'start_kyoku' },
    { event: 'tsumo', actor: 0, delta: { players: [{ seat: 0, draw: '3p' }] } },
    { seat: 0, candidates: [[2, 0], [34, 0.01]], chosen: 0 },
    { event: 'dahai', actor: 0 },
    { event: 'end_kyoku' },
  ];
  return {
    format,
    resultId: '11111111-2222-3333-4444-555555555555',
    createdAt: '2026-12-06T00:00:00.000Z',
    model: { modelId: 'epsilon-prism', revision: 'v800', displayName: 'Epsilon-Prism', version: 'v800' },
    record: { source: 'mjai', names: ['A', 'B', 'C', 'D'], finalScores: [25000, 25000, 25000, 25000], roundCount: 1 },
    temperature: 0.002,
    rounds: [
      {
        roundIndex: 0,
        honba: 0,
        dealer: 0,
        firstEvent: 1,
        start: {},
        steps,
      },
    ],
    ...extra,
  };
}

describe('Epsilon: 形の番号 7 と、読めない文書', () => {
  it('format 7 の合成の文書を読む（判断に delta・probabilities が無く、北抜きの出来事と行動 ID 372 がある）', () => {
    const doc = syntheticDocument(7);
    doc.rounds[0]?.steps.push({ event: 'kita', actor: 1 }, { seat: 2, candidates: [[372, 0], [370, 0.5]] });
    const read = readEpsilonResultV7(doc);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.value.format).toBe(7);
    expect(read.value.temperature).toBe(0.002);
    expect(read.value.model.revision).toBe('v800');
    expect(read.value.rounds[0]?.steps).toHaveLength(7);
    const dispatched = readEpsilonResult(doc);
    expect(dispatched.ok && dispatched.value.format).toBe(7);
    // format 7 では、判断の probabilities は読まない（書き手が書かない）
    const withProbabilities = syntheticDocument(7);
    (withProbabilities.rounds[0]?.steps[2] as Record<string, unknown>).probabilities = [0.9, 0.1];
    const ignored = readEpsilonResultV7(withProbabilities);
    expect(ignored.ok && (ignored.value.rounds[0]?.steps[2] as EpsilonDecisionStep).probabilities).toBeUndefined();
  });

  it('format 6 は、行動 ID 372 と kita を断る。format 7 のリーダーは format 6 の文書を断る（1 つの形に 1 つの関数）', () => {
    const v6 = syntheticDocument(6);
    expect(readEpsilonResultV6(v6).ok).toBe(true);
    expect(readEpsilonResultV7(v6).ok).toBe(false);
    expect(readEpsilonResultV6(syntheticDocument(7)).ok).toBe(false);
    const nuki = syntheticDocument(6);
    (nuki.rounds[0]?.steps[2] as { candidates: unknown[] }).candidates.push([372, 0.3]);
    const refusedNuki = readEpsilonResultV6(nuki);
    expect(refusedNuki.ok).toBe(false);
    if (!refusedNuki.ok) expect(refusedNuki.error.message).toContain('rounds[0].steps[2].candidates[2][0]');
    const kita = syntheticDocument(6);
    kita.rounds[0]?.steps.push({ event: 'kita', actor: 1 });
    expect(readEpsilonResultV6(kita).ok).toBe(false);
  });

  it('知らない形の番号・形の番号が無い文書・JSON でない文字は、日本語の理由つきで断る', () => {
    for (const format of [5, 8, 0, '6', null, undefined]) {
      const read = readEpsilonResult(syntheticDocument(format as number));
      expect(read.ok, String(format)).toBe(false);
      if (!read.ok) {
        expect(read.error.message).toContain('読めません');
        expect(read.error.message).toContain('6 と 7');
      }
    }
    const missing = readEpsilonResult({});
    expect(!missing.ok && missing.error.message).toContain('形の番号がありません');
    const arrayDoc = readEpsilonResult([]);
    expect(arrayDoc.ok).toBe(false);
    const text = readEpsilonResultText('{ not json');
    expect(!text.ok && text.error.message).toContain('JSON として正しくありません');
  });

  it('壊れた項目は、場所つきで断る', () => {
    const cases: [string, (doc: SyntheticDocument) => void, string][] = [
      ['resultId', (doc) => ((doc as Record<string, unknown>).resultId = 7), 'resultId'],
      ['model', (doc) => ((doc as Record<string, unknown>).model = { modelId: 'x' }), 'model.revision'],
      ['temperature', (doc) => ((doc as Record<string, unknown>).temperature = 0), 'temperature'],
      ['rounds', (doc) => ((doc as Record<string, unknown>).rounds = {}), 'rounds'],
      ['firstEvent', (doc) => ((doc.rounds[0] as Record<string, unknown>).firstEvent = -1), 'rounds[0].firstEvent'],
      ['step', (doc) => doc.rounds[0]?.steps.push({}), 'rounds[0].steps[5]'],
      ['event', (doc) => doc.rounds[0]?.steps.push({ event: 'nuki' }), 'rounds[0].steps[5].event'],
      ['seat', (doc) => ((doc.rounds[0]?.steps[2] as Record<string, unknown>).seat = 4), 'rounds[0].steps[2].seat'],
      ['candidates', (doc) => ((doc.rounds[0]?.steps[2] as Record<string, unknown>).candidates = []), 'rounds[0].steps[2].candidates'],
      ['chosen', (doc) => ((doc.rounds[0]?.steps[2] as Record<string, unknown>).chosen = 9), 'rounds[0].steps[2].chosen'],
      ['tiles', (doc) => ((doc.rounds[0]?.steps[2] as { candidates: unknown[] }).candidates[0] = [74, 0, ['9z']]), 'rounds[0].steps[2].candidates[0][2][0]'],
      ['value', (doc) => ((doc.rounds[0]?.steps[2] as { candidates: unknown[] }).candidates[0] = [2, 'x']), 'rounds[0].steps[2].candidates[0][1]'],
    ];
    for (const [name, mutate, where] of cases) {
      const doc = syntheticDocument(6);
      mutate(doc);
      const read = readEpsilonResultV6(doc);
      expect(read.ok, name).toBe(false);
      if (!read.ok) expect(read.error.path, name).toBe(where);
    }
  });

  it('読んだ文書は、指標と当てはめの前提（temperature・rounds）を保つ', () => {
    for (const id of EPSILON_FIXTURE_IDS) {
      const result = loadResult(id);
      expect(result.temperature).toBe(0.002);
      expect(result.rounds.length).toBe(result.record.roundCount);
    }
  });
});
