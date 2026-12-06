/**
 * R19 「Epsilon を主にする」設定（`main_ai = "epsilon"`。docs/epsilon-ui.md の 10 章）の、答え合わせ。固定データの判断と、本物の Epsilon の結果で確かめる:
 * 判定（保存する正誤・一発正解の間隔・正解の一言・僅差の一言）を Epsilon の評価で決めること、結果が無い半荘は Mortal のままで静かな一言を出すこと、
 * 設定を替える前に判定した答えに「どちらの AI で判定したか」を出すこと、Epsilon の一覧が Mortal の一覧の前に出ること。
 * 既定（Mortal）のときの画面が変わらないことは、既存の試験（`QuizScreen.test.tsx` ほか）がそのまま確かめる。
 */
import {
  actualChoice,
  alignEpsilon,
  closeCallRatioOf,
  createEpsilonMain,
  isCloseCall,
  isCorrectChoice,
  keyOfDecision,
  readEpsilonResultText,
  scheduleFirstReview,
  topChoice,
  type Decision,
  type QuizChoice,
} from '@jantama/engine';
import { cleanup, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { epsilonTextOf } from '../../../tests/epsilon-fixtures';
import { answerRow } from '../../../tests/fake-study';
import { revealed } from '../../../tests/reveal';
import { game, renderQuiz } from '../../../tests/study-harness';
import { installTauriMock } from '../../../tests/tauri-mock';
import type { ReportKey } from '../../../tests/fake-sessions';
import { mainStateOf, type EpsilonMainState } from './epsilonMainStore';
import { JUDGE_NOTE_TEXT, judgedByText } from './AnswerPanel';
import { formatProbability } from './reveal';
import { tileName } from './tiles';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), convertFileSrc: (path: string) => path }));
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

const stored = (report: ReportKey) => ({ fileName: 'epsilon-prism@v760.json.gz', text: epsilonTextOf(report) });

/** 半荘の Epsilon の判定の状態（結果が読めたとき）。 */
function readyState(report: ReportKey): Extract<EpsilonMainState, { status: 'ready' }> {
  const state = mainStateOf(game(report), stored(report));
  if (state.status !== 'ready') throw new Error('Epsilon の結果を読めません');
  return state;
}

/** 判断を、Epsilon で読んだ形にする。 */
function epsilonOf(report: ReportKey, decision: Decision) {
  const read = readEpsilonResultText(epsilonTextOf(report));
  if (!read.ok) throw new Error(read.error.message);
  const view = createEpsilonMain(alignEpsilon(game(report), read.value))(decision);
  if (view === null) throw new Error('Epsilon の評価が当てはまりません');
  return view;
}

/** 実戦の手への判定が、Mortal と Epsilon で割れる、打牌の判断（`mortal` は Mortal の判定）。 */
function splitDecision(report: ReportKey, mortal: boolean): Decision {
  const found = game(report).decisions.find((decision) => {
    if (decision.kind !== 'discard') return false;
    const choice = actualChoice(decision);
    return isCorrectChoice(decision, choice) === mortal && isCorrectChoice(epsilonOf(report, decision).decision, choice) === !mortal;
  });
  if (found === undefined) throw new Error(`判定が割れる判断が無い: ${report} ${String(mortal)}`);
  return found;
}

const submit = () => screen.getByRole('button', { name: '答え合わせ' });
const reasonBox = () => screen.getByLabelText('理由（1行）');
const verdict = () => document.querySelector('[data-ai="verdict"]') as HTMLElement;
const noteOf = (name: string) => verdict().querySelector(`[data-note="${name}"]`)?.textContent ?? null;

/** 実戦と同じ打牌の答えを選んで、答え合わせまで進める。 */
async function answerWith(user: ReturnType<typeof renderQuiz>['user'], choice: QuizChoice) {
  if (choice.type !== 'dahai') throw new Error('打牌の答えだけ');
  const buttons = screen.getAllByRole('button', { name: /を切る$/ });
  const name = tileName(choice.tile);
  const button = buttons.find((item) => (item.getAttribute('aria-label') ?? '').startsWith(name));
  if (button === undefined) throw new Error(`手牌に ${choice.tile} が無い`);
  await user.click(button);
  await user.type(reasonBox(), '試験');
  await user.click(submit());
  await revealed();
}

describe('R19 Epsilon を主にする: 答え合わせの判定は Epsilon の評価で決まる', () => {
  it('Mortal は正解・Epsilon は不正解になる実戦の手: 保存する正誤は不正解。判定の一言は Epsilon の1位と、その半分の確率で言う', async () => {
    installTauriMock({ handlers: { read_epsilon_result: () => stored('fx4') } });
    const decision = splitDecision('fx4', true);
    const { user, probe } = renderQuiz({ report: 'fx4', find: (d) => d.index === decision.index, main: { ai: 'epsilon', state: readyState('fx4') } });
    await answerWith(user, actualChoice(decision));
    expect(probe.recorded).toHaveLength(1);
    expect(probe.recorded[0]?.correct).toBe(false);
    expect(verdict()).toHaveAttribute('data-result', 'ng');
    // 一言は、Epsilon の値: 1位の手と確率、その半分
    const view = epsilonOf('fx4', decision);
    const best = view.judgement.candidates[0];
    const text = verdict().querySelector('.v-text')?.textContent ?? '';
    expect(text).toContain(`Epsilon が ${formatProbability(view.actualProbability)} の確率で選ぶ手です`);
    expect(text).toContain('正解は、Epsilon の1位（打');
    expect(text).toContain(formatProbability((best as { prob: number }).prob));
    expect(text).toContain(`その半分の ${formatProbability((best as { prob: number }).prob / 2)} 以上の手`);
    expect(text).not.toContain('AI の1位');
    // 設定が Epsilon で、結果があり、評価も当てはまるので、「Mortal で判定しました」は出さない
    expect(noteOf('judge-fallback')).toBeNull();
    expect(noteOf('judged-by')).toBeNull();
  });

  it('同じ判断を、既定（Mortal）で答えると正解（いままでの判定）。判定の一言は「AI の1位」のまま', async () => {
    const decision = splitDecision('fx4', true);
    const { user, probe } = renderQuiz({ report: 'fx4', find: (d) => d.index === decision.index });
    await answerWith(user, actualChoice(decision));
    expect(probe.recorded[0]?.correct).toBe(true);
    expect(verdict()).toHaveAttribute('data-result', 'ok');
    expect(verdict().querySelector('.v-text')?.textContent).toMatch(/AI が .* の確率で選ぶ手です/);
    expect(verdict().querySelector('.v-text')?.textContent).not.toContain('Epsilon');
    expect(verdict().querySelector('[data-note]')).toBeNull();
  });

  it('Mortal は不正解・Epsilon は正解になる実戦の手: 保存する正誤は正解', async () => {
    installTauriMock({ handlers: { read_epsilon_result: () => stored('fx4') } });
    const decision = splitDecision('fx4', false);
    const { user, probe } = renderQuiz({ report: 'fx4', find: (d) => d.index === decision.index, main: { ai: 'epsilon', state: readyState('fx4') } });
    await answerWith(user, actualChoice(decision));
    expect(probe.recorded[0]?.correct).toBe(true);
    expect(verdict()).toHaveAttribute('data-result', 'ok');
  });

  it('一発正解（E-57）の「AI の1位と同じ」は Epsilon の1位: Epsilon の1位を一発で答えると 1 日を飛ばす。Mortal の1位でも Epsilon の1位でなければ飛ばさない', async () => {
    installTauriMock({ handlers: { read_epsilon_result: () => stored('fx4') } });
    // Mortal の1位と Epsilon の1位が違う打牌の判断
    const decision = game('fx4').decisions.find((d) => {
      if (d.kind !== 'discard') return false;
      const mortalTop = topChoice(d);
      const epsilonTop = topChoice(epsilonOf('fx4', d).decision);
      return mortalTop?.type === 'dahai' && epsilonTop?.type === 'dahai' && mortalTop.tile.replace('r', '') !== epsilonTop.tile.replace('r', '');
    });
    expect(decision).toBeDefined();
    const target = decision as Decision;
    const epsilonTop = topChoice(epsilonOf('fx4', target).decision) as QuizChoice;
    const first = renderQuiz({ report: 'fx4', find: (d) => d.index === target.index, main: { ai: 'epsilon', state: readyState('fx4') } });
    await answerWith(first.user, epsilonTop);
    expect(first.probe.recorded[0]?.correct).toBe(true);
    expect(first.probe.recorded[0]?.interval_days).toBe(scheduleFirstReview('2026-10-09', true).intervalDays);
    expect(first.probe.recorded[0]?.interval_days).toBeGreaterThan(1);
    cleanup();
    // 同じ判断を、既定（Mortal）で Epsilon の1位と同じ手を答えると、Mortal の1位ではないので、飛ばさない
    const second = renderQuiz({ report: 'fx4', find: (d) => d.index === target.index });
    await answerWith(second.user, epsilonTop);
    expect(second.probe.recorded[0]?.interval_days).toBe(scheduleFirstReview('2026-10-09', false).intervalDays);
  });
});

describe('R19 Epsilon を主にする: Epsilon の結果が無いとき・評価が当てはまらないとき', () => {
  it('結果が無い半荘: Mortal で判定し（いままでと同じ正誤）、静かな一言を 1 つ出す', async () => {
    installTauriMock({ handlers: { read_epsilon_result: () => null } });
    const decision = splitDecision('fx4', true);
    const { user, probe } = renderQuiz({ report: 'fx4', find: (d) => d.index === decision.index, main: { ai: 'epsilon' } });
    await answerWith(user, actualChoice(decision));
    expect(probe.recorded[0]?.correct).toBe(true);
    expect(noteOf('judge-fallback')).toBe('この半荘は Epsilon の結果が無いので、Mortal で判定しました');
    expect(JUDGE_NOTE_TEXT['no-result']).toBe('この半荘は Epsilon の結果が無いので、Mortal で判定しました');
    expect(verdict().querySelector('.v-text')?.textContent).toMatch(/AI の1位/);
    expect(verdict().querySelector('.v-text')?.textContent).not.toMatch(/Epsilon の1位/);
    expect(document.querySelectorAll('[data-note="judge-fallback"]')).toHaveLength(1);
  });

  it('既定（Mortal）では、その一言を出さない', async () => {
    installTauriMock({ handlers: { read_epsilon_result: () => null } });
    const decision = splitDecision('fx4', true);
    const { user } = renderQuiz({ report: 'fx4', find: (d) => d.index === decision.index });
    await answerWith(user, actualChoice(decision));
    expect(document.querySelector('[data-note]')).toBeNull();
  });

  it('結果はあるが、この判断に評価が当てはまらない: Mortal で判定し、判断のほうの一言を出す', async () => {
    installTauriMock({ handlers: { read_epsilon_result: () => stored('fx4') } });
    const decision = splitDecision('fx4', true);
    // 当てはめに、この判断の評価が無い状態（別の判断だけを持つ判定の関数）
    const state: EpsilonMainState = { status: 'ready', judge: () => null, fileName: 'epsilon-prism@v760.json.gz' };
    const { user, probe } = renderQuiz({ report: 'fx4', find: (d) => d.index === decision.index, main: { ai: 'epsilon', state } });
    await answerWith(user, actualChoice(decision));
    expect(probe.recorded[0]?.correct).toBe(true);
    expect(noteOf('judge-fallback')).toBe('この局面は Epsilon の評価が無いので、Mortal で判定しました');
  });
});

describe('R19 Epsilon を主にする: 設定を替える前に判定した答えは、どちらの AI で判定したかを言う', () => {
  it('Epsilon を主にして、Mortal が判定した答え（Mortal は正解・Epsilon は不正解）を開く: 保存してある正解のまま。「Mortal で判定しました」', async () => {
    installTauriMock({ handlers: { read_epsilon_result: () => stored('fx4') } });
    const decision = splitDecision('fx4', true);
    const existing = answerRow({ id: 7, session_id: 'sess', decision_key: keyOfDecision(decision), choice: actualChoice(decision), correct: true });
    renderQuiz({ report: 'fx4', find: (d) => d.index === decision.index, existing, main: { ai: 'epsilon', state: readyState('fx4') } });
    await revealed();
    expect(verdict()).toHaveAttribute('data-result', 'ok');
    expect(noteOf('judged-by')).toBe(judgedByText('mortal'));
    expect(judgedByText('mortal')).toBe('この答えは、Mortal で判定しました');
  });

  it('既定（Mortal）に戻して、Epsilon が判定した答え（Epsilon は不正解・Mortal は正解）を開く: 保存してある不正解のまま。「Epsilon で判定しました」', async () => {
    installTauriMock({ handlers: { read_epsilon_result: () => stored('fx4') } });
    const decision = splitDecision('fx4', true);
    const existing = answerRow({ id: 7, session_id: 'sess', decision_key: keyOfDecision(decision), choice: actualChoice(decision), correct: false });
    renderQuiz({ report: 'fx4', find: (d) => d.index === decision.index, existing });
    await revealed();
    await screen.findByText(judgedByText('epsilon'));
    expect(verdict()).toHaveAttribute('data-result', 'ng');
    expect(judgedByText('epsilon')).toBe('この答えは、Epsilon で判定しました');
  });

  it('判定が同じなら（どちらの AI でも正解）、何も言わない', async () => {
    installTauriMock({ handlers: { read_epsilon_result: () => stored('fx4') } });
    const decision = game('fx4').decisions.find(
      (d) => d.kind === 'discard' && isCorrectChoice(d, actualChoice(d)) && isCorrectChoice(epsilonOf('fx4', d).decision, actualChoice(d)),
    ) as Decision;
    const existing = answerRow({ id: 7, session_id: 'sess', decision_key: keyOfDecision(decision), choice: actualChoice(decision), correct: true });
    renderQuiz({ report: 'fx4', find: (d) => d.index === decision.index, existing, main: { ai: 'epsilon', state: readyState('fx4') } });
    await revealed();
    expect(verdict().querySelector('[data-note]')).toBeNull();
  });
});

describe('R19 Epsilon を主にする: 僅差の局面と一覧の順', () => {
  it('僅差の局面の一言は、Epsilon の確率の比（Epsilon で僅差の判断に出る。Mortal で僅差でも、Epsilon で僅差でなければ出ない）', async () => {
    installTauriMock({ handlers: { read_epsilon_result: () => stored('fx4') } });
    const decision = game('fx4').decisions.find((d) => d.kind === 'discard' && isCloseCall(epsilonOf('fx4', d).decision, 0.25)) as Decision;
    expect(decision).toBeDefined();
    const expected = (closeCallRatioOf(epsilonOf('fx4', decision).decision) as number).toFixed(2);
    const existing = answerRow({ id: 7, session_id: 'sess', decision_key: keyOfDecision(decision), choice: actualChoice(decision), correct: true });
    renderQuiz({ report: 'fx4', find: (d) => d.index === decision.index, existing, main: { ai: 'epsilon', state: readyState('fx4') } });
    await revealed();
    expect(document.querySelector('[data-ai="close-call"]')?.textContent).toBe(`僅差の局面: 2位は1位の ${expected} 倍`);
  });

  it('Epsilon の一覧は、Mortal の一覧（鳴きの判断では右の欄にある）より前に出る。既定では、Mortal の一覧のあと', async () => {
    const decision = game('fx1a').decisions.find((d) => d.kind === 'call') as Decision;
    expect(decision).toBeDefined();
    const existing = answerRow({ id: 7, session_id: 'sess', decision_key: keyOfDecision(decision), choice: actualChoice(decision), correct: true });
    const position = (): number => {
      const mortal = document.querySelector('[data-ai="eval"]') as HTMLElement;
      const epsilon = document.querySelector('[data-ai="epsilon"]') as HTMLElement;
      expect(mortal).not.toBeNull();
      expect(epsilon).not.toBeNull();
      return mortal.compareDocumentPosition(epsilon);
    };
    installTauriMock({ handlers: { read_epsilon_result: () => stored('fx1a') } });
    renderQuiz({ report: 'fx1a', find: (d) => d.index === decision.index, existing, main: { ai: 'epsilon', state: readyState('fx1a') } });
    await revealed();
    await within(document.body).findByText(/Epsilon/, { selector: '[data-ai="epsilon"] *' });
    // Epsilon の一覧が前（Mortal の一覧は、Epsilon の一覧のあとにある）
    expect(position() & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
    cleanup();
    installTauriMock({ handlers: { read_epsilon_result: () => stored('fx1a') } });
    renderQuiz({ report: 'fx1a', find: (d) => d.index === decision.index, existing });
    await revealed();
    await within(document.body).findByText(/Epsilon/, { selector: '[data-ai="epsilon"] *' });
    expect(position() & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('2 つの AI の札は、Mortal の判定と Epsilon の判定を言う（Epsilon を主にしても、Mortal の判定を Mortal のものとして添える）', async () => {
    installTauriMock({ handlers: { read_epsilon_result: () => stored('fx4') } });
    const decision = splitDecision('fx4', true);
    const existing = answerRow({ id: 7, session_id: 'sess', decision_key: keyOfDecision(decision), choice: actualChoice(decision), correct: false });
    renderQuiz({ report: 'fx4', find: (d) => d.index === decision.index, existing, main: { ai: 'epsilon', state: readyState('fx4') } });
    await revealed();
    const tag = await screen.findByText('AIで判定が割れた');
    expect(tag).toBeInTheDocument();
    expect(document.querySelector('.eps-agree-note')?.textContent).toMatch(/^Mortal は正解・Epsilon は/);
  });
});
