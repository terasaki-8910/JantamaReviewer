/**
 * 「見る順」（UI の一新 3.3・5.2。半荘のページの、迷いのカードの上の、次に見る場面の 1 本の一覧）の、画面の試験。
 * 取り込んだ半荘は FX-4（悪手 5 つ）。迷いは、結びつけた判断の鍵を直に渡して作る（細かいミスになる判断・ならない判断を、エンジンから選ぶ）。
 * 実ブラウザでの見え方（行の高さ・390px・横スクロール）は tests/browser/hanchan.browser.test.ts。
 */
import {
  importParsedReport,
  isFineMiss,
  keyOfDecision,
  listReplayScenes,
  buildReplayTimeline,
  parseReportText,
  type Decision,
  type MortalReport,
} from '@jantama/engine';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { FakeSessionStore, REPORT_TEXTS, local, seedSession } from '../../tests/fake-sessions';
import { installTauriMock } from '../../tests/tauri-mock';
import type { SessionRecord } from '../api/types';
import { REVIEW_ORDER_LIMIT, ReviewOrder, reviewOrderOf } from './ReviewOrder';
import { SessionPage } from './SessionPage';
import { summarizeReportText } from './sessionSummaries';
import { UndoProvider } from './undo/UndoProvider';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
  convertFileSrc: (path: string) => `asset://localhost/${encodeURIComponent(path)}`,
}));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn() }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn() }));

// ---- 試験の材料: FX-4 から、判断を選ぶ ----

const parsed = parseReportText(REPORT_TEXTS.fx4);
if (!parsed.ok) throw new Error(parsed.error.message);
const REPORT: MortalReport = parsed.value;
const imported = importParsedReport(REPORT);
if (!imported.ok) throw new Error(imported.error.message);
const GAME = imported.value;
const TIMELINE = buildReplayTimeline(GAME);

/** 迷いを付けないときの場面（悪手だけ）。FX-4 は 5 つ。 */
const MISMATCH_KEYS = listReplayScenes(TIMELINE, GAME.decisions, { markKeys: [], includeAll: false }).map((scene) => scene.key);

const keyOf = (decision: Decision) => keyOfDecision(decision);
/** 迷いを付けると細かいミス（実戦が AI の1位と違う）になる、悪手ではない判断。 */
const FINE_ONLY = GAME.decisions.find((d) => isFineMiss(d) && !MISMATCH_KEYS.includes(keyOf(d))) as Decision;
/** 迷いを付けると細かいミスになり、悪手でもある判断。 */
const FINE_AND_MISMATCH = GAME.decisions.find((d) => isFineMiss(d) && MISMATCH_KEYS.includes(keyOf(d))) as Decision;
/** 迷いを付けても細かいミスにならない（実戦が AI の1位と同じ）、悪手でもない判断。 */
const PLAIN = GAME.decisions.find((d) => !isFineMiss(d) && !MISMATCH_KEYS.includes(keyOf(d))) as Decision;

/** 迷い 3 つ: 1 = 細かいミスで悪手、2 = 細かいミスだけ、3 = 迷いだけ。場面は 悪手 5 + 細かいミスだけ 1 + 迷いだけ 1 = 7 行。 */
const MARK_KEYS = [keyOf(FINE_AND_MISMATCH), keyOf(FINE_ONLY), keyOf(PLAIN)];

const noKeys = new Set<string>();

function rowsOf(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>('.review-order .ro-row'));
}
const tagsOf = (row: HTMLElement) => Array.from(row.querySelectorAll('.tag')).map((tag) => tag.textContent);

/** 行の段（細かいミスを持つ行 = 0、悪手を持つ行 = 1、迷いだけ = 2）。 */
function rankOfRow(row: HTMLElement): number {
  const tags = tagsOf(row);
  if (tags.includes('細かいミス')) return 0;
  if (tags.includes('悪手')) return 1;
  return 2;
}

describe('「見る順」の並びと中身', () => {
  it('細かいミス → 悪手 → 迷い（細かいミスでないもの）の順。同じ段の中は牌譜の順', () => {
    render(<ReviewOrder report={REPORT} markKeys={MARK_KEYS} resolvedKeys={noKeys} onOpen={() => undefined} />);
    expect(screen.getByRole('heading', { level: 2, name: '見る順' })).toBeInTheDocument();
    // 開いて、全部を出す（7 行）
    return userEvent.setup().click(screen.getByRole('button', { name: /^ほか/ })).then(() => {
      const rows = rowsOf();
      expect(rows).toHaveLength(7);
      const ranks = rows.map(rankOfRow);
      expect(ranks).toEqual([0, 0, 1, 1, 1, 1, 2]);
      // 細かいミスの段: 悪手でもある判断（迷い 1）→ 細かいミスだけの判断（迷い 2）。札は、通して見る画面の一覧と同じ（迷い・細かいミス・悪手）
      expect(tagsOf(rows[0] as HTMLElement)).toEqual(['迷い1', '細かいミス', '悪手']);
      expect(tagsOf(rows[1] as HTMLElement)).toEqual(['迷い2', '細かいミス']);
      expect(rows[0]?.dataset.key).toBe(keyOf(FINE_AND_MISMATCH));
      expect(rows[1]?.dataset.key).toBe(keyOf(FINE_ONLY));
      // 悪手の段（悪手だけ）は、牌譜の順
      const mismatchRows = rows.slice(2, 6);
      expect(mismatchRows.map((row) => tagsOf(row))).toEqual([['悪手'], ['悪手'], ['悪手'], ['悪手']]);
      expect(mismatchRows.map((row) => row.dataset.key)).toEqual(MISMATCH_KEYS.filter((key) => key !== keyOf(FINE_AND_MISMATCH)));
      // 迷いの段
      expect(tagsOf(rows[6] as HTMLElement)).toEqual(['迷い3']);
      expect(rows[6]?.dataset.key).toBe(keyOf(PLAIN));
    });
  });

  it('各行は 1 つのボタンで、札・局と本場と巡目・「打牌 · 1向聴」の形の 2 行目が入っている', async () => {
    const user = userEvent.setup();
    render(<ReviewOrder report={REPORT} markKeys={MARK_KEYS} resolvedKeys={noKeys} onOpen={() => undefined} />);
    await user.click(screen.getByRole('button', { name: /^ほか/ }));
    for (const row of rowsOf()) {
      expect(row.tagName).toBe('BUTTON');
      expect(row).toHaveAttribute('type', 'button');
      expect(row.querySelectorAll('button, a, input')).toHaveLength(0);
    }
    // 悪手の行（k1h1e6: 東2局1本場 5巡目）の中身
    const row = rowsOf().find((item) => item.dataset.key === 'k1h1e6') as HTMLElement;
    expect(within(row).getByText('悪手')).toBeInTheDocument();
    expect(row.querySelector('.ro-where')?.textContent).toBe('東2局1本場 5巡目');
    expect(row.querySelector('.ro-sub')?.textContent).toMatch(/^(打牌|鳴き|リーチ|和了|カン) · .+/);
    // 行は、局・本場・巡目と、2 行目と、札と、押せることを示す印だけ
    expect(row.textContent).toMatch(/^悪手東2局1本場 5巡目(打牌|鳴き|リーチ|和了|カン) · /);
  });
});

describe('「見る順」の行数と「ほか N 件」', () => {
  it('初めは 5 行まで。残りは「ほか 2 件」で開く。開くと全部（7 行）が出て、そのボタンは無くなり、キーボードの位置は最初に増えた行へ', async () => {
    const user = userEvent.setup();
    render(<ReviewOrder report={REPORT} markKeys={MARK_KEYS} resolvedKeys={noKeys} onOpen={() => undefined} />);
    expect(rowsOf()).toHaveLength(REVIEW_ORDER_LIMIT);
    expect(REVIEW_ORDER_LIMIT).toBe(5);
    const more = screen.getByRole('button', { name: 'ほか 2 件' });
    // 開けることが見えて、読み上げにも伝わる: 文字のあとに下向きの山形（装飾なので読み上げない）。まだ開いていない
    expect(more).toHaveAttribute('aria-expanded', 'false');
    expect(more.textContent).toBe('ほか 2 件');
    const chevron = more.querySelector('svg.ic');
    expect(chevron).not.toBeNull();
    expect(chevron).toHaveAttribute('aria-hidden', 'true');
    expect(more.lastElementChild).toBe(chevron);
    expect(chevron?.querySelector('path')).toHaveAttribute('d', 'm6 9 6 6 6-6');
    await user.click(more);
    expect(rowsOf()).toHaveLength(7);
    expect(screen.queryByRole('button', { name: /^ほか/ })).toBeNull();
    expect(rowsOf()[REVIEW_ORDER_LIMIT]).toHaveFocus();
  });

  it('5 行以下なら、「ほか N 件」は出ない（迷いを付けない FX-4 は悪手 5 つ）', () => {
    render(<ReviewOrder report={REPORT} markKeys={[]} resolvedKeys={noKeys} onOpen={() => undefined} />);
    expect(rowsOf()).toHaveLength(5);
    expect(rowsOf().map((row) => rankOfRow(row))).toEqual([1, 1, 1, 1, 1]);
    expect(screen.queryByRole('button', { name: /^ほか/ })).toBeNull();
  });
});

describe('「見る順」の行を押す', () => {
  it('押した行の場面（判断の鍵）で、開く関数を 1 回呼ぶ（初めの 5 行にも、増やした行にも）', async () => {
    const user = userEvent.setup();
    const onOpen = vi.fn();
    render(<ReviewOrder report={REPORT} markKeys={MARK_KEYS} resolvedKeys={noKeys} onOpen={onOpen} />);
    await user.click(rowsOf()[2] as HTMLElement);
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenLastCalledWith(MISMATCH_KEYS.filter((key) => key !== keyOf(FINE_AND_MISMATCH))[0]);
    await user.click(rowsOf()[0] as HTMLElement);
    expect(onOpen).toHaveBeenLastCalledWith(keyOf(FINE_AND_MISMATCH));
    await user.click(screen.getByRole('button', { name: /^ほか/ }));
    await user.click(rowsOf()[6] as HTMLElement);
    expect(onOpen).toHaveBeenLastCalledWith(keyOf(PLAIN));
    expect(onOpen).toHaveBeenCalledTimes(3);
  });

  it('キーボード: Tab で行へ届き、Enter で開く', async () => {
    const user = userEvent.setup();
    const onOpen = vi.fn();
    render(<ReviewOrder report={REPORT} markKeys={MARK_KEYS} resolvedKeys={noKeys} onOpen={onOpen} />);
    await user.tab();
    expect(rowsOf()[0]).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(onOpen).toHaveBeenCalledWith(keyOf(FINE_AND_MISMATCH));
  });
});

describe('「見る順」の解決した場面', () => {
  it('解決した場面は、並びのまま残り、薄く（data-resolved）、「解決」の文字が付く。解決していない行には付かない', async () => {
    const user = userEvent.setup();
    render(<ReviewOrder report={REPORT} markKeys={MARK_KEYS} resolvedKeys={new Set([keyOf(FINE_ONLY), 'k1h1e6'])} onOpen={() => undefined} />);
    await user.click(screen.getByRole('button', { name: /^ほか/ }));
    const rows = rowsOf();
    expect(rows).toHaveLength(7);
    const resolved = rows.filter((row) => row.dataset.resolved === '1');
    expect(resolved.map((row) => row.dataset.key)).toEqual([keyOf(FINE_ONLY), 'k1h1e6']);
    for (const row of resolved) expect(row.querySelector('.ro-resolved')?.textContent).toBe('解決');
    for (const row of rows.filter((item) => item.dataset.resolved === '0')) expect(row.querySelector('.ro-resolved')).toBeNull();
    // 並びは変わらない（解決した行が、後ろへ回らない）
    expect(rows.map(rankOfRow)).toEqual([0, 0, 1, 1, 1, 1, 2]);
  });
});

describe('「見る順」に、AI の値・差・手を出さない（SPEC F3）', () => {
  it('行の HTML に、割合・確率・順位・data-ai・AI の候補が無く、文字は 場面の種類・場所・手の種類と向聴数だけ', async () => {
    const user = userEvent.setup();
    const { container } = render(<ReviewOrder report={REPORT} markKeys={MARK_KEYS} resolvedKeys={new Set(['k1h1e6'])} onOpen={() => undefined} />);
    await user.click(screen.getByRole('button', { name: /^ほか/ }));
    const html = container.innerHTML;
    expect(html).not.toMatch(/\d\s*[%％]/);
    expect(html).not.toMatch(/確率|順位|probab|\bprob\b|q_value|q-value|expected|rank/i);
    expect(html).not.toContain('data-ai');
    // 行の文字は、既知の語だけ（札・局・巡目・手の種類・向聴・解決・ほか）
    const allowed = /^(迷い\d(・\d)*|細かいミス|悪手|[東南西北]\d局(\d+本場)?|\d+巡目|(打牌|鳴き|リーチ|和了|カン)|(聴牌|\d向聴|和了形|.*向聴)|解決|·|\s)*$/;
    for (const row of rowsOf()) expect(row.textContent ?? '').toMatch(allowed);
    // 実戦の手・AI の手の牌（画像・牌の部品）は出さない
    expect(container.querySelector('img, svg.tile, [class*="tile"], [class*="ai-"]')).toBeNull();
  });
});

// ---- 半荘のページの中 ----

const noop = () => undefined;

function importedWithMarks(options: { resolved?: string[]; marks?: number } = {}): SessionRecord {
  const base = seedSession(local(2026, 10, 9, 19, 9), { id: 'g-ro', report: 'fx4', marks: options.marks ?? 3 }).session;
  return {
    ...base,
    links: { ...base.links, marks: Object.fromEntries(MARK_KEYS.slice(0, options.marks ?? 3).map((key, index) => [String(index + 1), key])) },
    resolved: { decisions: Object.fromEntries((options.resolved ?? []).map((key) => [key, 1_760_000_000_000])) },
  };
}

function setupPage(
  session: SessionRecord,
  options: { report?: 'fx4'; doubtOnly?: boolean; onOpenReplay?: (sessionId: string, key?: string) => void; summary?: ReturnType<typeof summarizeReportText> } = {},
) {
  const store = new FakeSessionStore([{ session, ...(session.report_path === null ? {} : { report: 'fx4' as const }) }]);
  installTauriMock({ handlers: store.handlers });
  const summary = session.report_path === null ? undefined : (options.summary ?? summarizeReportText(REPORT_TEXTS.fx4));
  return render(
    <UndoProvider>
      <SessionPage
        session={session}
        summary={summary}
        onOpenReplay={options.onOpenReplay ?? noop}
        {...(options.doubtOnly === undefined ? {} : { doubtOnly: options.doubtOnly })}
      />
    </UndoProvider>,
  );
}

describe('半荘のページの「見る順」', () => {
  it('取り込んだ半荘では、見出しの帯のあと、迷いの節の前に出る。迷いのカードの「この局面を解く」と同じ呼び出しで開く', async () => {
    const user = userEvent.setup();
    const onOpenReplay = vi.fn();
    setupPage(importedWithMarks(), { onOpenReplay });
    const heading = await screen.findByRole('heading', { level: 2, name: '見る順' });
    const marksHeading = screen.getByRole('heading', { level: 2, name: /^迷い（/ });
    expect(heading.compareDocumentPosition(marksHeading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const strip = document.querySelector('.session-strip') as HTMLElement;
    expect(strip.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // 先頭の行（細かいミスで悪手: 迷い 1）を押す
    await user.click(rowsOf()[0] as HTMLElement);
    expect(onOpenReplay).toHaveBeenCalledWith('g-ro', keyOf(FINE_AND_MISMATCH));
    // カードの「この局面を解く」も同じ（迷い 1 のカード）
    await user.click(screen.getAllByRole('button', { name: /^この局面を解く/ })[0] as HTMLElement);
    expect(onOpenReplay).toHaveBeenLastCalledWith('g-ro', keyOf(FINE_AND_MISMATCH));
  });

  it('迷いが 1 つも無い半荘でも、悪手があれば出る。解決した場面は薄く残る', async () => {
    setupPage(importedWithMarks({ marks: 0, resolved: ['k1h1e6'] }));
    await screen.findByRole('heading', { level: 2, name: '見る順' });
    expect(rowsOf()).toHaveLength(5);
    expect(rowsOf().filter((row) => row.dataset.resolved === '1').map((row) => row.dataset.key)).toEqual(['k1h1e6']);
  });

  it('取り込む前の半荘には出ない（迷いのカードと副題だけ）', () => {
    const session = seedSession(local(2026, 10, 9, 16, 12), { id: 'g-none', marks: 2, ratings: 1 }).session;
    setupPage(session);
    expect(screen.queryByRole('heading', { name: '見る順' })).toBeNull();
    expect(document.querySelector('.review-order')).toBeNull();
  });

  it('結果を読んでいる間・読めなかった半荘には出ない', async () => {
    const session = importedWithMarks();
    const loading = setupPage(session, { summary: { status: 'loading' } });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(screen.queryByRole('heading', { name: '見る順' })).toBeNull();
    loading.unmount();
    // 結果そのものを読み出せなかった半荘（保存先に結果が無い）
    const store = new FakeSessionStore([{ session }]);
    installTauriMock({ handlers: store.handlers });
    render(
      <UndoProvider>
        <SessionPage session={session} summary={{ status: 'unavailable', reason: '読めません' }} onOpenReplay={noop} />
      </UndoProvider>,
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(screen.queryByRole('heading', { name: '見る順' })).toBeNull();
  });

  it('迷いだけの設定が入でも切でも出る', async () => {
    const on = setupPage(importedWithMarks(), { doubtOnly: true });
    expect(await screen.findByRole('heading', { level: 2, name: '見る順' })).toBeInTheDocument();
    expect(rowsOf().length).toBeGreaterThan(0);
    on.unmount();
    setupPage(importedWithMarks(), { doubtOnly: false });
    expect(await screen.findByRole('heading', { level: 2, name: '見る順' })).toBeInTheDocument();
  });

  it('ページの全体（見る順の中を含む）に、割合・確率・順位・data-ai の文字が出ない（AI 一致率の帯の div を除く）', async () => {
    const { container } = setupPage(importedWithMarks());
    await screen.findByRole('heading', { level: 2, name: '見る順' });
    await waitFor(() => expect(document.querySelector('.head-metrics')).not.toBeNull());
    const order = container.querySelector('.review-order') as HTMLElement;
    expect(order.innerHTML).not.toMatch(/[%％]|確率|順位|rank|probab|data-ai/i);
  });
});

describe('見る順の並べ方（reviewOrderOf）', () => {
  it('段（細かいミス → 悪手 → 迷い）で並べ、同じ段は元の順のまま。元の配列は変えない', () => {
    const scenes = listReplayScenes(TIMELINE, GAME.decisions, { markKeys: MARK_KEYS, includeAll: false });
    const before = scenes.map((scene) => scene.key);
    const ordered = reviewOrderOf(scenes);
    expect(scenes.map((scene) => scene.key)).toEqual(before);
    expect(ordered).toHaveLength(scenes.length);
    const rank = (scene: (typeof scenes)[number]) => (scene.fineMiss ? 0 : scene.mismatch !== null ? 1 : 2);
    expect(ordered.map(rank)).toEqual([...ordered.map(rank)].sort((a, b) => a - b));
    // 段の中は、手の順（step）
    for (const group of [0, 1, 2]) {
      const steps = ordered.filter((scene) => rank(scene) === group).map((scene) => scene.step);
      expect(steps).toEqual([...steps].sort((a, b) => a - b));
    }
  });
});
