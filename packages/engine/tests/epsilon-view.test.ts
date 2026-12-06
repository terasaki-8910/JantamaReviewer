import { describe, expect, it } from 'vitest';

import {
  type ActionEvent,
  type EpsilonCandidate,
  type EpsilonGrade,
  type EpsilonJudgement,
  type QuizChoice,
  DEFAULT_EPSILON_BAD_MOVE_RULE,
  EPSILON_AUTHOR_BAD_MOVE_RULE,
  EPSILON_BAD_AT_LEAST,
  EPSILON_GRADE_NAMES,
  EPSILON_LIST_LIMIT,
  EPSILON_NEAR_BELOW,
  actualChoice,
  alignEpsilon,
  answerOptions,
  epsilonActionKey,
  epsilonAnswerLoss,
  epsilonChoiceIndex,
  epsilonDeclarationOf,
  epsilonGradeOf,
  epsilonListRows,
  epsilonMetrics,
  epsilonOptionRows,
  epsilonRiichiProbabilities,
  epsilonRiichiSides,
  formatEpsilonLoss,
  importReportText,
  isEpsilonBadMove,
  isEpsilonGradeCorrect,
  mortalTopKeyOf,
  optionIdOfAction,
  readEpsilonResultText,
  riichiTopSide,
  twoAiVerdict,
} from '../src/index';
import { EPSILON_FIXTURE_IDS, loadEpsilonText } from './helpers/epsilon-fixtures';
import { loadReportText } from './helpers/fixtures';

// Epsilon の評価を画面に出すための純粋な計算（F26 の画面。docs/epsilon-ui.md の 2・3・7 章）。

function loadGame(id: string) {
  const imported = importReportText(loadReportText(id));
  if (!imported.ok) throw new Error(imported.error.message);
  return imported.value;
}

function loadAlignment(id: string) {
  const read = readEpsilonResultText(loadEpsilonText(id));
  if (!read.ok) throw new Error(read.error.message);
  const game = loadGame(id);
  return { game, alignment: alignEpsilon(game, read.value) };
}

/** 候補の見本。打牌だけ。 */
function discard(pai: string, loss: number | null, prob = 0.1): EpsilonCandidate {
  return { action: { type: 'dahai', actor: 0, pai: pai as never, tsumogiri: false }, loss, prob };
}

describe('F26 画面: 等級（設計 2 章。作者の区切り）', () => {
  it('区切りの値は、作者の解析アプリと同じ: 0.002 と 0.005。名前も作者のまま', () => {
    expect(EPSILON_NEAR_BELOW).toBe(0.002);
    expect(EPSILON_BAD_AT_LEAST).toBe(0.005);
    expect(EPSILON_GRADE_NAMES).toEqual({ best: '最善', near: 'ほぼ同等', minor: 'やや損', bad: '悪手' });
  });

  it('境目: 0 は最善、0 の少し上はほぼ同等、0.002 はやや損、0.005 は悪手（以上）', () => {
    const cases: Array<[number | null, EpsilonGrade | null]> = [
      [0, 'best'],
      [-0, 'best'],
      [Number.MIN_VALUE, 'near'],
      [0.001, 'near'],
      [0.001999999, 'near'],
      [0.002, 'minor'],
      [0.003, 'minor'],
      [0.004999999, 'minor'],
      [0.005, 'bad'],
      [0.0050001, 'bad'],
      [0.5, 'bad'],
      [null, null],
    ];
    for (const [loss, grade] of cases) expect(epsilonGradeOf(loss), String(loss)).toBe(grade);
  });

  it('「正解」は最善とほぼ同等だけ。やや損と悪手は「不正解」', () => {
    expect(isEpsilonGradeCorrect('best')).toBe(true);
    expect(isEpsilonGradeCorrect('near')).toBe(true);
    expect(isEpsilonGradeCorrect('minor')).toBe(false);
    expect(isEpsilonGradeCorrect('bad')).toBe(false);
  });

  it('損失の書き方: 小数第 3 位で切り捨て。最善は「0」。0 でないのに 0.001 未満は「<0.001」', () => {
    expect(formatEpsilonLoss(0)).toBe('0');
    expect(formatEpsilonLoss(0.004)).toBe('0.004');
    expect(formatEpsilonLoss(0.0123)).toBe('0.012');
    expect(formatEpsilonLoss(0.0049)).toBe('0.004');
    expect(formatEpsilonLoss(0.005)).toBe('0.005');
    expect(formatEpsilonLoss(0.0051)).toBe('0.005');
    expect(formatEpsilonLoss(0.002)).toBe('0.002');
    expect(formatEpsilonLoss(0.0019)).toBe('0.001');
    expect(formatEpsilonLoss(0.0006)).toBe('<0.001');
    expect(formatEpsilonLoss(0.0004)).toBe('<0.001');
    expect(formatEpsilonLoss(1.5)).toBe('1.500');
  });

  it('出る損失の数と等級がそろう（やや損は 0.002〜0.004、悪手は 0.005 以上、ほぼ同等は 0.002 未満）', () => {
    for (let i = 1; i <= 20000; i++) {
      const loss = i / 1_000_000; // 0.000001 〜 0.02
      const grade = epsilonGradeOf(loss);
      const text = formatEpsilonLoss(loss);
      const shown = text === '<0.001' ? 0 : Number(text);
      if (grade === 'bad') expect(shown, `${loss}`).toBeGreaterThanOrEqual(0.005);
      if (grade === 'minor') expect([0.002, 0.003, 0.004], `${loss}`).toContain(shown);
      if (grade === 'near') expect(shown, `${loss}`).toBeLessThan(0.002);
    }
  });

  it('悪手の基準の値は { kind: loss, atLeast: 0.005 }。仮の既定（確率 5% 未満）は、そのまま残る', () => {
    expect(EPSILON_AUTHOR_BAD_MOVE_RULE).toEqual({ kind: 'loss', atLeast: 0.005 });
    expect(DEFAULT_EPSILON_BAD_MOVE_RULE).toEqual({ kind: 'prob', below: 0.05 });
  });

  for (const id of EPSILON_FIXTURE_IDS) {
    it(`${id}: 作者の基準での悪手は、等級が「悪手」の判断と同じ。指標の悪手の数も合う`, () => {
      const { alignment } = loadAlignment(id);
      for (const judgement of alignment.judgements) {
        expect(isEpsilonBadMove(judgement, EPSILON_AUTHOR_BAD_MOVE_RULE)).toBe(epsilonGradeOf(judgement.loggedLoss) === 'bad');
        // 最善と同じ値の手は「最善」（一致と同じ）
        if (judgement.agrees) expect(epsilonGradeOf(judgement.loggedLoss)).toBe('best');
      }
      const bad = alignment.judgements.filter((j) => epsilonGradeOf(j.loggedLoss) === 'bad').length;
      expect(epsilonMetrics(alignment.judgements, EPSILON_AUTHOR_BAD_MOVE_RULE).badMoves).toBe(bad);
    });
  }

  it('FX-4（判断 70）の数: Epsilon 一致率 53/70、作者の基準の悪手は 4（帯に出る数。画面の試験が同じ数を確かめる）', () => {
    const metrics = epsilonMetrics(loadAlignment('5b821c8a048ff791').alignment.judgements, EPSILON_AUTHOR_BAD_MOVE_RULE);
    expect([metrics.decisions, metrics.agreed, metrics.badMoves]).toEqual([70, 53, 4]);
  });
});

describe('F26 画面: 2 つの AI の判定の札（設計 3.1）', () => {
  const grades: Array<[EpsilonGrade, number]> = [
    ['best', 0],
    ['near', 0.001],
    ['minor', 0.003],
    ['bad', 0.02],
  ];

  it('3 つの札と、割れたときの添え文: 全部の組み合わせ', () => {
    for (const mortalCorrect of [true, false]) {
      for (const [grade, loss] of grades) {
        const verdict = twoAiVerdict(mortalCorrect, loss);
        const epsilonCorrect = grade === 'best' || grade === 'near';
        expect(verdict?.epsilonGrade).toBe(grade);
        expect(verdict?.epsilonCorrect).toBe(epsilonCorrect);
        expect(verdict?.mortalCorrect).toBe(mortalCorrect);
        if (mortalCorrect && epsilonCorrect) {
          expect(verdict?.label).toBe('両AIとも正解');
          expect(verdict?.kind).toBe('both-correct');
          expect(verdict?.note).toBeNull();
        } else if (!mortalCorrect && !epsilonCorrect) {
          expect(verdict?.label).toBe('両AIとも不正解');
          expect(verdict?.kind).toBe('both-wrong');
          expect(verdict?.note).toBeNull();
        } else {
          expect(verdict?.label).toBe('AIで判定が割れた');
          expect(verdict?.kind).toBe('split');
          expect(verdict?.note).toBe(`Mortal は${mortalCorrect ? '正解' : '不正解'}・Epsilon は${EPSILON_GRADE_NAMES[grade]}`);
        }
      }
    }
  });

  it('設計の例: Mortal は正解・Epsilon はやや損', () => {
    expect(twoAiVerdict(true, 0.003)?.note).toBe('Mortal は正解・Epsilon はやや損');
    expect(twoAiVerdict(false, 0)?.note).toBe('Mortal は不正解・Epsilon は最善');
  });

  it('自分の答えが Epsilon の候補に無い（損失が無い）ときは、札を出さない（null）', () => {
    expect(twoAiVerdict(true, null)).toBeNull();
    expect(twoAiVerdict(false, null)).toBeNull();
  });

  it('決めるのは、自分の答えへの判定で、最善の手が同じかどうかではない: 最善でない手で Mortal が「正解」なら、割れるのは Epsilon が「不正解」のときだけ', () => {
    // 最善と 0.0015 違う手（ほぼ同等）は Epsilon も「正解」で、Mortal が「正解」なら、両方正解
    expect(twoAiVerdict(true, 0.0015)?.label).toBe('両AIとも正解');
  });
});

describe('F26 画面: 自分の答えが指す Epsilon の候補（設計 3.1）', () => {
  /** 7 つの半荘の、判断ごとの当てはめ（実戦の手を「自分の答え」にしたとき）。 */
  for (const id of EPSILON_FIXTURE_IDS) {
    it(`${id}: 実戦の手を答えにすると、どの判断でも、実戦の手と同じ候補・同じ損失を指す（リーチの宣言牌は、宣言牌の局面の評価を足した元の損失）`, () => {
      const { game, alignment } = loadAlignment(id);
      let checked = 0;
      for (const decision of game.decisions) {
        const judgement = alignment.byDecision.get(decision.index);
        if (judgement === undefined) continue;
        const choice = actualChoice(decision);
        const declaration = epsilonDeclarationOf(alignment, decision);
        const answer = epsilonAnswerLoss(judgement, decision.kind, choice, declaration);
        // 打牌の判断で、実戦が打牌以外（九種九牌）のときの答えは、画面からは作られない形（ボタンの pass）なので、数えない
        if (decision.kind === 'discard' && choice.type !== 'dahai') continue;
        expect(answer, `判断 ${decision.index}（${decision.kind}）`).not.toBeNull();
        checked += 1;
        if (choice.type === 'riichi') {
          // リーチの宣言: リーチの候補を指す（宣言牌があれば、宣言牌の局面の評価の中のその牌）
          expect(judgement.candidates[answer?.index as number]?.action.type).toBe('reach');
          if (declaration !== null && choice.tile !== null) {
            expect(answer?.declarationIndex).not.toBeNull();
            const rebased = declaration.candidates[answer?.declarationIndex as number] as EpsilonCandidate;
            expect(epsilonActionKey(rebased.action)).toBe(`dahai:${choice.tile}`);
            expect(answer?.loss).toBeCloseTo((judgement.loggedLoss as number) + (rebased.loss as number), 12);
          }
          continue;
        }
        expect(answer?.index).toBe(judgement.loggedIndex);
        expect(answer?.loss).toBe(judgement.loggedLoss);
      }
      expect(checked).toBeGreaterThan(30);
    });
  }

  it('リーチの宣言のうち、宣言牌の局面の評価が無いときは、リーチの損失のまま（宣言牌は指さない）', () => {
    const { game, alignment } = loadAlignment('5b821c8a048ff791');
    const decision = game.decisions[0];
    const judgement = alignment.byDecision.get((decision as { index: number }).index) as EpsilonJudgement;
    const fake: EpsilonJudgement = {
      ...judgement,
      candidates: [...judgement.candidates, { action: { type: 'reach', actor: 0 }, loss: 0.004, prob: 0.01 }],
    };
    const answer = epsilonAnswerLoss(fake, 'riichi', { type: 'riichi', tile: '3m' }, null);
    expect(answer).toMatchObject({ loss: 0.004, declarationIndex: null });
  });

  describe('答えの形ごとの当て方（合成の候補）', () => {
    const calledPai = '3s';
    const chi = (consumed: string[], loss: number): EpsilonCandidate => ({
      action: { type: 'chi', actor: 0, target: 3, pai: calledPai as never, consumed: consumed as never },
      loss,
      prob: 0.1,
    });
    const candidates: EpsilonCandidate[] = [
      { action: { type: 'none' }, loss: 0, prob: 0.4 },
      chi(['4s', '5s'], 0.001),
      chi(['4s', '5sr'], 0.0005),
      { action: { type: 'pon', actor: 0, target: 3, pai: calledPai as never, consumed: ['3s', '3s'] as never }, loss: 0.003, prob: 0.1 },
      { action: { type: 'ankan', actor: 0, consumed: ['3s', '3s', '3s', '3s'] as never }, loss: 0.01, prob: 0.01 },
      { action: { type: 'hora', actor: 0, target: 3 }, loss: 0.02, prob: 0.01 },
      { action: { type: 'reach', actor: 0 }, loss: 0.03, prob: 0.01 },
      discard('7m', 0.04),
      discard('5mr', 0.05),
    ];
    const pick = (choice: QuizChoice, kind: 'call' | 'riichi' | 'kan' | 'win' | 'discard' = 'call') => epsilonChoiceIndex(candidates, kind, choice);

    it('チーは組み合わせで、赤五は区別しない（同じ組み合わせの候補が分かれていれば、先の＝損失の小さい候補）', () => {
      // 5sr のほうが損失が小さいので、「4s と 5s のチー」の答えは、赤を使う候補（損失 0.0005）に当たる
      expect(pick({ type: 'option', id: 'chi:4s+5s' })).toBe(1);
    });

    it('チーの答えの順は、候補の並びの順（最善が先）に従う。並びが逆なら、逆の候補', () => {
      const reversed = [chi(['4s', '5sr'], 0.0005), chi(['4s', '5s'], 0.001)];
      expect(epsilonChoiceIndex(reversed, 'call', { type: 'option', id: 'chi:4s+5s' })).toBe(0);
    });

    it('ポン・カン・リーチ・和了・スルー', () => {
      expect(pick({ type: 'option', id: 'pon' })).toBe(3);
      expect(pick({ type: 'option', id: 'kan' })).toBe(4);
      expect(pick({ type: 'option', id: 'hora' })).toBe(5);
      expect(pick({ type: 'option', id: 'reach' })).toBe(6);
      expect(pick({ type: 'option', id: 'pass' })).toBe(0);
    });

    it('リーチの宣言（riichi）は、リーチの候補。ダマ（打牌）は、その牌の打牌', () => {
      expect(pick({ type: 'riichi', tile: '7m' }, 'riichi')).toBe(6);
      expect(pick({ type: 'riichi', tile: null }, 'riichi')).toBe(6);
      expect(pick({ type: 'dahai', tile: '7m' }, 'riichi')).toBe(7);
    });

    it('打牌は赤五が別の候補。同じ牌が無いときだけ、赤を区別せずに探す', () => {
      expect(pick({ type: 'dahai', tile: '5mr' }, 'discard')).toBe(8);
      expect(pick({ type: 'dahai', tile: '5m' }, 'discard')).toBe(8);
      expect(epsilonChoiceIndex([discard('5m', 0), discard('5mr', 0.001)], 'discard', { type: 'dahai', tile: '5mr' })).toBe(1);
      expect(epsilonChoiceIndex([discard('5m', 0), discard('5mr', 0.001)], 'discard', { type: 'dahai', tile: '5m' })).toBe(0);
    });

    it('自分の手番の「しない」（「何もしない」の候補が無い）は、いちばんよい打牌。鳴きの「スルー」は、「何もしない」の候補だけ', () => {
      const own = candidates.filter((c) => c.action.type !== 'none');
      expect(epsilonChoiceIndex(own, 'riichi', { type: 'option', id: 'pass' })).toBe(own.findIndex((c) => c.action.type === 'dahai'));
      expect(epsilonChoiceIndex(own, 'kan', { type: 'option', id: 'pass' })).toBe(own.findIndex((c) => c.action.type === 'dahai'));
      expect(epsilonChoiceIndex(own, 'win', { type: 'option', id: 'pass' })).toBe(own.findIndex((c) => c.action.type === 'dahai'));
      expect(epsilonChoiceIndex(own, 'call', { type: 'option', id: 'pass' })).toBeNull();
    });

    it('当たらない答えは null（札も名札も出さない）', () => {
      expect(pick({ type: 'dahai', tile: '9p' }, 'discard')).toBeNull();
      expect(pick({ type: 'option', id: 'chi:1s+2s' })).toBeNull();
      expect(pick({ type: 'option', id: 'unknown' })).toBeNull();
      expect(epsilonChoiceIndex([discard('1m', 0)], 'call', { type: 'option', id: 'pon' })).toBeNull();
    });
  });
});

describe('F26 画面: 候補の一覧の行（設計 3.2）', () => {
  const tiles = ['1m', '2m', '3m', '4m', '5m', '6m', '7m', '8m'];
  const candidates = tiles.map((tile, index) => discard(tile, index * 0.001));
  const keys = candidates.map((c) => epsilonActionKey(c.action));

  it('最善から最大 5 行。名札が無ければ名札は空', () => {
    const rows = epsilonListRows(candidates);
    expect(EPSILON_LIST_LIMIT).toBe(5);
    expect(rows.map((r) => r.key)).toEqual(keys.slice(0, 5));
    expect(rows.every((r) => r.tags.length === 0)).toBe(true);
    expect(rows[0]?.grade).toBe('best');
  });

  it('5 行に入らない自分の答えと実戦の手は、最後に足す（最善に近い順）。同じ行なら名札は 1 行に 2 つ', () => {
    const rows = epsilonListRows(candidates, { answerKey: keys[7], actualKey: keys[6] });
    expect(rows.map((r) => r.key)).toEqual([...keys.slice(0, 5), keys[6], keys[7]]);
    expect(rows.map((r) => r.tags.join('・'))).toEqual(['', '', '', '', '', '実戦', '自分']);
    const same = epsilonListRows(candidates, { answerKey: keys[7], actualKey: keys[7] });
    expect(same.map((r) => r.key)).toEqual([...keys.slice(0, 5), keys[7]]);
    expect(same[5]?.tags).toEqual(['自分', '実戦']);
  });

  it('5 行の中の答え・実戦は、足さずに名札だけ付く。Mortal の名札は、一覧に出る行だけ（一覧に出ない Mortal の 1 位は足さない）', () => {
    const inside = epsilonListRows(candidates, { answerKey: keys[2], actualKey: keys[0], mortalKey: keys[0] });
    expect(inside).toHaveLength(5);
    expect(inside[0]?.tags).toEqual(['実戦', 'Mortal']);
    expect(inside[2]?.tags).toEqual(['自分']);
    const outside = epsilonListRows(candidates, { mortalKey: keys[7] });
    expect(outside).toHaveLength(5);
    expect(outside.every((r) => !r.tags.includes('Mortal'))).toBe(true);
    // 答えが一覧の外で、Mortal の 1 位でもあるときは、その行に両方
    const both = epsilonListRows(candidates, { answerKey: keys[7], mortalKey: keys[7] });
    expect(both[5]?.tags).toEqual(['自分', 'Mortal']);
  });

  it('等級は損失から。損失の無い文書は null', () => {
    expect(epsilonListRows([discard('1m', 0), discard('2m', 0.0015), discard('3m', 0.003), discard('4m', 0.02)]).map((r) => r.grade)).toEqual([
      'best',
      'near',
      'minor',
      'bad',
    ]);
    expect(epsilonListRows([discard('1m', null)])[0]?.grade).toBeNull();
  });

  it('候補が 5 つ以下なら、全部。0 なら空', () => {
    expect(epsilonListRows(candidates.slice(0, 3))).toHaveLength(3);
    expect(epsilonListRows([])).toEqual([]);
  });

  for (const id of EPSILON_FIXTURE_IDS) {
    it(`${id}: 実際の評価でも、行は最大 5 + 2 で、最善の行が先頭、実戦の名札は必ず 1 行に付く`, () => {
      const { alignment } = loadAlignment(id);
      for (const judgement of alignment.judgements) {
        const rows = epsilonListRows(judgement.candidates, { actualKey: epsilonActionKey(judgement.logged) });
        expect(rows.length).toBeLessThanOrEqual(EPSILON_LIST_LIMIT + 1);
        expect(rows[0]?.key).toBe(epsilonActionKey(judgement.best.action));
        expect(rows.filter((r) => r.tags.includes('実戦'))).toHaveLength(1);
      }
    });
  }
});

describe('F26 画面: 打牌以外の判断の一覧の行（Mortal の答えのボタンと同じまとめ方。R18-4 の直し）', () => {
  const act = (action: unknown, loss: number | null, prob: number): EpsilonCandidate => ({ action: action as ActionEvent, loss, prob });
  const chi = (consumed: string[], loss: number, prob: number) => act({ type: 'chi', actor: 0, target: 3, pai: '5s', consumed }, loss, prob);
  const pass = (loss: number, prob: number) => act({ type: 'none' }, loss, prob);
  const dahai = (pai: string, loss: number, prob: number) => act({ type: 'dahai', actor: 0, pai, tsumogiri: false }, loss, prob);

  it('チーは組み合わせごと。赤五の違いは 1 行にまとめて確率を足し、代表は損失の小さいほう', () => {
    const rows = epsilonOptionRows([chi(['4s', '6s'], 0, 0.3), chi(['4s', '6s'], 0.001, 0.2), chi(['3s', '4s'], 0.002, 0.1), pass(0.003, 0.4)]);
    expect(rows.map((row) => row.id)).toEqual(['chi:4s+6s', 'pass', 'chi:3s+4s']);
    expect(rows[0]?.probability).toBeCloseTo(0.5);
    expect(rows[0]?.candidate.loss).toBe(0);
    // 赤五を使うチーと、使わないチーは、赤を区別しない 1 つの鍵（chi:4s+5s）にまとまる
    const withRed = epsilonOptionRows([act({ type: 'chi', actor: 0, target: 3, pai: '6s', consumed: ['4s', '5sr'] }, 0, 0.3), act({ type: 'chi', actor: 0, target: 3, pai: '6s', consumed: ['4s', '5s'] }, 0.001, 0.2)]);
    expect(withRed.map((row) => [row.id, row.probability])).toEqual([['chi:4s+5s', expect.closeTo(0.5)]]);
  });

  it('カンは、どの形も 1 行（確率は足す）。ポン・リーチ・和了も 1 つずつ', () => {
    const kan = (consumed: string[], loss: number, prob: number) => act({ type: 'ankan', actor: 0, consumed }, loss, prob);
    const rows = epsilonOptionRows([kan(['7m', '7m', '7m', '7m'], 0, 0.2), act({ type: 'pon', actor: 0, target: 1, pai: '7m', consumed: ['7m', '7m'] }, 0.001, 0.3), pass(0.002, 0.5)]);
    expect(rows.map((row) => row.id)).toEqual(['pass', 'pon', 'kan']);
    expect(epsilonOptionRows([act({ type: 'hora', actor: 0, target: 0 }, 0, 0.9), dahai('1m', 0.1, 0.1)]).map((row) => row.id)).toEqual(['hora', 'pass']);
    expect(epsilonOptionRows([act({ type: 'reach', actor: 0 }, 0, 0.6), dahai('1m', 0.01, 0.2), dahai('2m', 0.02, 0.2)]).map((row) => [row.id, row.probability])).toEqual([
      ['reach', 0.6],
      ['pass', expect.closeTo(0.4)],
    ]);
  });

  it('スルー・しない・スキップ: 「何もしない」の候補があれば、それだけの確率。無ければ、ほかの候補（打牌など）の合計。代表は最善のもの', () => {
    const withNone = epsilonOptionRows([chi(['4s', '6s'], 0, 0.4), pass(0.001, 0.3), dahai('1m', 0.002, 0.3)]);
    expect(withNone.find((row) => row.id === 'pass')?.probability).toBe(0.3);
    expect(withNone.find((row) => row.id === 'pass')?.candidate.action.type).toBe('none');
    const withoutNone = epsilonOptionRows([act({ type: 'hora', actor: 0, target: 0 }, 0, 0.5), dahai('1m', 0.01, 0.3), dahai('2m', 0.02, 0.2)]);
    const passRow = withoutNone.find((row) => row.id === 'pass');
    expect(passRow?.probability).toBeCloseTo(0.5);
    expect(passRow?.candidate.action).toMatchObject({ type: 'dahai', pai: '1m' });
  });

  it('確率の大きい順（損失の順ではなく、足した確率で並べる）。同じなら最善が先', () => {
    // 損失は「カン」が最小でも、「しない」にまとめた確率のほうが大きい
    const kan = act({ type: 'ankan', actor: 0, consumed: ['1m', '1m', '1m', '1m'] }, 0, 0.45);
    const rows = epsilonOptionRows([kan, dahai('2m', 0.001, 0.3), dahai('3m', 0.002, 0.25)]);
    expect(rows.map((row) => row.id)).toEqual(['pass', 'kan']);
    expect(rows[0]?.probability).toBeCloseTo(0.55);
    const tie = epsilonOptionRows([chi(['4s', '6s'], 0, 0.5), pass(0.001, 0.5)]);
    expect(tie.map((row) => row.id)).toEqual(['chi:4s+6s', 'pass']);
  });

  it('名札: 自分・実戦・Mortal は、ボタンの鍵で付く。最大 5 行に、5 行に入らない自分の答えと実戦の手が最後に足される', () => {
    const many = [
      chi(['1s', '2s'], 0, 0.3),
      chi(['2s', '3s'], 0.001, 0.2),
      chi(['3s', '4s'], 0.002, 0.15),
      chi(['4s', '6s'], 0.003, 0.1),
      act({ type: 'pon', actor: 0, target: 3, pai: '5s', consumed: ['5s', '5s'] }, 0.004, 0.08),
      act({ type: 'ankan', actor: 0, consumed: ['9m', '9m', '9m', '9m'] }, 0.005, 0.07),
      pass(0.006, 0.12),
    ];
    expect(EPSILON_LIST_LIMIT).toBe(5);
    const plain = epsilonOptionRows(many);
    expect(plain).toHaveLength(5);
    expect(plain.every((row) => row.tags.length === 0)).toBe(true);
    const marked = epsilonOptionRows(many, { answerId: 'kan', actualId: 'pon', mortalId: 'chi:1s+2s' });
    expect(marked.map((row) => row.id)).toEqual(['chi:1s+2s', 'chi:2s+3s', 'chi:3s+4s', 'pass', 'chi:4s+6s', 'pon', 'kan']);
    expect(marked.map((row) => row.tags.join('・'))).toEqual(['Mortal', '', '', '', '', '実戦', '自分']);
    expect(epsilonOptionRows(many, { answerId: 'pon', actualId: 'pon' }).find((row) => row.id === 'pon')?.tags).toEqual(['自分', '実戦']);
    expect(epsilonOptionRows([])).toEqual([]);
  });

  for (const id of EPSILON_FIXTURE_IDS) {
    it(`${id}: 実際の判断では、行は Mortal の答えのボタンのどれかで、確率は大きい順。最大 5 + 2 行`, () => {
      const { game, alignment } = loadAlignment(id);
      let seen = 0;
      for (const decision of game.decisions) {
        if (decision.kind === 'discard') continue;
        const judgement = alignment.byDecision.get(decision.index);
        if (judgement === undefined) continue;
        const buttons = new Set(answerOptions(decision).map((option) => option.id));
        const actualId = optionIdOfAction(judgement.logged);
        const rows = epsilonOptionRows(judgement.candidates, { actualId });
        expect(rows.length).toBeGreaterThan(0);
        expect(rows.length).toBeLessThanOrEqual(EPSILON_LIST_LIMIT + 1);
        for (const row of rows) expect(buttons.has(row.id), `${decision.index} ${row.id}`).toBe(true);
        const head = rows.slice(0, EPSILON_LIST_LIMIT).map((row) => row.probability);
        expect(head).toEqual([...head].sort((a, b) => b - a));
        // まとめても、確率の合計は元の候補の合計（ほぼ 1）を超えない
        expect(rows.reduce((sum, row) => sum + row.probability, 0)).toBeLessThanOrEqual(1.0001);
        expect(rows.filter((row) => row.tags.includes('実戦'))).toHaveLength(1);
        seen += 1;
      }
      expect(seen).toBeGreaterThan(0);
    });
  }
});

describe('F26 画面: リーチの判断の「リーチ」の確率とダマの確率（Mortal の一覧の 1 行と同じまとめ方）', () => {
  it('リーチはリーチの候補、ダマは打牌の候補の合計。ほかの行動は足さない', () => {
    const reach = { action: { type: 'reach', actor: 0 } as ActionEvent, loss: 0.002, prob: 0.3 };
    expect(epsilonRiichiProbabilities([discard('4p', 0, 0.5), reach, discard('7s', 0.004, 0.2)])).toEqual({ reach: 0.3, dama: 0.7 });
    expect(epsilonRiichiProbabilities([])).toEqual({ reach: 0, dama: 0 });
  });

  it('実際のリーチの判断: Mortal の「リーチ」「ダマ」と同じ決まりで足すと、足して 1 以下', () => {
    let seen = 0;
    for (const id of EPSILON_FIXTURE_IDS) {
      const { game, alignment } = loadAlignment(id);
      for (const decision of game.decisions) {
        if (decision.kind !== 'riichi') continue;
        const judgement = alignment.byDecision.get(decision.index) as EpsilonJudgement;
        const { reach, dama } = epsilonRiichiProbabilities(judgement.candidates);
        expect(reach).toBeGreaterThanOrEqual(0);
        expect(dama).toBeGreaterThanOrEqual(0);
        expect(reach + dama).toBeLessThanOrEqual(1.0001);
        expect(reach + dama).toBeGreaterThan(0.9);
        seen += 1;
      }
    }
    expect(seen).toBeGreaterThan(10);
  });
});

describe('F26 画面: リーチの判断の「リーチ」「ダマ」の 2 行', () => {
  const reach = { action: { type: 'reach', actor: 0 } as ActionEvent, loss: 0.002, prob: 0.3 };
  const candidates: EpsilonCandidate[] = [discard('4p', 0), reach, discard('7s', 0.004)];

  it('リーチ → ダマの順。ダマは、打牌の中の最善の損失。名札は側で付く', () => {
    const rows = epsilonRiichiSides(candidates, { answer: 'riichi', actual: 'dama', mortal: 'riichi' });
    expect(rows.map((r) => r.side)).toEqual(['riichi', 'dama']);
    expect(rows.map((r) => r.loss)).toEqual([0.002, 0]);
    expect(rows.map((r) => r.grade)).toEqual(['minor', 'best']);
    expect(rows.map((r) => r.tags)).toEqual([['自分', 'Mortal'], ['実戦']]);
  });

  it('どちらかの候補が無ければ、その行は出さない', () => {
    expect(epsilonRiichiSides([discard('4p', 0)]).map((r) => r.side)).toEqual(['dama']);
    expect(epsilonRiichiSides([reach]).map((r) => r.side)).toEqual(['riichi']);
  });

  it('実際のリーチの判断: 実戦の側（リーチ）の行が、実戦の損失と同じ', () => {
    let seen = 0;
    for (const id of EPSILON_FIXTURE_IDS) {
      const { game, alignment } = loadAlignment(id);
      for (const decision of game.decisions) {
        if (decision.kind !== 'riichi') continue;
        const judgement = alignment.byDecision.get(decision.index) as EpsilonJudgement;
        const side = decision.entry.actual.type === 'reach' ? 'riichi' : 'dama';
        const rows = epsilonRiichiSides(judgement.candidates, { actual: side, mortal: riichiTopSide(decision.entry) });
        expect(rows.find((r) => r.tags.includes('実戦'))).toBeDefined();
        if (side === 'riichi') expect(rows.find((r) => r.tags.includes('実戦'))?.loss).toBe(judgement.loggedLoss);
        seen += 1;
      }
    }
    expect(seen).toBeGreaterThan(10);
  });
});

describe('F26 画面: 宣言牌の局面と Mortal の 1 位', () => {
  it('実戦でリーチを宣言した判断だけ、宣言牌の局面の評価がある（判断の通し番号が 1 つ後。宣言つきの打牌だけの評価）', () => {
    let found = 0;
    for (const id of EPSILON_FIXTURE_IDS) {
      const { game, alignment } = loadAlignment(id);
      for (const decision of game.decisions) {
        const declaration = epsilonDeclarationOf(alignment, decision);
        if (decision.kind === 'riichi' && decision.declaration !== undefined) {
          expect(declaration?.declaration).toBe(true);
          expect(declaration?.decisionIndex).toBe(decision.index + 1);
          expect(declaration?.candidates.every((c) => c.action.type === 'dahai')).toBe(true);
          found += 1;
        } else {
          expect(declaration).toBeNull();
        }
      }
    }
    expect(found).toBe(7);
  });

  it('Mortal の 1 位の鍵は、Epsilon の候補の鍵と同じ決まり（実際の判断では、1 位の行動の鍵が、Epsilon の候補の中にも多くある）', () => {
    let inside = 0;
    let total = 0;
    for (const id of EPSILON_FIXTURE_IDS) {
      const { game, alignment } = loadAlignment(id);
      for (const decision of game.decisions) {
        const judgement = alignment.byDecision.get(decision.index);
        const key = mortalTopKeyOf(decision.entry);
        expect(key).not.toBeNull();
        if (judgement === undefined) continue;
        total += 1;
        if (judgement.candidates.some((c) => epsilonActionKey(c.action) === key)) inside += 1;
      }
    }
    expect(inside / total).toBeGreaterThan(0.95);
    expect(mortalTopKeyOf({ details: [] })).toBeNull();
  });
});
