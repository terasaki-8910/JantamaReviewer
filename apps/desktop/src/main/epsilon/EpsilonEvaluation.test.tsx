/**
 * F26 Epsilon の評価の欄と、2 つの AI の判定の札（答え合わせのあとの答えの欄。docs/epsilon-ui.md の 3・9 章）。
 * 結果のコマンドの偽物の上で、FX-4・FX-5・FX-1 の固定データの判断を開き、札の 3 つの意味（割れたときの添え文を含む）・一覧の行（Mortal の一覧と同じ書き方:
 * 確率の大きい順・名札・棒・確率。等級と損失は出さない）・リーチの判断の 1 行とダマ・宣言牌の候補・解析を待つ間の 1 行・答える前は何も無いことを確かめる。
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
  /** 確率の文字（Mortal の一覧と同じ書き方: 97.72%、0.01% 未満は <0.01%）。 */
  prob: row.querySelector('.v')?.textContent ?? '',
  /** 棒の幅（%）。 */
  fill: (row.querySelector('.fill') as HTMLElement | null)?.style.width ?? '',
});
/** 確率の文字を数にする。 */
const probOf = (text: string): number => (text === '<0.01%' ? 0 : Number.parseFloat(text));
const PROB = /^(\d{1,3}\.\d{2}%|<0\.01%)$/;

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

describe('F26 「AIの評価（Epsilon）」の欄（打牌・鳴き・和了・カン）。Mortal の一覧と同じ書き方', () => {
  it('見出し。確率の大きい順（最善が先頭）で、確率は Mortal の一覧と同じ書き方（90.71%）。棒の幅は確率', async () => {
    await openRevealed({ report: 'fx4', index: 13, correct: false });
    expect(screen.getByRole('heading', { level: 2, name: 'AIの評価（Epsilon）' })).toBeInTheDocument();
    const list = rows().map(cells);
    // FX-4 の判断 13（Epsilon の最善は打3m、損失 0 の手の確率 90.71%）
    expect(list[0]).toMatchObject({ prob: '90.71%', fill: '90.71%' });
    expect(list[0]?.alt).toEqual(['三萬']);
    for (const row of list) expect(row.prob).toMatch(PROB);
    const probs = list.map((row) => probOf(row.prob));
    // 最大 5 行のあとに足す、自分の答えと実戦の手のぶん（この判断は、自分の答え＝実戦の手）以外は、確率の大きい順
    expect(probs.slice(0, 5)).toEqual([...probs.slice(0, 5)].sort((a, b) => b - a));
    expect(list.length).toBeLessThanOrEqual(6);
  });

  it('自分の答えが実戦の手のとき、名札は 1 行に「自分・実戦」。その行は、実戦の手の確率（3.57%）', async () => {
    await openRevealed({ report: 'fx4', index: 13, correct: false });
    const mine = rows().filter((row) => cells(row).tags.includes('自分'));
    expect(mine).toHaveLength(1);
    expect(cells(mine[0] as HTMLElement)).toMatchObject({ tags: expect.stringMatching(/^自分・実戦/), prob: '3.57%' });
    expect(cells(mine[0] as HTMLElement).alt).toEqual(['八萬']);
    // Mortal の一覧と同じ行の作り（自分の行は .bar.you）
    expect(mine[0]?.className).toBe('bar you');
  });

  it('自分の答えが最善の手で、実戦と違うとき: 名札は別の行に付く（自分は最善の行、実戦は実戦の手の行）', async () => {
    await openRevealed({ report: 'fx4', index: 13, choice: { type: 'dahai', tile: '3m' }, correct: true });
    const list = rows().map(cells);
    expect(list[0]?.tags).toContain('自分');
    expect(list[0]?.prob).toBe('90.71%');
    const actual = list.filter((row) => row.tags.includes('実戦'));
    expect(actual).toHaveLength(1);
    expect(actual[0]).toMatchObject({ prob: '3.57%' });
    expect(within(agree() as HTMLElement).getByText('両AIとも正解')).toBeInTheDocument();
  });

  it('Mortal の 1 位の行には「Mortal」の名札（一覧に出るとき）', async () => {
    // FX-4 の判断 3: Mortal の 1 位は打北（F）、Epsilon の最善は 5p。一覧に Mortal の名札がある
    await openRevealed({ report: 'fx4', index: 3, correct: true });
    const tagged = rows().filter((row) => cells(row).tags.includes('Mortal'));
    expect(tagged).toHaveLength(1);
    expect(cells(tagged[0] as HTMLElement).alt).toEqual(['發']);
    expect(cells(tagged[0] as HTMLElement).prob).toBe('21.68%');
  });

  it('鳴きの判断: ボタンの名前と牌（ポン）。候補は 2 つ（ポンとスルー）で、確率は Mortal の答えのボタンと同じ決まりで足したもの（93.00%・7.00%）', async () => {
    await openRevealed({ report: 'fx4', index: 2, correct: true });
    const list = rows().map(cells);
    expect(list.map((row) => row.label.replace(/\s/g, ''))).toContain('ポン');
    expect(list.length).toBe(2);
    expect(list[0]).toMatchObject({ label: 'ポン', prob: '93.00%' });
    expect(list[1]).toMatchObject({ label: 'スルー', prob: '7.00%' });
    expect(list.find((row) => row.label.startsWith('ポン'))?.tags).toContain('自分');
    // Mortal の答えのボタンと同じ牌（ポンは手牌の 2 枚）
    expect(list[0]?.alt).toHaveLength(2);
  });

  it('見送り（スルー）: 「スルー」の行に名札。チーは行に出るが、確率は <0.01%（Mortal の一覧と同じ書き方）', async () => {
    await openRevealed({ report: 'fx4', index: 26, correct: true });
    const list = rows().map(cells);
    expect(list.find((row) => row.label === 'スルー')?.tags).toContain('自分');
    expect(list[0]).toMatchObject({ label: 'スルー', prob: '100.00%' });
    expect(list.find((row) => row.label.startsWith('チー'))?.prob).toBe('<0.01%');
  });

  it('和了の判断（ロン・ツモ）: 「ツモ」か「ロン」の名前と「スキップ」', async () => {
    await openRevealed({ report: 'fx4', index: 47, correct: true });
    const labels = rows().map((row) => cells(row).label);
    expect(labels.some((label) => label === 'ツモ' || label === 'ロン')).toBe(true);
    expect(labels).toContain('スキップ');
  });

  it('カンの判断: 「カン」と「しない」の 2 行。「しない」は、打牌の候補の確率の合計（Mortal の答えのボタンと同じ。FX-5 の判断 0）', async () => {
    await openRevealed({ report: 'fx5', index: 0, correct: true });
    const list = rows().map(cells);
    expect(list.map((row) => row.label.replace(/\s/g, ''))).toEqual(['しない', 'カン']);
    expect(list.map((row) => row.prob)).toEqual(['53.58%', '46.42%']);
    // 打牌の候補は、1 つずつは出さない（Mortal の一覧と同じ）
    expect(list.every((row) => row.alt.length <= 4)).toBe(true);
  });

  it('等級と損失は、行に出さない（Mortal の一覧と同じく、名札・牌か名前・棒・確率だけ）。確率は等幅の列', async () => {
    await openRevealed({ report: 'fx4', index: 13, correct: false });
    const root = section() as HTMLElement;
    expect(root.querySelector('.eps-grade, .eps-row')).toBeNull();
    expect(root.textContent).not.toMatch(/最善|ほぼ同等|やや損|悪手|損失/);
    for (const row of rows()) {
      expect([...row.children].map((child) => child.className)).toEqual(['btag', 'lab', 'track', 'v']);
      expect(cells(row).prob).toMatch(PROB);
    }
  });

  it('Epsilon の情報を持つ要素は、どれも data-ai を持つ（欄・行・札）。Mortal の一覧の行（candidate）とは別の値', async () => {
    await openRevealed({ report: 'fx4', index: 13, correct: false });
    const root = section() as HTMLElement;
    expect(root.querySelectorAll('li:not([data-ai])')).toHaveLength(0);
    expect(root.querySelectorAll('[data-ai="candidate"]')).toHaveLength(0);
    expect(agree()?.getAttribute('data-ai')).toBe('epsilon-verdict');
  });

  it('Mortal の一覧と同じ部品: 一覧の枠（ul.bars・li.bar）と、鳴きの一覧の幅の class（.call）が同じ', async () => {
    await openRevealed({ report: 'fx4', index: 2, correct: true });
    const list = (section() as HTMLElement).querySelector('ul');
    expect(list?.className).toBe('bars call');
  });
});

describe('F26 リーチの判断（Mortal の RiichiEvaluation と同じ並び）', () => {
  it('「リーチ xx.x%・ダマ xx.x%」の 1 行（Mortal の 1 行と同じ書き方）と、ダマの打牌の候補の一覧が続く', async () => {
    // 実戦でリーチを宣言した判断（FX-5）。自分の答えは、リーチ（宣言牌つき）
    const decision = decisionOf('fx5', { find: (d) => d.kind === 'riichi' && d.declaration !== undefined });
    await openRevealed({ report: 'fx5', index: decision.index, correct: true });
    const line = (section() as HTMLElement).querySelector('[data-ai="epsilon-line"]');
    expect(line?.textContent).toMatch(/^リーチ (<0\.1|\d{1,3}\.\d)%・ダマ (<0\.1|\d{1,3}\.\d)%$/);
    expect(within(section() as HTMLElement).getByText('ダマの打牌の候補')).toBeInTheDocument();
    // 「リーチ」「ダマ」の 2 行は無い（行は、牌の一覧だけ）
    expect(rows().filter((row) => ['リーチ', 'ダマ'].includes(cells(row).label))).toEqual([]);
  });

  it('実戦でリーチを宣言した判断だけ、「リーチしたときの宣言牌の候補」の一覧が続く（宣言牌が自分の答え・実戦の名札）', async () => {
    const decision = decisionOf('fx5', { find: (d) => d.kind === 'riichi' && d.declaration !== undefined });
    await openRevealed({ report: 'fx5', index: decision.index, correct: true });
    expect(within(section() as HTMLElement).getByText('リーチしたときの宣言牌の候補')).toBeInTheDocument();
    const all = rows().map(cells);
    const tiles = all.filter((row) => row.alt.length === 1);
    expect(tiles.length).toBeGreaterThan(0);
    expect(tiles.some((row) => row.tags.includes('実戦'))).toBe(true);
    expect(tiles.some((row) => row.tags.includes('自分'))).toBe(true);
    // 宣言牌の一覧は、牌ごとに Mortal の一覧と同じ書き方の確率
    for (const row of all) expect(row.prob).toMatch(PROB);
  });

  it('リーチしなかった判断（ダマ）は、宣言牌の候補が無い。「リーチ・ダマ」の 1 行とダマの候補は出る', async () => {
    const decision = decisionOf('fx1a', { find: (d) => d.kind === 'riichi' && d.declaration === undefined });
    await openRevealed({ report: 'fx1a', index: decision.index, correct: true });
    expect(within(section() as HTMLElement).queryByText('リーチしたときの宣言牌の候補')).toBeNull();
    expect((section() as HTMLElement).querySelector('[data-ai="epsilon-line"]')).not.toBeNull();
    expect(within(section() as HTMLElement).getByText('ダマの打牌の候補')).toBeInTheDocument();
    expect(rows().length).toBeGreaterThan(0);
  });

  it('前の形（リーチ／しない）で保存した答え: Mortal の一覧と同じ「リーチ」「しない」の答えのボタンの形', async () => {
    const decision = decisionOf('fx1a', { find: (d) => d.kind === 'riichi' && d.declaration === undefined });
    await openRevealed({ report: 'fx1a', index: decision.index, choice: { type: 'option', id: 'reach' }, correct: true });
    const list = rows().map(cells);
    expect(list.map((row) => row.label)).toEqual(['リーチ', 'しない']);
    expect(list[0]).toMatchObject({ prob: '100.00%' });
    expect(list[0]?.tags).toContain('自分');
    expect((section() as HTMLElement).querySelector('[data-ai="epsilon-line"]')).toBeNull();
  });
});

/** a が b より前（文書の順）か。 */
const precedes = (a: Element | null, b: Element | null): boolean => a !== null && b !== null && (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
const mineSection = (): Element | null => document.querySelector('#reveal-h')?.closest('.q-sec') ?? null;

describe('F26 答えたあとの欄の中の並び（docs/epsilon-ui.md の 9.3。R18-1 の「両方」: Mortal が先）', () => {
  it('打牌: Mortal の一覧はこの欄に無い（手牌の上の棒）。Epsilon の欄は、判定・迷いの注のすぐ下、「自分の答え」の前', async () => {
    await openRevealed({ report: 'fx4', index: 13, correct: false });
    const panel = (section() as HTMLElement).closest('section.answer') as HTMLElement;
    expect(panel.querySelector('[data-ai="eval"]')).toBeNull();
    expect(precedes(panel.querySelector('[data-ai="verdict"]'), section())).toBe(true);
    expect(precedes(section(), mineSection())).toBe(true);
  });

  it('鳴き: Mortal の一覧が先で、そのすぐ後ろに Epsilon の欄（「自分の答え」の後ろ）', async () => {
    await openRevealed({ report: 'fx4', index: 2, correct: true });
    const mortal = document.querySelector('section.answer [data-ai="eval"]');
    expect(mortal).not.toBeNull();
    expect(precedes(mortal, section())).toBe(true);
    expect(precedes(mineSection(), mortal)).toBe(true);
    expect(mortal?.nextElementSibling).toBe(section());
  });

  it('リーチの判断: Mortal の評価（1 行と一覧）が先で、そのあとに Epsilon の欄', async () => {
    const decision = decisionOf('fx5', { find: (d) => d.kind === 'riichi' && d.declaration !== undefined });
    await openRevealed({ report: 'fx5', index: decision.index, correct: true });
    const mortal = [...document.querySelectorAll('section.answer [data-ai="eval"]')];
    expect(mortal.length).toBeGreaterThan(0);
    for (const block of mortal) expect(precedes(block, section())).toBe(true);
    expect(precedes(mineSection(), section())).toBe(true);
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
