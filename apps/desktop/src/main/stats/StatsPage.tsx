/**
 * 成績（F8、U-59。2026-11-03 の依頼と答え「サイドバーに「成績」」）。取り込んだ半荘の記録だけから数えた成績を、範囲を押して切り替えて見る。
 * - 範囲: 直近50半荘・直近100半荘・すべて・1か月・6か月（既定は直近100半荘。選んだ範囲はこの端末で覚える。`useStatsRange`）
 * - 数の段: 3 本の帯。順位（平均順位・1位率・4位率）・局（和了率・放銃率・立直率・副露率・平均和了点）・AI との比較（AI 一致率・類似度・悪手率）。
 *   各欄の下の小さな文字は、もとの数（UI の一新 3.3・5.7。数・もとの数・並びは U-59 のまま）
 * - 順位の割合（横棒）と、順位の推移（点は半荘、線は直近10半荘の平均）。どちらも、吹き出しと「表で見る」がある
 * - 「半荘ごとに見る」: 範囲の半荘ごとの表（週の集計の表と同じ）
 * 数え方は statsModel.ts（週の集計の表と同じ `collectImportedRows`）。雀魂の成績の画面は読まない（R14-4）。消した半荘は数えない（D-3）。
 * 色は、トークンだけ（styles/week.css の図の部品と、styles/stats.css）。
 */
import { RANK_TREND_WINDOW, formatRatePercent, formatSimilarity, studyDate } from '@jantama/engine';
import { useId, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';

import type { SessionRecord } from '../../api/types';
import { groupedNumber } from '../format';
import { Icon } from '../Icon';
import { InfoTip } from '../InfoTip';
import type { SummaryMap } from '../sessionSummaries';
import { StudyNotice } from '../study/StudyNotice';
import { useStudy } from '../study/StudyProvider';
import { ChartTipProvider, useChartTip } from '../week/ChartTip';
import { GameRows } from '../week/ImportedStatsSection';
import { DataTable, Fig, useRovingTip } from '../week/WeekCharts';
import { monthDayText } from '../week/weekModel';
import { RankTrend } from './RankTrend';
import { STATS_RANGES, buildStatsModel, spanText, type StatsModel } from './statsModel';
import { useStatsRange } from './useStatsRange';

/** 説明のアイコンの文。 */
export const STATS_HINT =
  '取り込んだ半荘の記録だけから数えた成績です。雀魂の成績の画面は読みません。取り込んでいない半荘は入らず、数え方も雀魂と同じとは限らないので、雀魂の成績の数字とは合いません。1か月・6か月は、今日の 1か月前・6か月前の同じ日の翌日から今日まで（日の区切りは午前 4 時）です。';

const NONE = '—';
const fixed1 = (value: number) => value.toFixed(1);

interface StatsPageProps {
  /** 消していない半荘（一覧に出ているもの）。 */
  sessions: readonly SessionRecord[];
  /** 結果を取り込んだ半荘のまとめ（卓の呼び名に使う）。 */
  summaries: SummaryMap;
}

/** 指標の帯の 1 欄: ラベル・大きな数（単位つき）・もとの数。値が無いときは「—」。 */
function Cell({ k, value, unit, sub }: { k: string; value: string | null; unit?: string; sub: ReactNode }) {
  return (
    <li className="ms-cell wk-tile">
      <span className="ms-label">{k}</span>
      <span className="ms-value">
        {value === null ? (
          NONE
        ) : (
          <>
            {value}
            {unit !== undefined && <span className="ms-unit">{unit}</span>}
          </>
        )}
      </span>
      <span className="ms-sub">{sub}</span>
    </li>
  );
}

/** ラベルつきの帯 1 本（`cells` は欄の数。帯の幅と、折り返しの列の数を決める）。 */
function Strip({ label, cells, children }: { label: string; cells: 3 | 5; children: ReactNode }) {
  const id = useId();
  return (
    <div className="st-strip-set">
      <h3 className="sec-title compact" id={id}>
        {label}
      </h3>
      <ul className={`metric-strip wk-tiles st-strip st-strip-${cells}`} aria-labelledby={id}>
        {children}
      </ul>
    </div>
  );
}

/** 数の段: 帯 3 本。順位（平均順位・1位率・4位率）・局（和了率・放銃率・立直率・副露率・平均和了点）・AI との比較（AI 一致率・類似度・悪手率）。 */
function Strips({ model }: { model: StatsModel }) {
  const t = model.totals;
  const ai = model.ai;
  const games = `${t.hanchanCount}半荘`;
  const kyokus = `${t.kyokuCount}局`;
  const rate = (value: number | null) => (value === null ? null : fixed1(value));
  return (
    <div className="st-strips">
      <Strip label="順位" cells={3}>
        <Cell k="平均順位" value={t.averageRank === null ? null : t.averageRank.toFixed(2)} unit="位" sub={`順位の合計 ${t.rankSum} / ${games}`} />
        <Cell k="1位率" value={rate(t.rankRates[0])} unit="%" sub={`${t.rankCounts[0]} / ${games}`} />
        <Cell k="4位率" value={rate(t.fourthRate)} unit="%" sub={`${t.fourthCount} / ${games}`} />
      </Strip>
      <Strip label="局" cells={5}>
        <Cell k="和了率" value={rate(t.winRate)} unit="%" sub={`${t.winCount} / ${kyokus}`} />
        <Cell k="放銃率" value={rate(t.dealInRate)} unit="%" sub={`${t.dealInCount} / ${kyokus}`} />
        <Cell k="立直率" value={rate(t.riichiRate)} unit="%" sub={`${t.riichiCount} / ${kyokus}`} />
        <Cell k="副露率" value={rate(t.fulouRate)} unit="%" sub={`${t.fulouCount} / ${kyokus}`} />
        <Cell
          k="平均和了点"
          value={t.averageWinPoints === null ? null : groupedNumber(Math.round(t.averageWinPoints))}
          unit="点"
          sub={`和了 ${t.winCount}回`}
        />
      </Strip>
      <Strip label="AI との比較" cells={3}>
        <Cell k="AI 一致率" value={ai.matchRate === null ? null : formatRatePercent(ai.matchRate).replace('%', '')} unit="%" sub={`${ai.matches} / ${ai.decisions}判断`} />
        <Cell k="類似度" value={ai.similarity === null ? null : formatSimilarity(ai.similarity)} sub={`${ai.decisions}判断`} />
        <Cell
          k="悪手率"
          value={ai.badMoveRate === null ? null : formatRatePercent(ai.badMoveRate).replace('%', '')}
          unit="%"
          sub={
          <>
            {`${ai.badMoves} / ${ai.decisions}判断`}
            <span className="st-keep">（確率 5% 未満）</span>
          </>
        }
        />
      </Strip>
    </div>
  );
}

/** 順位の割合の横棒（1 位から 4 位）。1 つの Tab の止まり場所で、矢印キーで棒を選ぶ。 */
function RankBars({ model }: { model: StatsModel }) {
  const tip = useChartTip();
  const items = useRef<Array<HTMLLIElement | null>>([]);
  const t = model.totals;
  const rows = t.rankCounts.map((count, i) => ({ rank: i + 1, count, rate: t.rankRates[i] ?? null }));
  const text = (i: number): [string, string] => {
    const row = rows[i];
    return [`${row?.rate === null || row === undefined ? NONE : `${fixed1(row.rate as number)}%`}（${row?.count}半荘）`, `${row?.rank}位`];
  };
  const { active, groupProps } = useRovingTip(
    rows.length,
    '順位の割合',
    (i) => {
      const fill = items.current[i]?.querySelector('.wk-fill');
      const rect = fill?.getBoundingClientRect();
      if (rect === undefined) return;
      const [value, label] = text(i);
      tip.show(value, label, rect.right, rect.top + rect.height / 2, true);
    },
    tip.hide,
  );
  return (
    <div {...groupProps}>
      <ul className="wk-bars st-bars" aria-label="順位の割合">
        {rows.map((row, i) => (
          <li
            key={row.rank}
            className="wk-bar"
            data-tip
            data-active={active === i ? 'true' : undefined}
            style={{ '--p': row.rate ?? 0 } as CSSProperties}
            ref={(element) => {
              items.current[i] = element;
            }}
            onPointerMove={(event) => {
              const [value, label] = text(i);
              tip.show(value, label, event.clientX, event.clientY - 4);
            }}
            onPointerLeave={tip.hide}
          >
            <span className="nm">{row.rank}位</span>
            <span className="wk-track" aria-hidden="true">
              <span className="wk-fill" />
            </span>
            <span className="val">
              <b>{row.rate === null ? NONE : `${fixed1(row.rate)}%`}</b>（{row.count}半荘）
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** 範囲の切り替え（押して選ぶ。キーボードでは矢印キーで隣へ）。 */
function RangePicker({ range, onChange }: { range: StatsModel['range']; onChange: (range: StatsModel['range']) => void }) {
  return (
    <fieldset className="pills-set st-range">
      <legend className="sr-only">範囲</legend>
      <div className="pills">
        {STATS_RANGES.map((choice) => (
          <label className="pill" key={choice.id}>
            <input type="radio" name="stats-range" value={choice.id} checked={range === choice.id} onChange={() => onChange(choice.id)} />
            <span>{choice.label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section className="wk-sec" aria-labelledby={id}>
      <h2 className="sec-title" id={id}>
        {title}
      </h2>
      {children}
    </section>
  );
}

/** 範囲の半荘の、最初と最後の日（図の下の左右の端）。 */
function edgesOf(model: StatsModel): readonly [string, string] {
  const first = model.rows[0];
  const last = model.rows[model.rows.length - 1];
  const day = (ms: number | undefined) => (ms === undefined ? '' : monthDayText(studyDate(new Date(ms))));
  return [day(first?.startedMs), day(last?.startedMs)];
}

function Body({ model }: { model: StatsModel }) {
  const listId = useId();
  const [open, setOpen] = useState(false);
  const t = model.totals;
  const counted = model.rows.length;
  return (
    <>
      <Section title="主な数">
        <Strips model={model} />
      </Section>
      <Section title="順位">
        <Fig
          id="ranks"
          title="順位の割合"
          chart={<RankBars model={model} />}
          table={
            <DataTable
              caption="順位の割合"
              head={['順位', '半荘', '割合']}
              rows={t.rankCounts.map((count, i) => {
                const rate = t.rankRates[i] ?? null;
                return [`${i + 1}位`, `${count}`, rate === null ? NONE : `${fixed1(rate)}%`];
              })}
            />
          }
        />
        <Fig
          id="trend"
          title="順位の推移"
          sub={`点は半荘、線は直近${RANK_TREND_WINDOW}半荘の平均`}
          chart={<RankTrend points={model.trend} window={RANK_TREND_WINDOW} edges={edgesOf(model)} />}
          table={
            <DataTable
              caption="順位の推移（半荘ごと）"
              head={['半荘', '順位', `直近${RANK_TREND_WINDOW}半荘の平均`]}
              rows={model.trend.map((point) => [point.label, `${point.rank}位`, `${point.average.toFixed(2)}位`])}
              current={model.trend.length - 1}
            />
          }
        />
      </Section>
      <div className="wk-games">
        <button type="button" className="wk-games-btn" aria-expanded={open} aria-controls={listId} onClick={() => setOpen((value) => !value)}>
          <Icon name="chevronRight" className="chev" />
          半荘ごとに見る（{counted}半荘）
        </button>
        <div id={listId} hidden={!open}>
          {open && <GameRows rows={model.rows} />}
        </div>
      </div>
    </>
  );
}

export function StatsPage({ sessions, summaries }: StatsPageProps) {
  const study = useStudy();
  const { ready, error, studyDay, gameState } = study;
  const [range, setRange] = useStatsRange();
  const model = useMemo(
    () => (ready ? buildStatsModel({ sessions, summaries, gameState, range, today: studyDay }) : null),
    [ready, sessions, summaries, gameState, range, studyDay],
  );

  if (!ready || model === null) {
    return error === null ? (
      <StudyNotice title="成績" doc="wide">読み込み中です。</StudyNotice>
    ) : (
      <StudyNotice title="成績" alert doc="wide">
        記録を読めませんでした: {error}
      </StudyNotice>
    );
  }
  const span = spanText(model);
  const anyImported = sessions.some((session) => session.report_path !== null);
  return (
    <ChartTipProvider>
      <header className="page-head">
        <div className="page-lead">
          <h1 className="page-title">成績</h1>
          <InfoTip label="成績の数え方の説明">{STATS_HINT}</InfoTip>
        </div>
      </header>
      <div className="page">
        {/* 取り込んだ半荘がまったく無いときは、範囲を選んでも何も変わらないので、切り替えを出さない（空の画面に、働く相手の無い操作を残さない） */}
        {anyImported && (
          <div className="st-head">
            <RangePicker range={range} onChange={setRange} />
            {span !== null && (
              <p className="st-span" aria-live="polite">
                {span}
              </p>
            )}
          </div>
        )}
        {!anyImported ? (
          <p className="wk-empty">取り込んだ半荘がありません。検討結果を取り込むと、ここに成績が出ます。</p>
        ) : model.rows.length === 0 ? (
          <p className="wk-empty" aria-live="polite">
            {model.loading > 0 ? '半荘を読み込んでいます。' : model.imported === 0 ? 'この範囲に取り込んだ半荘はありません。' : 'この範囲の半荘は、牌譜を読み取れず、数えられませんでした。'}
          </p>
        ) : (
          <>
            {model.loading > 0 && <p className="wk-imp-note">読み込み中の半荘が{model.loading}件あります。読み込めた分だけを数えています。</p>}
            {model.unreadable > 0 && <p className="wk-imp-note">牌譜を読み取れず、数えなかった半荘が{model.unreadable}件あります。</p>}
            <Body model={model} />
          </>
        )}
      </div>
    </ChartTipProvider>
  );
}
