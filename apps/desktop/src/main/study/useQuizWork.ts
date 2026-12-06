/**
 * 出題 1 問の作業の状態（手牌・選んだ牌・答え合わせのあとの印・鳴きの選択肢が使う牌・答えの状態）。
 * 出題（`QuizScreen`）と、半荘を通して見る画面の場面（`SceneWork`）が、同じ動きで使う。
 *
 * - `board` は、手牌を出す盤面。過去の盤面（`past`）は、手牌を押せず、鳴く牌も出さない（出題の「前の巡目」）
 * - 答え（打牌なら牌、ほかはボタン）と理由・答え合わせは `useQuizAnswer`（U-1・U-2）
 * - リーチの判断（E-63）は、打牌の判断と同じ手牌の選び方（ダマで切る牌）に、「リーチ」の切り替えを足す。「リーチ」を押すと宣言牌を選ぶ段になり、
 *   宣言牌の局面の候補に無い牌は選べない（宣言牌の局面が牌譜に無い問題は、「リーチ」で答えが決まる）
 */
import {
  answerOptions,
  calledTileOf,
  keyOfDecision,
  problemId,
  riichiTileCandidates,
  type AnswerOption,
  type BoardState,
  type Decision,
  type QuizChoice,
  type Seat,
  type Tile as TileCode,
} from '@jantama/engine';
import { useCallback, useMemo, useRef, useState } from 'react';

import type { AnswerMode, AnswerRow } from '../../api/types';
import { handBars, type HandBars } from './aiBars';
import type { ResolveControl } from './AnswerBar';
import { doraKinds } from './dora';
import type { HandItem, HandMark } from './Hand';
import { buildHandItems, handMarks, usedIndices } from './handMarks';
import { relationName } from './labels';
import type { RevealMain } from './reveal';
import { useStudy } from './StudyProvider';
import { useQuizAnswer, type QuizAnswer, type QuizAnswerOptions, type QuizDraftStore } from './useQuizAnswer';

const NO_MARKS: ReadonlyMap<number, HandMark> = new Map();
const NO_USED: ReadonlySet<number> = new Set();

export interface QuizWorkParams {
  decision: Decision;
  sessionId: string;
  mode: AnswerMode;
  /** 手牌を出す盤面。 */
  board: BoardState;
  /** 過去の盤面か（手牌を押せない）。 */
  past: boolean;
  /** すでに答えた問題（あれば、答え合わせのあとの形で始める）。 */
  existing: AnswerRow | null;
  previousIntervalDays: number | null;
  /** 答えの下書きの置き場（通して見る画面が、場面を離れて戻っても、下書きを残すため）。 */
  draft?: QuizDraftStore;
  /** 答えを保存したあとに呼ぶ（`useQuizAnswer`）。 */
  onAnswered?: QuizAnswerOptions['onAnswered'];
  /** もう一度の問題（`useQuizAnswer`）。 */
  practice?: QuizAnswerOptions['practice'];
}

/** リーチの判断の「リーチ」ボタン（E-63）。 */
export interface RiichiControl {
  /** 「リーチ」を押した状態（宣言牌の局面がある問題では宣言牌を選ぶ段。無い問題では「リーチ」で答えが決まった状態）。 */
  on: boolean;
  /** 宣言牌の局面が牌譜にあるか（あれば宣言牌を選ぶ。無ければ「リーチ」で答えが決まる）。 */
  hasDeclaration: boolean;
  toggle: () => void;
}

export interface QuizWorkState {
  quiz: QuizAnswer;
  options: readonly AnswerOption[];
  /** 他家の打牌への判断で、鳴く牌。 */
  called: TileCode | null;
  /** 鳴く牌を打った席。 */
  calledSeat: Seat | null;
  /** 鳴く牌を打った人の呼び名（対面など）。 */
  calledFrom: string | null;
  items: readonly HandItem[];
  /** ドラ表示牌が指す牌の種類。設定が切のときは null。 */
  dora: ReadonlySet<number> | null;
  revealed: boolean;
  marks: ReadonlyMap<number, HandMark>;
  /**
   * 手牌の上の AI の評価の棒。打牌の判断の答え合わせのあと（過去の盤面を除く）だけ。それまでは null（U-1）。
   * 過去の盤面の間は、答えの欄に評価の一覧を出す（`AnswerPanel` の `past`）。
   */
  bars: HandBars | null;
  used: ReadonlySet<number>;
  /** 手牌の中で選んでいる牌の位置。 */
  selected: number | null;
  onPick: (index: number) => void;
  /** 打牌の答え（リーチの判断では、ダマの打牌かリーチの宣言牌）で、選んでいる牌。 */
  pickedTile: TileCode | null;
  /** リーチの判断の「リーチ」ボタン。ほかの判断は null。 */
  riichi: RiichiControl | null;
  /** 選べない牌の位置（リーチの宣言牌を選ぶ段で、宣言牌の候補に無い牌）。無ければ null。 */
  blocked: ReadonlySet<number> | null;
  /** この局面の「解決」の入切（F16）。 */
  resolve: ResolveControl;
}

/** 答えが指す牌（打牌の答えとリーチの宣言牌。ボタンの答えと、宣言牌の無いリーチは null）。 */
function tileOfChoice(choice: QuizChoice | null): TileCode | null {
  return choice !== null && (choice.type === 'dahai' || choice.type === 'riichi') ? choice.tile : null;
}

/** 下書きの答え（牌）が、手牌の何枚目か（同じ牌があれば、いちばん左）。 */
function selectedIndexOf(items: readonly HandItem[], choice: QuizChoice | null): number | null {
  const tile = tileOfChoice(choice);
  if (tile === null) return null;
  const index = items.findIndex((item) => !item.called && item.tile === tile);
  return index < 0 ? null : index;
}

export function useQuizWork({
  decision,
  sessionId,
  mode,
  board,
  past,
  existing,
  previousIntervalDays,
  draft,
  onAnswered,
  practice,
}: QuizWorkParams): QuizWorkState {
  const study = useStudy();
  // 判定に使う AI が Epsilon のとき、この判断を Epsilon で読んだ形（結果が無い半荘・評価が当てはまらない判断は、Mortal で判定する。そのわけも持つ）
  const mainState = study.mainAi === 'epsilon' ? study.mainFor?.(sessionId) : undefined;
  const main = useMemo<RevealMain | undefined>(() => {
    if (study.mainAi !== 'epsilon') return undefined;
    if (mainState === undefined || mainState.status !== 'ready') return { view: null, note: 'no-result' };
    const view = mainState.judge(decision);
    return { view, note: 'no-eval' };
  }, [study.mainAi, mainState, decision]);
  const quiz = useQuizAnswer({
    decision,
    sessionId,
    mode,
    previousIntervalDays,
    existing,
    record: study.recordAnswer,
    draft,
    onAnswered,
    practice,
    main,
  });

  const options = useMemo(() => answerOptions(decision), [decision]);
  // 他家の打牌への判断（鳴き・ロン）で、鳴く牌。手牌の右に離して置く
  const called = decision.kind === 'discard' ? null : calledTileOf(decision);
  const calledSeat = called === null ? null : (decision.entry.last_actor as Seat);

  const items = useMemo(() => buildHandItems(board, past ? null : called), [board, past, called]);
  const [selected, setSelected] = useState<number | null>(() => selectedIndexOf(items, quiz.choice));
  // リーチの判断（E-63）: 「リーチ」を押した状態と、宣言牌の局面の候補（局面が牌譜に無ければ null）
  const isRiichi = decision.kind === 'riichi';
  const declaration = useMemo(() => (isRiichi ? riichiTileCandidates(decision, 'riichi') : null), [isRiichi, decision]);
  const declarationTiles = useMemo(() => (declaration === null ? null : new Set(declaration.map((candidate) => candidate.tile))), [declaration]);
  const [riichiOn, setRiichiOn] = useState(() => isRiichi && quiz.choice !== null && quiz.choice.type === 'riichi');
  const dora = useMemo(() => (study.highlightDora ? doraKinds(board.doraMarkers) : null), [study.highlightDora, board]);
  const revealed = quiz.stage === 'revealed';

  const marks = useMemo(() => {
    const { choice, model } = quiz;
    if (!revealed || past || model === null || choice === null) return NO_MARKS;
    // 打牌の判断と、リーチの判断の新しい形の答え（ダマの打牌・リーチの宣言牌）。前の形（ボタン）のリーチの答えは、印を付けない
    const marked = (decision.kind === 'discard' && choice.type === 'dahai') || (decision.kind === 'riichi' && choice.type !== 'option');
    if (!marked) return NO_MARKS;
    const actual = decision.entry.actual;
    return handMarks(items, {
      you: tileOfChoice(choice),
      act: model.actualTile,
      top: model.topTile,
      actTsumogiri: actual.type === 'dahai' && actual.tsumogiri,
    });
  }, [revealed, past, decision, items, quiz]);

  const answered = quiz.choice;
  const bars = useMemo(() => {
    if (!revealed || past || answered === null) return null;
    if (decision.kind === 'discard') return answered.type === 'dahai' ? handBars(items, decision.entry, answered.tile) : null;
    if (decision.kind === 'riichi' && answered.type !== 'option') {
      // リーチの判断: 手牌の上の棒は、ダマの打牌の候補（判断の打牌の確率）。リーチの確率は、右の欄の 1 行で出す
      const dama = { details: decision.entry.details.filter((detail) => detail.action.type === 'dahai'), actual: decision.entry.actual };
      return handBars(items, dama, answered.type === 'dahai' ? answered.tile : null);
    }
    return null;
  }, [revealed, past, decision, items, answered]);

  const used = useMemo(() => {
    const { choice } = quiz;
    if (past || choice === null || choice.type !== 'option') return NO_USED;
    const option = options.find((candidate) => candidate.id === choice.id);
    return option === undefined ? NO_USED : usedIndices(items, option.use);
  }, [past, quiz, options, items]);

  const { choose } = quiz;
  const stage = quiz.stage;

  // 宣言牌を選ぶ段（「リーチ」を押していて、宣言牌の局面がある）では、宣言牌の候補に無い牌は選べない
  const blocked = useMemo(() => {
    if (!riichiOn || declarationTiles === null || past || stage !== 'answering') return null;
    return new Set(items.filter((item) => !item.called && !declarationTiles.has(item.tile)).map((item) => item.index));
  }, [riichiOn, declarationTiles, past, stage, items]);

  const onPick = useCallback(
    (index: number) => {
      if (past || stage !== 'answering') return;
      const item = items[index];
      if (item === undefined || item.called) return;
      if (blocked !== null && blocked.has(index)) return;
      if (selected === index) {
        setSelected(null);
        choose(null);
        return;
      }
      setSelected(index);
      if (riichiOn && declarationTiles !== null) {
        choose({ type: 'riichi', tile: item.tile });
      } else {
        // 宣言牌の局面が無い問題で「リーチ」を選んだあとに牌を押すと、ダマの答えに替わる（答えは 1 つ）
        setRiichiOn(false);
        choose({ type: 'dahai', tile: item.tile });
      }
    },
    [past, stage, items, selected, choose, blocked, riichiOn, declarationTiles],
  );

  // 「リーチ」の切り替え。選んでいた答えは外す（宣言牌の局面が無い問題は、押した状態そのものが答え）
  const toggleRiichi = useCallback(() => {
    if (stage !== 'answering') return;
    const next = !riichiOn;
    setRiichiOn(next);
    setSelected(null);
    choose(next && declaration === null ? { type: 'riichi', tile: null } : null);
  }, [stage, riichiOn, declaration, choose]);
  const riichi = useMemo<RiichiControl | null>(
    () => (isRiichi ? { on: riichiOn, hasDeclaration: declaration !== null, toggle: toggleRiichi } : null),
    [isRiichi, riichiOn, declaration, toggleRiichi],
  );

  const pickedTile = tileOfChoice(quiz.choice);
  const calledFrom = calledSeat === null ? null : relationName(decision.board.playerId, calledSeat);

  // 解決の入切（F16）。いまの形は、保存した解決（半荘の一覧）から読む。保存が済むまでの間の押し直しは、受け付けない
  const resolvedNow = study.resolvedIds.has(problemId({ sessionId, key: keyOfDecision(decision) }));
  const { setResolved } = study;
  const saving = useRef(false);
  const toggleResolve = useCallback(() => {
    if (saving.current) return;
    saving.current = true;
    void setResolved(sessionId, keyOfDecision(decision), !resolvedNow).finally(() => {
      saving.current = false;
    });
  }, [setResolved, sessionId, decision, resolvedNow]);
  const resolve = useMemo<ResolveControl>(() => ({ on: resolvedNow, toggle: toggleResolve }), [resolvedNow, toggleResolve]);

  return {
    quiz,
    options,
    called,
    calledSeat,
    calledFrom,
    items,
    dora,
    revealed,
    marks,
    bars,
    used,
    selected,
    onPick,
    pickedTile,
    riichi,
    blocked,
    resolve,
  };
}
