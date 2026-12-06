/**
 * AI との比べの 3 つの欄（F18、U-48）。半荘のページの見出しの、この半荘の数の帯（`.session-strip`。UI の一新 3.3・5.2）の中の
 * 「AI 一致率 88.6%」「類似度 93.0」「悪手率 7.1%」と、3 つの意味を書いた説明のアイコン（InfoTip。R11-1）。
 * 数えるのはエンジンの `aiMetricsOf`（呼ぶ側が、取り込んだ結果から数えて渡す）。
 *
 * 作りの決まり（AI を隠す検査を変えないため。tests/fit-line.ts の `AI_METRICS_LINE` は、`<div class="head-metrics">` から最初の `</div>` までを
 * 外して、確率の文字を探す）: 外側の div の class は `head-metrics` だけ（ほかの属性も足さない）で、その中に div を入れない
 * （中は span だけ。説明のアイコンも span だけを出す）。帯の欄の見た目は、styles/hanchan.css の `.session-strip .head-metrics`
 * （`display: contents` で、3 つの欄を帯の欄として並べる）。値の書き方（小数第 1 位）・説明の文・「値が無いときは何も出さない」は、今までどおり。
 * 割合の「%」は単位（`.ms-unit`）に分けるが、文字としては「88.6%」のまま。
 */
import { formatRatePercent, formatSimilarity, type AiMetrics } from '@jantama/engine';
import type { ReactNode } from 'react';

import { InfoTip } from './InfoTip';

/** 3 つの意味の説明（InfoTip の文）。数は半荘のもの。 */
export function aiMetricsHint(metrics: AiMetrics): string {
  return `AI（Mortal）と比べた数です。AI 一致率は、自分の判断のうち、AI の1位と同じだった割合（${metrics.matches}/${metrics.decisions}）。類似度は、Mortal の Rating と同じ値で、AI の1位なら満点、違えば AI の評価に応じた部分点です（NAGA の類似度に当たります）。悪手率は、実戦の行動の AI の確率が 5% より低かった判断（悪手）の割合（${metrics.badMoves}/${metrics.decisions}）で、NAGA の悪手と同じ線です。`;
}

/** 値の文字を、数と単位（「%」）に分ける。 */
function splitUnit(value: string): { num: string; unit: string } {
  return value.endsWith('%') ? { num: value.slice(0, -1), unit: '%' } : { num: value, unit: '' };
}

/**
 * `extra`: Mortal の 3 つの欄と説明のあとに、同じ `div.head-metrics` の中へ足す欄（Epsilon の欄。F26。docs/epsilon-ui.md の 5 章）。
 * 足す欄も、この箱の作りの決まり（class はこれだけ・中に div を入れない・`data-ai` を付けない）に従う。何も足さないとき（null）は、今までと同じ HTML。
 * `lead`: 同じ箱の中の、Mortal の欄の前に足す欄（「Epsilon を主にする」設定で、Epsilon の結果があるとき。R19）。何も足さないとき（null）は、今までと同じ HTML。
 */
export function AiMetricsLine({ metrics, extra = null, lead = null }: { metrics: AiMetrics; extra?: ReactNode; lead?: ReactNode }) {
  const { matchRate, similarity, badMoveRate } = metrics;
  if (matchRate === null || similarity === null || badMoveRate === null) return null;
  const items = [
    { label: 'AI 一致率', value: formatRatePercent(matchRate) },
    { label: '類似度', value: formatSimilarity(similarity) },
    { label: '悪手率', value: formatRatePercent(badMoveRate) },
  ];
  return (
    <div className="head-metrics">
      {lead}
      {items.map((item) => {
        const { num, unit } = splitUnit(item.value);
        return (
          <span className="ms-cell" key={item.label}>
            <span className="ms-label">{item.label}</span>{' '}
            <span className="ms-value">
              {num}
              {unit !== '' && <span className="ms-unit">{unit}</span>}
            </span>
          </span>
        );
      })}
      <InfoTip label="AI 一致率・類似度・悪手率の説明">{aiMetricsHint(metrics)}</InfoTip>
      {extra}
    </div>
  );
}
