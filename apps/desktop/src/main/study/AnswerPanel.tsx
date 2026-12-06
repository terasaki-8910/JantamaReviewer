/**
 * 答えの欄（出題・解き直し、あとで半荘を通して見る画面も使う）。
 *
 * 答える前: 場面の情報の 1 行（巡目・向聴数・他家の立直。U-47）、打牌の判断は選んだ牌の表示、リーチの判断（E-63）は選んだ牌（ダマ）か宣言牌の表示と
 *   「リーチ」の切り替えボタン、ほかの判断（鳴き・和了・カン）は雀魂と同じ並びのボタン。理由（1 行・任意）。答えを選ぶまで「答え合わせ」は押せない（U-2）。この間、AI の候補・確率・順位は、DOM のどこにも出さない（U-1）。
 * 答え合わせのあと: 自分の答え・（解き直しは）正解か次の予定・AI の評価（打牌の判断は、手牌の上の棒で出すので、ここには無い。
 *   ただし、棒の出ない過去の盤面を見ている間は、一覧をここに出す）・受け入れ枚数（打牌の判断）・差の原因・学んだ原則・MAKA・次へ。
 *   AI の情報を持つ要素には `data-ai` を付ける（答える前の画面に無いことを、試験が確かめる）。
 * どちらの欄も、いちばん上（スクロールする部分の頭）に、迷いのスクショの欄（`shots`。迷いマークを結びつけた場面だけ。U-45）を置ける。
 */
import {
  CAUSE_CHOICES,
  MAIN_AI_NAMES,
  choiceText,
  judgedByOtherAi,
  plainTile,
  recordMakaMove,
  tileKind,
  tileLabel,
  type AnswerOption,
  type Decision,
  type QuizChoice,
  type Tile as TileCode,
} from '@jantama/engine';
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';

import type { AnswerMode, AnswerRow } from '../../api/types';
import { AgreementTag } from '../epsilon/AgreementTag';
import { useEpsilonVerdict } from '../epsilon/EpsilonContext';
import { EpsilonEvaluation } from '../epsilon/EpsilonEvaluation';
import { Icon } from '../Icon';
import type { ShownMemo } from '../memos';
import { isDoraTile } from './dora';
import { Evaluation, RiichiEvaluation } from './Evaluation';
import { formatElapsed, formatMonthDay } from './labels';
import { MemoShown } from './MemoShown';
import { formatProbability, type RevealModel } from './reveal';
import { sceneLine, type LinePart } from './sceneLine';
import { Tile } from './Tile';
import { tileName } from './tiles';
import { AnswerBar, type ResolveControl } from './AnswerBar';
import { AnswerTabs, type TabSpec } from './AnswerTabs';
import { CloseCallNote } from './CloseCallNote';
import { DEFAULT_TAB_LABEL, visibleRevealTabs } from './revealTabs';
import { useMainAi } from './StudyProvider';
import { UkeireSection } from './UkeireSection';
import { YakuSection } from './YakuSection';
import { useAnswerNotes } from './useAnswerNotes';
import type { QuizAnswer } from './useQuizAnswer';
import type { RiichiControl } from './useQuizWork';

export interface AnswerPanelProps {
  decision: Decision;
  mode: AnswerMode;
  quiz: QuizAnswer;
  /** 打牌の判断で、手牌から選んでいる牌。 */
  pickedTile: TileCode | null;
  /** 打牌以外の判断の、答えのボタン（雀魂と同じ並び）。 */
  options: readonly AnswerOption[];
  /** リーチの判断の「リーチ」ボタン（E-63。打牌の判断と同じく手牌から切る牌を選び、「リーチ」で宣言牌を選ぶ段になる）。ほかの判断は null。 */
  riichi?: RiichiControl | null;
  /** 他家の打牌への判断で、鳴く牌を打った人の呼び名（対面など）。 */
  calledFrom: string | null;
  dora: ReadonlySet<number> | null;
  nextLabel: string;
  onNext: () => void;
  /**
   * 答える前に出す、終局直後のメモの欄（半荘を通して見る画面の迷いの場面だけ。F4、U-28）。AI の情報は含まない。
   * 答えのフォーム（理由・答え合わせ）のあとに置く。答え合わせのあとは、`memoShown` に替わる。
   */
  memoEditor?: ReactNode;
  /** 答え合わせのあとに、自分の答えの下へ出す「終局直後のメモ」（無ければ出さない）。答える前は渡さない（DOM にも無い）。 */
  memoShown?: readonly ShownMemo[];
  /** 答えの欄の上に出す欄（他家の手牌を開いているときの「他家の手牌」の欄。答えたあとだけ渡す。R16-7）。 */
  above?: ReactNode;
  /**
   * スクロールする部分のいちばん上に出す、迷いのスクショの欄（迷いマークを結びつけた場面。U-45）。AI の情報は含まない。
   * 解き直しでは、答える前は渡さない（打牌の直後に押したスクショには、実戦の打牌が写るため）。
   */
  shots?: ReactNode;
  /** 「解決」の入切（上の段の先頭。答える前も、答え合わせのあとも出す。F16、U-41）。 */
  resolve?: ResolveControl;
  /**
   * 過去の盤面を見ているか（出題の「前の巡目」）。打牌の判断の AI の評価は、手牌の上の棒で出すが、過去の盤面には棒を出さない
   * （その時点の別の手牌のため）ので、その間は、答え合わせのあとの欄に評価の一覧を出す。
   */
  past?: boolean;
}

/** 「答え合わせ」を押せない理由（何を選ぶと押せるか）。 */
function gateText(decision: Decision, options: readonly AnswerOption[], hasChoice: boolean, riichi: RiichiControl | null): string {
  let which = '切る牌を選';
  if (decision.kind === 'riichi') {
    // リーチの判断（E-63）: 切る牌を選ぶ（ダマ）か、「リーチ」を押す（宣言牌の局面が無い問題は、それで答えが決まる）
    if (!hasChoice) return riichi !== null && riichi.on && riichi.hasDeclaration ? '宣言牌を選ぶと押せます' : '切る牌を選ぶか、「リーチ」を押すと押せます';
  } else if (decision.kind !== 'discard') {
    const names = [...new Set(options.map((option) => option.label))];
    which = `${names.join('・')}${names.length > 2 ? 'のどれか' : 'のどちらか'}を選`;
  }
  if (!hasChoice) return `${which}ぶと押せます`;
  return 'AIの評価が出ます。出したあとは答えを変えられません';
}

function PickedTile({ tile, dora }: { tile: TileCode | null; dora: ReadonlySet<number> | null }) {
  if (tile === null) return <span className="none">切る牌を選んでください</span>;
  return (
    <>
      <Tile tile={tile} dora={isDoraTile(tile, dora)} />
      <span className="pick-name">
        打<span className="mono">{tileLabel(tile)}</span>
      </span>
    </>
  );
}

/** リーチの判断で選んでいる答え（ダマの打牌・リーチの宣言牌・牌の無いリーチ）。 */
function PickedRiichi({ choice, riichi, dora }: { choice: QuizChoice | null; riichi: RiichiControl | null; dora: ReadonlySet<number> | null }) {
  if (choice === null) {
    return <span className="none">{riichi !== null && riichi.on && riichi.hasDeclaration ? '宣言牌を選んでください' : '切る牌を選ぶか、「リーチ」を押してください'}</span>;
  }
  if (choice.type === 'dahai') return <PickedTile tile={choice.tile} dora={dora} />;
  if (choice.type !== 'riichi') return null;
  return (
    <>
      {choice.tile !== null && <Tile tile={choice.tile} dora={isDoraTile(choice.tile, dora)} />}
      <span className="pick-name">
        リーチ
        {choice.tile !== null && (
          <>
            {' '}
            打<span className="mono">{tileLabel(choice.tile)}</span>
          </>
        )}
      </span>
    </>
  );
}

/** 「リーチ」の切り替えボタン（押すと宣言牌を選ぶ段。もう一度押すとダマに戻る）。宣言牌の局面が無い問題は、押すと答えが決まる。 */
function RiichiToggle({ riichi }: { riichi: RiichiControl }) {
  return (
    <div className="q-choices">
      <button type="button" className="q-choice" aria-pressed={riichi.on} data-option="riichi" onClick={riichi.toggle}>
        <span className="c-body">
          <span className="c-name">リーチ</span>
        </span>
      </button>
    </div>
  );
}

interface OptionGroupProps {
  options: readonly AnswerOption[];
  choice: QuizChoice | null;
  calledFrom: string | null;
  dora: ReadonlySet<number> | null;
  onChoose: (id: string) => void;
}

/**
 * 答えのボタン（チー・ポン・カン・リーチ・ツモ／ロン・スルー）。1 つの選択（radiogroup）。
 * 矢印キーは、動かすだけ（選ぶのは、Space・Enter・クリック）。通り道で選んだことになって、選び直しの回数が増えないように。
 */
function OptionGroup({ options, choice, calledFrom, dora, onChoose }: OptionGroupProps) {
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const checked = options.findIndex((option) => choice !== null && choice.type === 'option' && choice.id === option.id);
  const tabbable = checked >= 0 ? checked : 0;

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const { key } = event;
    if (!['ArrowDown', 'ArrowRight', 'ArrowUp', 'ArrowLeft', 'Home', 'End'].includes(key)) return;
    // Alt+← → は画面の戻る・進む、Shift+矢印は通して見る画面の前・次の迷い・局。ここでは使わない
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    event.stopPropagation();
    const last = options.length - 1;
    const forward = key === 'ArrowDown' || key === 'ArrowRight';
    const to = key === 'Home' ? 0 : key === 'End' ? last : (index + (forward ? 1 : -1) + options.length) % options.length;
    refs.current[to]?.focus();
  };

  return (
    <fieldset className="q-choices" role="radiogroup">
      <legend className="sec-title compact">自分の答え</legend>
      {options.map((option, index) => {
        const withTiles = option.use.length > 0 || option.called !== null;
        return (
          <button
            type="button"
            role="radio"
            className="q-choice"
            key={option.id}
            aria-checked={checked === index}
            aria-label={withTiles ? option.text : undefined}
            tabIndex={index === tabbable ? 0 : -1}
            data-option={option.id}
            ref={(element) => {
              refs.current[index] = element;
            }}
            onClick={() => onChoose(option.id)}
            onKeyDown={(event) => onKeyDown(event, index)}
          >
            <span className="c-body">
              <span className="c-name">{option.label}</span>
              {withTiles ? (
                <span className="c-tiles">
                  {option.use.map((tile, at) => (
                    <Tile key={`${at}${tile}`} tile={tile} dora={isDoraTile(tile, dora)} />
                  ))}
                  {option.called !== null && (
                    <>
                      {option.use.length > 0 && (
                        <span className="c-plus" aria-hidden="true">
                          ＋
                        </span>
                      )}
                      <Tile
                        tile={option.called}
                        className="target"
                        alt={`${tileName(option.called)}（${calledFrom ?? '他家'}の打牌）`}
                      />
                    </>
                  )}
                </span>
              ) : option.kind === 'pass' && option.label === 'スルー' ? (
                <span className="c-note">鳴かない</span>
              ) : null}
            </span>
          </button>
        );
      })}
    </fieldset>
  );
}

/** 1 項目の部品。値（数・人の名前）は濃い色の印（b）、そのほかは文字のまま。 */
function LineParts({ parts }: { parts: readonly LinePart[] }) {
  return <>{parts.map((part, index) => (part.strong ? <b key={index}>{part.text}</b> : part.text))}</>;
}

/**
 * 答える前の、場面の情報の 1 行（U-47）: 自分の巡目・向聴数（見出しと同じ値）・他家の立直（無ければ「他家の立直なし」、あれば
 * 「対面が立直（9巡目）」を全員。N巡目はその人の宣言牌が河の何枚目か）。言い方は `sceneLine` が決める。
 * 数と人の名前は濃い色で、そのほかは静かな色。AI の情報は入れない。
 */
function SceneLine({ decision }: { decision: Decision }) {
  const line = sceneLine(decision);
  return (
    <p className="scene-line" data-line="scene">
      <span>
        <LineParts parts={line.junme} />
      </span>
      {' · '}
      <span>
        <LineParts parts={line.shanten} />
      </span>
      {' · '}
      <span>
        <LineParts parts={line.riichi} />
      </span>
    </p>
  );
}

function AnsweringForm({ decision, quiz, pickedTile, options, calledFrom, dora, riichi = null }: AnswerPanelProps) {
  const submitRef = useRef<HTMLButtonElement>(null);
  // 保存できなかったときは、もう一度押せるよう、ボタンにキーボードの位置を戻す
  useEffect(() => {
    if (quiz.error !== null) submitRef.current?.focus();
  }, [quiz.error]);

  const hasChoice = quiz.choice !== null;
  const message = quiz.error ?? gateText(decision, options, hasChoice, riichi);

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (quiz.canReveal) void quiz.reveal();
  };

  return (
    <form className="only-answering" id="answer-form" noValidate onSubmit={onSubmit}>
      <SceneLine decision={decision} />
      {decision.kind === 'discard' ? (
        <>
          <h2 className="sec-title compact">自分の答え</h2>
          <div className="pick" aria-live="polite">
            <PickedTile tile={pickedTile} dora={dora} />
          </div>
        </>
      ) : decision.kind === 'riichi' && riichi !== null ? (
        // リーチの判断（E-63）: 手牌から切る牌を選ぶとダマの答え。「リーチ」を押すと宣言牌を選ぶ段になる
        <>
          <h2 className="sec-title compact">自分の答え</h2>
          <div className="pick" aria-live="polite">
            <PickedRiichi choice={quiz.choice} riichi={riichi} dora={dora} />
          </div>
          <RiichiToggle riichi={riichi} />
        </>
      ) : (
        <OptionGroup
          options={options}
          choice={quiz.choice}
          calledFrom={calledFrom}
          dora={dora}
          onChoose={(id) => quiz.choose({ type: 'option', id })}
        />
      )}
      <div className="field">
        <div className="field-h">
          <label htmlFor="reason">理由（1行）</label>
          <span className="req">任意</span>
        </div>
        <input
          className="input"
          id="reason"
          name="reason"
          type="text"
          autoComplete="off"
          spellCheck={false}
          maxLength={80}
          enterKeyHint="done"
          aria-describedby="gate"
          value={quiz.reason}
          onChange={(event) => quiz.setReason(event.target.value)}
        />
      </div>
      <div className="q-sec">
        <button
          className="btn primary lg block"
          id="submit"
          type="submit"
          disabled={!quiz.canReveal}
          aria-describedby="gate"
          ref={submitRef}
        >
          答え合わせ
        </button>
        <p className="quiet" id="gate" aria-live="polite">
          {message}
        </p>
      </div>
    </form>
  );
}

// ---- 答え合わせのあと ----

/** 出題の答え合わせで、次の予定の理由。保存してあった答えを開いたときは、理由を出さない（前の決まりで予定を立てた答えがあるため）。 */
function quizWhy(verdict: NonNullable<QuizAnswer['verdict']>, aiName = 'AI'): string | null {
  if (!verdict.fresh) return null;
  if (!verdict.correct) return verdict.requeued ? '間違えたので、この回の最後にもう一度出します' : '間違えたので、1日後に出します';
  if (verdict.reselected) return '答えを選び直したので、1日後に出します';
  if (verdict.intervalDays > 1) return `${aiName} の1位と同じ手を一発で答えたので、1日を飛ばします`;
  return `正解ですが ${aiName} の1位ではないので、1日後に出します`;
}

/**
 * 正解の決まりの一言。
 * - 打牌（E-59）: 自分の答えが AI の1位なら「AI の1位の手です」。そうでなければ、1位の手と確率、その半分の確率を出す
 *   （例: 「正解は、AI の1位（打5m 76.00%）か、その半分の 38.00% 以上の手」）
 * - 鳴き・カン・和了（E-62）: 確率が最大のボタンだけが正解。同じ確率のボタンも正解
 * - リーチ（E-63）: リーチかダマかが確率の大きいほうで、切る牌がその側の候補の1位の半分以上
 * `rule` が無いときは、打牌の言い方（前の形の呼び出し）。
 */
export function verdictRuleText(
  model: Pick<RevealModel, 'matchesTop' | 'topProbability' | 'topText'> & Partial<Pick<RevealModel, 'rule' | 'correct' | 'riichi' | 'judgedBy' | 'verdictLine'>>,
): string {
  const top = formatProbability(model.topProbability);
  const label = model.topText === null ? top : `${model.topText} ${top}`;
  // 判定に使った AI の名前。Epsilon で判定したときだけ名指しする（Mortal の判定は、いままでどおり「AI」）
  const ai = model.judgedBy === 'epsilon' ? MAIN_AI_NAMES.epsilon : 'AI';
  if (model.rule === 'max') {
    if (model.matchesTop) return `${ai} の1位の手です（確率が最大のボタンだけが正解）`;
    if (model.correct === true) return `${ai} の1位（${label}）と同じ確率なので正解です（確率が最大のボタンは、どれも正解）`;
    return `正解は、確率が最大のボタン（${label}）だけです`;
  }
  if (model.rule === 'riichi') {
    if (model.matchesTop) return `${ai} の1位の手です（リーチかダマかと、切る牌が、どちらも1位）`;
    const lineText = model.verdictLine ?? (model.riichi === null || model.riichi === undefined ? null : model.riichi.line);
    const line = lineText === null ? '' : `（${lineText}）`;
    return `正解は、リーチかダマかが確率の大きいほう${line}で、切る牌がその候補の1位の半分以上の手`;
  }
  if (model.matchesTop) return `${ai} の1位の手です（1位か、1位の確率の半分以上の手が正解）`;
  return `正解は、${ai} の1位（${label}）か、その半分の ${formatProbability(model.topProbability / 2)} 以上の手`;
}

/** 前の決まりで判定した答えの一言（保存してある判定が、いまの決まりと違い、前の決まりと同じとき）。 */
export const LEGACY_VERDICT_TEXT = 'この答えは、前の決まり（AI の確率 5% 以上で正解）で判定しました';

/** 保存してある判定を、もう一方の AI がしたとき（判定に使う AI の設定を替えたあとに開いた答えで、判定が食い違うとき）の一言。 */
export function judgedByText(ai: 'mortal' | 'epsilon'): string {
  return `この答えは、${MAIN_AI_NAMES[ai]} で判定しました`;
}

/** 設定が Epsilon なのに Mortal で判定したときの、静かな一言（結果が無い半荘 / この判断に評価が当てはまらない）。 */
export const JUDGE_NOTE_TEXT = {
  'no-result': 'この半荘は Epsilon の結果が無いので、Mortal で判定しました',
  'no-eval': 'この局面は Epsilon の評価が無いので、Mortal で判定しました',
} as const;

/** 答え合わせの結果（正解か・次の予定）。 */
function Verdict({ decision, quiz, model, agreement }: { decision: Decision; quiz: QuizAnswer; model: RevealModel; agreement?: ReactNode }) {
  const verdict = quiz.verdict;
  // 設定を替える前に判定した答えか（Epsilon 判定のとき、もう一方は Mortal の判定。Mortal 判定のとき、もう一方は Epsilon の判定〔読めたとき〕）
  const epsilonHere = useEpsilonVerdict(decision, quiz.choice);
  if (verdict === null || quiz.choice === null) return null;
  const what = choiceText(decision, quiz.choice);
  const aiName = model.judgedBy === 'epsilon' ? MAIN_AI_NAMES.epsilon : 'AI';
  const otherAi = judgedByOtherAi(
    verdict.correct,
    model.correct,
    model.judgedBy === 'epsilon' ? model.mortalCorrect : model.judgeNote === null ? epsilonHere : null,
    model.judgedBy,
  );
  const legacyMatch = verdict.correct !== model.correct && verdict.correct === model.legacyCorrect;
  // 前の決まりの一言は、Mortal で判定するときは先（いままでどおり）。Epsilon で判定するときは、Mortal の判定と同じ答えを「Mortal で判定しました」と先に言う
  const other = model.judgedBy === 'epsilon' ? otherAi : legacyMatch ? null : otherAi;
  const legacy = model.judgedBy === 'epsilon' ? otherAi === null && legacyMatch : legacyMatch;
  const previous = verdict.previousDays ?? 1;
  let why: string | null;
  if (quiz.row?.mode === 'quiz') why = quizWhy(verdict, aiName);
  else if (!verdict.correct) why = verdict.requeued ? '間違えたので、間隔を 1日に戻し、この回の最後にもう一度出します' : '間違えたので、間隔を 1日に戻します';
  else if (verdict.reselected) why = `答えを選び直したので、間隔は伸ばしません（${previous}日のまま）`;
  else why = `間隔 ${previous}日 → ${verdict.intervalDays}日`;
  return (
    <div className="q-sec verdict" data-ai="verdict" data-result={verdict.correct ? 'ok' : 'ng'}>
      <p className="v-main">
        <span className="v-badge">
          <Icon name={verdict.correct ? 'check' : 'close'} />
          {verdict.correct ? '正解' : '不正解'}
        </span>
        <span className="v-text">
          {what} は {aiName} が {formatProbability(model.probability)} の確率で選ぶ手です
          <span className="v-rule">{verdictRuleText(model)}</span>
          {legacy && <span className="v-rule v-old">{LEGACY_VERDICT_TEXT}</span>}
          {other !== null && (
            <span className="v-rule v-old" data-note="judged-by">
              {judgedByText(other)}
            </span>
          )}
          {model.judgeNote !== null && (
            <span className="v-rule v-old" data-note="judge-fallback">
              {JUDGE_NOTE_TEXT[model.judgeNote]}
            </span>
          )}
        </span>
      </p>
      {agreement}
      {verdict.practice ? (
        <div className="v-next">
          <p className="v-why">
            {verdict.correct ? 'もう一度の問題から外します。' : 'このあと、もう一度出します。'}この答えは記録せず、次の解き直しの日も変わりません
          </p>
        </div>
      ) : (
        <div className="v-next">
          <p className="v-line">
            次の解き直し <b>{verdict.intervalDays}日後</b>（{formatMonthDay(verdict.dueDate)}）
          </p>
          {why !== null && <p className="v-why">{why}</p>}
        </div>
      )}
    </div>
  );
}

const MAKA_HINT = '入れなくても先へ進めます。MAKA は、自分の答えを出したあとに見てください。';

/** 手牌の牌の種類（赤五は普通の五として）。MAKA の推した打牌を選ぶ一覧。 */
function pickableTiles(decision: Decision): TileCode[] {
  const { hand, drawn } = decision.board;
  const tiles = drawn === null ? [...hand] : [...hand, drawn];
  const kinds = new Map<number, TileCode>();
  for (const tile of tiles) kinds.set(tileKind(tile), plainTile(tile));
  return [...kinds.entries()].sort((a, b) => a[0] - b[0]).map(([, tile]) => tile);
}

function Maka({ decision, model, move, onChange }: { decision: Decision; model: RevealModel; move: string | null; onChange: (move: string | null) => void }) {
  const [open, setOpen] = useState(false);
  const pickable = pickableTiles(decision);
  const record = move === null ? null : recordMakaMove(decision.entry, move as TileCode);
  return (
    <details className="q-maka" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        <Icon name="chevronRight" className="chev" />
        MAKA の推した打牌<span className="opt">（任意）</span>
      </summary>
      <div className="maka-body">
        <div role="group" aria-label="MAKA の推した打牌">
          <ul className="maka-tiles">
            {pickable.map((tile) => (
              <li key={tile}>
                <button
                  type="button"
                  className="mk-btn"
                  aria-pressed={move === tile}
                  aria-label={tileName(tile)}
                  onClick={() => onChange(move === tile ? null : tile)}
                >
                  <Tile tile={tile} alt="" />
                </button>
              </li>
            ))}
          </ul>
        </div>
        <p className="maka-note" aria-live="polite">
          {move === null ? (
            MAKA_HINT
          ) : (
            <>
              MAKA：打<span className="mono">{tileLabel(move as TileCode)}</span>
              {record !== null && model.topTile !== null && record.equalsMortalTop !== null && (
                <span className="q-chip tag">
                  {record.equalsMortalTop ? 'Mortal の1位と同じ' : `Mortal の1位（打${tileLabel(model.topTile)}）と食い違い`}
                </span>
              )}
            </>
          )}
        </p>
      </div>
    </details>
  );
}

interface RevealProps extends AnswerPanelProps {
  model: RevealModel;
  row: AnswerRow;
  /** 答え合わせを押した直後か（見出しにキーボードの位置を移す）。保存してあった答えを開いたときは移さない。 */
  focusOnMount: boolean;
}

function Reveal({ decision, quiz, model, row, dora, nextLabel, onNext, focusOnMount, memoShown, above, shots, resolve, past = false }: RevealProps) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (focusOnMount) headingRef.current?.focus({ preventScroll: true });
  }, [focusOnMount]);

  const notes = useAnswerNotes(row);
  // 判定に使う AI の設定（R19）。Epsilon を主にするときは、Epsilon の一覧を先に（Mortal の一覧の前）出す
  const epsilonMain = useMainAi() === 'epsilon';
  const discard = decision.kind === 'discard';
  // Mortal の評価の一覧が、この欄の中にあるか。打牌の判断は、手牌の上の棒で出す（U-43）ので、棒の出ない過去の盤面のときだけ、この欄の中。
  // 鳴き・リーチ・和了・カンの判断は、いつもこの欄の中
  const mortalListHere = model.riichi !== null || !discard || past;
  const choice = quiz.choice;
  if (choice === null) return null;
  // 答えの牌（打牌の答えと、宣言牌つきのリーチ）
  const shownTile = choice.type === 'dahai' || choice.type === 'riichi' ? choice.tile : null;

  // 既定のタブ「受け入れ・役」の中身（受け入れ枚数の欄と役の欄）。足すタブが無い場面では、タブにせず、そのまま並べる
  const defaultSections = (
    <>
      {model.ukeire !== null && <UkeireSection box={model.ukeire} dora={dora} />}
      {model.yaku !== null && <YakuSection box={model.yaku} dora={dora} />}
    </>
  );
  const context = { decision, model, dora };
  const extraTabs = visibleRevealTabs(context);
  const tabs: TabSpec[] = [
    { id: 'default', label: DEFAULT_TAB_LABEL, panel: () => defaultSections },
    ...extraTabs.map((tab) => ({ id: tab.id, label: tab.label, panel: () => tab.panel(context) })),
  ];

  const next = async () => {
    if (await notes.commitPrinciple()) onNext();
  };

  return (
    <>
      <AnswerBar resolve={resolve} next={{ label: nextLabel, onClick: () => void next() }} />
      <div className="answer-scroll">
        {shots}
        {above}
        <div className="only-revealed q-review" id="review">
      <Verdict
        decision={decision}
        quiz={quiz}
        model={model}
        agreement={
          <AgreementTag
            decision={decision}
            choice={choice}
            mortalCorrect={model.judgedBy === 'epsilon' ? model.mortalCorrect : (quiz.verdict?.correct ?? false)}
          />
        }
      />
      <CloseCallNote decision={model.verdictDecision} />
      {/* Epsilon の評価（F26）。Mortal の一覧がこの欄に無い判断（手牌の上の棒の打牌）は、判定のすぐ下へ。1280×800 の窓で、スクロールせずに見出しと最初の行が見える（9.3）。
          Epsilon を主にする設定（R19）のときは、Mortal の一覧がこの欄にある判断も、同じ位置（Mortal の一覧の前） */}
      {(!mortalListHere || epsilonMain) && <EpsilonEvaluation decision={decision} choice={choice} dora={dora} />}
      <div className="q-sec">
        <h2 className="sec-title sr-only" id="reveal-h" tabIndex={-1} ref={headingRef}>
          自分の答え
        </h2>
        <div className={`summary${shownTile !== null ? '' : ' no-tile'}`}>
          {shownTile !== null && (
            <span className="tiles">
              <Tile tile={shownTile} dora={isDoraTile(shownTile, dora)} />
            </span>
          )}
          <span className="what">
            <span className="who">自分</span>
            {choiceText(decision, choice)}
          </span>
          {row.reason !== '' && <p className="why">{row.reason}</p>}
          <p className="meta">
            答えるまで {formatElapsed(quiz.elapsedSec ?? row.duration_ms / 1000)} · 選び直し {quiz.reselects}回
          </p>
        </div>
      </div>
      {memoShown !== undefined && <MemoShown memos={memoShown} />}
      {/* 打牌の判断は、手牌の上の棒で出す（U-43）。棒の出ない過去の盤面の間は、ここの一覧。鳴き・リーチ・和了・カンの判断は、いつもここの一覧 */}
      {model.riichi !== null ? (
        <RiichiEvaluation reveal={model.riichi} past={past} dora={dora} />
      ) : (
        (!discard || past) && <Evaluation bars={model.bars} discard={discard} dora={dora} />
      )}
      {/* Mortal の一覧がこの欄にあるときは、そのすぐ下（Mortal が先。R18-1 の「両方」）。Epsilon を主にするときは、上に出したので、ここには出さない */}
      {mortalListHere && !epsilonMain && <EpsilonEvaluation decision={decision} choice={choice} dora={dora} />}
      {extraTabs.length === 0 ? (
        defaultSections
      ) : (
        // 場面に関係のあるタブがあるときだけ、タブにする（既定は「受け入れ・役」。F14）。タブの枠は、ほかの欄と同じ区切りの欄に入れる
        <div className="q-sec">
          <AnswerTabs label="答え合わせの内容" tabs={tabs} />
        </div>
      )}
      {/* もう一度の問題は記録しないので、記録に書く欄を出さない（U-55） */}
      {!quiz.practice && <form className="q-sec learn" noValidate data-ai="learn" onSubmit={(event) => event.preventDefault()}>
        <fieldset className="pills-set">
          <legend className="lbl">
            差の原因<span className="legend-note">（当てはまるものをいくつでも）</span>
          </legend>
          <div className="pills">
            {CAUSE_CHOICES.map((cause) => (
              <label className="pill multi" key={cause.id}>
                <input
                  type="checkbox"
                  name="cause"
                  value={cause.id}
                  checked={notes.causes.includes(cause.id)}
                  onChange={(event) => notes.toggleCause(cause.id, event.target.checked)}
                />
                <span>
                  <i className="bx" aria-hidden="true">
                    <svg viewBox="0 0 24 24" focusable="false">
                      <path d="M20 6 9 17l-5-5" />
                    </svg>
                  </i>
                  {cause.label}
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        <div className="field">
          <label htmlFor="principle">学んだ原則（1行）</label>
          <input
            className="input"
            id="principle"
            name="principle"
            type="text"
            autoComplete="off"
            spellCheck={false}
            maxLength={80}
            value={notes.principle}
            onChange={(event) => notes.setPrinciple(event.target.value)}
            onBlur={() => void notes.commitPrinciple()}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                event.preventDefault();
                void notes.commitPrinciple();
              }
            }}
          />
          {notes.error !== null && (
            <p className="quiet" role="alert">
              {notes.error}
            </p>
          )}
        </div>
        {discard && <Maka decision={decision} model={model} move={notes.makaMove} onChange={notes.setMakaMove} />}
      </form>}
        </div>
      </div>
    </>
  );
}

/** 答えの欄。答える前は答えるためのフォームだけ、答え合わせのあとは評価と、直す欄。 */
export function AnswerPanel(props: AnswerPanelProps) {
  const { quiz } = props;
  // 答え合わせを押して開いたときだけ、見出しへ移る（保存してあった答えを開いたときは、キーボードの位置を奪わない）
  const [startedAnswering] = useState(quiz.stage !== 'revealed');
  const revealed = quiz.stage === 'revealed' && quiz.model !== null && quiz.row !== null;
  return (
    <section className="answer" aria-label="答え" id="answer" tabIndex={-1}>
      {/* 答える前も、上の段を出す（「解決」だけ。解決を入れたあとは、次へ進むボタンも。答え合わせのあとと同じ名前・同じ動き） */}
      {quiz.stage !== 'revealed' && (
        <AnswerBar
          resolve={props.resolve}
          next={props.resolve?.on === true ? { label: props.nextLabel, onClick: props.onNext } : null}
        />
      )}
      {quiz.stage !== 'revealed' && (
        <div className="answer-scroll">
          {props.shots}
          {props.above}
          <AnsweringForm {...props} />
          {/* 答えのフォームのあとに置く（手牌から Tab で、理由・答え合わせへ続く順を変えない）。答えを出す前なら、いつでも書ける・直せる */}
          {props.memoEditor !== undefined && (
            <div className="q-sec memo-editor" data-memo="editor">
              <h2 className="sec-title compact">終局直後のメモ</h2>
              {props.memoEditor}
            </div>
          )}
        </div>
      )}
      {revealed && quiz.model !== null && quiz.row !== null && (
        <Reveal {...props} model={quiz.model} row={quiz.row} focusOnMount={startedAnswering} />
      )}
    </section>
  );
}
