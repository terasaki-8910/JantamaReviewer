/**
 * AI の評価の一覧（右の欄）。候補を確率の高い順に、名札・牌（か答えのボタンの名前）・棒・確率で並べる。
 * 打牌の判断は、手牌の上の棒（`aiBars.ts`・Hand.tsx）で出すので、ここには出さない（棒の出ない過去の盤面を見ている間だけは、ここに出す）。
 * 鳴き・リーチ・和了・カンの判断が使う（答え合わせのあとの答えの欄と、通して見る画面の、答える場面でない自分の判断の手番の右の欄）。
 * リーチの判断（新しい形の答え。E-63）は `RiichiEvaluation`: リーチとダマの確率の 1 行と、宣言牌の局面の候補の一覧（過去の盤面では、ダマの打牌の候補も）。
 * AI の情報なので、`data-ai` を付ける（答える前の画面に無いことを、試験が確かめる。U-1）。
 */
import type { Tile as TileCode } from '@jantama/engine';

import { isDoraTile } from './dora';
import { formatProbability, type Bar, type BarKind, type RiichiReveal } from './reveal';
import { Tile } from './Tile';

/**
 * 一覧の 1 行の中身。Mortal の `Bar` はこの形に当てはまる。Epsilon の一覧（`epsilon/EpsilonEvaluation.tsx`）も、同じ一覧の部品で描くので、
 * 同じ形の行を作る（名札・牌か答えのボタン・棒・確率が、Mortal の一覧と同じ見た目と書き方になる）。
 */
export interface BarRow {
  key: string;
  tags: readonly string[];
  kind: BarKind;
  tile: TileCode | null;
  /** 答えのボタンの名前と牌（打牌以外の判断）。 */
  option: { label: string; use: readonly TileCode[] } | null;
  probability: number;
}

function OptionLabel({ option, dora }: { option: { label: string; use: readonly TileCode[] }; dora: ReadonlySet<number> | null }) {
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

interface BarListProps {
  bars: readonly BarRow[];
  /** 打牌の判断か（牌の列の幅が違う）。 */
  discard: boolean;
  dora: ReadonlySet<number> | null;
  /** 行の `data-ai` の値。Mortal の一覧は candidate、Epsilon の一覧は epsilon-row（試験が、2 つの一覧の行を別々に数える）。 */
  rowAi?: string;
}

/** 棒の一覧（候補ごとに 1 行）。Mortal の一覧と Epsilon の一覧が、同じ部品を使う。 */
export function BarList({ bars, discard, dora, rowAi = 'candidate' }: BarListProps) {
  return (
    <ul className={`bars${discard ? '' : ' call'}`}>
      {bars.map((bar) => (
        <li className={bar.kind === 'other' ? 'bar' : `bar ${bar.kind}`} data-ai={rowAi} key={bar.key}>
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
