/**
 * 「Epsilon を主にする」設定（R19）の、判定のための Epsilon の結果の読み込み（`EpsilonMainStore`）と、
 * それを使う問題の一覧・解き直しの絞り込み（`collectProblems`・`buildStudyModel` の `mainJudge`）。
 * 既定（Mortal）が、いままでと同じ問題の一覧になることも確かめる（`mainJudge` を渡さない・結果の無い半荘は渡さない）。
 */
import { isCloseCall, keyOfDecision, topChoice, type Decision, type ImportedGame, type QuizChoice } from '@jantama/engine';
import { describe, expect, it, vi } from 'vitest';

import { epsilonTextOf } from '../../../tests/epsilon-fixtures';
import { local, seedSession } from '../../../tests/fake-sessions';
import { answerRow, gameOf } from '../../../tests/fake-study';
import { fx4Ocr, fx4Session } from '../../../tests/import-fixtures';
import type { SessionRecord } from '../../api/types';
import { EpsilonMainStore, mainJudgeOf, mainStateOf, type EpsilonMainMap } from './epsilonMainStore';
import type { GameMap } from './gameStore';
import { buildStudyModel, collectProblems } from './studyModel';

const FX4_ID = '20261009-190953';
const FX1A_ID = '20261009-171200';

const noPause = () => Promise.resolve();
const stored = (report: 'fx4' | 'fx1a') => ({ fileName: 'epsilon-prism@v760.json.gz', text: epsilonTextOf(report) });

function sessions(): SessionRecord[] {
  return [
    fx4Session(FX4_ID, local(2026, 10, 9, 19, 9), { report_path: 'C:\\data\\fx4\\report.json', ocr: fx4Ocr() }),
    seedSession(local(2026, 10, 9, 17, 12), { id: FX1A_ID, report: 'fx1a' }).session,
  ];
}

function games(): GameMap {
  return new Map([
    [FX4_ID, { status: 'ready' as const, game: gameOf('fx4') }],
    [FX1A_ID, { status: 'ready' as const, game: gameOf('fx1a') }],
  ]);
}

async function settled(store: EpsilonMainStore, ids: string[]) {
  await vi.waitFor(() => {
    for (const id of ids) expect(store.getSnapshot().get(id)?.status, id).not.toBe('loading');
  });
}

describe('R19 Epsilon の結果の読み込み（判定のための先読み）', () => {
  it('結果の文字から、判定の関数を作る。無い・読めない結果は、理由つきで「無い」', () => {
    const game = gameOf('fx4');
    const ready = mainStateOf(game, stored('fx4'));
    expect(ready.status).toBe('ready');
    expect(mainStateOf(game, null)).toEqual({ status: 'none', reason: null });
    expect(mainStateOf(game, undefined)).toEqual({ status: 'none', reason: null });
    for (const text of ['', 'これは JSON ではない', '{"a":1}']) {
      const state = mainStateOf(game, { text, fileName: 'x.json.gz' });
      expect(state.status, text).toBe('none');
      expect(state.status === 'none' && state.reason !== null && state.reason !== '').toBe(true);
    }
  });

  it('再生した半荘ごとに、結果を 1 回ずつ読む。読み終えるまでは「読み込み中」。同じ半荘は読み直さない', async () => {
    const load = vi.fn(async (id: string) => (id === FX4_ID ? stored('fx4') : null));
    const store = new EpsilonMainStore(load, noPause);
    const replayed = games();
    store.sync(replayed, '');
    expect(store.getSnapshot().get(FX4_ID)?.status).toBe('loading');
    await settled(store, [FX4_ID, FX1A_ID]);
    expect(load.mock.calls.map((call) => call[0]).sort()).toEqual([FX1A_ID, FX4_ID].sort());
    expect(store.getSnapshot().get(FX4_ID)?.status).toBe('ready');
    expect(store.getSnapshot().get(FX1A_ID)).toEqual({ status: 'none', reason: null });
    store.sync(replayed, '');
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('再生中の半荘は、再生を終えてから読む（再生し直した半荘は、最初から読み直す）', async () => {
    const load = vi.fn(async () => stored('fx4'));
    const store = new EpsilonMainStore(load, noPause);
    const pending: GameMap = new Map([[FX4_ID, { status: 'loading' as const }]]);
    store.sync(pending, '');
    expect(store.getSnapshot().size).toBe(0);
    expect(load).not.toHaveBeenCalled();
    const first = gameOf('fx4');
    store.sync(new Map([[FX4_ID, { status: 'ready' as const, game: first }]]), '');
    await settled(store, [FX4_ID]);
    expect(load).toHaveBeenCalledTimes(1);
    const again: ImportedGame = gameOf('fx4');
    store.sync(new Map([[FX4_ID, { status: 'ready' as const, game: again }]]), '');
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2));
  });

  it('選んだモデルが替わったら、読み直す', async () => {
    const load = vi.fn(async () => stored('fx4'));
    const store = new EpsilonMainStore(load, noPause);
    const only: GameMap = new Map([[FX4_ID, { status: 'ready' as const, game: gameOf('fx4') }]]);
    store.sync(only, '');
    await settled(store, [FX4_ID]);
    store.sync(only, 'epsilon-prism@v760');
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2));
  });

  it('解析が終わった半荘は、前の状態を残したまま読み直し、読めたら入れ替える（空に戻さない）', async () => {
    let call = 0;
    const load = vi.fn(async () => (call++ === 0 ? null : stored('fx4')));
    const store = new EpsilonMainStore(load, noPause);
    store.sync(new Map([[FX4_ID, { status: 'ready' as const, game: gameOf('fx4') }]]), '');
    await settled(store, [FX4_ID]);
    expect(store.getSnapshot().get(FX4_ID)?.status).toBe('none');
    store.reload(FX4_ID);
    expect(store.getSnapshot().get(FX4_ID)?.status).toBe('none');
    await vi.waitFor(() => expect(store.getSnapshot().get(FX4_ID)?.status).toBe('ready'));
  });

  it('読み込みが失敗しても止まらない（その半荘は「無い」で、理由が付く）', async () => {
    const load = vi.fn(async (id: string) => {
      if (id === FX4_ID) throw new Error('読めません');
      return stored('fx1a');
    });
    const store = new EpsilonMainStore(load, noPause);
    store.sync(games(), '');
    await settled(store, [FX4_ID, FX1A_ID]);
    expect(store.getSnapshot().get(FX4_ID)).toEqual({ status: 'none', reason: '読めません' });
    expect(store.getSnapshot().get(FX1A_ID)?.status).toBe('ready');
  });

  it('すべて忘れる（Mortal に戻したとき）。何も覚えていなければ、知らせない', async () => {
    const load = vi.fn(async () => stored('fx4'));
    const store = new EpsilonMainStore(load, noPause);
    const listener = vi.fn();
    store.subscribe(listener);
    store.clear();
    expect(listener).not.toHaveBeenCalled();
    store.sync(new Map([[FX4_ID, { status: 'ready' as const, game: gameOf('fx4') }]]), '');
    await settled(store, [FX4_ID]);
    listener.mockClear();
    store.clear();
    expect(store.getSnapshot().size).toBe(0);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('判定の関数は、結果が読めた半荘にだけ引ける。ほかは undefined（Mortal で判定する）', () => {
    const map: EpsilonMainMap = new Map([
      [FX4_ID, mainStateOf(gameOf('fx4'), stored('fx4'))],
      [FX1A_ID, { status: 'none', reason: null }],
      ['loading', { status: 'loading' }],
    ]);
    const judge = mainJudgeOf(map);
    expect(judge?.(FX4_ID)).toBeTypeOf('function');
    expect(judge?.(FX1A_ID)).toBeUndefined();
    expect(judge?.('loading')).toBeUndefined();
    expect(judge?.('unknown')).toBeUndefined();
    expect(mainJudgeOf(undefined)).toBeUndefined();
  });
});

describe('R19 問題の一覧・解き直し: Epsilon を主にすると、悪手・細かいミス・僅差が Epsilon で決まる', () => {
  const judgeOf = (): ReturnType<typeof mainJudgeOf> =>
    mainJudgeOf(
      new Map([
        [FX4_ID, mainStateOf(gameOf('fx4'), stored('fx4'))],
        [FX1A_ID, mainStateOf(gameOf('fx1a'), stored('fx1a'))],
      ]),
    );

  it('既定（判定の関数を渡さない）・結果の無い半荘だけを渡した関数は、いままでと同じ問題の一覧', () => {
    const today = collectProblems(sessions(), games());
    expect(collectProblems(sessions(), games(), undefined, undefined).problems).toEqual(today.problems);
    const none = mainJudgeOf(new Map([[FX4_ID, { status: 'none' as const, reason: null }]]));
    expect(collectProblems(sessions(), games(), undefined, none).problems).toEqual(today.problems);
    const mortalOnly = buildStudyModel({ sessions: sessions(), games: games(), answers: [], threshold: 0.05, daily: [], today: '2026-10-09' });
    const withNone = buildStudyModel({ sessions: sessions(), games: games(), answers: [], threshold: 0.05, daily: [], today: '2026-10-09', mainJudge: none });
    expect(withNone.problems).toEqual(mortalOnly.problems);
  });

  it('Epsilon を主にすると、悪手の問題は「実戦の手の損失が 0.005 以上」の判断。確率は Epsilon の確率', () => {
    const judge = judgeOf();
    const all = collectProblems(sessions(), games(), undefined, judge);
    const bad = all.problems.filter((problem) => problem.kind === 'disagreement');
    expect(bad.length).toBeGreaterThan(0);
    for (const problem of bad) {
      const main = judge?.(problem.sessionId)?.(problem.decision);
      expect(main, `${problem.sessionId}:${problem.key}`).not.toBeNull();
      expect(main?.badMove).toBe(true);
      expect(problem.probability).toBe(main?.actualProbability);
    }
    // FX-4 の判断 13（損失 0.006）は悪手、判断 23（損失 0.0038）は悪手でない
    const keys = new Set(bad.map((problem) => `${problem.sessionId}:${problem.decision.index}`));
    expect(keys.has(`${FX4_ID}:13`)).toBe(true);
    expect(keys.has(`${FX4_ID}:23`)).toBe(false);
  });

  it('悪手の一覧は、Mortal の一覧と同じではない（Epsilon を主にすると、決まりが替わる）', () => {
    const mortal = collectProblems(sessions(), games()).problems.filter((problem) => problem.kind === 'disagreement');
    const epsilon = collectProblems(sessions(), games(), undefined, judgeOf()).problems.filter((problem) => problem.kind === 'disagreement');
    const names = (list: typeof mortal) => list.map((problem) => `${problem.sessionId}:${problem.key}`).sort();
    expect(names(epsilon)).not.toEqual(names(mortal));
  });

  it('解き直しに出す条件の「一発正解」は Epsilon の1位と同じ答え（保存してある正誤は変えない）。Mortal の1位を一発で答えた問題は、Mortal では出ず、Epsilon を主にすると出る', () => {
    const game = gameOf('fx4');
    const main = judgeOf()?.(FX4_ID);
    expect(main).toBeDefined();
    const target = game.decisions.find((decision) => {
      if (decision.kind !== 'discard') return false;
      const view = main?.(decision);
      const mortalTop = topChoice(decision);
      const epsilonTop = view === null || view === undefined ? null : topChoice(view.decision);
      return (
        mortalTop?.type === 'dahai' &&
        epsilonTop?.type === 'dahai' &&
        mortalTop.tile.replace('r', '') !== epsilonTop.tile.replace('r', '') &&
        !isCloseCall(decision, 0.25) &&
        view !== null &&
        view !== undefined &&
        !isCloseCall(view.decision, 0.25)
      );
    });
    expect(target).toBeDefined();
    const decision = target as Decision;
    const answer = answerRow({
      session_id: FX4_ID,
      decision_key: keyOfDecision(decision),
      choice: topChoice(decision) as QuizChoice,
      correct: true,
      reselect_count: 0,
      due_date: '2026-10-09',
    });
    const input = { sessions: sessions(), games: games(), answers: [answer], threshold: 0.05, daily: [], today: '2026-10-09' };
    const keysOf = (model: ReturnType<typeof buildStudyModel>) => model.due.map((entry) => entry.key);
    // Mortal を主にする（いままで）: Mortal の1位を一発で答えたので、解き直しには出ない
    expect(keysOf(buildStudyModel(input))).not.toContain(keyOfDecision(decision));
    // Epsilon を主にする: 一発正解は Epsilon の1位と同じ答え。違うので、解き直しに出る（保存してある答えの正誤は、正解のまま）
    expect(keysOf(buildStudyModel({ ...input, mainJudge: judgeOf() }))).toContain(keyOfDecision(decision));
    expect(answer.correct).toBe(true);
  });
});
