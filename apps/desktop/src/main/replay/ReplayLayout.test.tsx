/**
 * 通して見る画面の操作の段・位置の帯で着く手・AI の評価を隠す切り替え（F25。ACCEPTANCE の E-67・U-64・U-66）の画面の試験。
 * アプリ全体（App）を、半荘の保存先の偽物と、答えの記録の偽物の上で動かして、使う人と同じ操作で確かめる。
 * 実ブラウザでの見え方（1 段目が 1 行・横スクロール・卓の大きさ）は、tests/browser/replay.browser.test.ts・quiz.browser.test.ts が確かめる。
 */
import { buildReplayTimeline, decisionSteps, kyokuEntryStep, listReplayScenes, stripLandingStep } from '@jantama/engine';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FakeSessionStore, local, seedSession } from '../../../tests/fake-sessions';
import { FakeStudyStore, gameOf } from '../../../tests/fake-study';
import { fx4Ocr, fx4Session } from '../../../tests/import-fixtures';
import { revealed } from '../../../tests/reveal';
import { baseSettings, installTauriMock } from '../../../tests/tauri-mock';
import type { Links, Settings } from '../../api/types';
import { App } from '../App';
import { defaultReplayKeys } from './keys';
import { AI_HIDDEN_KEY } from './useAiHidden';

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
  window.localStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
  window.localStorage.clear();
});

const FX4_ID = '20261009-190953';
const FX1A_ID = '20261009-171200';
const LOAD = { timeout: 20_000 };

/** ユーザーが本物のデータで選び直した迷いの結びつけ（ACCEPTANCE E-17・E-27）。 */
const MARKS = ['k0h0e4', 'k1h0e12', 'k1h1e7', 'k1h1e10', 'k2h1e6', 'k2h1e14'];
const USER_LINKS: Links = { ratings: {}, marks: Object.fromEntries(MARKS.map((key, index) => [String(index + 1), key])) };

const fx4 = gameOf('fx4');
const timeline = buildReplayTimeline(fx4);
const stops = decisionSteps(timeline);
/** 答える場面（迷いか悪手）の手。それ以外の自分の判断の手は、盤面を見ているだけの手（AI の評価を隠せる）。 */
const sceneSteps = new Set(listReplayScenes(timeline, fx4.decisions, { markKeys: MARKS, includeAll: false }).map((scene) => scene.step));
/** 盤面を見ているだけの、自分の判断の手（打牌とそれ以外）。 */
const browseDiscard = stops.filter((g) => !sceneSteps.has(g) && timeline.steps[g]!.decision!.kind === 'discard');
const browseOther = stops.filter((g) => !sceneSteps.has(g) && timeline.steps[g]!.decision!.kind !== 'discard');

const titleAt = (g: number): string => {
  const step = timeline.steps[g]!;
  return `${timeline.kyokus[step.kyokuPosition]!.label.replace(/\d+本場$/, '')} ${step.junme > 0 ? `${step.junme}巡目` : '配牌'}`;
};
const posAt = (g: number): string => {
  const step = timeline.steps[g]!;
  return `手 ${step.position + 1} / ${timeline.kyokus[step.kyokuPosition]!.steps.length}`;
};

interface SetupOptions {
  settings?: Partial<Settings>;
}

function setup(options: SetupOptions = {}) {
  const fx4Seed = {
    session: fx4Session(FX4_ID, local(2026, 10, 9, 19, 9), {
      report_path: `C:\\data\\games\\${FX4_ID}\\report.json`,
      ocr: fx4Ocr(),
      links: USER_LINKS,
    }),
    report: 'fx4' as const,
  };
  const sessions = new FakeSessionStore([fx4Seed, seedSession(local(2026, 10, 9, 17, 12), { id: FX1A_ID, report: 'fx1a' })]);
  const study = new FakeStudyStore();
  const mock = installTauriMock({
    settings: { ...baseSettings, ...options.settings },
    handlers: { ...sessions.handlers, ...study.handlers },
  });
  const user = userEvent.setup();
  const view = render(<App />);
  return { user, mock, sessions, study, view };
}

const sideButton = (name: RegExp) => within(screen.getByRole('navigation', { name: 'メイン' })).getByRole('button', { name });
const sideCount = (name: RegExp) => sideButton(name).querySelector('.count')?.textContent ?? null;

async function loaded(count: string | null = '5') {
  await screen.findByRole('navigation', { name: '半荘の一覧' });
  await waitFor(() => expect(sideCount(/^今日の出題/)).toBe(count), LOAD);
}

async function openReplay(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: 'この半荘を通して見る' }));
  await screen.findByRole('region', { name: '半荘を進める' });
}

const title = () => screen.getByRole('heading', { level: 1 }).textContent ?? '';
const pos = () => (document.getElementById('pos')?.textContent ?? '').replace(/\s+/g, ' ').trim();
const answeringState = () => document.querySelector('.qz')?.getAttribute('data-state');

function press(init: { code: string; key?: string; shiftKey?: boolean }) {
  const target = document.activeElement ?? document.body;
  act(() => {
    fireEvent.keyDown(target, { key: init.key ?? init.code, ...init });
  });
}

/** 位置の帯の、手 `g` の位置を押す（試験の jsdom は寸法が無いので、帯の幅を 288px・左端 0 とし、手の番号をそのまま x 座標にする。全 289 手）。 */
function clickStrip(g: number) {
  const track = screen.getByRole('slider', { name: '半荘の中の位置（左右の矢印で1手ずつ）' });
  vi.spyOn(track, 'getBoundingClientRect').mockReturnValue({
    left: 0,
    top: 0,
    right: 288,
    bottom: 26,
    width: 288,
    height: 26,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  });
  act(() => {
    fireEvent.pointerDown(track, { button: 0, clientX: g, pointerId: 1 });
  });
  act(() => {
    fireEvent.pointerUp(track, { pointerId: 1 });
  });
}

describe('E-67 位置の帯・局の移動で着く手は、自分の判断の手', () => {
  it('試験のデータの確認: FX-4 は 289 手で、盤面を見ているだけの自分の打牌の判断と、打牌以外の判断（鳴きなど）がある', () => {
    expect(timeline.steps).toHaveLength(289);
    expect(browseDiscard.length).toBeGreaterThan(5);
    expect(browseOther.length).toBeGreaterThan(0);
  });

  it('位置の帯を押すと、押した手以後の、同じ局の最初の自分の判断の手へ。判断の手を押せば、その手。局の最後の判断より後ろ（局の終わり）を押せば、その局の最後の判断', async () => {
    const { user } = setup();
    await loaded();
    await openReplay(user);
    const kyoku1 = timeline.kyokus[1]!;
    // 局の頭（配牌）を押す: その局の最初の自分の判断
    clickStrip(kyoku1.first);
    expect(title()).toBe(titleAt(kyokuEntryStep(timeline, 1)!));
    expect(pos()).toBe(posAt(kyokuEntryStep(timeline, 1)!));
    expect(document.querySelector('.now-d')?.textContent).toMatch(/^自分の判断の場面です（/);
    // 判断の無い手（自分の打牌の次の手など）を押す: 次の自分の判断
    const between = stops.find((g) => g > kyoku1.first + 3 && timeline.steps[g + 1]!.decision === null && timeline.steps[g + 1]!.kyokuPosition === 1)! + 1;
    expect(timeline.steps[between]!.decision).toBeNull();
    clickStrip(between);
    expect(pos()).toBe(posAt(stripLandingStep(timeline, between)));
    expect(timeline.steps[stripLandingStep(timeline, between)]!.decision).not.toBeNull();
    expect(stripLandingStep(timeline, between)).toBeGreaterThan(between);
    // 判断の手を押す: その手
    const own = stops.find((g) => g > between && timeline.steps[g]!.kyokuPosition === 1)!;
    clickStrip(own);
    expect(pos()).toBe(posAt(own));
    // 局の終わりの手を押す: その局の最後の自分の判断（次の局へは行かない）
    clickStrip(kyoku1.last);
    const lastOwn = [...kyoku1.steps].reverse().find((step) => step.decision !== null)!.index;
    expect(pos()).toBe(posAt(lastOwn));
    expect(title()).toBe(titleAt(lastOwn));
  });

  it('局の選択・前の局・次の局・Shift+← →: どれも、着いた手は自分の判断の手（手牌が出る）', async () => {
    const { user } = setup();
    await loaded();
    await openReplay(user);
    await user.click(screen.getByRole('button', { name: /^局を選ぶ/ }));
    await user.click(screen.getByRole('menuitemradio', { name: /^東3局(?!\d)/ }));
    expect(pos()).toBe(posAt(kyokuEntryStep(timeline, 3)!));
    expect(document.querySelector('.now-d')).not.toBeNull();
    await user.click(screen.getByRole('button', { name: '前の局' }));
    expect(pos()).toBe(posAt(kyokuEntryStep(timeline, 2)!));
    await user.click(screen.getByRole('button', { name: '次の局' }));
    expect(pos()).toBe(posAt(kyokuEntryStep(timeline, 3)!));
    press({ code: 'ArrowRight', key: 'ArrowRight', shiftKey: true });
    expect(pos()).toBe(posAt(kyokuEntryStep(timeline, 4)!));
    expect(document.querySelectorAll('.hand .slot').length).toBeGreaterThanOrEqual(13);
    press({ code: 'ArrowLeft', key: 'ArrowLeft', shiftKey: true });
    expect(pos()).toBe(posAt(kyokuEntryStep(timeline, 3)!));
  });
});

describe('U-64 操作の段の 1 段目', () => {
  it('悪手と迷いの前後は 1 段目にある（印・数・前・次とあとの数）。次へのボタンの名前は、あとの数を含む。位置の帯は 2 段目', async () => {
    const { user } = setup();
    await loaded();
    await openReplay(user);
    const row = document.querySelector('.pb-row.top') as HTMLElement;
    const groups = [...row.querySelectorAll<HTMLElement>('.pb-jumps .jump')];
    expect(groups.map((group) => group.getAttribute('data-kind'))).toEqual(['mismatch', 'doubt']);
    const mismatch = within(groups[0]!);
    expect(groups[0]).toHaveTextContent('悪手 5か所');
    expect(mismatch.getByRole('button', { name: '前の悪手へ' })).toBeDisabled();
    expect(mismatch.getByRole('button', { name: /^次の悪手へ\s*あと\s*5\s*か所$/ }).querySelector('.jc')?.textContent).toBe('5');
    expect(within(groups[1]!).getByRole('button', { name: '細かいミスだけ' })).toHaveAttribute('aria-pressed', 'false');
    // 1 段目の並び（Tab の順）: 見出し → 局の選択 → 進める・戻る → 悪手 → 迷い → キー
    const order = [...row.querySelectorAll('h1, button, a, [role="slider"]')].map((el) => el.getAttribute('aria-label') ?? el.textContent);
    expect(order[0]).toBe('東1局 配牌');
    expect(order[1]).toMatch(/^局を選ぶ/);
    expect(order.slice(2, 8)).toEqual(['前の局', '前の判断', '1手戻る', '1手進む', '次の判断', '次の局']);
    expect(order.slice(8, 14).map((name) => name?.replace(/\s+/g, ''))).toEqual([
      '前の悪手へ',
      '次の悪手へあと5か所',
      '前の迷いへ',
      '次の迷いへあと6か所',
      '細かいミスだけ',
      'キーの一覧と割り当て',
    ]);
    // 位置の帯（スライダー）は、1 段目の外（2 段目）
    expect(row.querySelector('[role="slider"]')).toBeNull();
    expect(screen.getByRole('slider', { name: '半荘の中の位置（左右の矢印で1手ずつ）' }).closest('.pbar')).toBe(row.closest('.pbar'));
    // 悪手の場面へ飛ぶと、見出しと「手 n / m」が変わる
    await user.click(mismatch.getByRole('button', { name: /^次の悪手へ/ }));
    expect(title()).toMatch(/^東2局 11巡目$/);
  });

  it('文字を残すのは前の判断・次の判断だけ（ほかのボタンの文字は、狭い幅でアイコンだけにする対象の .lbl。前の判断・次の判断の .lbl は .keep）', async () => {
    const { user } = setup();
    await loaded();
    await openReplay(user);
    const steps = screen.getByRole('group', { name: '進める・戻る' });
    const keep = [...steps.querySelectorAll('.lbl.keep')].map((el) => el.textContent);
    const plain = [...steps.querySelectorAll('.lbl:not(.keep)')].map((el) => el.textContent);
    expect(keep).toEqual(['前の判断', '次の判断']);
    expect(plain).toEqual(['前の局', '1手', '1手', '次の局']);
  });

  it('本場のある局の見出し: 太字の側は本場を付けず、静かな側に「1本場・残り N 枚」', async () => {
    const { user } = setup();
    await loaded();
    await openReplay(user);
    await user.click(screen.getByRole('button', { name: /^局を選ぶ/ }));
    await user.click(screen.getByRole('menuitemradio', { name: /^東3局1本場/ }));
    const g = kyokuEntryStep(timeline, 4)!;
    expect(title()).toBe(titleAt(g));
    expect(title()).toMatch(/^東3局 \d+巡目$/);
    expect(document.querySelector('.pb-sub')?.textContent).toBe(`1本場・残り${timeline.steps[g]!.board.tilesLeft}枚`);
    // 操作の段の見出し以外に、ページの大きな見出し（header.head）も、卓の上の局・本場・残りの 1 行（info-strip）も無い
    expect(document.querySelectorAll('h1')).toHaveLength(1);
    expect(document.querySelector('header.head')).toBeNull();
    expect(document.querySelector('.info-strip')).toBeNull();
  });
});

describe('U-66 AI の評価を隠す（答える場面でない手）', () => {
  const band = () => screen.queryByRole('button', { name: 'AI の評価を隠す' });
  const showButton = () => screen.queryByRole('button', { name: 'AI の評価を出す' });
  const bars = () => document.querySelectorAll('.hand [data-ai="bar"]');

  it('自分の打牌の判断の手（答える場面でない）: 棒の帯が「AI の評価を隠す」ボタン。押すと棒が消え、帯の高さはそのまま、点線と「AI の評価を出す」が出る。押すと戻る', async () => {
    const { user } = setup();
    await loaded();
    await openReplay(user);
    clickStrip(browseDiscard[0]!);
    expect(answeringState()).toBe('browse');
    expect(bars().length).toBeGreaterThanOrEqual(13);
    expect(band()).not.toBeNull();
    expect(showButton()).toBeNull();
    // 帯のボタンは、手牌（inert）の外にある
    expect(band()!.closest('[inert]')).toBeNull();
    await user.click(band()!);
    expect(bars()).toHaveLength(0);
    expect(document.querySelector('[data-ai="bars-list"]')).toBeNull();
    expect(band()).toBeNull();
    expect(showButton()).not.toBeNull();
    expect(showButton()!.closest('.ai-band.is-off')).not.toBeNull();
    expect(window.localStorage.getItem(AI_HIDDEN_KEY)).toBe('1');
    // 帯は同じ場所（手牌と同じ列の最初の子の位置）のまま: 手牌は残る
    expect(document.querySelectorAll('.hand .slot').length).toBeGreaterThanOrEqual(13);
    await user.click(showButton()!);
    expect(bars().length).toBeGreaterThanOrEqual(13);
    expect(band()).not.toBeNull();
    expect(window.localStorage.getItem(AI_HIDDEN_KEY)).toBe('0');
  });

  it('隠した状態は、手を進めても、別の判断の手へ飛んでも残る。棒の出ない手（ほかの人の打牌）には、帯のボタンも「出す」も出ない', async () => {
    const { user } = setup();
    await loaded();
    await openReplay(user);
    clickStrip(browseDiscard[0]!);
    await user.click(band()!);
    // 1 手進む（判断の無い手）: 棒も帯のボタンも、「出す」も無い
    press({ code: 'Period', key: '.' });
    expect(timeline.steps[browseDiscard[0]! + 1]!.decision).toBeNull();
    expect(band()).toBeNull();
    expect(showButton()).toBeNull();
    expect(bars()).toHaveLength(0);
    // 別の盤面を見ているだけの打牌の判断: 隠したまま
    clickStrip(browseDiscard[2]!);
    expect(answeringState()).toBe('browse');
    expect(bars()).toHaveLength(0);
    expect(showButton()).not.toBeNull();
    expect(window.localStorage.getItem(AI_HIDDEN_KEY)).toBe('1');
  });

  it('画面を開き直しても残る（保存した状態から始まる）。開き直した最初の判断の手でも、隠れている', async () => {
    window.localStorage.setItem(AI_HIDDEN_KEY, '1');
    const { user } = setup();
    await loaded();
    await openReplay(user);
    clickStrip(browseDiscard[0]!);
    expect(bars()).toHaveLength(0);
    expect(showButton()).not.toBeNull();
    expect(band()).toBeNull();
  });
});

describe('U-66 AI の評価を隠す: 右の欄・キー・答える場面', () => {
  it('打牌以外の判断の手: 隠している間は、一覧の代わりに「AI の評価を隠しています。」と「出す」。「出す」を押すと一覧が戻る', async () => {
    window.localStorage.setItem(AI_HIDDEN_KEY, '1');
    const { user } = setup();
    await loaded();
    await openReplay(user);
    clickStrip(browseOther[0]!);
    expect(answeringState()).toBe('browse');
    expect(document.querySelector('[data-ai="eval"]')).toBeNull();
    const note = document.querySelector('.ai-off-note') as HTMLElement;
    expect(note).toHaveTextContent('AI の評価を隠しています。');
    await user.click(within(note).getByRole('button', { name: '出す' }));
    expect(document.querySelector('.ai-off-note')).toBeNull();
    expect(document.querySelectorAll('[data-ai="eval"] [data-ai="candidate"]').length).toBeGreaterThanOrEqual(2);
    expect(window.localStorage.getItem(AI_HIDDEN_KEY)).toBe('0');
  });

  it('キーの割り当て: 「AI の評価の表示」は既定のキー無し。割り当てたキーで切り替わる（押しっぱなしの繰り返しでは切り替わらない）。答える場面では何も変えない', async () => {
    const { user } = setup({ settings: { replay_keys: { ...defaultReplayKeys(), toggle_ai: 'KeyA' } } });
    await loaded();
    await openReplay(user);
    clickStrip(browseDiscard[0]!);
    expect(document.querySelectorAll('.hand [data-ai="bar"]').length).toBeGreaterThanOrEqual(13);
    press({ code: 'KeyA', key: 'a' });
    expect(document.querySelectorAll('.hand [data-ai="bar"]')).toHaveLength(0);
    expect(window.localStorage.getItem(AI_HIDDEN_KEY)).toBe('1');
    act(() => {
      fireEvent.keyDown(document.activeElement ?? document.body, { code: 'KeyA', key: 'a', repeat: true });
    });
    expect(window.localStorage.getItem(AI_HIDDEN_KEY)).toBe('1');
    press({ code: 'KeyA', key: 'a' });
    expect(document.querySelectorAll('.hand [data-ai="bar"]').length).toBeGreaterThanOrEqual(13);
    // 答える場面（迷い3）: キーを押しても、状態は変わらない
    await user.click(document.querySelector('.pin[data-key="k1h1e7"]') as HTMLElement);
    expect(answeringState()).toBe('answering');
    press({ code: 'KeyA', key: 'a' });
    expect(window.localStorage.getItem(AI_HIDDEN_KEY)).toBe('0');
  });

  it('キーの一覧に「AI の評価の表示」が出て、割り当てられる（既定は「なし」）', async () => {
    const { user } = setup();
    await loaded();
    await openReplay(user);
    await user.click(screen.getByRole('button', { name: 'キーの一覧と割り当て' }));
    const dialog = screen.getByRole('dialog', { name: 'キーの一覧と割り当て' });
    const row = within(dialog).getByText('AI の評価の表示', { selector: '.kp-name' }).closest('li') as HTMLElement;
    expect(row.querySelector('.kp-key')?.textContent).toBe('なし');
    expect(within(dialog).getByRole('button', { name: 'AI の評価の表示のキーを変更' })).toBeInTheDocument();
  });

  it('答える場面と答え合わせは今までどおり: 隠していても、答え合わせのあとの棒は出て、帯のボタンは無い。答える前は、棒も帯のボタンも無い', async () => {
    window.localStorage.setItem(AI_HIDDEN_KEY, '1');
    const { user } = setup();
    await loaded();
    await user.click(await screen.findByRole('button', { name: 'この局面を解く（迷い3）' }));
    await screen.findByLabelText('理由（1行）');
    expect(answeringState()).toBe('answering');
    expect(document.querySelector('.ai-band')).toBeNull();
    expect(document.querySelector('[data-ai]')).toBeNull();
    await user.click(screen.getAllByRole('button', { name: /を切る$/ })[5] as HTMLElement);
    await user.type(screen.getByLabelText('理由（1行）'), '形を崩さないほうを残す');
    await user.click(screen.getByRole('button', { name: '答え合わせ' }));
    await revealed();
    expect(document.querySelectorAll('.hand [data-ai="bar"]').length).toBeGreaterThanOrEqual(13);
    expect(document.querySelector('.ai-band')).toBeNull();
    expect(screen.queryByRole('button', { name: 'AI の評価を出す' })).toBeNull();
    expect(window.localStorage.getItem(AI_HIDDEN_KEY)).toBe('1');
  });
});
