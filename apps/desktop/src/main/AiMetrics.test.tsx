/**
 * AI 一致率・類似度・悪手率（ACCEPTANCE の U-48。SPEC の F18）の、半荘のページの見出しの画面の試験。
 * 半荘の保存先の偽物（FakeSessionStore）の上で、取り込んだ半荘（FX-4 と f9da）と取り込む前の半荘を出して、使う人と同じ操作で確かめる。
 * 値の数え方は、エンジンの ai-metrics.test.ts（E-48）。ここでは、この半荘の数の帯（UI の一新 3.3。U-48 の 1 行を帯にした形）の作り・
 * 説明の文・出る条件・AI を隠す検査のための作りの決まり（`div.head-metrics` の class と中身）を確かめる。
 * 週の集計は week/WeekAiMetrics.test.tsx、実ブラウザの見え方（横スクロール・見出しの右との重なり・色・axe）は tests/browser/hanchan.browser.test.ts。
 */
import { aiMetricsOf, formatRatePercent, formatSimilarity, parseReportText } from '@jantama/engine';
import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FakeSessionStore, REPORT_TEXTS, local, seedSession, type ReportKey } from '../../tests/fake-sessions';
import { installTauriMock } from '../../tests/tauri-mock';
import type { SessionRecord } from '../api/types';
import { SessionPage } from './SessionPage';
import { summarizeReportText, type SummaryState } from './sessionSummaries';
import { UndoProvider } from './undo/UndoProvider';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
  convertFileSrc: (path: string) => `asset://localhost/${encodeURIComponent(path)}`,
}));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn() }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn() }));

/** 試験の「いま」: 2026 年 10 月 9 日 22:00（日付だけ動かす）。 */
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 9, 9, 22, 0, 0));
});
afterEach(() => {
  vi.useRealTimers();
});

const TIP = 'AI 一致率・類似度・悪手率の説明';

/** 取り込んだ半荘（迷いは付けない）。FX-4 は判断 70・一致 62・悪手 5、f9da は判断 178・一致 135・悪手 19（基準 5%）・25（基準 10%）。 */
function imported(key: ReportKey = 'fx4'): SessionRecord {
  return seedSession(local(2026, 10, 9, 19, 9), { id: `g-${key}`, report: key }).session;
}

/** 取り込む前の半荘（迷い 2・評価 1）。 */
const recorded = (): SessionRecord => seedSession(local(2026, 10, 9, 16, 12), { id: 'g-none', marks: 2, ratings: 1 }).session;

const summaryOf = (key: ReportKey = 'fx4'): SummaryState => summarizeReportText(REPORT_TEXTS[key]);

interface SetupOptions {
  session?: SessionRecord;
  /** 取り込んだ結果。既定は FX-4。null なら、結果を読み出せない。 */
  report?: ReportKey | null;
  /** 画面に渡すまとめ。既定は、結果から作ったもの（取り込む前の半荘は無し）。 */
  summary?: SummaryState | undefined;
  doubtOnly?: boolean;
  handlers?: Record<string, (args: unknown) => unknown>;
}

function setup(options: SetupOptions = {}) {
  const key = options.report === undefined ? 'fx4' : options.report;
  const session = options.session ?? imported(key ?? 'fx4');
  const store = new FakeSessionStore([{ session, ...(key === null ? {} : { report: key }) }]);
  const mock = installTauriMock({ handlers: { ...store.handlers, ...options.handlers } });
  const summary = 'summary' in options ? options.summary : session.report_path === null ? undefined : summaryOf(key ?? 'fx4');
  const extra = {
    ...(options.doubtOnly === undefined ? {} : { doubtOnly: options.doubtOnly }),
  };
  const view = render(
    <UndoProvider>
      <SessionPage session={session} summary={summary} {...extra} />
    </UndoProvider>,
  );
  return { ...view, mock };
}

const tip = () => screen.queryByRole('button', { name: TIP });
const textOf = (element: Element | null) => (element?.textContent ?? '').replace(/\s+/g, ' ').trim();
const stripOf = () => document.querySelector<HTMLElement>('.session-strip');
const metricsOf = () => document.querySelector<HTMLElement>('.head-metrics');
/** 要素の直下の帯の欄。 */
const cellsOf = (root: ParentNode | null) => Array.from(root?.querySelectorAll(':scope > .ms-cell') ?? []);
const shapeOf = (element: Element) => `${element.tagName}${element.className ? `.${element.className}` : ''}`;
/** 結果を読み終えて、AI との比べの 3 つの欄が出るまで待つ。 */
const metricsReady = async () => {
  await waitFor(() => expect(metricsOf()).not.toBeNull());
  return metricsOf() as HTMLElement;
};
const LINE = ['AI 一致率 88.6%', '類似度 93.0', '悪手率 7.1%'];
/** 結果の読み込みが終わるのを待つ（出ないことを確かめる前に、読み終えていることを確かめる）。 */
async function settled(mock: ReturnType<typeof installTauriMock>) {
  await waitFor(() => expect(mock.count('read_report')).toBeGreaterThan(0));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
}

/** 説明の文（半荘の数を入れる）。 */
const hint = (counts: { matches: number; decisions: number; badMoves: number }) =>
  `AI（Mortal）と比べた数です。AI 一致率は、自分の判断のうち、AI の1位と同じだった割合（${counts.matches}/${counts.decisions}）。類似度は、Mortal の Rating と同じ値で、AI の1位なら満点、違えば AI の評価に応じた部分点です（NAGA の類似度に当たります）。悪手率は、実戦の行動の AI の確率が 5% より低かった判断（悪手）の割合（${counts.badMoves}/${counts.decisions}）で、NAGA の悪手と同じ線です。`;

describe('U-48 半荘のページの見出し: AI 一致率・類似度・悪手率（この半荘の数の帯）', () => {
  it('取り込み済み（FX-4）は、題と副題の下に、全幅の帯。欄は 段階・Rating / AI 一致率 / 類似度 / 悪手率 / 迷い の順で、説明のアイコンは AI との比べの欄のあと', async () => {
    setup();
    const metrics = await metricsReady();
    expect(cellsOf(metrics).map(textOf)).toEqual(LINE);
    // 見出し: 題と副題の欄 → 帯（通して見る・NAGA の操作は、この試験の半荘には無い）。head-metrics は、見出しの左の欄の中ではなく、帯の中
    const header = document.querySelector('.head.session-head') as HTMLElement;
    expect([...header.children].map(shapeOf)).toEqual(['DIV.head-l', 'DIV.metric-strip session-strip']);
    const left = header.querySelector('.head-l') as HTMLElement;
    expect([...left.children].map(shapeOf)).toEqual(['H1.title', 'P.quiet']);
    const strip = stripOf() as HTMLElement;
    expect(strip).toHaveAttribute('role', 'group');
    expect(strip).toHaveAttribute('aria-label', 'この半荘の数');
    expect([...strip.children].map(shapeOf)).toEqual(['SPAN.ms-cell head-score', 'DIV.head-metrics', 'SPAN.ms-cell']);
    expect(textOf(strip.children[0] ?? null)).toBe('段階・Rating S 93.0');
    expect(textOf(strip.children[2] ?? null)).toBe('迷い 0');
    // 説明のアイコンは、3 つの欄のあと（同じ div の中）
    expect(metrics.contains(tip())).toBe(true);
    expect([...metrics.children].map((child) => child.className)).toEqual(['ms-cell', 'ms-cell', 'ms-cell', 'infotip']);
  });

  it('AI を隠す検査のための作り: head-metrics の class 属性は「head-metrics」だけで、ほかの属性も、中の div も無い（中は span だけ）', async () => {
    setup();
    const metrics = await metricsReady();
    expect(metrics.getAttributeNames()).toEqual(['class']);
    expect(metrics.getAttribute('class')).toBe('head-metrics');
    expect(metrics.querySelector('div')).toBeNull();
    expect([...metrics.children].map((child) => child.tagName)).toEqual(['SPAN', 'SPAN', 'SPAN', 'SPAN']);
    // その div の外（帯の残り）に、% ・確率・順位・rank・data-ai が無い（`tests/fit-line.ts` の検査が、この div だけを外して探すため）
    const outside = (stripOf() as HTMLElement).outerHTML.replace(/<div class="head-metrics">[\s\S]*?<\/div>/g, '');
    expect(outside).not.toMatch(/[%％]|確率|順位|rank|data-ai/i);
  });

  it('値は、エンジンの aiMetricsOf と同じ結果の値（取り込んだ結果を読み直した値）。小数第1位まで', async () => {
    setup({ report: 'fx1a' });
    const metrics = await metricsReady();
    const parsed = parseReportText(REPORT_TEXTS.fx1a);
    if (!parsed.ok) throw new Error(parsed.error.message);
    const aiMetrics = aiMetricsOf(parsed.value);
    const values = [...metrics.querySelectorAll('.ms-value')].map((value) => value.textContent);
    expect(values).toEqual([
      formatRatePercent(aiMetrics.matchRate ?? Number.NaN),
      formatSimilarity(aiMetrics.similarity ?? Number.NaN),
      formatRatePercent(aiMetrics.badMoveRate ?? Number.NaN),
    ]);
    // 判断 178・一致 135・悪手 19
    expect(values).toEqual(['75.8%', '86.7', '10.7%']);
  });

  it('類似度は、帯の Rating と同じ値', async () => {
    setup();
    const metrics = await metricsReady();
    const rating = screen.getByText('93.0', { selector: '.rate-num' });
    expect(rating.closest('.head-score')).not.toBeNull();
    expect(rating.textContent).toBe(metrics.querySelectorAll('.ms-value')[1]?.textContent);
  });

  it('欄は、ラベル（AI 一致率・類似度・悪手率）と値の 3 組。割合の「%」は単位（.ms-unit）に分かれるが、文字は「88.6%」のまま', async () => {
    setup();
    const metrics = await metricsReady();
    expect([...metrics.querySelectorAll('.ms-label')].map((label) => label.textContent)).toEqual(['AI 一致率', '類似度', '悪手率']);
    const units = [...metrics.querySelectorAll('.ms-unit')];
    expect(units.map((unit) => unit.textContent)).toEqual(['%', '%']);
    for (const unit of units) expect(unit.closest('.ms-value')?.textContent).toMatch(/^\d+\.\d%$/);
    // 帯の中の数は、等幅にしない（桁をそろえる所は、表の数と時刻だけ。UI の一新 4.2）
    expect(metrics.querySelector('.mono')).toBeNull();
  });

  it('説明のアイコン「AI 一致率・類似度・悪手率の説明」: 3 つの意味と、この半荘の数（62/70・5/70）と設定の基準（5%）が書いてある', async () => {
    setup();
    await metricsReady();
    expect(tip()).toHaveAccessibleDescription(hint({ matches: 62, decisions: 70, badMoves: 5 }));
    expect(tip()).toHaveAccessibleDescription(
      'AI（Mortal）と比べた数です。AI 一致率は、自分の判断のうち、AI の1位と同じだった割合（62/70）。類似度は、Mortal の Rating と同じ値で、AI の1位なら満点、違えば AI の評価に応じた部分点です（NAGA の類似度に当たります）。悪手率は、実戦の行動の AI の確率が 5% より低かった判断（悪手）の割合（5/70）で、NAGA の悪手と同じ線です。',
    );
  });

  it('f9da: 判断 178・一致 135・悪手 19。値と説明の文の数が変わる（一致率と類似度は、悪手の基準では変わらない）', async () => {
    const view = setup({ report: 'fx1a' });
    const metrics = await metricsReady();
    expect(cellsOf(metrics).map(textOf)).toEqual(['AI 一致率 75.8%', '類似度 86.7', '悪手率 10.7%']);
    expect(tip()).toHaveAccessibleDescription(hint({ matches: 135, decisions: 178, badMoves: 19 }));
    view.unmount();
  });

  it('迷いだけの設定が入でも切でも出る（〇△✕ を使わないため）', async () => {
    const on = setup({ doubtOnly: true });
    expect(cellsOf(await metricsReady()).map(textOf)).toEqual(LINE);
    expect(tip()).not.toBeNull();
    on.unmount();

    setup({ doubtOnly: false });
    expect(cellsOf(await metricsReady()).map(textOf)).toEqual(LINE);
    expect(tip()).not.toBeNull();
  });

  it('迷いの欄は、いつも帯の中にある（迷いの数は、見出し「迷い（N）」と同じ）', async () => {
    const session = seedSession(local(2026, 10, 9, 19, 9), { id: 'g-marks', report: 'fx4', marks: 3 }).session;
    setup({ session });
    await metricsReady();
    const strip = stripOf() as HTMLElement;
    expect(textOf(strip.lastElementChild)).toBe('迷い 3');
    expect(screen.getByRole('heading', { level: 2, name: '迷い（3）' })).toBeInTheDocument();
  });

  it('取り込む前の半荘には帯が無い（副題は「取り込み前」のまま）', () => {
    setup({ session: recorded() });
    expect(screen.getByText('取り込み前 · 迷い 2 · 評価 1')).toBeInTheDocument();
    expect(stripOf()).toBeNull();
    expect(metricsOf()).toBeNull();
    expect(tip()).toBeNull();
  });

  it('結果を読んでいる間は、AI との比べの欄が無い（段階・Rating と迷いの欄だけ）。読み終えると出る', async () => {
    let release: (text: string) => void = () => undefined;
    const held = new Promise<string>((resolve) => {
      release = resolve;
    });
    // まとめ（一覧の行の分）は読めているが、結果そのものを読んでいる間
    setup({ handlers: { read_report: () => held } });
    expect(metricsOf()).toBeNull();
    expect(tip()).toBeNull();
    expect([...(stripOf() as HTMLElement).children].map(shapeOf)).toEqual(['SPAN.ms-cell head-score', 'SPAN.ms-cell']);
    await act(async () => {
      release(REPORT_TEXTS.fx4);
      await held;
    });
    expect(cellsOf(await metricsReady()).map(textOf)).toEqual(LINE);
  });

  it('まとめを読んでいる間と、まとめが読めなかった半荘には、帯が無い（結果は読めていても。段階の印・Rating が出ないとき）', async () => {
    const loading = setup({ summary: { status: 'loading' } });
    await settled(loading.mock);
    expect(stripOf()).toBeNull();
    expect(tip()).toBeNull();
    expect(document.querySelector('.head .grade')).toBeNull();
    loading.unmount();

    const unreadable = setup({ summary: { status: 'unavailable', reason: '形が合いません' } });
    await settled(unreadable.mock);
    expect(screen.getByText('取り込んだ結果を読めませんでした（形が合いません）')).toBeInTheDocument();
    expect(stripOf()).toBeNull();
    expect(tip()).toBeNull();
  });

  it('段階が無い（Rating を出せない）まとめでは、段階・Rating の欄だけ無い。AI との比べと迷いの欄は出る', async () => {
    const ready = summaryOf();
    if (ready.status !== 'ready') throw new Error('まとめを読めない');
    setup({ summary: { status: 'ready', summary: { ...ready.summary, grade: null, rating: null, ratingText: null } } });
    await metricsReady();
    const strip = stripOf() as HTMLElement;
    expect([...strip.children].map(shapeOf)).toEqual(['DIV.head-metrics', 'SPAN.ms-cell']);
    expect(strip.querySelector('.head-score')).toBeNull();
  });

  it('結果を読み出せなかった半荘（取り込み済みなのに）には、帯が無い', async () => {
    const { mock } = setup({ report: null, summary: { status: 'unavailable', reason: '取り込んだ結果を読み出せませんでした' } });
    await settled(mock);
    expect(stripOf()).toBeNull();
    expect(tip()).toBeNull();
    // 結果を読めない半荘の画面は、記録した評価の一覧（帯が無いだけで、ほかは変わらない）
    expect(screen.getByRole('heading', { level: 2, name: /^評価（/ })).toBeInTheDocument();
  });
});
