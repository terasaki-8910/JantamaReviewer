/**
 * 「AIの評価（Epsilon）」の欄（F26。docs/epsilon-ui.md の 3.2・4・9 章）。答え合わせのあとの答えの欄（Mortal の評価の下。打牌の判断は、判定のすぐ下）と、
 * 通して見る画面の自分の判断（答える場面でない鳴き・リーチ・和了・カン・打牌）の右の欄が使う。
 *
 * 書き方は、Mortal の一覧（`Evaluation.tsx` の `BarList`）と同じ部品で描く（2026-12-06 の確認シート 18 回目 R18-4 の直し）: 名札・牌か答えのボタンの名前・
 * 棒（幅が行の確率）・確率（97.72% の書き方）。等級と損失は、行に出さない（等級は、半荘の「Epsilon 悪手率」と 2 つの AI の判定の札だけが使う）。
 * 行のまとめ方も Mortal の一覧と同じ: 打牌は牌ごと、打牌以外の判断は、答えのボタンと同じにまとめて確率を足す。
 * 確率の大きいもの（最善）から最大 5 行、5 行に入らない自分の答えと実戦の手は最後に足す。
 * リーチの判断（答えたあと）は、「リーチ xx%・ダマ xx%」の 1 行と、ダマの打牌の候補（Epsilon には手牌の上の棒が無いので、いつも出す）と、
 * 実戦でリーチを宣言したときの宣言牌の候補（Mortal の `RiichiEvaluation` と同じ並び）。
 * 解析を待っている間は、欄の代わりに静かな 1 行。結果が無く、待ちにも入っていなければ、何も出さない（Epsilon が使えない画面と同じ HTML）。
 * Epsilon の情報を持つ要素には `data-ai` を付ける（答える前の画面に無いことを、試験が確かめる。U-1）。
 */
import type { ReactNode } from 'react';

import {
  answerOptions,
  declaredTile,
  epsilonActionKey,
  epsilonAnswerLoss,
  epsilonListRows,
  epsilonOptionRows,
  epsilonRiichiProbabilities,
  isEpsilonDiscardCandidate,
  mortalTopKeyOf,
  optionIdOfAction,
  riichiTopSide,
  topButtonChoice,
  type Decision,
  type EpsilonCandidate,
  type EpsilonRowTag,
  type QuizChoice,
  type Tile as TileCode,
} from '@jantama/engine';

import { formatBarProbability } from '../study/aiBars';
import { BarList, type BarRow } from '../study/Evaluation';
import type { BarKind } from '../study/reveal';
import { useEpsilon, useEpsilonFor, type EpsilonForDecision } from './EpsilonContext';
import { epsilonOptionLabel } from './labels';

interface EpsilonEvaluationProps {
  decision: Decision;
  /** 自分の答え（答え合わせのあと）。通して見る画面の答えていない判断は null（名札は「実戦」だけ）。 */
  choice: QuizChoice | null;
  dora: ReadonlySet<number> | null;
}

/** 行の色の種類。Mortal の一覧と同じ優先（自分、Mortal の 1 位＝Mortal の一覧の「AI」に当たる、実戦の順）。 */
function barKind(tags: readonly EpsilonRowTag[]): BarKind {
  if (tags.includes('自分')) return 'you';
  if (tags.includes('Mortal')) return 'top';
  if (tags.includes('実戦')) return 'act';
  return 'other';
}

/** 牌ごとの一覧（打牌・ダマの打牌・宣言牌）の行。打牌でない候補（九種九牌など）は、Mortal の一覧と同じく出さない。 */
function tileRows(
  candidates: readonly EpsilonCandidate[],
  marks: { answerKey?: string; actualKey?: string; mortalKey?: string },
  prefix: string,
): BarRow[] {
  return epsilonListRows(candidates.filter(isEpsilonDiscardCandidate), marks).map((row) => ({
    key: `${prefix}:${row.key}`,
    tags: row.tags,
    kind: barKind(row.tags),
    tile: row.candidate.action.type === 'dahai' ? row.candidate.action.pai : null,
    option: null,
    probability: row.candidate.prob,
  }));
}

/** 打牌以外の判断の一覧の行。名前と牌は、Mortal の答えのボタンと同じもの（ボタンに無い鍵のときだけ、Epsilon の候補から作る）。 */
function optionRows(
  decision: Decision,
  candidates: readonly EpsilonCandidate[],
  marks: { answerId?: string; actualId?: string; mortalId?: string },
): BarRow[] {
  const buttons = new Map(answerOptions(decision).map((option) => [option.id, option]));
  return epsilonOptionRows(candidates, marks).map((row) => {
    const button = buttons.get(row.id);
    let option: { label: string; use: readonly TileCode[] };
    if (button !== undefined) option = { label: button.label, use: button.use };
    else {
      const label = epsilonOptionLabel(row.id, row.candidate.action, decision.kind);
      option = { label: label.text ?? '', use: label.tiles };
    }
    return { key: `option:${row.id}`, tags: row.tags, kind: barKind(row.tags), tile: null, option, probability: row.probability };
  });
}

interface RiichiBodyProps {
  decision: Decision;
  choice: Extract<QuizChoice, { type: 'dahai' | 'riichi' }>;
  dora: ReadonlySet<number> | null;
  found: EpsilonForDecision;
}

/** リーチの判断（答えたあと）の評価。Mortal の `RiichiEvaluation` と同じ並び: 1 行・ダマの打牌の候補・宣言牌の候補。 */
function RiichiBody({ decision, choice, dora, found }: RiichiBodyProps) {
  const { judgement, declaration } = found;
  const { reach, dama } = epsilonRiichiProbabilities(judgement.candidates);
  const topSide = riichiTopSide(decision.entry);
  const answer = epsilonAnswerLoss(judgement, decision.kind, choice, declaration);
  const answered = answer === null ? undefined : judgement.candidates[answer.index];
  const declaredAnswer = declaration !== null && answer !== null && answer.declarationIndex !== null ? declaration.candidates[answer.declarationIndex] : undefined;
  // Mortal の一覧と同じ決まり: Mortal の 1 位の側の一覧にだけ、Mortal の名札
  const mortalDama = decision.entry.details.find((detail) => detail.action.type === 'dahai')?.action;
  const damaRows = tileRows(
    judgement.candidates,
    {
      answerKey: choice.type === 'dahai' && answered !== undefined ? epsilonActionKey(answered.action) : undefined,
      actualKey: judgement.logged.type === 'dahai' ? epsilonActionKey(judgement.logged) : undefined,
      mortalKey: topSide === 'dama' && mortalDama !== undefined ? epsilonActionKey(mortalDama) : undefined,
    },
    'dahai',
  );
  // 宣言牌の局面は、実戦でリーチを宣言したときだけある
  const declaredRows =
    declaration === null || decision.declaration === undefined
      ? null
      : tileRows(
          declaration.candidates,
          {
            answerKey: declaredAnswer === undefined ? undefined : epsilonActionKey(declaredAnswer.action),
            actualKey: declaredTile(decision) === null ? undefined : epsilonActionKey(declaration.logged),
            mortalKey: topSide === 'riichi' ? (mortalTopKeyOf(decision.declaration) ?? undefined) : undefined,
          },
          'riichi',
        );
  return (
    <>
      <p className="quiet" data-ai="epsilon-line">
        {`リーチ ${formatBarProbability(reach)}・ダマ ${formatBarProbability(dama)}`}
      </p>
      <p className="quiet">ダマの打牌の候補</p>
      <BarList bars={damaRows} discard dora={dora} rowAi="epsilon-row" />
      {declaredRows !== null && (
        <>
          <p className="quiet">リーチしたときの宣言牌の候補</p>
          <BarList bars={declaredRows} discard dora={dora} rowAi="epsilon-row" />
        </>
      )}
    </>
  );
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

  let body: ReactNode;
  if (decision.kind === 'riichi' && choice !== null && (choice.type === 'dahai' || choice.type === 'riichi')) {
    body = <RiichiBody decision={decision} choice={choice} dora={dora} found={found} />;
  } else if (decision.kind === 'discard') {
    const rows = tileRows(
      judgement.candidates,
      {
        answerKey: answerCandidate === undefined ? undefined : epsilonActionKey(answerCandidate.action),
        actualKey: epsilonActionKey(judgement.logged),
        mortalKey: mortalTopKeyOf(decision.entry) ?? undefined,
      },
      'dahai',
    );
    body = <BarList bars={rows} discard dora={dora} rowAi="epsilon-row" />;
  } else {
    // 鳴き・和了・カン。リーチの判断の、通して見る画面と、前の形で保存した答え（リーチ／しない）も、Mortal の一覧と同じ答えのボタンの形
    const top = topButtonChoice(decision);
    const rows = optionRows(decision, judgement.candidates, {
      answerId: choice !== null && choice.type === 'option' ? choice.id : undefined,
      actualId: optionIdOfAction(judgement.logged),
      mortalId: top !== null && top.type === 'option' ? top.id : undefined,
    });
    body = <BarList bars={rows} discard={false} dora={dora} rowAi="epsilon-row" />;
  }
  return (
    <div className="q-sec" data-ai="epsilon">
      <h2 className="sec-title compact">AIの評価（Epsilon）</h2>
      {body}
    </div>
  );
}
