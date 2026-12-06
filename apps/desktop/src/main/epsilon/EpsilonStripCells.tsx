/**
 * 半荘のページの数の帯の Epsilon の欄（F26。docs/epsilon-ui.md の 5 章）。`AiMetricsLine` の `div.head-metrics` の中の、Mortal の 3 つの欄のあとに置く
 * （AI を隠す検査が、この div を最初の `</div>` まで外して確率の文字を探すため。この div の class は `head-metrics` だけで、中に div を入れない。
 * 中は span・ボタンだけ。説明のアイコンも span とボタンだけを出す）。
 *
 * 状態は 4 つ:
 * - 結果がある: 「Epsilon 一致率」「Epsilon 悪手率」の 2 つの欄と、説明のアイコン（Mortal の説明とは別。悪手率の欄の角に重ねる。Mortal の説明と同じ作り）
 * - 解析を待っている・解析している: 1 つの欄「Epsilon」と値「解析中」
 * - 結果が無く、エンジンが使え、自動も入で、待ちにも入っていない: 1 つの欄「Epsilon」と静かなボタン「解析する」（この半荘だけ解析を頼む）
 * - 解析が失敗した・結果を読めなかった: 1 つの欄「Epsilon」と「失敗」、静かなボタン「もう一度」（理由は title に）
 * 使えない（エンジンが無い・Mac・自動の解析が切で結果が無い）ときは、何も足さない。
 *
 * 説明の重なりは body の下に描かれ、隠す検査の文字の探し方の対象になる（Mortal の説明だけは、名指しで外してある）。だから、確率・順位・rank・
 * 数字のすぐあとの % を書かない。
 * この帯の欄には `data-ai` を付けない: 半荘のページの隠す検査は、`head-metrics` の外し方とは別に、すべての要素の属性も調べるため（Mortal の欄も同じ）。
 */
import {
  EPSILON_AUTHOR_BAD_MOVE_RULE,
  EPSILON_BAD_AT_LEAST,
  epsilonMetrics,
  formatRatePercent,
  importParsedReport,
  type AiMetrics,
  type EpsilonMetrics,
  type MortalReport,
} from '@jantama/engine';
import { useEffect, useMemo, useState, type ReactNode } from 'react';

import { epsilonApi, type EpsilonStatus } from '../../api/epsilon';
import { errorMessage } from '../../api/tauri';
import { Icon } from '../Icon';
import { AiMetricsLine } from '../AiMetricsLine';
import { Tip } from '../InfoTip';
import { useEpsilonView, type EpsilonView } from './useEpsilonView';

/** 説明の文。数は半荘のもの。 */
export function epsilonMetricsHint(name: string, version: string, metrics: EpsilonMetrics): string {
  return `${name}（${version}）と比べた数です。一致率は、自分の判断のうち、Epsilon の最善と同じだった割合（${metrics.agreed}/${metrics.decisions}）。悪手率は、実戦の手の損失が ${EPSILON_BAD_AT_LEAST} 以上だった判断の割合（${metrics.badMoves}/${metrics.decisions}）。損失は、最善の手と比べた、着順の価値の差です。`;
}

/** 値の文字を、数と単位（「%」）に分ける。 */
function splitUnit(value: string): { num: string; unit: string } {
  return value.endsWith('%') ? { num: value.slice(0, -1), unit: '%' } : { num: value, unit: '' };
}

function RateCell({ label, value, className }: { label: string; value: string; className?: string }) {
  const { num, unit } = splitUnit(value);
  return (
    <span className={`ms-cell eps-cell eps-ready${className === undefined ? '' : ` ${className}`}`}>
      <span className="ms-label">{label}</span>{' '}
      <span className="ms-value">
        {num}
        {unit !== '' && <span className="ms-unit">{unit}</span>}
      </span>
    </span>
  );
}

/** 結果が無いときだけ、エンジンの状態（使えるか・自動か）を読む。 */
function useEpsilonStatus(enabled: boolean): EpsilonStatus | null {
  const [status, setStatus] = useState<EpsilonStatus | null>(null);
  useEffect(() => {
    if (!enabled) return undefined;
    let alive = true;
    void Promise.resolve(epsilonApi.status()).then(
      (next) => {
        if (alive) setStatus(next ?? null);
      },
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [enabled]);
  return status;
}

interface StateCellProps {
  value: string;
  children?: ReactNode;
  title?: string;
  /** 失敗のときは、値の文字を墨にする（ほかは、薄墨）。 */
  failed?: boolean;
}

function StateCell({ value, children, title, failed = false }: StateCellProps) {
  return (
    <span className="ms-cell eps-cell eps-state" title={title}>
      <span className="ms-label">Epsilon</span>{' '}
      <span className={`ms-value eps-note${failed ? ' eps-failed' : ''}${value === '' ? ' eps-solo' : ''}`}>
        {value}
        {children}
      </span>
    </span>
  );
}

/** 頼んだあと、進み具合の知らせ（待ちに入った）が来るまでの、「解析中」を見せておく長さ。知らせが来なければ、「解析する」に戻す。 */
const ASKING_GRACE_MS = 2000;

/**
 * 半荘のページの帯に足す欄。読み込んだ結果（`report`）から半荘を再生して（12ms ほど）、Epsilon の結果を読む。
 * 何も出さないとき（使えない・結果が無く頼めない）は null を返すので、帯の HTML は、足す前と同じ。
 */
export function EpsilonStripCells({ sessionId, report }: { sessionId: string; report: MortalReport }) {
  const game = useMemo(() => {
    const imported = importParsedReport(report);
    return imported.ok ? imported.value : null;
  }, [report]);
  const view = useEpsilonView(sessionId, game);
  return <StripCells sessionId={sessionId} view={view} />;
}

/**
 * 「Epsilon を主にする」設定（R19）のときの、半荘のページの帯。Epsilon の結果があるときは、Epsilon の 2 つの欄（と説明）を、Mortal の欄の前
 * （段階・Rating のすぐあと）に置く。結果が無いとき（解析中・解析する・失敗・何も無い）は、数が無いので、今までどおり Mortal の欄のあと。
 * Mortal の欄と値は、変わらない。箱の作りの決まり（`AiMetricsLine`）は、そのまま守る（同じ `div.head-metrics` の中。class と属性は増やさない）。
 */
export function EpsilonStrip({ sessionId, report, metrics }: { sessionId: string; report: MortalReport; metrics: AiMetrics }) {
  const game = useMemo(() => {
    const imported = importParsedReport(report);
    return imported.ok ? imported.value : null;
  }, [report]);
  const view = useEpsilonView(sessionId, game);
  const hasResult = view.load.kind === 'ready' && view.alignment !== null && view.result !== null;
  const cells = <StripCells sessionId={sessionId} view={view} />;
  return <AiMetricsLine metrics={metrics} lead={hasResult ? cells : null} extra={hasResult ? null : cells} />;
}

function StripCells({ sessionId, view }: { sessionId: string; view: EpsilonView }) {
  const wantsStatus = view.load.kind === 'none';
  const status = useEpsilonStatus(wantsStatus);
  // 頼んでいる間（命令が返るまでと、そのあとの短い間）。そのあとは、進み具合の知らせが、解析中・失敗を決める
  const [asking, setAsking] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    if (!asking) return undefined;
    const timer = setTimeout(() => setAsking(false), ASKING_GRACE_MS);
    return () => clearTimeout(timer);
  }, [asking]);

  const { load, result, alignment } = view;

  if (alignment !== null && result !== null && load.kind === 'ready') {
    const metrics = epsilonMetrics(alignment.judgements, EPSILON_AUTHOR_BAD_MOVE_RULE);
    if (metrics.decisions === 0 || metrics.agreementRate === null || metrics.badMoveRate === null) return null;
    return (
      <>
        <RateCell label="Epsilon 一致率" value={formatRatePercent(metrics.agreementRate)} />
        <RateCell label="Epsilon 悪手率" value={formatRatePercent(metrics.badMoveRate)} />
        <Tip
          wrapperClassName="infotip eps-infotip"
          triggerClassName="infotip-btn"
          triggerLabel="Epsilon 一致率・悪手率の説明"
          triggerContent={<Icon name="info" />}
        >
          {epsilonMetricsHint(result.model.displayName, result.model.version, metrics)}
        </Tip>
      </>
    );
  }

  const ask = () => {
    setAsking(true);
    setFailed(null);
    Promise.resolve(epsilonApi.analyze([sessionId])).then(
      () => undefined,
      (failure: unknown) => {
        setAsking(false);
        setFailed(errorMessage(failure));
      },
    );
  };

  if (load.kind === 'analyzing' || asking) return <StateCell value="解析中" />;

  if (load.kind === 'error' || failed !== null) {
    const reason = failed ?? (load.kind === 'error' ? load.message : '');
    return (
      <StateCell value="失敗" title={reason} failed>
        {' '}
        <button type="button" className="btn quiet sm" onClick={ask} title={reason}>
          もう一度
        </button>
      </StateCell>
    );
  }

  // 結果が無く、エンジンが使え、自動も入で、待ちにも入っていない
  if (load.kind === 'none' && status !== null && status.supported && status.available && status.auto) {
    return (
      <StateCell value="">
        <button type="button" className="btn quiet sm" onClick={ask}>
          解析する
        </button>
      </StateCell>
    );
  }
  return null;
}
