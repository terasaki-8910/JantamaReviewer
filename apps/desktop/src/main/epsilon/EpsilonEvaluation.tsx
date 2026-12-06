/**
 * 「AIの評価（Epsilon）」の欄（F26。docs/epsilon-ui.md の 3.2・4）。答え合わせのあとの答えの欄（Mortal の評価の下）と、通して見る画面の
 * 答える場面でない自分の判断（Mortal の評価の下）が使う。候補を最善から最大 5 行、5 行に入らない自分の答えと実戦の手は最後に足す。
 * 1 行は、名札（自分・実戦・Mortal）・牌か答えのボタンの名前（Mortal の一覧と同じ描き方）・等級・損失（等幅）。
 * リーチの判断は、「リーチ」「ダマ」の 2 行と、実戦でリーチを宣言したときの宣言牌の候補。
 * 解析を待っている間は、欄の代わりに静かな 1 行。結果が無く、待ちにも入っていなければ、何も出さない（Epsilon が使えない画面と同じ HTML）。
 * Epsilon の情報を持つ要素には `data-ai` を付ける（答える前の画面に無いことを、試験が確かめる。U-1）。
 */
import type { ReactNode } from 'react';

import {
  EPSILON_GRADE_NAMES,
  declaredTile,
  epsilonActionKey,
  epsilonAnswerLoss,
  epsilonListRows,
  epsilonRiichiSides,
  formatEpsilonLoss,
  mortalTopKeyOf,
  riichiTopSide,
  type Decision,
  type EpsilonCandidate,
  type EpsilonRiichiSide,
  type EpsilonRowTag,
  type QuizChoice,
} from '@jantama/engine';

import { isDoraTile } from '../study/dora';
import { Tile } from '../study/Tile';
import { useEpsilon, useEpsilonFor } from './EpsilonContext';
import { epsilonCandidateLabel } from './labels';

interface EpsilonEvaluationProps {
  decision: Decision;
  /** 自分の答え（答え合わせのあと）。通して見る画面の答えていない判断は null（名札は「実戦」だけ）。 */
  choice: QuizChoice | null;
  dora: ReadonlySet<number> | null;
}

/** 候補 1 つの名前の部分（牌、または答えのボタンの名前と牌）。 */
function CandidateLabel({ candidate, decision, dora }: { candidate: EpsilonCandidate; decision: Decision; dora: ReadonlySet<number> | null }) {
  const label = epsilonCandidateLabel(candidate.action, decision.kind);
  return (
    <>
      {label.text !== null && <b>{label.text}</b>}
      {label.tiles.map((tile, index) => (
        <Tile key={`${index}${tile}`} tile={tile} dora={isDoraTile(tile, dora)} />
      ))}
    </>
  );
}

interface RowViewProps {
  tags: readonly EpsilonRowTag[];
  grade: keyof typeof EPSILON_GRADE_NAMES | null;
  loss: number | null;
  children: ReactNode;
}

function RowView({ tags, grade, loss, children }: RowViewProps) {
  return (
    <li className="eps-row" data-ai="epsilon-row" data-grade={grade ?? undefined} data-you={tags.includes('自分') ? '1' : undefined}>
      <span className="btag">{tags.join('・')}</span>
      <span className="lab">{children}</span>
      <span className="eps-grade">{grade === null ? '' : EPSILON_GRADE_NAMES[grade]}</span>
      <span className="v">{loss === null ? '' : formatEpsilonLoss(loss)}</span>
    </li>
  );
}

/** 打牌・鳴き・和了・カンの判断の候補の一覧。 */
function CandidateList({
  candidates,
  decision,
  dora,
  marks,
  discard,
}: {
  candidates: readonly EpsilonCandidate[];
  decision: Decision;
  dora: ReadonlySet<number> | null;
  marks: { answerKey?: string; actualKey?: string; mortalKey?: string };
  discard: boolean;
}) {
  const rows = epsilonListRows(candidates, marks);
  return (
    <ul className={`eps-bars${discard ? '' : ' call'}`}>
      {rows.map((row) => (
        <RowView key={row.key} tags={row.tags} grade={row.grade} loss={row.candidate.loss}>
          <CandidateLabel candidate={row.candidate} decision={decision} dora={dora} />
        </RowView>
      ))}
    </ul>
  );
}

const SIDE_NAME: Readonly<Record<EpsilonRiichiSide, string>> = { riichi: 'リーチ', dama: 'ダマ' };

/** 自分の答えが、リーチの判断のどちら側か（ダマの打牌・「しない」はダマ側）。 */
function answerSide(choice: QuizChoice): EpsilonRiichiSide {
  if (choice.type === 'riichi') return 'riichi';
  if (choice.type === 'option' && choice.id === 'reach') return 'riichi';
  return 'dama';
}

export function EpsilonEvaluation({ decision, choice, dora }: EpsilonEvaluationProps) {
  const view = useEpsilon();
  const found = useEpsilonFor(decision);
  if (found === null) {
    if (view !== null && view.load.kind === 'analyzing') {
      const { done, total } = view.load;
      return (
        <div className="q-sec" data-ai="epsilon">
          <p className="quiet">Epsilon の評価は、解析が終わると出ます{total > 0 ? `（${done}/${total}）` : ''}</p>
        </div>
      );
    }
    return null;
  }
  const { judgement, declaration } = found;
  const answer = choice === null ? null : epsilonAnswerLoss(judgement, decision.kind, choice, declaration);
  const answerCandidate = answer === null ? undefined : judgement.candidates[answer.index];
  const mortalKey = mortalTopKeyOf(decision.entry) ?? undefined;
  const actualKey = epsilonActionKey(judgement.logged);

  let body: ReactNode;
  if (decision.kind === 'riichi') {
    const sides = epsilonRiichiSides(judgement.candidates, {
      answer: answerCandidate === undefined || choice === null ? undefined : answerSide(choice),
      actual: judgement.logged.type === 'reach' ? 'riichi' : 'dama',
      mortal: riichiTopSide(decision.entry),
    });
    // 実戦でリーチを宣言したときだけ、宣言牌の局面の評価がある
    const declared = declaration;
    const declaredAnswer =
      declared !== null && answer !== null && answer.declarationIndex !== null ? declared.candidates[answer.declarationIndex] : undefined;
    body = (
      <>
        <ul className="eps-bars call">
          {sides.map((side) => (
            <RowView key={side.side} tags={side.tags} grade={side.grade} loss={side.loss}>
              <b>{SIDE_NAME[side.side]}</b>
            </RowView>
          ))}
        </ul>
        {declared !== null && decision.declaration !== undefined && (
          <>
            <p className="quiet">リーチしたときの宣言牌の候補</p>
            <CandidateList
              candidates={declared.candidates}
              decision={decision}
              dora={dora}
              discard
              marks={{
                answerKey: declaredAnswer === undefined ? undefined : epsilonActionKey(declaredAnswer.action),
                actualKey: declaredTile(decision) === null ? undefined : epsilonActionKey(declared.logged),
                mortalKey: mortalTopKeyOf(decision.declaration) ?? undefined,
              }}
            />
          </>
        )}
      </>
    );
  } else {
    body = (
      <CandidateList
        candidates={judgement.candidates}
        decision={decision}
        dora={dora}
        discard={decision.kind === 'discard'}
        marks={{
          answerKey: answerCandidate === undefined ? undefined : epsilonActionKey(answerCandidate.action),
          actualKey,
          mortalKey,
        }}
      />
    );
  }
  return (
    <div className="q-sec" data-ai="epsilon">
      <h2 className="sec-title compact">AIの評価（Epsilon）</h2>
      {body}
    </div>
  );
}
