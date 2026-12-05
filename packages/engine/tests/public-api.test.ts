import { describe, expect, it } from 'vitest';

import * as engine from '../src/index';

// 各受け入れ項目の入口が、パッケージの入口（src/index.ts）から使えることを確かめる。
describe('公開 API（src/index.ts）', () => {
  it('E-1 E-2 取り込み・E-3 受け入れ枚数・E-4 不一致・E-8 種類とタグ の入口が使える', () => {
    for (const name of [
      'parseReport',
      'parseReportText',
      'importReport',
      'importReportText',
      'importParsedReport',
      'replayFrames',
      'splitKyokus',
      'shanten',
      'ukeire',
      'discardOptions',
      'bestDiscardOptions',
      'tenhouPairiUrl',
      'listDisagreements',
      'classifyDecisionKind',
      'classifyTags',
    ] as const) {
      expect(typeof engine[name], name).toBe('function');
    }
  });

  it('E-5 E-6 E-7 E-9 E-12 E-13 E-14 の入口が使える', () => {
    for (const name of [
      'scheduleReview',
      'nextIntervalDays',
      'isCorrectAnswer',
      'summarizeKyokus',
      'classifyHandOutcome',
      'provisionalMark',
      'alignRatings',
      'parsePaipuLink',
      'gameRating',
      'handRatings',
      'gradeOfScore',
      'recordMakaMove',
      'countMakaMoves',
    ] as const) {
      expect(typeof engine[name], name).toBe('function');
    }
  });

  it('E-15 クリップボードの牌譜リンクの入口が使える', () => {
    for (const name of ['detectPaipuLink', 'detectNewPaipuLink', 'PaipuLinkAnnouncer'] as const) {
      expect(typeof engine[name], name).toBe('function');
    }
  });

  it('E-16 画面中央の文字認識の読み取りの入口が使える', () => {
    for (const name of ['parseCenterText', 'firstReadable', 'readingOf'] as const) {
      expect(typeof engine[name], name).toBe('function');
    }
  });

  it('E-17 迷いマークの結びつけと、判断の呼び名・鍵の入口が使える', () => {
    for (const name of [
      'linkMarks',
      'markScore',
      'kyokuFactsOf',
      'kyokuFits',
      'locateKyokus',
      'listDecisionRefs',
      'findDecisionRef',
      'decisionRefAt',
      'decisionKey',
      'parseDecisionKey',
      'decisionKindLabel',
      'tileLabel',
      'actionLabel',
    ] as const) {
      expect(typeof engine[name], name).toBe('function');
    }
  });

  it('E-27 選んだ判断が、スクショの値から離れているかの入口が使える', () => {
    expect(typeof engine.isFarFromReading).toBe('function');
  });

  it('E-18 評価の結びつけの入口が使える', () => {
    expect(typeof engine.linkRatings).toBe('function');
    expect(engine.HAND_START_TILES_LEFT).toBe(66);
  });

  it('E-28 崩れた読み取りの部分の入口が使える', () => {
    for (const name of [
      'parsePartialCenterText',
      'partialReadingOf',
      'partialOf',
      'readParts',
      'isFullReading',
      'kyokuFitsPartial',
      'locatePartialKyokus',
    ] as const) {
      expect(typeof engine[name], name).toBe('function');
    }
  });

  it('E-29・E-30 迷いと評価の時間の並びでの当てはめの入口と、費用・版の定数が使える', () => {
    for (const name of ['linkTimeline', 'rankDecisions'] as const) {
      expect(typeof engine[name], name).toBe('function');
    }
    expect([engine.CHOSEN_COST, engine.FULL_READING_COST, engine.PARTIAL_READING_COST, engine.UNPLACED_RATING_COST]).toEqual([100, 3, 2, 1]);
    expect(engine.RATING_LINK_VERSION).toBe(2);
  });

  it('E-19 結びつける半荘の入口が使える', () => {
    expect(typeof engine.matchSessionForReport).toBe('function');
    expect(typeof engine.checkShotsAgainstReport).toBe('function');
  });

  it('半荘のまとめ（F9・F10）の入口が使える', () => {
    for (const name of ['summarizeHanchan', 'roomLabel', 'roomLabelOf', 'roomDispOf'] as const) {
      expect(typeof engine[name], name).toBe('function');
    }
  });

  it('F26 Epsilon-Prism の結果の読み取り・当てはめ・指標の入口が使える', () => {
    for (const name of [
      'readEpsilonResult',
      'readEpsilonResultV6',
      'readEpsilonResultV7',
      'readEpsilonResultText',
      'alignEpsilon',
      'epsilonCandidatesOf',
      'epsilonActionOf',
      'epsilonActionKey',
      'epsilonMetrics',
      'isEpsilonBadMove',
    ] as const) {
      expect(typeof engine[name], name).toBe('function');
    }
    expect(engine.DEFAULT_EPSILON_BAD_MOVE_RULE).toEqual({ kind: 'prob', below: 0.05 });
  });

  it('E-48 AI 一致率・類似度・悪手率の入口が使える', () => {
    for (const name of ['aiMetricsOf', 'aiMetricsOfEntries', 'totalAiMetrics', 'formatRatePercent', 'formatSimilarity'] as const) {
      expect(typeof engine[name], name).toBe('function');
    }
  });

  it('F10 局の自己評価と AI 基準の食い違い（印）の入口が使える', () => {
    for (const name of ['disagreesWithGrade', 'agreesWithGrade', 'markOffsetFromGrade', 'gradeBand', 'markBand'] as const) {
      expect(typeof engine[name], name).toBe('function');
    }
    expect(engine.FLAG_BAND_GAP).toBe(2);
  });

  it('E-21 場面の向聴数・E-22 受け入れの残り・E-23 2向聴からの先の入口が使える', () => {
    for (const name of [
      'sceneShanten',
      'sceneShantenOfTiles',
      'discardDetails',
      'visibleTileCounts',
      'findDiscardDetail',
      'followAfterTwoShanten',
    ] as const) {
      expect(typeof engine[name], name).toBe('function');
    }
  });

  it('E-24 今日の出題・E-25 解き直しの期限・出題の答えの入口が使える', () => {
    for (const name of [
      'listProblems',
      'buildDailySet',
      'restOfProblems',
      'latestAnswers',
      'dueAnswers',
      'problemId',
      'findDecisionByKey',
      'keyOfDecision',
      'studyDate',
      'scheduleFirstReview',
      'isFirstTryCorrect',
      'matchesTopChoice',
      'answerOptions',
      'discardCandidates',
      'choiceProbability',
      'actualChoice',
      'topChoice',
      'choiceText',
      'actualText',
      'isFineMiss',
      'heldYakuhai',
    ] as const) {
      expect(typeof engine[name], name).toBe('function');
    }
    expect(engine.STUDY_DAY_START_HOUR).toBe(4);
    expect(engine.DEFAULT_DAILY_COUNT).toBe(5);
    expect(Object.keys(engine).filter((name) => name.toLowerCase().includes('contest'))).toEqual([]);
  });

  it('E-64・E-65・E-66 僅差の局面・今日の組の選び方・解き直しの絞り込みの入口が使える', () => {
    for (const name of [
      'isCloseCall',
      'isPlayedTopCloseCall',
      'closeCallRatioOf',
      'normalizeCloseCallRatio',
      'chooseProblems',
      'chooseMoreProblems',
      'listCloseCallProblems',
      'problemTier',
      'problemGroup',
      'pickSeed',
      'createRng',
      'arrangeApart',
      'spreadStable',
      'belongsInReview',
      'isFirstTryAnswer',
      'aheadAnswers',
      'answeredOnDay',
    ] as const) {
      expect(typeof engine[name], name).toBe('function');
    }
    expect([...engine.CLOSE_CALL_RATIOS]).toEqual([0.25, 0.5]);
    expect(engine.DEFAULT_CLOSE_CALL_RATIO).toBe(0.25);
    expect(engine.CLOSE_CALL_MIN_JUNME).toBe(7);
  });

  it('E-26・U-21 半荘を通して見る画面（時間軸・場面・不一致）の入口が使える', () => {
    for (const name of [
      'buildReplayTimeline',
      'kyokuEndOf',
      'nextStepIn',
      'prevStepIn',
      'countAfter',
      'decisionSteps',
      'nextTurnStep',
      'prevTurnStep',
      'nextKyokuStep',
      'prevKyokuStep',
      'kyokuEntryStep',
      'stripLandingStep',
      'replayMismatches',
      'mismatchKindOf',
      'listReplayScenes',
    ] as const) {
      expect(typeof engine[name], name).toBe('function');
    }
  });

  it('パッケージ名の定数がある', () => {
    expect(engine.ENGINE_PACKAGE).toBe('@jantama/engine');
  });
  it('U-31 区切りと MAKA の評価の一致の入口が使える', () => {
    for (const name of ['makaAgreement', 'baseMakaAgreement', 'matchBaseGame', 'makaRecords', 'baseMakaRecords', 'percentOf'] as const) {
      expect(typeof engine[name], name).toBe('function');
    }
    expect(engine.MAKA_BASE_RECORDS).toHaveLength(67);
  });

  it('E-60 段階の区切りの入口が使える（当てはめ直す入口は無い）', () => {
    for (const name of ['gradeOfScore', 'gradeOfRating', 'gradeBoundTexts'] as const) expect(typeof engine[name], name).toBe('function');
    expect(engine.GRADE_LOWER_BOUNDS).toHaveLength(13);
    for (const name of ['fitMaka', 'baseMakaFit', 'fitGradeModel', 'predictGrade', 'regradeSummary', 'DEFAULT_GRADE_MODEL']) {
      expect(name in engine, name).toBe(false);
    }
  });
});
