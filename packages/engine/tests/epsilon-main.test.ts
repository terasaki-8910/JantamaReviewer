import { describe, expect, it } from 'vitest';

import {
  type Decision,
  type ImportedGame,
  type MainJudge,
  type ProblemSource,
  DEFAULT_MAIN_AI,
  EPSILON_AUTHOR_BAD_MOVE_RULE,
  MAIN_AI_NAMES,
  actualChoice,
  alignEpsilon,
  answerOptions,
  belongsInReview,
  buildReplayTimeline,
  closeCallRatioOf,
  createEpsilonMain,
  discardCandidates,
  epsilonEntryOf,
  epsilonMetrics,
  importReportText,
  isCloseCall,
  isCorrectChoice,
  isFineMiss,
  judgedByOtherAi,
  keyOfDecision,
  listCloseCallProblems,
  listProblems,
  listReplayScenes,
  matchesTopChoice,
  normalizeMainAi,
  plainTile,
  readEpsilonResultText,
  replayMismatches,
  topButton,
  topChoice,
  topProbability,
} from '../src/index';
import { EPSILON_FIXTURE_IDS, loadEpsilonText } from './helpers/epsilon-fixtures';
import { loadReportText } from './helpers/fixtures';

// 「Epsilon を主にする」設定（main_ai = "epsilon"）の判定の決まり（docs/epsilon-ui.md の 10 章）。固定データ 7 半荘の、本物の Epsilon の結果で確かめる。

interface Loaded {
  id: string;
  game: ImportedGame;
  main: MainJudge;
  judgements: ReturnType<typeof alignEpsilon>['judgements'];
  alignment: ReturnType<typeof alignEpsilon>;
}

function load(id: string): Loaded {
  const imported = importReportText(loadReportText(id));
  if (!imported.ok) throw new Error(imported.error.message);
  const read = readEpsilonResultText(loadEpsilonText(id));
  if (!read.ok) throw new Error(read.error.message);
  const alignment = alignEpsilon(imported.value, read.value);
  return { id, game: imported.value, main: createEpsilonMain(alignment), judgements: alignment.judgements, alignment };
}

const games = EPSILON_FIXTURE_IDS.map(load);

function viewOf(loaded: Loaded, decision: Decision) {
  const view = loaded.main(decision);
  if (view === null) throw new Error(`${loaded.id}: 判断 ${decision.index} に Epsilon の評価が当てはまりません`);
  return view;
}

/** 7 半荘の判断すべて（半荘ごとの読み込み結果つき）。 */
const all = games.flatMap((loaded) => loaded.game.decisions.map((decision) => ({ loaded, decision, view: viewOf(loaded, decision) })));

describe('設定 main_ai の値', () => {
  it('"epsilon" のほかは、すべて Mortal（既定）', () => {
    expect(DEFAULT_MAIN_AI).toBe('mortal');
    expect(normalizeMainAi('epsilon')).toBe('epsilon');
    for (const bad of ['mortal', 'Epsilon', '', null, undefined, 1, true, {}]) expect(normalizeMainAi(bad)).toBe('mortal');
    expect(MAIN_AI_NAMES).toEqual({ mortal: 'Mortal', epsilon: 'Epsilon' });
  });
});

describe('Epsilon の判断（判定の関数に読ませる形）: 前提', () => {
  it('固定データ 7 半荘の判断すべてに、Epsilon の判断が作れる（実戦の手が Epsilon の候補に無い判断は 0 件）', () => {
    expect(all.length).toBe(1159);
    for (const { decision, view, loaded } of all) {
      expect(view.decision.entry.actual_index, `${loaded.id}#${decision.index}`).toBeGreaterThanOrEqual(0);
      expect(view.decision.entry.details[view.decision.entry.actual_index]).toBeDefined();
    }
  });

  it('元の判断の盤面・種類・巡目・実戦の手は、そのまま。候補だけが Epsilon のもの（損失の小さい順 = q_value の大きい順）', () => {
    for (const { decision, view } of all) {
      expect(view.decision.board).toBe(decision.board);
      expect(view.decision.kind).toBe(decision.kind);
      expect(view.decision.index).toBe(decision.index);
      expect(view.decision.entry.junme).toBe(decision.entry.junme);
      expect(view.decision.entry.actual).toBe(decision.entry.actual);
      const details = view.decision.entry.details;
      const q = details.map((detail) => detail.q_value);
      expect(q).toEqual([...q].sort((a, b) => b - a));
      // 確率は、Epsilon の表示の確率（候補の確率と同じ）
      expect(details.map((detail) => detail.prob)).toEqual(view.judgement.candidates.map((candidate) => candidate.prob));
      expect(view.decision.entry.expected).toBe((details[0] as { action: unknown }).action);
    }
  });

  it('答えのボタンの種類と、切れる牌の集まりは、Mortal の判断と同じ（Epsilon の判断で、Mortal のボタンの答えが測れる）', () => {
    for (const { decision, view } of all) {
      if (decision.kind !== 'discard') {
        const mortal = answerOptions(decision).map((option) => option.id).sort();
        const epsilon = answerOptions(view.decision).map((option) => option.id).sort();
        expect(epsilon).toEqual(mortal);
      }
      if (decision.kind === 'discard' || decision.kind === 'riichi') {
        const mortal = discardCandidates(decision.entry).map((candidate) => candidate.tile).sort();
        const epsilon = discardCandidates(view.decision.entry).map((candidate) => candidate.tile).sort();
        expect(epsilon).toEqual(mortal);
      }
    }
  });

  it('リーチの判断の宣言牌の局面は、Epsilon の候補（宣言つきの打牌だけ）に差し替わる。Mortal の宣言牌の局面があるときだけ', () => {
    let riichi = 0;
    for (const { decision, view } of all) {
      if (decision.kind !== 'riichi') {
        expect(view.decision.declaration).toBeUndefined();
        continue;
      }
      riichi += 1;
      expect(view.decision.declaration === undefined).toBe(decision.declaration === undefined);
      if (view.decision.declaration !== undefined) {
        expect(view.declaration).not.toBeNull();
        const tiles = discardCandidates(view.decision.declaration).map((candidate) => candidate.tile).sort();
        expect(tiles).toEqual(discardCandidates((decision.declaration as NonNullable<Decision['declaration']>)).map((candidate) => candidate.tile).sort());
      }
    }
    expect(riichi).toBeGreaterThan(0);
  });

  it('実戦の手が Epsilon の候補に無いときは、Epsilon の判断を作らない（null。その判断だけ Mortal で判定する）', () => {
    const { decision, view } = all[0] as (typeof all)[number];
    expect(epsilonEntryOf(decision.entry, { ...view.judgement, loggedIndex: null })).toBeNull();
  });

  it('同じ判断には、同じ結果（作った形を覚える）。評価が当てはまらない判断は null', () => {
    const { decision, loaded } = all[0] as (typeof all)[number];
    expect(loaded.main(decision)).toBe(loaded.main(decision));
    const other = games[1] as Loaded;
    expect(createEpsilonMain({ byDecision: new Map() })(other.game.decisions[0] as Decision)).toBeNull();
  });
});

/** 判断の Epsilon の候補（打牌）の、牌ごとの確率（最善から）。 */
function tileProbabilities(decision: Decision, view: ReturnType<typeof viewOf>) {
  return view.judgement.candidates.flatMap((candidate) =>
    candidate.action.type === 'dahai' ? [{ tile: candidate.action.pai, prob: candidate.prob, loss: candidate.loss }] : [],
  ).map((row) => ({ ...row, plain: plainTile(row.tile), kind: decision.kind }));
}

describe('正解の決まり（F7・F25 を Epsilon の値で言い直したもの）', () => {
  it('打牌: Epsilon の 1位か、答えの Epsilon の確率が 1位の半分以上なら正解。半分に届かなければ不正解', () => {
    let first = 0;
    let half = 0;
    let wrong = 0;
    for (const { decision, view } of all) {
      if (decision.kind !== 'discard') continue;
      const rows = tileProbabilities(decision, view);
      const top = rows[0];
      if (top === undefined) continue;
      for (const row of rows) {
        const correct = isCorrectChoice(view.decision, { type: 'dahai', tile: row.tile });
        const isTop = row.plain === top.plain;
        const expected = isTop || row.prob >= top.prob / 2 - 1e-12;
        expect(correct, `${decision.index} ${row.tile}`).toBe(expected);
        if (isTop) first += 1;
        else if (expected) half += 1;
        else wrong += 1;
      }
    }
    // 3 通りがどれも、本物の結果に現れる
    expect(first).toBeGreaterThan(0);
    expect(half).toBeGreaterThan(0);
    expect(wrong).toBeGreaterThan(0);
  });

  it('打牌: 1位の確率は Epsilon の確率で、答え合わせの「1位の確率」と同じ', () => {
    for (const { decision, view } of all) {
      if (decision.kind !== 'discard') continue;
      const best = view.judgement.candidates[0];
      if (best === undefined || best.action.type !== 'dahai') continue;
      expect(topProbability(view.decision)).toBeCloseTo(best.prob, 12);
    }
  });

  it('鳴き・和了・カン: 確率が最大のボタンだけが正解（同じ確率なら、どれも正解）。Epsilon のボタンの確率で決める', () => {
    let judged = 0;
    for (const { decision, view } of all) {
      if (decision.kind === 'discard' || decision.kind === 'riichi') continue;
      const options = answerOptions(view.decision);
      const max = Math.max(...options.map((option) => option.probability));
      for (const option of options) {
        const correct = isCorrectChoice(view.decision, { type: 'option', id: option.id });
        expect(correct, `${decision.kind}#${decision.index} ${option.id}`).toBe(option.probability >= max - 1e-12);
        judged += 1;
      }
    }
    expect(judged).toBeGreaterThan(100);
  });

  it('リーチの判断: リーチかダマかは Epsilon の確率の大きいほう、切る牌はその側の候補の1位の半分以上（F25 の決まりを Epsilon の値で）', () => {
    let judged = 0;
    for (const { decision, view } of all) {
      if (decision.kind !== 'riichi') continue;
      let reach = 0;
      let dama = 0;
      for (const candidate of view.judgement.candidates) {
        if (candidate.action.type === 'reach') reach += candidate.prob;
        else if (candidate.action.type === 'dahai') dama += candidate.prob;
      }
      // ダマで切る牌: ダマ側が大きいか同じで、牌が打牌の候補の1位の半分以上のとき正解
      const dahai = view.judgement.candidates.filter((candidate) => candidate.action.type === 'dahai');
      const top = dahai[0];
      if (top === undefined || top.action.type !== 'dahai') continue;
      for (const candidate of dahai) {
        if (candidate.action.type !== 'dahai') continue;
        const expected = dama >= reach - 1e-12 && (candidate.action.pai === top.action.pai || candidate.prob >= top.prob / 2 - 1e-12);
        expect(isCorrectChoice(view.decision, { type: 'dahai', tile: candidate.action.pai }), `#${decision.index} ${candidate.action.pai}`).toBe(expected);
        judged += 1;
      }
      // リーチ（宣言牌なし）: リーチが大きいか同じとき、宣言牌の局面が無ければ正解
      if (view.decision.declaration === undefined) {
        expect(isCorrectChoice(view.decision, { type: 'riichi', tile: null })).toBe(reach >= dama - 1e-12);
      }
    }
    expect(judged).toBeGreaterThan(0);
  });

  it('リーチの宣言: 宣言牌の局面（Epsilon の候補）で、1位の半分以上の牌だけが正解', () => {
    let judged = 0;
    for (const { decision, view } of all) {
      if (decision.kind !== 'riichi' || view.declaration === null) continue;
      let reach = 0;
      let dama = 0;
      for (const candidate of view.judgement.candidates) {
        if (candidate.action.type === 'reach') reach += candidate.prob;
        else if (candidate.action.type === 'dahai') dama += candidate.prob;
      }
      const rows = view.declaration.candidates;
      const top = rows[0];
      if (top === undefined || top.action.type !== 'dahai') continue;
      for (const candidate of rows) {
        if (candidate.action.type !== 'dahai') continue;
        const expected = reach >= dama - 1e-12 && (candidate.action.pai === top.action.pai || candidate.prob >= top.prob / 2 - 1e-12);
        expect(isCorrectChoice(view.decision, { type: 'riichi', tile: candidate.action.pai })).toBe(expected);
        judged += 1;
      }
    }
    expect(judged).toBeGreaterThan(0);
  });

  it('一発正解（E-57）の「AI の1位と同じ」は、Epsilon の1位。1位の牌は同じ、2位の牌は違う', () => {
    let checked = 0;
    for (const { decision, view } of all) {
      if (decision.kind !== 'discard') continue;
      const rows = tileProbabilities(decision, view);
      const [first, second] = rows;
      if (first === undefined || second === undefined || first.plain === second.plain) continue;
      expect(matchesTopChoice(view.decision, { type: 'dahai', tile: first.tile })).toBe(true);
      expect(matchesTopChoice(view.decision, { type: 'dahai', tile: second.tile })).toBe(false);
      checked += 1;
    }
    expect(checked).toBeGreaterThan(100);
  });
});

describe('悪手（R18-2: 実戦の手の損失が 0.005 以上）', () => {
  it('どの判断でも、悪手は損失 0.005 以上と同じ（作者の基準）。数は、Epsilon の指標の悪手の数と同じ', () => {
    for (const { view } of all) {
      expect(view.badMove).toBe(view.loggedLoss !== null && view.loggedLoss >= 0.005);
    }
    for (const loaded of games) {
      const expected = epsilonMetrics(loaded.judgements, EPSILON_AUTHOR_BAD_MOVE_RULE).badMoves;
      const found = loaded.game.decisions.filter((decision) => viewOf(loaded, decision).badMove).length;
      expect(found, loaded.id).toBe(expected);
    }
  });

  it('問題の一覧: 迷いでない悪手の問題は、Epsilon で悪手の判断（確率 5% 未満の判断ではない）。Epsilon を渡さなければ、今までの Mortal の悪手', () => {
    for (const loaded of games) {
      const source: ProblemSource = { sessionId: loaded.id, startedMs: 1, game: loaded.game, markKeys: [], main: loaded.main };
      const found = listProblems([source]).filter((problem) => problem.kind === 'disagreement');
      const expected = loaded.game.decisions.filter((decision) => viewOf(loaded, decision).badMove).map(keyOfDecision);
      expect(found.map((problem) => problem.key).sort(), loaded.id).toEqual(expected.sort());
      // 問題の「確率」は、Epsilon の実戦の手の確率
      for (const problem of found) expect(problem.probability).toBe(viewOf(loaded, problem.decision).actualProbability);
      // 渡さなければ、Mortal の悪手（確率 5% 未満）
      const mortal = listProblems([{ ...source, main: undefined }]).filter((problem) => problem.kind === 'disagreement');
      const mortalExpected = loaded.game.decisions.filter((decision) => decision.entry.details[decision.entry.actual_index]!.prob < 0.05);
      expect(mortal).toHaveLength(mortalExpected.length);
    }
    // 2 つの基準は、同じ判断を選ばない（Epsilon を主にすると、問題が変わる）
    const target = games[0] as Loaded;
    const withEpsilon = listProblems([{ sessionId: 's', startedMs: 1, game: target.game, markKeys: [], main: target.main }]).map((p) => p.key);
    const withMortal = listProblems([{ sessionId: 's', startedMs: 1, game: target.game, markKeys: [] }]).map((p) => p.key);
    expect(withEpsilon).not.toEqual(withMortal);
  });

  it('通して見る画面の悪手の飛び先: Epsilon の悪手の判断。「AI の1位と違う判断も入れる」は、Epsilon の1位と違う判断', () => {
    for (const loaded of games) {
      const bad = replayMismatches(loaded.game.decisions, { main: loaded.main }).map((found) => keyOfDecision(found.decision));
      expect(bad.sort(), loaded.id).toEqual(loaded.game.decisions.filter((d) => viewOf(loaded, d).badMove).map(keyOfDecision).sort());
      const wider = replayMismatches(loaded.game.decisions, { main: loaded.main, includeAll: true });
      const notBest = loaded.game.decisions.filter((d) => viewOf(loaded, d).badMove || !viewOf(loaded, d).decision.entry.is_equal);
      expect(wider.map((found) => keyOfDecision(found.decision)).sort(), loaded.id).toEqual(notBest.map(keyOfDecision).sort());
      expect(wider.filter((found) => found.kind === 'big').length).toBe(bad.length);
    }
  });

  it('場面の一覧（通して見る画面）: 悪手の場面は Epsilon のもの。渡さなければ、今までと同じ', () => {
    const target = games[3] as Loaded;
    const timeline = buildReplayTimeline(target.game);
    const withEpsilon = listReplayScenes(timeline, target.game.decisions, { markKeys: [], main: target.main });
    expect(withEpsilon.filter((scene) => scene.mismatch === 'big')).toHaveLength(
      target.game.decisions.filter((d) => viewOf(target, d).badMove).length,
    );
    const mortal = listReplayScenes(timeline, target.game.decisions, { markKeys: [] });
    const never = listReplayScenes(timeline, target.game.decisions, { markKeys: [], main: () => null });
    expect(never).toEqual(mortal);
  });
});

describe('細かいミス（F17）: 迷いの判断で、実戦の手が Epsilon の1位と違うもの', () => {
  it('打牌の判断: 実戦の牌が Epsilon の1位の牌と違うときだけ（赤五は普通の五と同じ）', () => {
    for (const loaded of games) {
      const keys = loaded.game.decisions.map(keyOfDecision);
      const problems = listProblems([{ sessionId: loaded.id, startedMs: 1, game: loaded.game, markKeys: keys, main: loaded.main }]);
      for (const problem of problems) {
        expect(problem.kind).toBe('mark');
        const view = viewOf(loaded, problem.decision);
        const best = view.judgement.best.action;
        if (problem.decision.kind === 'discard' && best.type === 'dahai' && problem.decision.entry.actual.type === 'dahai') {
          expect(problem.fineMiss, `${loaded.id}#${problem.decision.index}`).toBe(plainTile(best.pai) !== plainTile(problem.decision.entry.actual.pai));
        }
        // どの判断でも、決まりの関数が Epsilon の判断で決めた値と同じ
        expect(problem.fineMiss).toBe(isFineMiss(view.decision));
      }
    }
  });

  it('Epsilon の最善を打った迷いは、Mortal の1位と違っても細かいミスではない（逆も）', () => {
    let epsilonOnly = 0;
    let mortalOnly = 0;
    for (const { decision, view } of all) {
      const mortalFine = isFineMiss(decision);
      const epsilonFine = isFineMiss(view.decision);
      if (!epsilonFine && mortalFine) epsilonOnly += 1;
      if (epsilonFine && !mortalFine) mortalOnly += 1;
    }
    expect(epsilonOnly).toBeGreaterThan(0);
    expect(mortalOnly).toBeGreaterThan(0);
  });
});

describe('僅差の局面（F25）: Epsilon の確率で、同じ割合・同じ巡目', () => {
  it('打牌の判断で、7 巡目以降、Epsilon の打牌の候補の 2 位が 1 位の割合以上のもの', () => {
    for (const ratio of [0.25, 0.5]) {
      let close = 0;
      for (const { decision, view } of all) {
        const rows = tileProbabilities(decision, view);
        const [first, second] = rows;
        const expected =
          decision.kind === 'discard' && decision.entry.junme >= 7 && first !== undefined && second !== undefined && first.prob > 0 && second.prob >= first.prob * ratio - 1e-12;
        expect(isCloseCall(view.decision, ratio), `${decision.index}`).toBe(expected);
        if (expected) {
          close += 1;
          expect(closeCallRatioOf(view.decision)).toBeCloseTo((second as { prob: number }).prob / (first as { prob: number }).prob, 12);
        }
      }
      expect(close).toBeGreaterThan(0);
    }
  });

  it('出題の僅差の段・試しのモードの候補も、Epsilon の判断で決まる。実戦が Epsilon の1位の打牌の僅差だけが段に入る', () => {
    for (const loaded of games) {
      const source: ProblemSource = { sessionId: loaded.id, startedMs: 1, game: loaded.game, markKeys: [], main: loaded.main };
      const trial = listCloseCallProblems([source], 0.25);
      const expectedTrial = loaded.game.decisions.filter((d) => isCloseCall(viewOf(loaded, d).decision, 0.25)).map(keyOfDecision);
      expect(trial.map((problem) => problem.key).sort(), loaded.id).toEqual(expectedTrial.sort());
      const close = listProblems([source]).filter((problem) => problem.kind === 'close');
      for (const problem of close) {
        const view = viewOf(loaded, problem.decision);
        expect(isCloseCall(view.decision, 0.25)).toBe(true);
        expect(view.badMove).toBe(false);
        expect(matchesTopChoice(view.decision, actualChoice(view.decision))).toBe(true);
      }
    }
  });

  it('解き直しに出す問題（belongsInReview）も、Epsilon の判断で読める', () => {
    const { decision, view } = all.find(({ decision: d, view: v }) => d.kind === 'discard' && isCloseCall(v.decision, 0.25)) as (typeof all)[number];
    const outcome = (choice: ReturnType<typeof actualChoice>) => [{ correct: true, reselectCount: 0, choice }];
    const best = topChoice(view.decision);
    expect(best).not.toBeNull();
    // 1 位を一発正解で答えた問題でも、僅差の局面なら出る
    expect(belongsInReview(view.decision, outcome(best as NonNullable<typeof best>), 0.25)).toBe(true);
    expect(topButton(decision)).toBeNull();
  });
});

describe('どの AI が判定したか（保存しない。判定が食い違うときだけ分かる）', () => {
  it('保存した判定が、いまの主の AI と違い、もう一方の AI と同じなら、もう一方の AI が判定した', () => {
    expect(judgedByOtherAi(true, false, true, 'epsilon')).toBe('mortal');
    expect(judgedByOtherAi(false, true, false, 'epsilon')).toBe('mortal');
    expect(judgedByOtherAi(true, false, true, 'mortal')).toBe('epsilon');
    expect(judgedByOtherAi(false, true, false, 'mortal')).toBe('epsilon');
  });

  it('判定が同じとき・もう一方が無いとき・どちらとも違うときは、何も言わない', () => {
    expect(judgedByOtherAi(true, true, true, 'epsilon')).toBeNull();
    expect(judgedByOtherAi(true, true, false, 'epsilon')).toBeNull();
    expect(judgedByOtherAi(true, false, null, 'epsilon')).toBeNull();
    // 保存した値が、どちらの判定とも違う（前の決まりなど）ことは、ありえない（2 値なので、違うなら、片方とは同じ）
    expect(judgedByOtherAi(false, true, true, 'mortal')).toBeNull();
  });
});

describe('Epsilon を渡さないときは、今までと同じ（既定の "mortal"）', () => {
  it('Epsilon の評価がどの判断にも当てはまらない関数を渡しても、問題・場面は、渡さないときと同じ', () => {
    const target = games[2] as Loaded;
    const base: ProblemSource = { sessionId: 's', startedMs: 1, game: target.game, markKeys: ['k0h0e4'] };
    const none: MainJudge = () => null;
    expect(listProblems([{ ...base, main: none }])).toEqual(listProblems([base]));
    expect(listCloseCallProblems([{ ...base, main: none }])).toEqual(listCloseCallProblems([base]));
    expect(replayMismatches(target.game.decisions, { main: none })).toEqual(replayMismatches(target.game.decisions));
    expect(replayMismatches(target.game.decisions, { main: none, includeAll: true })).toEqual(
      replayMismatches(target.game.decisions, { includeAll: true }),
    );
  });
});
