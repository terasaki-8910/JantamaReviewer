/**
 * 「見る順」（UI の一新 3.3・5.2。`docs/review-guide-draft.md` の案 B）。半荘のページの、迷いのカードの上にある、次に見る場面の 1 本の一覧。
 * 並びは、細かいミス → 悪手 → 迷い（細かいミスでないもの）。同じ段の中は、牌譜の順。
 *
 * - 各行は、行そのものが 1 つのボタン。札・局と本場と巡目・2 行目（「打牌 · 1向聴」）は、通して見る画面の場面の一覧と同じ中身
 *   （`replay/replayModel.ts` の `sceneTags`・`sceneSubText`。読むだけで、変えない）。押すと、通して見る画面のその答える場面を開く
 *   （迷いのカードの「この局面を解く」と同じ呼び出し）
 * - 場面の一覧は、通して見る画面と同じ作り方（`listReplayScenes`）。ただし、悪手を広げる設定（`includeAll`）は使わず、いつも標準の線（AI の確率 5% 未満）
 * - 初めは 5 行まで。残りは「ほか N 件」で開く（文字のあとに下向きの山形のアイコンを置いて、開けることを示す。aria-expanded は、見えているあいだは false。
 *   開いたら、そのボタンは無くなり、キーボードの位置は最初に増えた行へ移る）
 * - 解決した場面は、薄く残す（色だけにせず、「解決」の文字も添える。通して見る画面の一覧と同じ言い方）
 * - AI の値・差・AI の手・実戦の手は出さない（SPEC F3）。出すのは、場面の種類（細かいミス・悪手・迷い）と、場所と、手の種類・向聴数だけ
 *
 * 取り込む前の半荘には出さない（呼ぶ側が、取り込んだ結果を読めたときだけ渡す）。場面が 1 つも無いとき・牌譜を再生できないときは、何も出さない。
 * 見た目は styles/hanchan.css の `.review-order`（色はトークンだけ）。
 */
import { listReplayScenes, type MortalReport, type ReplayScene } from '@jantama/engine';
import { useEffect, useId, useMemo, useRef, useState } from 'react';

import { Icon } from './Icon';
import { gameModelOf } from './MyShantenTrack';
import { sceneSubText, sceneTags } from './replay/replayModel';
import { KIND_NAME } from './study/labels';

/** 初めに出す行の数。 */
export const REVIEW_ORDER_LIMIT = 5;

/** 場面の段: 細かいミス（0）→ 悪手（1）→ 迷い（2）。細かいミスで悪手でもある場面は、細かいミスの段。 */
function rankOf(scene: ReplayScene): number {
  if (scene.fineMiss) return 0;
  return scene.mismatch !== null ? 1 : 2;
}

/** 見る順に並べる（段が同じなら、牌譜の順のまま）。 */
export function reviewOrderOf(scenes: readonly ReplayScene[]): ReplayScene[] {
  return scenes
    .map((scene, index) => ({ scene, index }))
    .sort((a, b) => rankOf(a.scene) - rankOf(b.scene) || a.index - b.index)
    .map((item) => item.scene);
}

export interface ReviewOrderProps {
  /** 取り込んだ結果。 */
  report: MortalReport;
  /** 迷いマークごとに、結びつけた判断の鍵（結びつけが決まっていないものは null。迷いの番号は、並びの位置 + 1）。 */
  markKeys: ReadonlyArray<string | null>;
  /** この半荘で解決した判断の鍵。 */
  resolvedKeys: ReadonlySet<string>;
  /** 行を押したとき（判断の鍵）。通して見る画面のその場面を開く。 */
  onOpen: (key: string) => void;
}

export function ReviewOrder({ report, markKeys, resolvedKeys, onOpen }: ReviewOrderProps) {
  const headingId = useId();
  const [expanded, setExpanded] = useState(false);
  const firstExtra = useRef<HTMLButtonElement>(null);
  const focusExtra = useRef(false);
  const rows = useMemo<ReplayScene[]>(() => {
    const model = gameModelOf(report);
    if (model === null) return [];
    try {
      return reviewOrderOf(listReplayScenes(model.timeline, model.game.decisions, { markKeys, includeAll: false, resolvedKeys }));
    } catch {
      return [];
    }
  }, [report, markKeys, resolvedKeys]);

  // 「ほか N 件」を押すと、そのボタンは無くなる。キーボードの位置は、最初に増えた行へ移す
  useEffect(() => {
    if (expanded && focusExtra.current) {
      focusExtra.current = false;
      firstExtra.current?.focus();
    }
  }, [expanded]);

  if (rows.length === 0) return null;
  const shown = expanded ? rows : rows.slice(0, REVIEW_ORDER_LIMIT);
  const hidden = rows.length - shown.length;

  return (
    <section className="review-order" aria-labelledby={headingId}>
      <h2 className="sec-title" id={headingId}>
        見る順
      </h2>
      <ol className="ro-list">
        {shown.map((scene, index) => (
          <li key={scene.key}>
            <button
              type="button"
              className="list-row ro-row"
              data-key={scene.key}
              data-resolved={scene.resolved ? 1 : 0}
              ref={index === REVIEW_ORDER_LIMIT ? firstExtra : undefined}
              onClick={() => onOpen(scene.key)}
            >
              <span className="ro-tags">
                {sceneTags(scene).map((tag) => (
                  <span className={`tag ${tag.kind}`} key={tag.text}>
                    {tag.text}
                  </span>
                ))}
              </span>
              <span className="ro-where">
                {scene.decision.kyokuLabel} {scene.decision.junme}巡目
              </span>
              <span className="ro-sub">
                {sceneSubText(scene.decision, KIND_NAME[scene.decision.kind])}
                {scene.resolved && (
                  <>
                    {' · '}
                    <span className="ro-resolved">
                      <Icon name="check" />
                      解決
                    </span>
                  </>
                )}
              </span>
              <Icon name="chevronRight" />
            </button>
          </li>
        ))}
      </ol>
      {hidden > 0 && (
        <button
          type="button"
          className="btn quiet ro-more"
          aria-expanded="false"
          onClick={() => {
            focusExtra.current = true;
            setExpanded(true);
          }}
        >
          ほか {hidden} 件
          <Icon name="chevronDown" />
        </button>
      )}
    </section>
  );
}
