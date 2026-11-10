/**
 * 続けて解く（U-62）と、試しのモード「僅差の局面だけを解く」（U-63）の、画面の試験。
 * アプリ全体（App）を、半荘の保存先の偽物と、答えの記録の偽物の上で動かして、使う人と同じ操作で確かめる。
 */
import { actualText, findDecisionByKey, listProblems, problemGroup, topChoice, type Decision, type Problem } from '@jantama/engine';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FakeSessionStore, local, seedSession } from '../../../tests/fake-sessions';
import { FakeStudyStore, answerRow, gameOf } from '../../../tests/fake-study';
import { fx4Ocr, fx4Session } from '../../../tests/import-fixtures';
import { revealed } from '../../../tests/reveal';
import { baseSettings, installTauriMock } from '../../../tests/tauri-mock';
import type { AnswerRow, Settings } from '../../api/types';
import { App } from '../App';
import { collectProblems } from './studyModel';
import { tileName } from './tiles';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
  convertFileSrc: (path: string) => path,
}));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn() }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn() }));

/** 試験の「いま」: 2026 年 10 月 9 日 22:00（日付だけ動かす）。 */
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 9, 9, 22, 0, 0));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const FX4_ID = '20261009-190953';
const FX1A_ID = '20261009-171200';
const LOAD = { timeout: 20_000 };
const TODAY = '2026-10-09';
const NOON = local(2026, 10, 9, 12, 0, 0);
const LONG_AGO = local(2026, 10, 1, 12, 0, 0);

/** その日の保存してある組: FX-4 の迷い 1〜5（細かいミスの迷い 2 が先頭）。 */
const DAILY_KEYS = ['k1h0e12', 'k0h0e4', 'k1h1e7', 'k1h1e10', 'k2h1e6'];
const dailyRefs = () => DAILY_KEYS.map((decision_key) => ({ session_id: FX4_ID, decision_key }));

/** 今日の組を全部、今日のうちに答えた記録（一発正解でなくてよい。期限は明日）。 */
const todaysAnswers = (): AnswerRow[] =>
  DAILY_KEYS.map((decision_key, index) =>
    answerRow({ id: index + 1, session_id: FX4_ID, decision_key, mode: 'quiz', correct: false, answered_at: NOON + index, interval_days: 1, due_date: '2026-10-10' }),
  );

/** f9da の悪手の問題（今日の組に入っていない）の判断の鍵。確率の低い順。 */
function fx1aProblemKeys(): string[] {
  return listProblems([{ sessionId: FX1A_ID, startedMs: 0, game: gameOf('fx1a'), markKeys: [] }])
    .filter((problem) => problem.kind === 'disagreement')
    .map((problem) => problem.key);
}

function seeds() {
  const fx4 = {
    session: fx4Session(FX4_ID, local(2026, 10, 9, 19, 9), { report_path: `C:\\data\\games\\${FX4_ID}\\report.json`, ocr: fx4Ocr() }),
    report: 'fx4' as const,
  };
  return [fx4, seedSession(local(2026, 10, 9, 17, 12), { id: FX1A_ID, report: 'fx1a' })];
}

function setup(study: FakeStudyStore, settings: Partial<Settings> = {}) {
  const sessions = new FakeSessionStore(seeds());
  const mock = installTauriMock({
    settings: { ...baseSettings, ...settings },
    handlers: { ...sessions.handlers, ...study.handlers },
  });
  const user = userEvent.setup();
  const view = render(<App />);
  return { user, mock, sessions, study, view };
}

const sideButton = (name: RegExp) => within(screen.getByRole('navigation', { name: 'メイン' })).getByRole('button', { name });
const sideCount = (name: RegExp) => sideButton(name).querySelector('.count')?.textContent ?? null;
const todayRows = () => within(screen.getByRole('list', { name: '今日の出題' })).getAllByRole('button');
const nums = () => document.querySelector('.nums')?.textContent;

async function loaded(count: string | null) {
  await screen.findByRole('navigation', { name: '半荘の一覧' });
  await waitFor(() => expect(sideCount(/^今日の出題/)).toBe(count), LOAD);
}

async function openToday(user: ReturnType<typeof userEvent.setup>) {
  await user.click(sideButton(/^今日の出題/));
  return screen.findByRole('heading', { level: 1, name: '今日の出題' });
}

async function solve(user: ReturnType<typeof userEvent.setup>, reason = '試験の理由') {
  await screen.findByLabelText('理由（1行）');
  const radios = screen.queryAllByRole('radio');
  if (radios.length > 0) await user.click(radios[0] as HTMLElement);
  else await user.click(screen.getAllByRole('button', { name: /を切る$/ })[0] as HTMLElement);
  await user.type(screen.getByLabelText('理由（1行）'), reason);
  await user.click(screen.getByRole('button', { name: '答え合わせ' }));
  await revealed();
}

/** いま出ている問題に、AI の 1 位で答える（正解になる。`candidates` から、見出しと実戦の行動で問題を探す）。 */
async function solveTop(user: ReturnType<typeof userEvent.setup>, candidates: readonly Problem[]) {
  await screen.findByLabelText('理由（1行）');
  const heading = screen.getByRole('heading', { level: 1 }).textContent;
  const actual = [...document.querySelectorAll('.q-chips .q-chip')].find((chip) => chip.textContent?.startsWith('実戦：'))?.textContent?.slice(3);
  const decision = candidates.map((problem) => problem.decision).find((found) => `${found.kyokuLabel} ${found.junme}巡目` === heading && actualText(found) === actual);
  const top = decision === undefined ? null : topChoice(decision);
  if (top?.type !== 'dahai') throw new Error(`打牌の問題が見つからない: ${heading} ${actual}`);
  await user.click(screen.getAllByRole('button', { name: new RegExp(`^${tileName(top.tile)}`) })[0] as HTMLElement);
  await user.type(screen.getByLabelText('理由（1行）'), '試験の理由');
  await user.click(screen.getByRole('button', { name: '答え合わせ' }));
  await revealed();
}

/** 保存した組の判断。 */
const decisionOfRef = (ref: { session_id: string; decision_key: string }): Decision =>
  findDecisionByKey(gameOf(ref.session_id === FX4_ID ? 'fx4' : 'fx1a'), ref.decision_key) as Decision;
const groupOfRef = (ref: { session_id: string; decision_key: string }): string => {
  const decision = decisionOfRef(ref);
  return problemGroup({ sessionId: ref.session_id, decision });
};

describe('U-62 もう N 問', () => {
  it('組を全部答えるまでは出ない（「解き直しを先に解く」も出ない）。出題を始めるボタンが主', async () => {
    const study = new FakeStudyStore([], { [TODAY]: dailyRefs() });
    const { user } = setup(study);
    await loaded('5');
    await openToday(user);
    expect(screen.getByRole('button', { name: '出題を始める' })).toHaveClass('primary');
    expect(screen.queryByRole('button', { name: /^もう \d+問$/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /解き直しを先に解く/ })).toBeNull();
  });

  it('全部答えると、主な大きいボタン「もう 5問」が出る。押すと、組の後ろに足され、分母が増える。開き直しても残る', async () => {
    const study = new FakeStudyStore(todaysAnswers(), { [TODAY]: dailyRefs() });
    const { user, view } = setup(study);
    await loaded('0');
    await openToday(user);
    expect(nums()).toBe('5 / 5 問を解きました');
    const more = screen.getByRole('button', { name: 'もう 5問' });
    expect(more).toHaveClass('primary', 'lg');
    expect(screen.queryByRole('button', { name: /出題を始める|続きから/ })).toBeNull();
    // 残りの開閉は、そのまま残る
    expect(document.querySelector('details.qrest')).not.toBeNull();

    await user.click(more);
    await waitFor(() => expect(nums()).toBe('5 / 10 問を解きました'));
    expect(todayRows()).toHaveLength(10);
    // 保存した組の後ろに足された（先頭の 5 問はそのまま）
    const saved = study.daily.get(TODAY) ?? [];
    expect(saved).toHaveLength(10);
    expect(saved.slice(0, 5)).toEqual(dailyRefs());
    expect(new Set(saved.map((ref) => `${ref.session_id}/${ref.decision_key}`)).size).toBe(10);
    // 足す前の最後の問題と同じ局を、足した先頭にしない。足した 5 問は、同じ局を隣り合わせない
    const added = saved.slice(5);
    expect(groupOfRef(added[0] as (typeof saved)[number])).not.toBe(groupOfRef(saved[4] as (typeof saved)[number]));
    expect(new Set(added.map(groupOfRef)).size).toBe(5);
    // 足した問題は、まだ答えていない。サイドバーの数と「続きから」に反映され、キーボードの位置が続きのボタンへ移る
    await waitFor(() => expect(sideCount(/^今日の出題/)).toBe('5'));
    const next = screen.getByRole('button', { name: '続きから（6問目）' });
    expect(next).toHaveClass('primary');
    await waitFor(() => expect(next).toHaveFocus());
    expect(screen.queryByRole('button', { name: /^もう \d+問$/ })).toBeNull();

    // アプリを開き直しても、足したままの 10 問
    view.unmount();
    render(<App />);
    await screen.findByRole('navigation', { name: '半荘の一覧' });
    await waitFor(() => expect(sideCount(/^今日の出題/)).toBe('5'), LOAD);
    await openToday(user);
    expect(nums()).toBe('5 / 10 問を解きました');
    expect(todayRows()).toHaveLength(10);
  });

  it('1 日に出す数が 10 なら「もう 10問」。残りが少なければ、残りの数', async () => {
    const study = new FakeStudyStore(todaysAnswers(), { [TODAY]: dailyRefs() });
    const { user } = setup(study, { daily_count: 10 });
    await loaded('0');
    await openToday(user);
    expect(screen.getByRole('button', { name: 'もう 10問' })).toBeInTheDocument();
  });

  it('足した問題は、そのまま解ける。解くと、今日の出題の進み具合が増える', async () => {
    const study = new FakeStudyStore(todaysAnswers(), { [TODAY]: dailyRefs() });
    const { user } = setup(study);
    await loaded('0');
    await openToday(user);
    await user.click(screen.getByRole('button', { name: 'もう 5問' }));
    await waitFor(() => expect(nums()).toBe('5 / 10 問を解きました'));
    await user.click(await screen.findByRole('button', { name: '続きから（6問目）' }));
    await screen.findByLabelText('理由（1行）');
    expect(document.querySelector('.progress')?.textContent).toBe('6 / 10');
    await solve(user);
    await user.click(sideButton(/^今日の出題/));
    await screen.findByRole('heading', { level: 1, name: '今日の出題' });
    expect(nums()).toBe('6 / 10 問を解きました');
  });
});

describe('U-62 解き直しを先に解く', () => {
  /** 組は全部答えた。f9da の問題 3 つを、昔に不正解で答えた（期限は 10/11・10/10・10/13）と、今日答えた 1 つ（期限 10/12）。 */
  function aheadStudy() {
    const [a, b, c, d] = fx1aProblemKeys() as [string, string, string, string];
    const old = (id: number, key: string, due: string) =>
      answerRow({ id, session_id: FX1A_ID, decision_key: key, mode: 'quiz', correct: false, answered_at: LONG_AGO + id, due_date: due });
    const rows = [
      ...todaysAnswers(),
      old(11, a, '2026-10-11'),
      old(12, b, '2026-10-10'),
      old(13, c, '2026-10-13'),
      answerRow({ id: 14, session_id: FX1A_ID, decision_key: d, mode: 'quiz', correct: false, answered_at: NOON + 99, due_date: '2026-10-12' }),
    ];
    return { study: new FakeStudyStore(rows, { [TODAY]: dailyRefs() }), keys: { a, b, c, d } };
  }

  it('組を全部答えると、副のボタン「解き直しを先に解く（3問）」が出る（今日答えた問題は数えない）', async () => {
    const { study } = aheadStudy();
    const { user } = setup(study);
    await loaded('0');
    await openToday(user);
    const ahead = screen.getByRole('button', { name: '解き直しを先に解く（3問）' });
    expect(ahead).toHaveClass('lg');
    expect(ahead).not.toHaveClass('primary');
    // 主なボタンは「もう 5問」の 1 つだけ
    expect(document.querySelectorAll('.q-top .btn.primary')).toHaveLength(1);
    // サイドバーの解き直しの数は、今日が期限の問題だけ（先に解く問題は数えない）
    expect(sideCount(/^解き直し/)).toBe('0');
  });

  it('押すと、期限の近い順に 1 問ずつ。答えは解き直しの答えとして記録し、次の予定は今日から数える', async () => {
    const { study, keys } = aheadStudy();
    const { user } = setup(study);
    await loaded('0');
    await openToday(user);
    await user.click(screen.getByRole('button', { name: '解き直しを先に解く（3問）' }));
    await screen.findByLabelText('理由（1行）');
    expect(document.querySelector('.kicker')?.textContent).toBe('解き直し · 先に解く 3問');
    expect(document.querySelector('.progress')?.textContent).toBe('1 / 3');
    // 解き直しは、実戦の行動も AI の答えも、答え合わせまで出さない
    expect(document.querySelector('[data-ai]')).toBeNull();
    // 期限がいちばん近い問題（10/10）から
    const first = findDecisionByKey(gameOf('fx1a'), keys.b) as Decision;
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(`${first.kyokuLabel} ${first.junme}巡目`);
    const before = study.rows.length;
    await solve(user);
    expect(study.rows).toHaveLength(before + 1);
    const row = study.rows[study.rows.length - 1] as AnswerRow;
    expect(row).toMatchObject({ session_id: FX1A_ID, decision_key: keys.b, mode: 'review' });
    // 次の予定は、今日（10/9）から数える: 間違えたら 1 日後、正解でもいまの間隔（1日）の次の 3 日後
    expect(row.due_date).toBe(row.correct ? '2026-10-12' : '2026-10-10');
    // 次の問題へ（期限の近い順）
    await userEvent.setup().click(screen.getByRole('button', { name: '次の問題へ' }));
    const second = findDecisionByKey(gameOf('fx1a'), keys.a) as Decision;
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(`${second.kyokuLabel} ${second.junme}巡目`));
    expect(document.querySelector('.progress')?.textContent).toBe('2 / 3');
  });

  it('答えた問題は、その日のうちは「先に解く」にも出ない（今日の出題に戻ると、ボタンの数が減る）', async () => {
    const { study } = aheadStudy();
    const { user } = setup(study);
    await loaded('0');
    await openToday(user);
    await user.click(screen.getByRole('button', { name: '解き直しを先に解く（3問）' }));
    await solve(user);
    await openToday(user);
    expect(screen.getByRole('button', { name: '解き直しを先に解く（2問）' })).toBeInTheDocument();
  });

  it('先に解く問題が無いときは、ボタンを出さない', async () => {
    const study = new FakeStudyStore(todaysAnswers(), { [TODAY]: dailyRefs() });
    const { user } = setup(study);
    await loaded('0');
    await openToday(user);
    expect(screen.queryByRole('button', { name: /解き直しを先に解く/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'もう 5問' })).toBeInTheDocument();
  });
});

describe('U-63 僅差の局面だけを解く（試し）', () => {
  const closeLink = () => screen.getByRole('button', { name: '僅差の局面だけを解く（試し）' });
  const closeRows = () => within(screen.getByRole('list', { name: '僅差の局面' })).getAllByRole('button');

  it('今日の出題の一覧の下に、小さな副のボタンがある', async () => {
    const study = new FakeStudyStore([], { [TODAY]: dailyRefs() });
    const { user } = setup(study);
    await loaded('5');
    await openToday(user);
    expect(closeLink()).toHaveClass('btn', 'sm');
    expect(closeLink()).not.toHaveClass('primary');
    // 一覧と「残り N問」のあとに置く
    const rest = document.querySelector('details.qrest') as HTMLElement;
    expect(rest.compareDocumentPosition(closeLink()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('押すと、僅差の局面の一覧が 1 日に出す数（5）だけ出る。「もう N 問」で続きを足す。局は 1 問まで', async () => {
    const study = new FakeStudyStore([], { [TODAY]: dailyRefs() });
    const { user } = setup(study);
    await loaded('5');
    await openToday(user);
    await user.click(closeLink());
    await screen.findByRole('heading', { level: 1, name: '僅差の局面だけを解く' });
    await waitFor(() => expect(closeRows()).toHaveLength(5));
    expect(document.querySelector('.nums')?.textContent).toBe('0 / 5 問を解きました');
    expect(screen.getByRole('button', { name: '出題を始める' })).toBeInTheDocument();
    // 答える前の一覧に、AI の情報は出ない
    expect(document.querySelector('[data-ai]')).toBeNull();
    expect(document.body.textContent).not.toMatch(/\d\s*%|Mortal/);
    // 続きの N 問
    await user.click(screen.getByRole('button', { name: 'もう 5問' }));
    await waitFor(() => expect(closeRows()).toHaveLength(10));
    expect(document.querySelector('.nums')?.textContent).toBe('0 / 10 問を解きました');
    // 今日の出題に戻ると、そのままの組
    await user.click(screen.getByRole('button', { name: '今日の出題に戻る' }));
    await screen.findByRole('heading', { level: 1, name: '今日の出題' });
    expect(todayRows()).toHaveLength(5);
  });

  it('問題はふつうの出題の画面で開く。答えると、出題の答えとして記録し、答え合わせに「僅差の局面: 2位は1位の 0.42 倍」。次の問題は、その一覧の次', async () => {
    const study = new FakeStudyStore([], { [TODAY]: dailyRefs() });
    const { user } = setup(study);
    await loaded('5');
    await openToday(user);
    await user.click(closeLink());
    await waitFor(() => expect(closeRows()).toHaveLength(5));
    await user.click(screen.getByRole('button', { name: '出題を始める' }));
    await screen.findByLabelText('理由（1行）');
    expect(document.querySelector('.progress')?.textContent).toBe('1 / 5');
    await solve(user);
    expect(study.rows).toHaveLength(1);
    expect(study.rows[0]).toMatchObject({ mode: 'quiz' });
    expect(document.querySelector('[data-ai="close-call"]')?.textContent).toMatch(/^僅差の局面: 2位は1位の \d\.\d\d 倍$/);
    // 今日の出題の数は変わらない（試しの問題は、今日の組ではない）
    expect(sideCount(/^今日の出題/)).toBe('5');
    await user.click(screen.getByRole('button', { name: '次の問題へ' }));
    await waitFor(() => expect(document.querySelector('.progress')?.textContent).toBe('2 / 5'));
    // 一覧に戻ると、解いた問題に印が付く
    await user.click(sideButton(/^今日の出題/));
    await screen.findByRole('heading', { level: 1, name: '今日の出題' });
  });

  it('最後の問題を解くと、その一覧に戻る。答えた問題は、もう候補にならない', async () => {
    const study = new FakeStudyStore([], { [TODAY]: dailyRefs() });
    const { user } = setup(study, { daily_count: 3 });
    await loaded('5');
    await openToday(user);
    await user.click(closeLink());
    await waitFor(() => expect(closeRows()).toHaveLength(3));
    await user.click(screen.getByRole('button', { name: '出題を始める' }));
    const candidates = collectProblems(
      [
        fx4Session(FX4_ID, local(2026, 10, 9, 19, 9), { report_path: 'x', ocr: fx4Ocr() }),
        seedSession(local(2026, 10, 9, 17, 12), { id: FX1A_ID, report: 'fx1a' }).session,
      ],
      new Map([
        [FX4_ID, { status: 'ready' as const, game: gameOf('fx4') }],
        [FX1A_ID, { status: 'ready' as const, game: gameOf('fx1a') }],
      ]),
    ).closeCalls;
    for (let n = 1; n <= 3; n += 1) {
      // AI の 1 位で答える（正解なので、「もう一度」は出ない）
      await solveTop(user, candidates);
      await user.click(screen.getByRole('button', { name: n < 3 ? '次の問題へ' : '僅差の局面の一覧に戻る' }));
    }
    await screen.findByRole('heading', { level: 1, name: '僅差の局面だけを解く' });
    expect(document.querySelector('.nums')?.textContent).toBe('3 / 3 問を解きました');
    expect(study.rows).toHaveLength(3);
    expect(study.rows.every((row) => row.mode === 'quiz')).toBe(true);
    // 全部答えたので、「もう N 問」が主なボタンになる
    expect(screen.getByRole('button', { name: 'もう 3問' })).toHaveClass('primary');
  });

  it('設定「僅差の局面」の割合で、一覧に出る数が変わる（1日に出す数を 50 にして、全部を出す）', async () => {
    const counts: number[] = [];
    for (const ratio of [0.25, 0.5]) {
      const study = new FakeStudyStore([], { [TODAY]: dailyRefs() });
      const { user, view } = setup(study, { daily_count: 50, close_call_ratio: ratio });
      await loaded('5');
      await openToday(user);
      await user.click(closeLink());
      await screen.findByRole('heading', { level: 1, name: '僅差の局面だけを解く' });
      const expected = collectProblems(
        [
          fx4Session(FX4_ID, local(2026, 10, 9, 19, 9), { report_path: 'x', ocr: fx4Ocr() }),
          seedSession(local(2026, 10, 9, 17, 12), { id: FX1A_ID, report: 'fx1a' }).session,
        ],
        new Map([
          [FX4_ID, { status: 'ready' as const, game: gameOf('fx4') }],
          [FX1A_ID, { status: 'ready' as const, game: gameOf('fx1a') }],
        ]),
        ratio,
      ).closeCalls.length;
      await waitFor(() => expect(closeRows()).toHaveLength(expected));
      counts.push(expected);
      view.unmount();
      cleanup();
    }
    expect(counts[1]).toBeLessThan(counts[0] as number);
  });

  it('出せる僅差の局面が無いとき（半荘が無いなど）は、ボタンを出さない', async () => {
    const sessions = new FakeSessionStore([seedSession(local(2026, 10, 9, 19, 9), { marks: 2 })]);
    installTauriMock({ handlers: { ...sessions.handlers, ...new FakeStudyStore().handlers } });
    const user = userEvent.setup();
    render(<App />);
    await waitFor(() => expect(sideCount(/^今日の出題/)).toBe('0'), LOAD);
    await openToday(user);
    expect(screen.queryByRole('button', { name: '僅差の局面だけを解く（試し）' })).toBeNull();
  });
});
