/**
 * 半荘をたどっているとき（場面にいないとき）の右の欄: 「いまの一手」と、「この半荘の場面」の一覧（F12）。
 * 場面を押すと、その場面へ飛ぶ。場面に着くまで、AI の答えは出さない（一覧にも、確率・順位は出さない。U-1）。
 * 局の終わりでは、「この局が終わりました」と、結果（和了・放銃・流局）と点の増減を出す。
 * 答える場面ではない自分の判断の手番は、AI の評価を出す: 打牌以外の判断は、ここに一覧（打牌の判断は、手牌の上の棒。U-43）。
 * 隠す切り替え（F25、U-66）を入れているときは、一覧の代わりに、静かな 1 行と「出す」。
 * Epsilon の評価（F26）は、自分の判断の手番に、同じ隠す設定で出す（docs/epsilon-ui.md の 4 章・9 章）。打牌以外の判断は Mortal の一覧の下、
 * 打牌の判断は、Mortal の評価が手牌の上の棒で、右の欄に一覧が無いので、右の欄の Epsilon の一覧だけ（9.2）。
 * 設定「判定に使う AI」が Epsilon のとき（R19）は、Epsilon の一覧を Mortal の一覧の前に出す（docs/epsilon-ui.md の 10 章）。
 */
import type { Decision, ReplayScene, ReplayTimeline, TimelineStep } from '@jantama/engine';
import type { ReactNode } from 'react';

import { useEpsilonFor } from '../epsilon/EpsilonContext';
import { EpsilonEvaluation } from '../epsilon/EpsilonEvaluation';
import { Icon } from '../Icon';
import { InfoTip } from '../InfoTip';
import { Evaluation } from '../study/Evaluation';
import { KIND_NAME } from '../study/labels';
import type { Bar } from '../study/reveal';
import { useMainAi } from '../study/StudyProvider';
import { deltaItems, resultText, sceneSubText, sceneTags, stepText, turnLabel } from './replayModel';

interface NowPanelProps {
  timeline: ReplayTimeline;
  step: TimelineStep;
  scenes: readonly ReplayScene[];
  answered: ReadonlySet<string>;
  go: (g: number) => void;
  /** 右の欄の上に出す欄（他家の手牌を開いているとき。R16-7）。 */
  above?: ReactNode;
  /**
   * 自分の判断の手番（答える場面ではない）の、AI の評価の一覧。打牌以外の判断（鳴き・リーチ・和了・カン）だけ。
   * 打牌の判断は、手牌の上の棒で出すので、ここには出さない（U-43）。無ければ null。
   */
  evaluation?: readonly Bar[] | null;
  /** AI の評価を隠しているか（F25）。隠しているときは、`evaluation` の一覧の代わりに、1 行と「出す」を出す。 */
  aiHidden?: boolean;
  /** 「出す」を押したとき。 */
  onShowAi?: () => void;
  dora?: ReadonlySet<number> | null;
}

/** AI の評価を隠しているときの、一覧の代わりの静かな 1 行と「出す」（Mortal の一覧と Epsilon の一覧で同じ）。 */
function AiOffNote({ onShow }: { onShow?: () => void }) {
  return (
    <p className="ai-off-note">
      AI の評価を隠しています。
      <button type="button" className="link-btn" onClick={onShow}>
        出す
      </button>
    </p>
  );
}

interface BrowseEpsilonProps {
  decision: Decision;
  dora: ReadonlySet<number> | null;
  hidden: boolean;
  /** Mortal の一覧（右の欄）があり、隠しているときの 1 行を、そちらが出すか。 */
  mortalListShown: boolean;
  onShow?: () => void;
}

/**
 * 答える場面でない自分の判断の、Epsilon の評価。隠していなければ、一覧（Epsilon の結果が無い・使えないときは、何も出さない）。
 * 隠しているときは、Epsilon の一覧を DOM に出さない。Mortal の一覧が右の欄にあれば、その 1 行が隠したことを伝える。
 * 打牌の判断は Mortal の一覧が右の欄に無い（手牌の上の棒）ので、Epsilon の評価があるときだけ、同じ 1 行を出す。
 */
function BrowseEpsilon({ decision, dora, hidden, mortalListShown, onShow }: BrowseEpsilonProps) {
  const found = useEpsilonFor(decision);
  if (!hidden) return <EpsilonEvaluation decision={decision} choice={null} dora={dora} />;
  if (mortalListShown || found === null) return null;
  return <AiOffNote onShow={onShow} />;
}

export function NowPanel({ timeline, step, scenes, answered, go, above, evaluation = null, aiHidden = false, onShowAi, dora = null }: NowPanelProps) {
  const kyoku = timeline.kyokus[step.kyokuPosition];
  const me = timeline.playerId;
  const end = step.kind === 'end' && kyoku !== undefined ? kyoku.end : null;
  const doneCount = scenes.filter((scene) => answered.has(scene.key)).length;
  const mortalListShown = evaluation !== null && evaluation.length > 0;
  const epsilonFirst = useMainAi() === 'epsilon';
  const epsilonList =
    step.decision === null ? null : (
      <BrowseEpsilon decision={step.decision} dora={dora} hidden={aiHidden} mortalListShown={mortalListShown} onShow={onShowAi} />
    );
  return (
    <section className="answer" aria-label="いまの一手と、この半荘の場面">
      {above}
      <div className="now">
        <p className="now-k">いまの一手</p>
        <p className="now-t" aria-live="polite">
          {kyoku === undefined ? '' : stepText(step, me, kyoku.label)}
        </p>
        <p className="now-s">
          {kyoku?.label} · {turnLabel(step.junme)} · 手 {step.position + 1} / {kyoku?.steps.length}
        </p>
        {step.decision !== null && <p className="now-d">自分の判断の場面です（{KIND_NAME[step.decision.kind]}）</p>}
        {end !== null && (
          <div className="now-res">
            <b>{resultText(end, me)}</b>
            <ul className="deltas" aria-label="点数の増減">
              {deltaItems(end, me).map((item) => (
                <li key={item.name} className={item.mine ? 'me' : undefined}>
                  {item.text}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
      {/* Epsilon を主にする設定（R19）のときは、Epsilon の一覧を、Mortal の一覧の前に出す。既定（Mortal）は、いままでの順 */}
      {epsilonFirst && epsilonList}
      {mortalListShown && !aiHidden && <Evaluation bars={evaluation} discard={false} dora={dora} />}
      {/* Epsilon（F26）の評価: 自分の判断の手番で、同じ隠す設定に従う（結果が無い・使えないときは何も出さない）。打牌の判断にも出す（9.2） */}
      {!epsilonFirst && epsilonList}
      {mortalListShown && aiHidden && <AiOffNote onShow={onShowAi} />}
      <div className="scenes-h">
        <div className="sec-head">
          <h2 className="sec-title compact">この半荘の場面</h2>
          <InfoTip label="場面の一覧の操作の説明" id="sc-hint">
            場面を押すと、その場面へ飛びます。場面に着くまで、AIの答えは出ません。
          </InfoTip>
        </div>
        <span className="scenes-n">
          {doneCount} / {scenes.length} 解答済み
        </span>
      </div>
      {scenes.length === 0 ? (
        <p className="quiet">迷いの場面と悪手の場面は、この半荘にはありません。</p>
      ) : (
        <ol className="scenes" aria-label="場面の一覧" aria-describedby="sc-hint">
          {scenes.map((scene) => {
            const done = answered.has(scene.key);
            return (
              <li key={scene.key}>
                <button
                  type="button"
                  className="sc-row"
                  data-key={scene.key}
                  data-done={done ? 1 : 0}
                  data-resolved={scene.resolved ? 1 : 0}
                  onClick={() => go(scene.step)}
                >
                  <span className="sc-where">
                    <b>
                      {scene.decision.kyokuLabel} {scene.decision.junme}巡目
                    </b>
                    <span className="sc-sub">
                      {sceneSubText(scene.decision, KIND_NAME[scene.decision.kind])} ·{' '}
                      {done ? (
                        <span className="sc-st done">
                          <Icon name="check" />
                          解答済み
                        </span>
                      ) : (
                        <span className="sc-st">未解答</span>
                      )}
                      {scene.resolved && (
                        <>
                          {' · '}
                          <span className="sc-st resolved">
                            <Icon name="check" />
                            解決
                          </span>
                        </>
                      )}
                    </span>
                  </span>
                  <span className="sc-tags">
                    {sceneTags(scene).map((tag) => (
                      <span className={`tag ${tag.kind}`} key={tag.text}>
                        {tag.text}
                      </span>
                    ))}
                  </span>
                </button>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
