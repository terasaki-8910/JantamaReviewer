/**
 * AI の評価の一覧（右の欄）。候補を確率の高い順に、名札・牌（か答えのボタンの名前）・棒・確率で並べる。
 * 打牌の判断は、手牌の上の棒（`aiBars.ts`・Hand.tsx）で出すので、ここには出さない（棒の出ない過去の盤面を見ている間だけは、ここに出す）。
 * 鳴き・リーチ・和了・カンの判断が使う（答え合わせのあとの答えの欄と、通して見る画面の、答える場面でない自分の判断の手番の右の欄）。
 * リーチの判断（新しい形の答え。E-63）は `RiichiEvaluation`: リーチとダマの確率の 1 行と、宣言牌の局面の候補の一覧（過去の盤面では、ダマの打牌の候補も）。
 * AI の情報なので、`data-ai` を付ける（答える前の画面に無いことを、試験が確かめる。U-1）。
 */
import type { AnswerOption } from '@jantama/engine';

import { isDoraTile } from './dora';
import { formatProbability, type Bar, type RiichiReveal } from './reveal';
import { Tile } from './Tile';

function OptionLabel({ option, dora }: { option: AnswerOption; dora: ReadonlySet<number> | null }) {
  return (
    <>
      <b>{option.label}</b>
      {option.use.map((tile, index) => (
        <Tile key={`${index}${tile}`} tile={tile} dora={isDoraTile(tile, dora)} />
      ))}
    </>
  );
}

interface EvaluationProps {
  bars: readonly Bar[];
  /** 打牌の判断か（牌の列の幅が違う）。 */
  discard: boolean;
  dora: ReadonlySet<number> | null;
}

/** 棒の一覧（候補ごとに 1 行）。 */
function BarList({ bars, discard, dora }: EvaluationProps) {
  return (
    <ul className={`bars${discard ? '' : ' call'}`}>
      {bars.map((bar) => (
        <li className={bar.kind === 'other' ? 'bar' : `bar ${bar.kind}`} data-ai="candidate" key={bar.key}>
          <span className="btag">{bar.tags.join('・')}</span>
          <span className="lab">
            {bar.tile !== null ? (
              <Tile tile={bar.tile} dora={isDoraTile(bar.tile, dora)} />
            ) : bar.option !== null ? (
              <OptionLabel option={bar.option} dora={dora} />
            ) : null}
          </span>
          <span className="track" aria-hidden="true">
            <span className="fill" style={{ width: `${Math.max(bar.probability * 100, 0.6).toFixed(2)}%` }} />
          </span>
          <span className="v">{formatProbability(bar.probability)}</span>
        </li>
      ))}
    </ul>
  );
}

export function Evaluation({ bars, discard, dora }: EvaluationProps) {
  return (
    <div className="q-sec" data-ai="eval">
      <h2 className="sec-title compact">AIの評価（Mortal）</h2>
      <BarList bars={bars} discard={discard} dora={dora} />
    </div>
  );
}

interface RiichiEvaluationProps {
  reveal: RiichiReveal;
  /** 過去の盤面を見ているか（手牌の上に棒を出せないので、ダマの打牌の候補もここに出す）。 */
  past: boolean;
  dora: ReadonlySet<number> | null;
}

/** リーチの判断の AI の評価（E-63）: 「リーチ 51.2%・ダマ 48.8%」の 1 行と、宣言牌の局面の候補。 */
export function RiichiEvaluation({ reveal, past, dora }: RiichiEvaluationProps) {
  return (
    <div className="q-sec" data-ai="eval">
      <h2 className="sec-title compact">AIの評価（Mortal）</h2>
      <p className="quiet" data-ai="riichi-line">
        {reveal.line}
      </p>
      {past && (
        <>
          <p className="quiet">ダマの打牌の候補</p>
          <BarList bars={reveal.damaBars} discard dora={dora} />
        </>
      )}
      {reveal.declarationBars !== null && (
        <>
          <p className="quiet">リーチしたときの宣言牌の候補</p>
          <BarList bars={reveal.declarationBars} discard dora={dora} />
        </>
      )}
      {reveal.note !== null && (
        <p className="quiet" data-ai="riichi-note">
          {reveal.note}
        </p>
      )}
    </div>
  );
}
