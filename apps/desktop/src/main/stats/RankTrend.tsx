/**
 * 成績の画面の「順位の推移」（U-59）: 範囲の半荘ごとの順位の点と、その半荘までの直近 10 半荘の平均順位の線。
 * 縦は 1 位が上、4 位が下。マウスを乗せる・矢印キー（← →・Home・End）で半荘を選ぶと、吹き出し（順位と平均、半荘の呼び名）が出る。
 * 部品の見た目は、週の集計の折れ線（WeekCharts の `LineChart`。styles/week.css の `.lc`）と同じ枠を使い、点だけを足す（styles/stats.css）。
 */
import { useCallback, useRef, useState, type CSSProperties } from 'react';

import { useChartTip } from '../week/ChartTip';
import type { RankPoint } from './statsModel';

/** 図の中の位置（% 単位）: 半荘の真ん中、順位の高さ（1 位が上）。 */
const xAt = (k: number, n: number): number => ((k + 0.5) / n) * 100;
const yAt = (rank: number): number => 6 + ((rank - 1) / 3) * 88;

/** 吹き出しの文（値、名前）。 */
export function rankTipText(point: RankPoint, window: number): readonly [string, string] {
  return [`${point.rank}位（直近${window}半荘の平均 ${point.average.toFixed(2)}位）`, `${point.label} の半荘`];
}

export function RankTrend({ points, window, edges }: { points: readonly RankPoint[]; window: number; edges: readonly [string, string] }) {
  const tip = useChartTip();
  const plotRef = useRef<HTMLDivElement>(null);
  const n = points.length;
  const [hover, setHover] = useState<number | null>(null);
  const index = useRef(n - 1);

  const show = useCallback(
    (k: number, fromKeyboard: boolean) => {
      const at = Math.max(0, Math.min(n - 1, k));
      index.current = at;
      setHover(at);
      const plot = plotRef.current;
      const point = points[at];
      if (plot === null || point === undefined) return;
      const rect = plot.getBoundingClientRect();
      const [value, label] = rankTipText(point, window);
      tip.show(value, label, rect.left + (rect.width * xAt(at, n)) / 100, rect.top + (rect.height * yAt(point.rank)) / 100, fromKeyboard);
    },
    [n, points, window, tip],
  );
  const off = useCallback(() => {
    setHover(null);
    tip.hide();
  }, [tip]);

  const line = points.map((p, k) => `${xAt(k, n).toFixed(2)},${yAt(p.average).toFixed(2)}`).join(' ');
  const hovered = hover === null ? undefined : points[hover];
  const style = { '--h': '132px' } as CSSProperties;
  return (
    <div className="lc st-trend" style={style} data-hov={hover === null ? undefined : '1'}>
      <div className="lc-y" aria-hidden="true">
        {[1, 2, 3, 4].map((rank) => (
          <span key={rank} style={{ top: `${yAt(rank).toFixed(2)}%` }}>
            {rank}位
          </span>
        ))}
      </div>
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- 図は、1 つの止まり場所。矢印キーで半荘を選ぶ（吹き出しは、マウスと同じ） */}
      <div
        className="lc-plot"
        ref={plotRef}
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- 図の 1 つの止まり場所（矢印キーで半荘を選ぶ）
        tabIndex={0}
        role="group"
        aria-label="順位の推移（矢印キーで半荘を選ぶ）"
        onPointerMove={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          show(Math.floor(((event.clientX - rect.left) / rect.width) * n), false);
        }}
        onPointerLeave={off}
        onFocus={() => show(index.current, true)}
        onBlur={off}
        onKeyDown={(event) => {
          if (event.key === 'ArrowRight') {
            event.preventDefault();
            show(index.current + 1, true);
          } else if (event.key === 'ArrowLeft') {
            event.preventDefault();
            show(index.current - 1, true);
          } else if (event.key === 'Home') {
            event.preventDefault();
            show(0, true);
          } else if (event.key === 'End') {
            event.preventDefault();
            show(n - 1, true);
          } else if (event.key === 'Escape') {
            off();
          }
        }}
      >
        <svg className="lc-svg" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true" focusable="false">
          {[1, 2, 3, 4].map((rank) => (
            <line key={rank} className={rank === 4 ? 'g g0' : 'g'} x1="0" x2="100" y1={yAt(rank).toFixed(2)} y2={yAt(rank).toFixed(2)} />
          ))}
          {n > 1 && <polyline className="ln" points={line} />}
        </svg>
        {points.map((p, k) => (
          <i key={p.id} className="st-pt" data-rank={p.rank} style={{ left: `${xAt(k, n).toFixed(2)}%`, top: `${yAt(p.rank).toFixed(2)}%` }} />
        ))}
        {n === 1 && points[0] !== undefined && (
          <i className="dot" style={{ left: `${xAt(0, 1)}%`, top: `${yAt(points[0].average).toFixed(2)}%` }} />
        )}
        <i className="cross" style={hover === null ? undefined : { left: `${xAt(hover, n)}%` }} />
        <i
          className="dot hov"
          style={hovered === undefined || hover === null ? { opacity: 0 } : { left: `${xAt(hover, n)}%`, top: `${yAt(hovered.rank)}%` }}
        />
      </div>
      <div className="lc-x" aria-hidden="true">
        <span>{edges[0]}</span>
        <span>{edges[1]}</span>
      </div>
    </div>
  );
}
