/**
 * F26 Epsilon の評価の欄と、2 つの AI の判定の札（答え合わせのあとの答えの欄。docs/epsilon-ui.md の 3 章）。
 * 結果のコマンドの偽物の上で、FX-4・FX-5・FX-1 の固定データの判断を開き、札の 3 つの意味（割れたときの添え文を含む）・一覧の行（最善が先頭・名札・
 * 等級・損失）・リーチの判断の 2 行と宣言牌の候補・解析を待つ間の 1 行・答える前は何も無いことを確かめる。
 * Epsilon が使えないときの HTML が変わらないことは、`unavailable-quiz.test.tsx`。
 */
import { actualChoice, keyOfDecision, type Decision, type QuizChoice } from '@jantama/engine';
import { act, cleanup, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { epsilonTextOf } from '../../../tests/epsilon-fixtures';
import { answerRow } from '../../../tests/fake-study';
import type { ReportKey } from '../../../tests/fake-sessions';
import { revealed } from '../../../tests/reveal';
import { decisionOf, renderQuiz } from '../../../tests/study-harness';
import { installTauriMock } from '../../../tests/tauri-mock';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), convertFileSrc: (path: string) => path }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn() }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn() }));

afterEach(() => {
  cleanup();
});

const stored = (report: ReportKey) => ({ fileName: 'epsilon-prism@v760.json.gz', text: epsilonTextOf(report) });

interface Open {
  report: ReportKey;
  index: number;
  /** 自分の答え。無ければ実戦の手。 */
  choice?: QuizChoice;
  /** Mortal の判定（答え合わせの「正解」）。 */
  correct: boolean;
}

/** 答え合わせのあとの答えの欄を開く（保存してある答えを開く形。Epsilon の結果はあるものとして）。 */
async function openRevealed({ report, index, choice, correct }: Open): Promise<{ decision: Decision }> {
  installTauriMock({ handlers: { read_epsilon_result: () => stored(report) } });
  const decision = decisionOf(report, { find: (d) => d.index === index });
  const existing = answerRow({
    id: 7,
    session_id: 'sess',
    decision_key: keyOfDecision(decision),
    choice: choice ?? actualChoice(decision),
    correct,
  });
  renderQuiz({ report, find: (d) => d.index === index, existing });
  await revealed();
  return { decision };
}

const agree = (): HTMLElement | null => document.querySelector('[data-ai="epsilon-verdict"]');
const section = (): HTMLElement | null => document.querySelector('[data-ai="epsilon"]');
const rows = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('[data-ai="epsilon-row"]')];
const cells = (row: HTMLElement) => ({
  tags: row.querySelector('.btag')?.textContent ?? '',
  label: row.querySelector('.lab')?.textContent ?? '',
  alt: [...row.querySelectorAll('.lab img')].map((img) => img.getAttribute('alt') ?? ''),
  grade: row.querySelector('.eps-grade')?.textContent ?? '',
  loss: row.querySelector('.v')?.textContent ?? '',
});

describe('F26 2 つの AI の判定の札', () => {
  it('両AIとも正解: Mortal が正解、Epsilon が最善（FX-4 の判断 0: 打9m）。添え文は無い', async () => {
    await openRevealed({ report: 'fx4', index: 0, correct: true });
    expect(within(agree() as HTMLElement).getByText('両AIとも正解')).toBeInTheDocument();
    expect(agree()?.querySelector('.eps-agree-note')).toBeNull();
  });

  it('両AIとも不正解: Mortal が不正解、Epsilon が悪手（FX-4 の判断 13。損失 0.006）', async () => {
    await openRevealed({ report: 'fx4', index: 13, correct: false });
    expect(within(agree() as HTMLElement).getByText('両AIとも不正解')).toBeInTheDocument();
    expect(agree()?.querySelector('.eps-agree-note')).toBeNull();
  });

  it('AIで判定が割れた（Mortal は正解・Epsilon は悪手）。両方の判定を添える', async () => {
    await openRevealed({ report: 'fx4', index: 13, correct: true });
    expect(within(agree() as HTMLElement).getByText('AIで判定が割れた')).toBeInTheDocument();
    expect(agree()?.querySelector('.eps-agree-note')?.textContent).toBe('Mortal は正解・Epsilon は悪手');
  });

  it('割れた（Mortal は不正解・Epsilon はほぼ同等）。ほぼ同等は Epsilon の「正解」（FX-4 の判断 3。損失 0.0013）', async () => {
    await openRevealed({ report: 'fx4', index: 3, correct: false });
    expect(within(agree() as HTMLElement).getByText('AIで判定が割れた')).toBeInTheDocument();
    expect(agree()?.querySelector('.eps-agree-note')?.textContent).toBe('Mortal は不正解・Epsilon はほぼ同等');
  });

  it('割れた（Mortal は正解・Epsilon はやや損。FX-4 の判断 23。損失 0.0038）。やや損は「不正解」', async () => {
    await openRevealed({ report: 'fx4', index: 23, correct: true });
    expect(agree()?.querySelector('.eps-agree-note')?.textContent).toBe('Mortal は正解・Epsilon はやや損');
  });

  it('札は、判定の欄のすぐ下（判定の欄の中）にあり、説明のアイコンが付く。札は押せない（中立の .tag）', async () => {
    await openRevealed({ report: 'fx4', index: 0, correct: true });
    const verdict = document.querySelector('[data-ai="verdict"]') as HTMLElement;
    expect(verdict.contains(agree())).toBe(true);
    expect(agree()?.querySelector('.tag')?.tagName).toBe('SPAN');
    expect(within(agree() as HTMLElement).getByRole('button', { name: '2つのAIの判定の説明' })).toBeInTheDocument();
    const hint = document.getElementById(agree()?.querySelector('button')?.getAttribute('aria-describedby') ?? '') as HTMLElement;
    expect(hint.textContent).toMatch(/両AIとも正解/);
    expect(hint.textContent).toMatch(/最善かほぼ同等/);
  });

  it('自分の答えが Epsilon の候補に無い（当てはまらない）ときは、札を出さない。一覧は出る', async () => {
    // 手牌に無い牌を答えにした保存データ。候補の牌に当たらない
    const decision = decisionOf('fx4', { find: (d) => d.index === 0 });
    const held = new Set([...decision.board.hand, ...(decision.board.drawn === null ? [] : [decision.board.drawn])].map((tile) => tile.replace('r', '')));
    const absent = ['1m', '2m', '3m', '4m', '6m', '7m', '8m', '9m', '1p', '2p', '3p', '4p', '6p', '7p', '8p', '9p', 'E', 'S', 'W', 'N', 'P', 'F', 'C'].find((tile) => !held.has(tile));
    await openRevealed({ report: 'fx4', index: 0, choice: { type: 'dahai', tile: absent as never }, correct: true });
    expect(agree()).toBeNull();
    expect(section()).not.toBeNull();
    expect(rows().some((row) => cells(row).tags.includes('自分'))).toBe(false);
  });
});

describe('F26 「AIの評価（Epsilon）」の欄（打牌・鳴き・和了・カン）', () => {
  it('見出し。最善から並び、最善の行は損失 0・等級「最善」。損失は小さいほうから', async () => {
    await openRevealed({ report: 'fx4', index: 13, correct: false });
    expect(screen.getByRole('heading', { level: 2, name: 'AIの評価（Epsilon）' })).toBeInTheDocument();
    const list = rows().map(cells);
    expect(list[0]).toMatchObject({ grade: '最善', loss: '0' });
    expect(list[0]?.alt).toEqual(['三萬']);
    const losses = list.map((row) => (row.loss === '<0.001' ? 0.0005 : Number(row.loss)));
    expect(losses).toEqual([...losses].sort((a, b) => a - b));
    // 最大 5 行に、自分の答えと実戦の手が（5 行に入らなければ）足される。この判断は、自分の答え＝実戦の手
    expect(list.length).toBeLessThanOrEqual(6);
  });

  it('自分の答えが実戦の手のとき、名札は 1 行に「自分・実戦」。その行は、実戦の手の等級（悪手）と損失（0.006）', async () => {
    await openRevealed({ report: 'fx4', index: 13, correct: false });
    const mine = rows().filter((row) => cells(row).tags.includes('自分'));
    expect(mine).toHaveLength(1);
    expect(cells(mine[0] as HTMLElement)).toMatchObject({ tags: expect.stringMatching(/^自分・実戦/), grade: '悪手', loss: '0.006' });
    expect(cells(mine[0] as HTMLElement).alt).toEqual(['八萬']);
  });

  it('自分の答えが最善の手で、実戦と違うとき: 名札は別の行に付く（自分は最善の行、実戦は実戦の手の行）', async () => {
    await openRevealed({ report: 'fx4', index: 13, choice: { type: 'dahai', tile: '3m' }, correct: true });
    const list = rows().map(cells);
    expect(list[0]?.tags).toContain('自分');
    expect(list[0]?.grade).toBe('最善');
    const actual = list.filter((row) => row.tags.includes('実戦'));
    expect(actual).toHaveLength(1);
    expect(actual[0]).toMatchObject({ grade: '悪手', loss: '0.006' });
    expect(within(agree() as HTMLElement).getByText('両AIとも正解')).toBeInTheDocument();
  });

  it('Mortal の 1 位の行には「Mortal」の名札（一覧に出るとき）', async () => {
    // FX-4 の判断 3: Mortal の 1 位は打北（F）、Epsilon の最善は 5p。一覧に Mortal の名札がある
    await openRevealed({ report: 'fx4', index: 3, correct: true });
    const tagged = rows().filter((row) => cells(row).tags.includes('Mortal'));
    expect(tagged).toHaveLength(1);
    expect(cells(tagged[0] as HTMLElement).alt).toEqual(['發']);
  });

  it('鳴きの判断: ボタンの名前と牌（ポン）。候補は 2 つ（ポンとスルー）', async () => {
    await openRevealed({ report: 'fx4', index: 2, correct: true });
    const list = rows().map(cells);
    expect(list.map((row) => row.label.replace(/\s/g, ''))).toContain('ポン');
    expect(list.length).toBe(2);
    expect(list[0]).toMatchObject({ grade: '最善', loss: '0' });
    expect(list.find((row) => row.label.startsWith('ポン'))?.tags).toContain('自分');
  });

  it('見送り（スルー）: 「スルー」の行に名札', async () => {
    await openRevealed({ report: 'fx4', index: 26, correct: true });
    const list = rows().map(cells);
    expect(list.find((row) => row.label === 'スルー')?.tags).toContain('自分');
  });

  it('和了の判断（ロン・ツモ）: 「ツモ」か「ロン」の名前', async () => {
    await openRevealed({ report: 'fx4', index: 47, correct: true });
    expect(rows().map((row) => cells(row).label).some((label) => label === 'ツモ' || label === 'ロン')).toBe(true);
  });

  it('カンの判断: 「カン」の名前の行がある（FX-5 の判断 0）', async () => {
    await openRevealed({ report: 'fx5', index: 0, correct: true });
    expect(rows().map((row) => cells(row).label.replace(/\s/g, '')).some((label) => label.startsWith('カン'))).toBe(true);
  });

  it('等級は文字で読める（色だけにしない）。損失の数字は等幅の列', async () => {
    await openRevealed({ report: 'fx4', index: 13, correct: false });
    for (const row of rows()) {
      const { grade, loss } = cells(row);
      expect(['最善', 'ほぼ同等', 'やや損', '悪手']).toContain(grade);
      expect(loss).toMatch(/^(0|<0\.001|\d\.\d{3})$/);
    }
  });

  it('Epsilon の情報を持つ要素は、どれも data-ai を持つ（欄・行・札）', async () => {
    await openRevealed({ report: 'fx4', index: 13, correct: false });
    const root = section() as HTMLElement;
    expect(root.querySelectorAll('li.eps-row:not([data-ai])')).toHaveLength(0);
    expect(agree()?.getAttribute('data-ai')).toBe('epsilon-verdict');
  });
});

describe('F26 リーチの判断', () => {
  it('「リーチ」「ダマ」の 2 行。名札は、自分・実戦・Mortal が側ごとに付く', async () => {
    // 実戦でリーチを宣言した判断（FX-5）。自分の答えは、リーチ（宣言牌つき）
    const decision = decisionOf('fx5', { find: (d) => d.kind === 'riichi' && d.declaration !== undefined });
    await openRevealed({ report: 'fx5', index: decision.index, correct: true });
    const list = rows().map(cells);
    const sides = list.filter((row) => row.label === 'リーチ' || row.label === 'ダマ');
    expect(sides.map((row) => row.label)).toEqual(['リーチ', 'ダマ']);
    expect(sides.find((row) => row.label === 'リーチ')?.tags).toContain('自分');
    expect(sides.find((row) => row.label === 'リーチ')?.tags).toContain('実戦');
  });

  it('実戦でリーチを宣言した判断だけ、「リーチしたときの宣言牌の候補」の一覧が続く（宣言牌が自分の答え・実戦の名札）', async () => {
    const decision = decisionOf('fx5', { find: (d) => d.kind === 'riichi' && d.declaration !== undefined });
    await openRevealed({ report: 'fx5', index: decision.index, correct: true });
    expect(within(section() as HTMLElement).getByText('リーチしたときの宣言牌の候補')).toBeInTheDocument();
    const all = rows().map(cells);
    const tiles = all.filter((row) => row.alt.length === 1);
    expect(tiles.length).toBeGreaterThan(0);
    expect(tiles.some((row) => row.tags.includes('実戦'))).toBe(true);
  });

  it('リーチしなかった判断（ダマ）は、宣言牌の候補が無い', async () => {
    const decision = decisionOf('fx1a', { find: (d) => d.kind === 'riichi' && d.declaration === undefined });
    await openRevealed({ report: 'fx1a', index: decision.index, correct: true });
    expect(within(section() as HTMLElement).queryByText('リーチしたときの宣言牌の候補')).toBeNull();
    expect(rows().map((row) => cells(row).label).filter((label) => label === 'リーチ' || label === 'ダマ').length).toBeGreaterThanOrEqual(1);
  });
});

describe('F26 解析を待つ間・結果が無いとき・答える前', () => {
  it('結果が無く、解析を待っている間は、欄の代わりに静かな 1 行（3/12）。札も行も無い', async () => {
    const mock = installTauriMock({ handlers: { read_epsilon_result: () => null } });
    const decision = decisionOf('fx4', { find: (d) => d.index === 13 });
    renderQuiz({
      report: 'fx4',
      find: (d) => d.index === 13,
      existing: answerRow({ id: 7, session_id: 'sess', decision_key: keyOfDecision(decision), choice: actualChoice(decision), correct: false }),
    });
    await revealed();
    await waitFor(() => expect(mock.count('read_epsilon_result')).toBe(1));
    await new Promise((done) => setTimeout(done, 10));
    expect(section()).toBeNull();
    act(() => mock.emit('epsilon-progress', { sessionId: 'sess', done: 3, total: 12, state: 'running', error: null }));
    await waitFor(() => expect(section()).not.toBeNull());
    expect(section()?.textContent).toBe('Epsilon の評価は、解析が終わると出ます（3/12）');
    expect(screen.queryByRole('heading', { name: 'AIの評価（Epsilon）' })).toBeNull();
    expect(agree()).toBeNull();
    expect(rows()).toHaveLength(0);
  });

  it('結果が無く、待ちにも入っていなければ、何も出さない', async () => {
    installTauriMock({ handlers: { read_epsilon_result: () => null } });
    const decision = decisionOf('fx4', { find: (d) => d.index === 13 });
    renderQuiz({
      report: 'fx4',
      find: (d) => d.index === 13,
      existing: answerRow({ id: 7, session_id: 'sess', decision_key: keyOfDecision(decision), choice: actualChoice(decision), correct: false }),
    });
    await revealed();
    await new Promise((done) => setTimeout(done, 20));
    expect(document.body.textContent).not.toMatch(/Epsilon/);
  });

  it('答える前は、結果を読まず、Epsilon の文字も data-ai も無い。答え合わせのあとに読んで、札と欄が出る', async () => {
    const mock = installTauriMock({ handlers: { read_epsilon_result: () => stored('fx1a') } });
    const { user } = renderQuiz();
    expect(mock.count('read_epsilon_result')).toBe(0);
    expect(document.body.textContent).not.toMatch(/Epsilon|両AI|AIで判定/);
    expect(document.querySelector('[data-ai]')).toBeNull();
    await user.click(screen.getByRole('button', { name: '一索（ツモ牌）を切る' }));
    await new Promise((done) => setTimeout(done, 10));
    expect(mock.count('read_epsilon_result')).toBe(0);
    expect(document.body.textContent).not.toMatch(/Epsilon/);
    await user.click(screen.getByRole('button', { name: '答え合わせ' }));
    await revealed();
    await waitFor(() => expect(section()).not.toBeNull());
    expect(mock.count('read_epsilon_result')).toBe(1);
    expect(screen.getByRole('heading', { level: 2, name: 'AIの評価（Epsilon）' })).toBeInTheDocument();
  });
});
