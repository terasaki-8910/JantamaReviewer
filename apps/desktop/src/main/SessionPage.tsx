import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';

import { aiMetricsOf, baseMakaAgreement, listDecisionRefs, type DecisionRef, type Grade, type MakaAgreement } from '@jantama/engine';

import { api } from '../api/tauri';
import type { RatingEntry, SelfRatingValue, SessionRecord } from '../api/types';
import { RATING_GLYPH, RatingShape } from '../shared/RatingShape';
import { AiMetricsLine } from './AiMetricsLine';
import { EpsilonStrip, EpsilonStripCells } from './epsilon/EpsilonStripCells';
import { formatClock, formatSessionTitle } from './format';
import { GradeBadge } from './GradeBadge';
import { ExtraMemos } from './ExtraMemos';
import { buildHandTable, type HandRow } from './handRows';
import { HandTable, MARK_CHIPS_HINT, MARK_CHIPS_HINT_ID } from './HandTable';
import { makaCommand, selfRatingCommand } from './hanchanEdits';
import { Icon } from './Icon';
import { useSessionReport } from './hanchanReport';
import type { ViewerItem, ViewerRequest } from './Lightbox';
import { chipsByKyoku } from './markChips';
import { resolveMarks } from './markCards';
import { MarkCard } from './MarkCard';
import { MarkMemoFields } from './MarkMemoFields';
import { MyShantenTrack } from './MyShantenTrack';
import { MEMO_INTRO, memoOfMark } from './memos';
import { NAGA_OPEN_LABEL } from './naga';
import { NagaSection } from './NagaSection';
import { ReplayIcon } from './replay/ReplayIcons';
import { ReviewOrder } from './ReviewOrder';
import { IDLE_REREADS, type Rereads } from './rereadStore';
import { useMainAi } from './study/StudyProvider';
import type { SummaryState } from './sessionSummaries';
import { InfoTip } from './InfoTip';
import { ImportHereButton, TargetImportPanel } from './TargetImport';
import { useUndo } from './undo/UndoProvider';
import type { ImportFlow } from './useImportFlow';
import { useMarkLink } from './useMarkLink';
import { viewerItemOf } from './viewerItems';

interface SessionPageProps {
  session: SessionRecord;
  /** 取り込んだ結果のまとめ。取り込む前の半荘は undefined。 */
  summary: SummaryState | undefined;
  /**
   * 保存したあと（取り消し・やり直しのあとも）に、半荘の一覧を読み直す。画面に反映するため。
   * 取り消しは、このページが閉じたあとにも働くので、呼び出す側が、ずっと使える関数を渡す。
   */
  onChanged?: () => Promise<void>;
  /** 迷いの画像を大きく表示する（表示は呼び出す側が持つ。裏の画面を操作できなくするため）。 */
  onOpenImage?: (request: ViewerRequest) => void;
  /**
   * 取り込みの状態（検討画面のシェルが 1 つだけ持つ）。渡すと、取り込み前の半荘に「この半荘に検討結果を取り込む」を出し、
   * この半荘に取り込んでいる間の進み具合を、このページの中に出す（U-14）。
   */
  importFlow?: ImportFlow;
  /**
   * 前の作り方で読んだ半荘の読み直し（検討画面のシェルが 1 つだけ持つ。F11、E-27、U-23）。渡すと、取り込んだ半荘を開いたとき、
   * 読み取りの写しが前の作り方で読んだものなら、この起動で 1 回だけ、保存してあるスクショを読み直し、読み直している間は、
   * 迷いの見出しのとなりに、静かな 1 行を出す。渡さなければ、読み直さない。
   */
  rereads?: Rereads;
  /**
   * 半荘を通して見る画面を開く（F12）。渡すと、結果を取り込んだ半荘に「この半荘を通して見る」を出し、迷いのカードに「この局面を解く」
   * （そのカードの局面で開く）を出す。
   */
  onOpenReplay?: (sessionId: string, key?: string) => void;
  /**
   * 段階の区切りと MAKA の評価の一致（検討画面のシェルが 1 つだけ持つ。F10、U-31）。局の評価の表の下に、一致の 1 行を出す。
   * 渡さなければ、基礎の 67 局の一致を出す。
   */
  agreement?: MakaAgreement;
  /**
   * 設定の「迷いだけを記録する」（F0、U-46。検討画面のシェルが渡す）。入なら、〇△✕ を使う部品（局の評価の表の自分の列・付け直し・食い違いの印、
   * 取り込む前の評価の一覧、見出しの下の評価の数）と、終局直後のメモの欄（迷いのカードの「候補」「理由」、迷いマークの無い迷いを足す）を出さない。
   * 記録は消さず、切れば元どおり出る。渡さなければ、切（出す）。
   */
  doubtOnly?: boolean;
}

const noop = () => Promise.resolve();

/** 局の評価の表の札から移ったあと、迷いのカードを目立たせておく時間（ミリ秒）。 */
export const FLASH_MS = 1800;

/**
 * 半荘 1 つのページ。見出し（日時・卓・段階・Rating）・迷いのカード（F9）・局の評価の表（F10）。
 * 結果を取り込む前の半荘は、迷いのカード（「迷いN」と時刻だけ）と、記録した〇△✕の一覧だけ。
 * AI の候補・確率・順位は出さない（SPEC F3。答えを書くまで隠す）。段階と Rating は、見出しと表にある。
 */
export function SessionPage({
  session,
  summary,
  onChanged = noop,
  onOpenImage,
  importFlow,
  rereads = IDLE_REREADS,
  onOpenReplay,
  agreement = baseMakaAgreement(),
  doubtOnly = false,
}: SessionPageProps) {
  const titleId = useId();
  const marksId = useId();
  const handsId = useId();
  const undo = useUndo();
  // 判定に使う AI（R19）。Epsilon を主にするときだけ、帯の Epsilon の欄を Mortal の欄の前に置く
  const mainAi = useMainAi();
  const reportState = useSessionReport(session.id, session.report_path);
  // 前の作り方で読んだ写しは、開いたとき 1 回だけ読み直す（読み直す間は、前の読み取りの値で描く。済んだら、一覧が読み直されて、描き直す）。
  const rereading = useSyncExternalStore(rereads.subscribe, rereads.getSnapshot).has(session.id);
  // 読み取りの写しがあれば、読み直しが要るかを確かめる。写しが無くても、結果を取り込んである半荘は、評価の当てはめ直しを確かめる（E-31）
  const imported = session.report_path !== null;
  const hasReadings = imported && session.ocr !== null;
  useEffect(() => {
    if (imported) rereads.open(session.id, { reread: hasReadings });
  }, [rereads, session.id, imported, hasReadings]);
  const ready = summary?.status === 'ready' ? summary.summary : null;
  const report = reportState.status === 'ready' ? reportState.report : null;
  // 結果を取り込んで、読めている半荘は、通して見られる
  const replayable = onOpenReplay !== undefined && session.report_path !== null && ready !== null;
  // NAGA の結果の URL を保存してあれば、見出しから開ける（F22 段 2。「NAGA の結果」の欄は、結果を読めている半荘だけ）
  const nagaUrl = ready !== null ? (session.naga?.url ?? null) : null;
  const when = formatSessionTitle(session.started_ms);
  // この半荘に取り込む（U-14）: 取り込み前なら、主な操作を見出しに出す。始められなかった理由は、ページの上に出す。
  const [importNotice, setImportNotice] = useState<string | null>(null);
  const canImportHere = importFlow !== undefined && session.report_path === null;
  const importingHere =
    importFlow !== undefined && importFlow.target?.sessionId === session.id && importFlow.state.phase !== 'prompt';
  // 進み具合の知らせを閉じたら（やめる・閉じる）、押したボタンがまだあればそこへ、取り込みが済んでボタンが消えていれば見出しへ、
  // キーボードの位置を戻す（知らせの中のボタンが消えて、位置が失われないように）。
  const actionRef = useRef<HTMLButtonElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const wasImporting = useRef(false);
  useEffect(() => {
    if (wasImporting.current && !importingHere) (actionRef.current ?? titleRef.current)?.focus();
    wasImporting.current = importingHere;
  }, [importingHere]);

  const resolved = useMemo(() => (report === null ? null : resolveMarks(report, session)), [report, session]);
  const decisions = useMemo<DecisionRef[]>(() => (report === null ? [] : listDecisionRefs(report)), [report]);
  // AI との比べ（F18）: 読み込んだ結果から数える（結果は読み直さない）。悪手の基準は 5% に固定（F19）
  const aiMetrics = useMemo(() => (report === null ? null : aiMetricsOf(report)), [report]);
  const table = useMemo(
    () => (report === null || ready === null ? null : buildHandTable({ report, summary: ready, session })),
    [report, ready, session],
  );
  // 局の評価の表の局の名前から、通して見る画面のその局の最初の自分の判断へ飛ぶ（U-67）。局の添字 → 最初の判断の鍵
  const firstKeyOfKyoku = useMemo(() => {
    const keys = new Map<number, string>();
    for (const decision of decisions) if (!keys.has(decision.kyokuPosition)) keys.set(decision.kyokuPosition, decision.key);
    return keys;
  }, [decisions]);
  // 局の評価の表の「迷い」の列の札（迷いのカードと同じ結びつけから。U-27）
  const chips = useMemo(() => (resolved === null ? undefined : chipsByKyoku(resolved)), [resolved]);
  // 局の評価の表の行を開いたときの、向聴数の推移（U-36）: 迷いごとの、結びつけた判断の鍵（迷いの番号は、並びの位置 + 1）
  const markKeys = useMemo(
    () => (resolved ?? []).map((mark) => (mark.resolution.kind === 'linked' ? mark.resolution.ref.key : null)),
    [resolved],
  );
  // この半荘で解決した判断の鍵（見る順の行を薄く残す）
  const resolvedKeys = useMemo(() => new Set(Object.keys(session.resolved.decisions)), [session.resolved]);
  const myTrackBelow = useCallback(
    (row: HandRow) =>
      report === null ? null : (
        <MyShantenTrack report={report} position={row.position} label={row.label} markKeys={markKeys} />
      ),
    [report, markKeys],
  );

  // 札を押すと、その迷いのカードへ移って、少しの間目立たせる（キーボードの位置もカードへ移す）
  const cards = useRef(new Map<number, HTMLElement>());
  const [flash, setFlash] = useState<number | null>(null);
  const flashTimer = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (flashTimer.current !== null) window.clearTimeout(flashTimer.current);
    },
    [],
  );
  const jumpToMark = useCallback((markId: number) => {
    const card = cards.current.get(markId);
    if (card === undefined) return;
    const reduce = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    card.scrollIntoView?.({ block: 'center', behavior: reduce ? 'auto' : 'smooth' });
    card.focus({ preventScroll: true });
    setFlash(markId);
    if (flashTimer.current !== null) window.clearTimeout(flashTimer.current);
    flashTimer.current = window.setTimeout(() => setFlash(null), FLASH_MS);
  }, []);

  // 保存して、取り消せる命令にする（出題・通して見る画面の「迷いのスクショ」の付け替えと同じ操作）
  const chooseDecision = useMarkLink(session.id, onChanged);

  const changeSelfRating = (row: HandRow, value: SelfRatingValue) => {
    if (value === (row.self ?? 'none')) return;
    void undo
      .run(
        selfRatingCommand(api, onChanged, {
          sessionId: session.id,
          kyoku: row.key,
          label: row.label,
          before: row.override,
          after: value,
        }),
      )
      .catch(() => undefined);
  };

  const changeMaka = (row: HandRow | null, grade: Grade | undefined) => {
    const current = row === null ? table?.hanchan.maka : row.maka;
    if (grade === (current ?? undefined)) return;
    void undo
      .run(
        makaCommand(api, onChanged, {
          sessionId: session.id,
          kyoku: row?.key,
          label: row?.label ?? '半荘全体',
          before: current ?? undefined,
          after: grade,
        }),
      )
      .catch(() => undefined);
  };

  // 大きく表示する画像（画像のある迷いだけ）。caption は、カードの 1 行目と同じ内容。
  const viewer = useMemo(() => {
    const items: ViewerItem[] = [];
    const indexOf = new Map<number, number>();
    session.marks.forEach((mark, i) => {
      const item = viewerItemOf(mark, i + 1, resolved?.[i] ?? null);
      if (item === null) return;
      indexOf.set(mark.id, items.length);
      items.push(item);
    });
    return { items, indexOf };
  }, [session.marks, resolved]);

  const openImage = (markId: number, opener: HTMLElement) => {
    const start = viewer.indexOf.get(markId);
    if (start !== undefined) onOpenImage?.({ items: viewer.items, start, opener });
  };

  // 取り込み済みで、結果をまだ読んでいる最中か（読めなかったときは、記録した評価の一覧を出す）。
  const readingReport =
    session.report_path !== null && summary?.status !== 'unavailable' && reportState.status !== 'unavailable';

  return (
    <>
      <header className="head session-head">
        <div className="head-l">
          <h1 className="title" id={titleId} ref={titleRef} tabIndex={-1}>
            {when}
            {/* 狭い幅で折り返すときは、卓の名前の途中ではなく、卓の名前の前（空白のところ）で折り返す */}
            {ready?.room ? (
              <>
                {' '}
                <span className="nowrap">· {ready.room}</span>
              </>
            ) : null}
          </h1>
          <p className="quiet">{subtitle(session, summary, doubtOnly)}</p>
        </div>
        {(replayable || nagaUrl !== null) && (
          <div className="head-actions">
            {replayable && (
              <button type="button" className="btn primary" onClick={() => onOpenReplay?.(session.id)}>
                <ReplayIcon name="play" />
                この半荘を通して見る
              </button>
            )}
            {nagaUrl !== null && (
              <a className="btn" href={nagaUrl} target="_blank" rel="noopener noreferrer">
                <Icon name="external" />
                {NAGA_OPEN_LABEL}
              </a>
            )}
          </div>
        )}
        {canImportHere && (
          <ImportHereButton session={session} flow={importFlow} onNotice={setImportNotice} buttonRef={actionRef} />
        )}
        {/*
          この半荘の数の帯（F18、U-48 の 1 行を帯にした形。UI の一新 3.3・5.2）: 結果を取り込んで読めている半荘だけ（段階の印・Rating と同じとき）。
          迷いだけの設定でも出す。AI との比べの 3 つの欄は、`head-metrics` の中（AI を隠す検査が、この div を外して確率の文字を探す。
          ここに % と確率・順位の文字を置かない）。段階・Rating と迷いの欄は、その外
        */}
        {ready !== null && (
          <div className="metric-strip session-strip" role="group" aria-label="この半荘の数">
            {ready.grade !== null && (
              <span className="ms-cell head-score">
                <span className="ms-label">段階・Rating</span>{' '}
                <span className="ms-value">
                  <GradeBadge grade={ready.grade} size="lg" /> <span className="rate-num">{ready.ratingText}</span>
                </span>
              </span>
            )}
            {aiMetrics !== null && aiMetrics.decisions > 0 && (
              mainAi === 'epsilon' && report !== null ? (
                <EpsilonStrip sessionId={session.id} report={report} metrics={aiMetrics} />
              ) : (
                <AiMetricsLine
                  metrics={aiMetrics}
                  extra={report === null ? null : <EpsilonStripCells sessionId={session.id} report={report} />}
                />
              )
            )}
            <span className="ms-cell">
              <span className="ms-label">迷い</span> <span className="ms-value">{session.marks.length}</span>
            </span>
          </div>
        )}
      </header>
      <div className="page">
        <div className="detail">
          {canImportHere && importNotice !== null && (
            <p className="notice" role="alert">
              {importNotice}
            </p>
          )}
          {importingHere && <TargetImportPanel flow={importFlow} />}
          {/* 見る順（UI の一新 3.3）: 通して見る画面を開ける半荘だけ。迷いだけの設定でも出す（AI の値・差・手は出さない） */}
          {replayable && report !== null && (
            <ReviewOrder
              report={report}
              markKeys={markKeys}
              resolvedKeys={resolvedKeys}
              onOpen={(key) => onOpenReplay?.(session.id, key)}
            />
          )}
          <section aria-labelledby={marksId}>
            <div className="sec-head">
              <h2 className="sec-title" id={marksId}>
                迷い（{session.marks.length}）
              </h2>
              {!doubtOnly && <InfoTip label="終局直後のメモの説明">{MEMO_INTRO}</InfoTip>}
              {rereading && (
                <p className="quiet" role="status">
                  スクショを新しい読み取りで読み直しています
                </p>
              )}
            </div>
            {session.marks.length === 0 ? (
              <p className="empty">迷いの記録はありません。</p>
            ) : (
              <ul className="marks" aria-label="迷いマークの一覧">
                {session.marks.map((mark, index) => (
                  <li key={mark.id}>
                    <MarkCard
                      mark={mark}
                      number={index + 1}
                      resolved={resolved?.[index] ?? null}
                      decisions={decisions}
                      onOpenImage={(opener) => openImage(mark.id, opener)}
                      onChoose={chooseDecision}
                      onSolve={replayable ? (key) => onOpenReplay?.(session.id, key) : undefined}
                      flash={flash === mark.id}
                      cardRef={(element) => {
                        if (element === null) cards.current.delete(mark.id);
                        else cards.current.set(mark.id, element);
                      }}
                      memo={
                        doubtOnly ? undefined : (
                          <MarkMemoFields
                            sessionId={session.id}
                            markId={mark.id}
                            number={index + 1}
                            saved={memoOfMark(session.memos, mark.id)}
                            reload={onChanged}
                          />
                        )
                      }
                    />
                  </li>
                ))}
              </ul>
            )}
            {!doubtOnly && <ExtraMemos session={session} decisions={decisions} reload={onChanged} />}
          </section>
          {table !== null ? (
            <section aria-labelledby={handsId}>
              <div className="sec-head">
                <h2 className="sec-title" id={handsId}>
                  局の評価
                </h2>
                {chips !== undefined && chips.size > 0 && (
                  <InfoTip label="迷いの札の説明" id={MARK_CHIPS_HINT_ID}>
                    {MARK_CHIPS_HINT}
                  </InfoTip>
                )}
              </div>
              <HandTable
                table={table}
                onSelfRating={changeSelfRating}
                onMaka={changeMaka}
                chips={chips}
                onJumpToMark={jumpToMark}
                agreement={agreement}
                report={report ?? undefined}
                detailBelow={myTrackBelow}
                showSelf={!doubtOnly}
                onOpenKyoku={replayable ? (row) => onOpenReplay?.(session.id, firstKeyOfKyoku.get(row.position)) : undefined}
                canOpenKyoku={(row) => firstKeyOfKyoku.has(row.position)}
              />
            </section>
          ) : readingReport ? (
            <section aria-labelledby={handsId}>
              <h2 className="sec-title" id={handsId}>
                局の評価
              </h2>
              <p className="empty">読み込んでいます。</p>
            </section>
          ) : doubtOnly ? null : (
            <section aria-labelledby={handsId}>
              <h2 className="sec-title" id={handsId}>
                評価（{session.ratings.length}）
              </h2>
              {session.ratings.length === 0 ? (
                <p className="empty">評価はまだありません。</p>
              ) : (
                <ol className="rating-list" aria-label="局の評価の一覧">
                  {session.ratings.map((rating) => (
                    <li key={rating.id}>
                      <RatingRow rating={rating} />
                    </li>
                  ))}
                </ol>
              )}
            </section>
          )}
          {/* NAGA の結果の URL（F22 段 2）: 結果を取り込んで読めている半荘だけ。ページの終わりに置く */}
          {ready !== null && <NagaSection session={session} reload={onChanged} />}
        </div>
      </div>
    </>
  );
}

/** 見出しの下の 1 行: 取り込み済みは「5局 · 東3局1本場で終了」、取り込み前は「取り込み前」と、記録の数。 */
function subtitle(session: SessionRecord, summary: SummaryState | undefined, doubtOnly: boolean): string {
  // 迷いだけのときは、〇△✕ の数を出さない
  const counts = doubtOnly ? `迷い ${session.mark_count}` : `迷い ${session.mark_count} · 評価 ${session.rating_count}`;
  if (session.report_path === null) {
    return `取り込み前 · ${counts}`;
  }
  if (summary?.status === 'ready') {
    const last = summary.summary.kyokus.at(-1);
    const count = `${summary.summary.kyokus.length}局`;
    return last ? `${count} · ${last.label}で終了` : count;
  }
  if (summary?.status === 'unavailable') {
    return `取り込んだ結果を読めませんでした（${summary.reason}）`;
  }
  return counts;
}

function RatingRow({ rating }: { rating: RatingEntry }) {
  return (
    <div className="rating-row">
      <span>{rating.hand}局目</span>
      <span className="glyph" role="img" aria-label={RATING_GLYPH[rating.rating]}>
        <RatingShape rating={rating.rating} />
      </span>
      <span className="mono">{formatClock(rating.t_ms)}</span>
    </div>
  );
}
