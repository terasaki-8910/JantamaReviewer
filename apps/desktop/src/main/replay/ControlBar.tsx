/**
 * 半荘を通して見る画面の操作の段（F12、F25）。
 * 1 段目（見出しと操作）: 見出し（局と巡目を太字で、本場・供託・残り枚数を静かな色で）・局の選択（迷いと悪手の数つき）・前の局・前の判断・1手戻る・
 *   「手 34 / 48」・1手進む・次の判断・次の局・悪手の前後（印・数・前・次とあとの数）・迷いの前後（同じ。「細かいミスだけ」の切り替えつき）・
 *   NAGA の結果を開くリンク（URL を保存してあるときだけ。F22 段 2）・キーの一覧のアイコン（右端）
 * 2 段目: 位置の帯
 * 局の頭・局の終わり・前の巡目・次の巡目のボタンは無い（キーは残る。前の判断・次の判断のボタンは、前の自分の判断・次の自分の判断のキー ← → と同じ行き先）。
 * 局の選択・前の局・次の局・位置の帯で着く手は、その局の自分の判断の手（行き先は nav と engine の `kyokuEntryStep`・`stripLandingStep`）。
 * 幅で 3 つの見え方になる（replay.css。操作の段の幅で決める）: 広い（ボタンはアイコンと文字）、中くらい（前の判断・次の判断だけ文字を残し、ほかのボタンはアイコンだけ。
 * 名前は title と読み上げに残る）、狭い（1 段目が 2 行に折り返す: 見出しと操作、そのあとに悪手・迷いの前後）。
 * 解決した場面（F16）は、飛ぶ先にも、数にも入れない。
 * 3 段目だった位置の帯には、他家の手牌を開いているときだけ、他家が聴牌になった手の目盛りが付く（F14、R16-7 の A）。
 * 他家の手牌の開け閉めは、盤面の手牌のボタン（Board.tsx）。ここには無い（R16-7）。
 * 押したボタンが端で押せなくなったとき、キーボードの位置が消えないよう、対のボタン（それも押せなければ位置の帯）へ移す。
 */
import { kyokuEntryStep, type ReplayScene, type ReplayTimeline } from '@jantama/engine';
import { useEffect, useRef } from 'react';

import type { ReplayKeys } from '../../api/types';
import { Icon } from '../Icon';
import { MenuSelect } from '../MenuSelect';
import { NAGA_OPEN_LABEL } from '../naga';
import { KeyHelp } from './KeyHelp';
import { formatChord, type NavAction, type ReplayAction } from './keys';
import { barTitle, kyokuCounts, turnLabel, type ReplayNav } from './replayModel';
import { ReplayIcon, type ReplayIconName } from './ReplayIcons';
import { Strip, type StripTick } from './Strip';

interface ControlBarProps {
  timeline: ReplayTimeline;
  /** いまの手の通し番号。 */
  g: number;
  scenes: readonly ReplayScene[];
  nav: ReplayNav;
  keys: ReplayKeys;
  answered: ReadonlySet<string>;
  currentKey: string | null;
  go: (g: number) => void;
  onChangeKeys: (next: ReplayKeys) => Promise<string | null>;
  /** 他家が聴牌になった手の目盛り（他家の手牌を開いているときだけ渡す。F14、R16-7）。 */
  ticks?: readonly StripTick[];
  /** 「細かいミスだけ」を入れているか（迷いの段の切り替え。F17）。 */
  fineMissOnly: boolean;
  onFineMissOnly: (on: boolean) => void;
  /** 半荘に保存した NAGA の結果の URL（F22 段 2）。あれば、1 段目のキーの一覧のアイコンの左に、いつものブラウザで開くリンクを出す。 */
  nagaUrl?: string | null;
}

/** 「飛ぶ」段ごとの、前・次の操作と、場面の呼び名。 */
const JUMP_ACTIONS = {
  mismatch: { prev: 'prev_mismatch', next: 'next_mismatch', noun: '悪手' },
  doubt: { prev: 'prev_doubt', next: 'next_doubt', noun: '迷い' },
} as const satisfies Record<string, { prev: NavAction; next: NavAction; noun: string }>;

/** 押したボタンが押せなくなったとき、キーボードの位置を移す先（対のボタン）。 */
const PAIR: Partial<Record<NavAction, NavAction>> = {
  step_back: 'step_forward',
  step_forward: 'step_back',
  prev_kyoku: 'next_kyoku',
  next_kyoku: 'prev_kyoku',
  prev_decision: 'next_decision',
  next_decision: 'prev_decision',
  prev_mismatch: 'next_mismatch',
  next_mismatch: 'prev_mismatch',
  prev_doubt: 'next_doubt',
  next_doubt: 'prev_doubt',
};

/** 1 段目の進める・戻るのボタン 1 つの決まり。 */
interface StepDef {
  action: NavAction;
  /** 読み上げの名前と title（見える文字と同じ。1手戻る・1手進むは、見える文字が「1手」）。 */
  label: string;
  /** 見える文字。 */
  text: string;
  icon: ReplayIconName;
  /** アイコンを文字の前に置くか（戻る側）、後ろに置くか（進む側）。 */
  iconFirst: boolean;
  id: string;
  /** 中くらいの幅でも文字を残すか（前の判断・次の判断）。 */
  keepText?: boolean;
  /** title に添えるキー（候補の操作のうち、先に割り当てがあるもの）。 */
  keyActions: ReplayAction[];
}

const STEP_DEFS: readonly StepDef[] = [
  { action: 'prev_kyoku', label: '前の局', text: '前の局', icon: 'kstart', iconFirst: true, id: 'b-pkyoku', keyActions: ['prev_kyoku'] },
  { action: 'prev_decision', label: '前の判断', text: '前の判断', icon: 'pturn', iconFirst: true, id: 'b-pdec', keepText: true, keyActions: ['prev_decision'] },
  { action: 'step_back', label: '1手戻る', text: '1手', icon: 'prev', iconFirst: true, id: 'b-prev', keyActions: ['step_back'] },
  { action: 'step_forward', label: '1手進む', text: '1手', icon: 'next', iconFirst: false, id: 'b-next', keyActions: ['step_forward'] },
  { action: 'next_decision', label: '次の判断', text: '次の判断', icon: 'nturn', iconFirst: false, id: 'b-ndec', keepText: true, keyActions: ['next_decision'] },
  { action: 'next_kyoku', label: '次の局', text: '次の局', icon: 'kend', iconFirst: false, id: 'b-nkyoku', keyActions: ['next_kyoku'] },
];

export function ControlBar({ timeline, g, scenes, nav, keys, answered, currentKey, go, onChangeKeys, ticks, fineMissOnly, onFineMissOnly, nagaUrl = null }: ControlBarProps) {
  const step = timeline.steps[g];
  const kyoku = step === undefined ? undefined : timeline.kyokus[step.kyokuPosition];
  const buttons = useRef(new Map<NavAction, HTMLButtonElement>());
  const pressed = useRef<NavAction | null>(null);
  const trackFallback = useRef<HTMLDivElement>(null);

  // 押したボタンが端で押せなくなったとき、対のボタン（それも押せなければ位置の帯）へ、キーボードの位置を移す
  useEffect(() => {
    const action = pressed.current;
    if (action === null) return;
    pressed.current = null;
    const button = buttons.current.get(action);
    if (button === undefined || !button.disabled) return;
    const pair = PAIR[action];
    const other = pair === undefined ? undefined : buttons.current.get(pair);
    if (other !== undefined && !other.disabled) other.focus();
    else trackFallback.current?.querySelector<HTMLElement>('.tl-track')?.focus();
  }, [g]);

  const bind = (action: NavAction) => (element: HTMLButtonElement | null) => {
    if (element === null) buttons.current.delete(action);
    else buttons.current.set(action, element);
  };
  const press = (action: NavAction) => {
    const to = nav[action];
    pressed.current = action;
    if (to !== null) go(to);
  };
  /** title: 名前に、割り当てたキーを添える。 */
  const hint = (label: string, ...actions: ReplayAction[]) => {
    const chord = actions.map((action) => keys[action] ?? null).find((value) => value !== null) ?? null;
    return chord === null ? label : `${label}（${formatChord(chord)}）`;
  };

  const stepButton = (def: StepDef) => {
    const icon = <ReplayIcon name={def.icon} />;
    const text = <span className={def.keepText === true ? 'lbl keep' : 'lbl'}>{def.text}</span>;
    return (
      <button
        key={def.id}
        type="button"
        className={def.keepText === true ? 'btn sm has-text' : 'btn sm'}
        id={def.id}
        ref={bind(def.action)}
        aria-label={def.label}
        title={hint(def.label, ...def.keyActions)}
        disabled={nav[def.action] === null}
        onClick={() => press(def.action)}
      >
        {def.iconFirst ? (
          <>
            {icon}
            {text}
          </>
        ) : (
          <>
            {text}
            {icon}
          </>
        )}
      </button>
    );
  };
  const stepDef = (action: NavAction) => STEP_DEFS.find((def) => def.action === action) as StepDef;

  const kyokuItems =
    kyoku === undefined
      ? []
      : timeline.kyokus.map((item) => {
          const counts = kyokuCounts(timeline, scenes, item.position);
          return {
            key: String(item.position),
            label: item.label,
            hint: counts === '' ? undefined : counts,
            checked: item.position === kyoku.position,
            // その局の最初の自分の判断の手へ（無ければ局の頭。nav の次の局・前の局と同じ着き先）
            onSelect: () => go(kyokuEntryStep(timeline, item.position) ?? item.first),
          };
        });

  const jump = (kind: 'mismatch' | 'doubt') => {
    const { prev, next, noun } = JUMP_ACTIONS[kind];
    // 場面の数は、解決した場面を除いたもの（「細かいミスだけ」を入れているときは、迷いは細かいミスだけ。nav が数える）
    const total = { mismatch: nav.mismatchTotal, doubt: nav.doubtTotal }[kind];
    const ahead = { mismatch: nav.mismatchesAhead, doubt: nav.doubtsAhead }[kind];
    const name = { mismatch: '悪手', doubt: '自分の迷い' }[kind];
    return (
      <div className="jump" data-kind={kind} role="group" aria-label={`${name}の場面へ飛ぶ`}>
        <span className="jump-l" title={`${name} ${total}か所`}>
          <span className="shape" aria-hidden="true" />
          <span className="jl-t">
            <span className="jl-name">{name}</span> <b>{total}</b>
            <span className="sr-only">か所</span>
          </span>
        </span>
        <button
          type="button"
          className="btn sm jprev"
          id={`j-${kind}-prev`}
          ref={bind(prev)}
          aria-label={`前の${noun}へ`}
          title={hint(`前の${noun}へ`, prev)}
          disabled={nav[prev] === null}
          onClick={() => press(prev)}
        >
          <ReplayIcon name="prev" />
        </button>
        <button
          type="button"
          className="btn sm jnext"
          id={`j-${kind}-next`}
          ref={bind(next)}
          title={ahead > 0 ? hint(`次の${noun}へ（あと${ahead}か所）`, next) : `これ以降の${noun}はありません`}
          disabled={nav[next] === null}
          onClick={() => press(next)}
        >
          {/* 名前は中身から（見える数「5」が名前に入る。axe の label-content-name-mismatch）: 「次の悪手へ あと 5 か所」 */}
          <span className="sr-only">次の{noun}へ</span>
          <ReplayIcon name="next" />
          <span className="sr-only">あと</span>
          <span className="jc">{ahead}</span>
          <span className="sr-only">か所</span>
        </button>
        {kind === 'doubt' && (
          <button
            type="button"
            className={`btn sm fm-toggle${fineMissOnly ? ' on' : ''}`}
            id="j-fine-miss"
            aria-pressed={fineMissOnly}
            title="入れると、前・次の迷いと迷いの数が、細かいミス（迷ったうえで実戦が AI の1位と違った場面）だけになります"
            onClick={() => onFineMissOnly(!fineMissOnly)}
          >
            <span className="fm-mark" aria-hidden="true" />
            {fineMissOnly && <Icon name="check" />}
            <span className="fm-t">細かいミスだけ</span>
          </button>
        )}
      </div>
    );
  };

  const title = step === undefined || kyoku === undefined ? null : barTitle(kyoku.label, step);

  return (
    <div className="pbar" role="region" aria-label="半荘を進める">
      <div className="pb-row top">
        <div className="pb-title">
          {title !== null && (
            <>
              <h1 className="pb-h">{title.main}</h1>
              <p className="pb-sub">{title.sub}</p>
            </>
          )}
        </div>
        {kyoku !== undefined && (
          <MenuSelect
            className="btn sm kyoku-btn"
            label={`局を選ぶ：${kyoku.label}`}
            menuLabel="局を選ぶ"
            items={kyokuItems}
          >
            <span id="kyoku-name">{kyoku.label}</span>
            <Icon name="chevronDown" className="stage-ic" />
          </MenuSelect>
        )}
        <div className="pb-steps" role="group" aria-label="進める・戻る">
          {stepButton(stepDef('prev_kyoku'))}
          {stepButton(stepDef('prev_decision'))}
          {stepButton(stepDef('step_back'))}
          <span className="pos" id="pos">
            {step !== undefined && kyoku !== undefined && (
              <>
                手 <b>{step.position + 1}</b> / {kyoku.steps.length}
              </>
            )}
          </span>
          {stepButton(stepDef('step_forward'))}
          {stepButton(stepDef('next_decision'))}
          {stepButton(stepDef('next_kyoku'))}
        </div>
        {/* 狭いときだけ、ここで折り返す（悪手・迷いの前後は 2 行目）。DOM の並びは、見える並びのまま */}
        <span className="pb-break" aria-hidden="true" />
        <div className="pb-jumps">
          {jump('mismatch')}
          {jump('doubt')}
        </div>
        {/* 右端: NAGA の結果を開くリンク（あるときだけ）とキーの一覧。折り返しても、2 つは離れない */}
        <div className="pb-end">
          {nagaUrl !== null && (
            <a
              className="icon-btn naga-btn"
              href={nagaUrl}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={NAGA_OPEN_LABEL}
              title={NAGA_OPEN_LABEL}
            >
              <Icon name="external" />
            </a>
          )}
          <KeyHelp keys={keys} onChange={onChangeKeys} />
        </div>
      </div>
      <div ref={trackFallback}>
        <Strip timeline={timeline} g={g} scenes={scenes} answered={answered} currentKey={currentKey} go={go} ticks={ticks} />
      </div>
      <p className="sr-only" aria-live="polite">
        {step === undefined || kyoku === undefined ? '' : `${kyoku.label} ${turnLabel(step.junme)}`}
      </p>
    </div>
  );
}
