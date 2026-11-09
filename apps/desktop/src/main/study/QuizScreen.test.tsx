import { answerOptions, discardCandidates, keyOfDecision, tileKind, type Decision } from '@jantama/engine';
import { cleanup, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { answerRow } from '../../../tests/fake-study';
import { decisionOf, renderQuiz } from '../../../tests/study-harness';
import { revealed } from '../../../tests/reveal';
import { doraKinds } from './dora';
import { tileName } from './tiles';


/** 試験の「いま」: 2026 年 10 月 9 日 22:00（日付だけ動かす）。 */
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 9, 9, 22, 0, 0));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const handButtons = () => screen.getAllByRole('button', { name: /を切る$/ });
const submit = () => screen.getByRole('button', { name: '答え合わせ' });
const reasonBox = () => screen.getByLabelText('理由（1行）');
const gate = () => document.getElementById('gate')?.textContent ?? '';
const drawn = () => screen.getByRole('button', { name: '一索（ツモ牌）を切る' });
/** 受け入れ枚数の行（名札で探す。例: 自分・最大）。 */
const ukRow = (tags: string): HTMLElement => {
  const row = [...document.querySelectorAll<HTMLElement>('.uk-open')].find((b) => b.querySelector('.uk-tags')?.textContent === tags);
  if (row === undefined) throw new Error(`受け入れ枚数の行が無い: ${tags}`);
  return row;
};

async function answer(user: ReturnType<typeof renderQuiz>['user'], pick: () => HTMLElement, reason = '受け入れを広く') {
  await user.click(pick());
  await user.type(reasonBox(), reason);
  await user.click(submit());
  await revealed();
}

describe('U-1 答える前は、AI の候補・確率・順位を DOM に出さない（打牌の判断）', () => {
  it('見出しに実戦の行動（実戦：打3m）。AI の情報は、属性にも文字にも無い', () => {
    renderQuiz();
    expect(screen.getByRole('heading', { level: 1, name: '東4局 13巡目' })).toBeInTheDocument();
    expect(screen.getByText('1向聴')).toBeInTheDocument();
    expect(screen.getByText('実戦：打3m')).toBeInTheDocument();
    expect(document.querySelector('[data-ai]')).toBeNull();
    expect(document.body.textContent).not.toMatch(/\d\s*%|Mortal|AIの評価（/);
    expect(document.body.innerHTML).not.toMatch(/data-ai|data-mark|data-ring/);
    // 手牌に印は付かない
    expect(document.querySelector('.mks')?.textContent ?? '').toBe('');
    // 受け入れ枚数・原因・MAKA の欄も、まだ無い
    expect(screen.queryByText('受け入れ枚数')).toBeNull();
    expect(screen.queryByText('MAKA の推した打牌')).toBeNull();
  });

  it('選んだだけ・理由を書いただけの途中でも、AI の情報は出ない', async () => {
    const { user } = renderQuiz();
    await user.click(drawn());
    await user.type(reasonBox(), '受け入れを広く');
    expect(submit()).toBeEnabled();
    expect(document.querySelector('[data-ai]')).toBeNull();
    expect(document.body.textContent).not.toMatch(/\d\s*%|Mortal/);
  });
});

describe('U-2 答え合わせは、答えを選ぶまで押せない（理由は任意）', () => {
  it('牌を選ぶと理由が空でも押せる。足りない答えを、押せない理由として文で出す', async () => {
    const { user, probe } = renderQuiz();
    expect(submit()).toBeDisabled();
    expect(gate()).toBe('切る牌を選ぶと押せます');
    expect(screen.getByText('任意')).toBeInTheDocument();
    await user.click(drawn());
    expect(submit()).toBeEnabled();
    expect(gate()).toBe('AIの評価が出ます。出したあとは答えを変えられません');
    await user.type(reasonBox(), '   ');
    expect(submit()).toBeEnabled();
    await user.clear(reasonBox());
    await user.click(drawn());
    expect(gate()).toBe('切る牌を選ぶと押せます');
    await user.type(reasonBox(), 'まず理由');
    expect(submit()).toBeDisabled();
    expect(gate()).toBe('切る牌を選ぶと押せます');
    // 理由の欄で Enter を押しても、牌が無ければ答え合わせにならない
    await user.type(reasonBox(), '{Enter}');
    expect(probe.recorded).toEqual([]);
    await user.click(drawn());
    expect(submit()).toBeEnabled();
    expect(gate()).toBe('AIの評価が出ます。出したあとは答えを変えられません');
  });

  it('理由を空のまま答え合わせでき、保存と答えの要約に空の段落を作らない', async () => {
    const { user, probe } = renderQuiz();
    await user.click(drawn());
    await user.click(submit());
    await revealed();
    expect(probe.recorded[0]?.reason).toBe('');
    expect(document.querySelector('.summary .why')).toBeNull();
  });

  it('手牌は、Tab の止まり場所が 1 つ。矢印キー・Home・End で牌の間を動き、Space で選ぶ・もう一度で外す', async () => {
    const { user } = renderQuiz();
    const buttons = handButtons();
    expect(buttons).toHaveLength(14);
    expect(buttons.filter((button) => button.tabIndex === 0)).toHaveLength(1);
    expect(buttons[0]?.tabIndex).toBe(0);
    buttons[0]?.focus();
    await user.keyboard('{ArrowRight}');
    expect(buttons[1]).toHaveFocus();
    await user.keyboard('{End}');
    expect(buttons[13]).toHaveFocus();
    await user.keyboard('{ArrowRight}');
    expect(buttons[13]).toHaveFocus();
    await user.keyboard('{Home}');
    expect(buttons[0]).toHaveFocus();
    await user.keyboard(' ');
    expect(buttons[0]).toHaveAttribute('aria-pressed', 'true');
    // 選んだ牌が、Tab の止まり場所
    expect(handButtons().filter((button) => button.tabIndex === 0)).toEqual([buttons[0]]);
    await user.keyboard(' ');
    expect(buttons[0]).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByText('切る牌を選んでください')).toBeInTheDocument();
  });

  it('選んだ牌が、答えの欄に出る（打3m）', async () => {
    const { user } = renderQuiz();
    await user.click(handButtons()[0] as HTMLElement);
    const pick = document.querySelector('.pick');
    expect(pick?.textContent).toBe('打3m');
  });
});

describe('U-3 答え合わせ（打牌の判断）', () => {
  it('答えを保存し、次へを上段、その下に AI の評価・受け入れ枚数・差の原因・学んだ原則・MAKA の順で出す。キーボードの位置は答えの見出しへ', async () => {
    const { user, probe } = renderQuiz();
    vi.setSystemTime(new Date(2026, 9, 9, 22, 0, 38));
    await answer(user, drawn);
    expect(probe.recorded).toHaveLength(1);
    expect(probe.recorded[0]).toMatchObject({
      session_id: 'sess',
      decision_key: 'k3h0e15',
      mode: 'quiz',
      choice: { type: 'dahai', tile: '1s' },
      reason: '受け入れを広く',
      reselect_count: 0,
      interval_days: 1,
      due_date: '2026-10-10',
    });
    expect(screen.getByRole('heading', { level: 2, name: '自分の答え' })).toHaveFocus();
    // 順番
    const panel = document.getElementById('answer') as HTMLElement;
    const review = document.getElementById('review') as HTMLElement;
    const text = panel.textContent ?? '';
    const order = ['次の問題へ', '自分の答え', '受け入れ枚数', '差の原因', '学んだ原則（1行）', 'MAKA の推した打牌'].map((title) =>
      text.indexOf(title),
    );
    expect(order.every((at) => at >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(panel.firstElementChild).toHaveClass('answer-bar');
    expect(panel.firstElementChild?.querySelector('#next')).toBe(screen.getByRole('button', { name: '次の問題へ' }));
    expect(review.querySelector('#next')).toBeNull();
    expect(document.querySelector('.learn #next')).toBeNull();
    // 自分の答え・理由・答えるまでの時間・選び直し
    expect(within(review).getByText('受け入れを広く')).toBeInTheDocument();
    expect(review.querySelector('.meta')?.textContent).toMatch(/^答えるまで \d:\d\d · 選び直し 0回$/);
    expect(review.querySelector('.what')?.textContent).toBe('自分打1s');
    // AI の評価: 打牌の判断は、手牌の上の棒（右の欄に一覧は出さない）。棒は AI の情報なので data-ai がある（U-43）
    expect(panel.textContent).not.toContain('AIの評価（Mortal）');
    expect(document.querySelector('[data-ai="eval"]')).toBeNull();
    expect(document.querySelectorAll('[data-ai="candidate"]')).toHaveLength(0);
    expect(document.querySelectorAll('.hand [data-ai="bar"]')).toHaveLength(14);
    expect(document.querySelector('[data-ai="ukeire-box"]')).not.toBeNull();
    // 答える前の欄は消えて、手牌は押せない
    expect(screen.queryByRole('button', { name: '答え合わせ' })).toBeNull();
    for (const button of handButtons()) expect(button).toBeDisabled();
  });

  it('手牌の印: 自分（1s）・実戦（3m。2 枚のうち左の 1 枚に文字）・AI（7s）。文字は 1 回ずつ', async () => {
    const { user } = renderQuiz();
    await answer(user, drawn);
    const marked = [...document.querySelectorAll('.slot[data-mark]')].map((slot) => slot.getAttribute('data-mark'));
    expect(marked).toEqual(['act', 'act', 'top', 'top', 'you']);
    const labels = [...document.querySelectorAll('.mks .mk')].map((mk) => mk.textContent);
    expect(labels.sort()).toEqual(['AI', '実戦', '自分'].sort());
    expect(document.querySelector('.slot[data-mark="you"]')?.getAttribute('data-ring')).toBe('you');
    // 読み上げの名前に、印が入る
    expect(screen.getByRole('button', { name: '一索（ツモ牌）（自分）' })).toBeDisabled();
  });

  it('答えを選び直した回数が、答えるまでの時間のとなりに出る（3m → 1s で 1 回）', async () => {
    const { user, probe } = renderQuiz();
    await user.click(handButtons()[0] as HTMLElement);
    await user.click(drawn());
    await user.type(reasonBox(), '考え直した');
    await user.click(submit());
    await revealed();
    expect(document.querySelector('.meta')?.textContent).toMatch(/選び直し 1回$/);
    expect(probe.recorded[0]?.reselect_count).toBe(1);
  });

  it('保存できなかったら、答える前の画面のまま、理由を出す（AI の評価は出さない）。もう一度押せる', async () => {
    const record = vi.fn(async () => {
      throw new Error('ディスクがいっぱいです');
    });
    const { user } = renderQuiz({ record });
    await user.click(drawn());
    await user.type(reasonBox(), '試験');
    await user.click(submit());
    expect(await screen.findByText('答えを保存できませんでした: ディスクがいっぱいです')).toBeInTheDocument();
    expect(document.querySelector('[data-ai]')).toBeNull();
    expect(submit()).toBeEnabled();
    expect(submit()).toHaveFocus();
  });
});

describe('U-18 受け入れ枚数の行と小窓', () => {
  it('行は、手牌だけで数えた枚数（16枚）と、小さく「残り10」。同じ打牌は 1 行（自分・実戦・AI・最大）', async () => {
    const { user } = renderQuiz();
    await answer(user, drawn);
    const rows = [...document.querySelectorAll('[data-ai="ukeire"]')];
    // 自分 1s（最大）・実戦 3m・AI 7s
    expect(rows.map((row) => row.querySelector('.uk-tags')?.textContent)).toEqual(['自分・最大', '実戦', 'AI']);
    const mine = rows[0] as HTMLElement;
    // 「16枚」の右に、小さく「残り10」（手牌だけの枚数 16 のうち、場に見えている牌を除いて、あと 10 枚）
    expect(mine.querySelector('.uk-n')?.textContent).toBe('16枚 残り10');
    expect(mine.querySelector('.uk-rem')?.textContent).toBe('残り10');
    expect(mine.querySelector('.uk-sh')?.textContent).toBe('1向聴');
    // 実戦の 3m は 2 向聴（枚数で比べられない旨の注）
    expect(rows[1]?.querySelector('.uk-sh')?.textContent).toBe('2向聴');
    expect(screen.getByText('向聴数が違う打牌は、受け入れ枚数では比べられません。')).toBeInTheDocument();
    expect(screen.getByText('AIの打牌のほうが受け入れが少ない → 形の質・打点・守備のどれかで差がついた')).toBeInTheDocument();
    // 天鳳牌理へのリンク（外部のページを新しい窓で開かない。既定のブラウザは、本体が開く）
    const link = screen.getByRole('link', { name: /天鳳牌理で見る/ });
    expect(link).toHaveAttribute('href', 'https://tenhou.net/2/?q=33444m34678p1577s');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('U-25 「行を押すと…」の説明の文は、本文に出さない。受け入れ枚数の見出しのそばの (i) に、マウスを乗せるかキーボードで選ぶと、重ねて出る。Esc で閉じる', async () => {
    const { user } = renderQuiz();
    await answer(user, drawn);
    const HINT = '行を押すと、受け入れ牌と枚数・残りの一覧を開きます。';
    const section = document.querySelector('[data-ai="ukeire-box"]') as HTMLElement;
    // 本文には、説明の文が見えていない（重なりは閉じている）
    expect(screen.queryByRole('tooltip')).toBeNull();
    expect(section.textContent).not.toContain('一覧を開きます');
    expect(document.querySelector('.uk-hint')).toBeNull();
    // 見出し（受け入れ枚数）のそばに、名前のある (i)
    const icon = within(section).getByRole('button', { name: '受け入れ枚数の操作の説明' });
    expect(icon.closest('.sec-head')?.querySelector('h2')?.textContent).toBe('受け入れ枚数');
    // マウスを乗せると出る
    await user.hover(icon);
    expect(screen.getByRole('tooltip')).toHaveTextContent(HINT);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('tooltip')).toBeNull();
    await user.unhover(icon);
    // キーボードで選ぶと出る
    icon.focus();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('tooltip')).toHaveTextContent(HINT);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('tooltip')).toBeNull();
    // 行は、同じ文を読み上げの説明として持つ（押すと開くことが、読み上げでも分かる）
    expect(ukRow('自分・最大')).toHaveAccessibleDescription(HINT);
  });

  it('行を押すと小窓が開く: 受け入れ牌ごとの枚数と残り・合計の行・注。Esc で閉じて、キーボードの位置は押した行へ戻る', async () => {
    const { user } = renderQuiz();
    await answer(user, drawn);
    const row = ukRow('自分・最大');
    // 押すと開くことは、行の説明で伝える（名前は、見えている文字のとおり）
    expect(row).toHaveAccessibleDescription('行を押すと、受け入れ牌と枚数・残りの一覧を開きます。');
    expect(row).toHaveAttribute('aria-haspopup', 'dialog');
    expect(row).toHaveAttribute('aria-expanded', 'false');
    await user.click(row);
    const dialog = screen.getByRole('dialog');
    expect(row).toHaveAttribute('aria-expanded', 'true');
    expect(dialog.querySelector('.up-sum')?.textContent).toBe('1向聴・受け入れ 16枚（5種類）・残り 10枚');
    const items = [...dialog.querySelectorAll('.ut-list > li')].map((li) => li.textContent);
    expect(items).toHaveLength(5);
    // 受け入れ牌ごとに、枚数と残り（3m 2枚・残り2、2p 4枚・残り4、5p 4枚・残り4、6s 4枚・残り0、7s 2枚・残り0）
    expect(items).toEqual(['2枚残り2', '4枚残り4', '4枚残り4', '4枚残り0', '2枚残り0']);
    expect(
      within(dialog).getByText('枚数は自分の手牌だけで数えた数です（天鳳牌理と同じ）。残りは、場に見えている牌（全員の河・副露・ドラ表示牌）も除いた数です。'),
    ).toBeInTheDocument();
    // 1 向聴の打牌には、「2向聴からの先」の欄は無い
    expect(within(dialog).queryByRole('tab')).toBeNull();
    // 小窓にキーボードの位置が移る
    expect(dialog).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(row).toHaveFocus();
    expect(row).toHaveAttribute('aria-expanded', 'false');
  });

  it('小窓の外を押すと閉じる。同じ行をもう一度押しても閉じる', async () => {
    const { user } = renderQuiz();
    await answer(user, drawn);
    const row = ukRow('自分・最大');
    await user.click(row);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await user.click(screen.getByRole('heading', { level: 2, name: '自分の答え' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    await user.click(row);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await user.click(row);
    expect(screen.queryByRole('dialog')).toBeNull();
    // 閉じるボタン
    await user.click(row);
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '閉じる' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(row).toHaveFocus();
  });

  it('打牌のあとが 2 向聴の行だけ、「2向聴からの先」の欄がある（E-23: 48枚・14種類・平均 19.3・最大 33）', async () => {
    const { user } = renderQuiz();
    await user.click(handButtons()[0] as HTMLElement); // 3m（実戦と同じ。2 向聴になる）
    await user.type(reasonBox(), '試験');
    await user.click(submit());
    await revealed();
    await user.click(ukRow('自分・実戦'));
    const dialog = screen.getByRole('dialog');
    const tabs = within(dialog).getAllByRole('tab');
    expect(tabs.map((tab) => tab.textContent)).toEqual(['受け入れ牌', '2向聴からの先']);
    expect(tabs[0]).toHaveAttribute('aria-selected', 'true');
    // この打牌は、枚数で比べられない注
    expect(within(dialog).getByText(/この打牌は2向聴です（いちばん進む打牌は1向聴）/)).toBeInTheDocument();
    await user.click(tabs[1] as HTMLElement);
    expect(tabs[1]).toHaveAttribute('aria-selected', 'true');
    const panel = within(dialog).getByRole('tabpanel');
    expect(panel.querySelector('.up-sum')?.textContent).toBe('1向聴に進む牌 48枚（14種類）');
    expect(panel.querySelector('.up-sum2')?.textContent).toContain('平均 19.3枚・最大 33枚');
    expect(panel.querySelectorAll('tbody tr')).toHaveLength(14);
    // 矢印キーでタブを動かせる
    tabs[1]?.focus();
    await user.keyboard('{ArrowLeft}');
    expect(tabs[0]).toHaveFocus();
    expect(tabs[0]).toHaveAttribute('aria-selected', 'true');
  });

  it('自分の打牌との違い: 同じ向聴数どうしの行は、自分にだけ・相手にだけの牌を出す', async () => {
    const { user } = renderQuiz();
    await answer(user, drawn);
    await user.click(ukRow('AI'));
    const dialog = screen.getByRole('dialog');
    const diff = dialog.querySelector('.up-diff');
    expect(diff?.textContent).toMatch(/自分の打牌との違い/);
    expect(diff?.textContent).toMatch(/AIの打牌だけ|自分の打牌だけ/);
  });
});

describe('U-20 差の原因・U-11 取り消し', () => {
  it('5 つのチェックボックス。いくつでも選べて、選んだものが保存される', async () => {
    const { user, probe } = renderQuiz();
    await answer(user, drawn);
    const boxes = screen.getAllByRole('checkbox');
    expect(boxes.map((box) => box.getAttribute('value'))).toEqual(['ukeire', 'shape', 'value', 'defense', 'other']);
    expect(screen.getByRole('checkbox', { name: '受け入れ枚数' })).not.toBeChecked();
    await user.click(screen.getByRole('checkbox', { name: '打点' }));
    await user.click(screen.getByRole('checkbox', { name: '受け入れ枚数' }));
    expect(screen.getByRole('checkbox', { name: '打点' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: '受け入れ枚数' })).toBeChecked();
    // 保存は、選んだ順でなく、決まった順
    expect(probe.notes.map((call) => call.patch)).toEqual([{ causes: ['value'] }, { causes: ['ukeire', 'value'] }]);
    // 外す
    await user.click(screen.getByRole('checkbox', { name: '打点' }));
    expect(screen.getByRole('checkbox', { name: '打点' })).not.toBeChecked();
    expect(probe.notes.at(-1)?.patch).toEqual({ causes: ['ukeire'] });
  });

  it('Ctrl+Z で直前の選び方に戻り、Ctrl+Y でやり直せる（画面のチェックも追う）', async () => {
    const { user, probe } = renderQuiz();
    await answer(user, drawn);
    await user.click(screen.getByRole('checkbox', { name: '形の質' }));
    await user.click(screen.getByRole('checkbox', { name: '守備' }));
    expect(probe.notes.at(-1)?.patch).toEqual({ causes: ['shape', 'defense'] });
    await user.keyboard('{Control>}z{/Control}');
    await vi.waitFor(() => expect(probe.notes.at(-1)?.patch).toEqual({ causes: ['shape'] }));
    await vi.waitFor(() => expect(screen.getByRole('checkbox', { name: '守備' })).not.toBeChecked());
    expect(screen.getByRole('checkbox', { name: '形の質' })).toBeChecked();
    await user.keyboard('{Control>}y{/Control}');
    await vi.waitFor(() => expect(screen.getByRole('checkbox', { name: '守備' })).toBeChecked());
    expect(probe.notes.at(-1)?.patch).toEqual({ causes: ['shape', 'defense'] });
  });

  it('答えそのものは、Ctrl+Z で戻らない（答え合わせのあとの答えは取り消せない。U-11）', async () => {
    const { user, probe } = renderQuiz();
    await answer(user, drawn);
    await user.keyboard('{Control>}z{/Control}');
    expect(probe.notes).toEqual([]);
    expect(document.getElementById('reveal-h')).not.toBeNull();
    expect(screen.getByRole('list', { name: 'AIの評価' })).toBeInTheDocument();
    expect(probe.recorded).toHaveLength(1);
  });

  it('文字を打つ欄（学んだ原則）にいるときは、アプリの取り消しは働かない', async () => {
    const { user, probe } = renderQuiz();
    await answer(user, drawn);
    await user.click(screen.getByRole('checkbox', { name: '打点' }));
    await user.type(screen.getByLabelText('学んだ原則（1行）'), '先に孤立牌');
    const before = probe.notes.length;
    await user.keyboard('{Control>}z{/Control}');
    expect(probe.notes).toHaveLength(before);
    expect(screen.getByRole('checkbox', { name: '打点' })).toBeChecked();
  });

  it('原因の保存に失敗したら、チェックは元に戻る（失敗の知らせは、取り消しの積み重ねの通知に出る）', async () => {
    let fail = false;
    const { user } = renderQuiz({
      updateNotes: async () => {
        if (fail) throw new Error('保存できません');
      },
    });
    await answer(user, drawn);
    fail = true;
    await user.click(screen.getByRole('checkbox', { name: '打点' }));
    await vi.waitFor(() => expect(screen.getByRole('checkbox', { name: '打点' })).not.toBeChecked());
  });
});

describe('学んだ原則・MAKA の推した打牌（E-14）', () => {
  it('学んだ原則は、欄の外へ出たときに保存する。同じ文を 2 度は保存しない（次へ進むときにも保存する）', async () => {
    const { user, probe } = renderQuiz();
    await answer(user, drawn);
    await user.type(screen.getByLabelText('学んだ原則（1行）'), '  孤立牌を先に切る ');
    await user.tab();
    await vi.waitFor(() => expect(probe.notes).toEqual([{ id: 100, patch: { principle: '孤立牌を先に切る' } }]));
    await user.click(screen.getByRole('button', { name: '次の問題へ' }));
    await vi.waitFor(() => expect(probe.onNext).toHaveBeenCalledTimes(1));
    expect(probe.notes).toHaveLength(1);
  });

  it('「次の問題へ」は、書きかけの原則を保存してから進む。保存できなければ進まず、理由を出す', async () => {
    let fail = true;
    const { user, probe } = renderQuiz({
      updateNotes: async () => {
        if (fail) throw new Error('保存できません');
      },
    });
    await answer(user, drawn);
    await user.type(screen.getByLabelText('学んだ原則（1行）'), 'メモ');
    await user.click(screen.getByRole('button', { name: '次の問題へ' }));
    expect(await screen.findByText('学んだ原則を保存できませんでした: 保存できません')).toBeInTheDocument();
    expect(probe.onNext).not.toHaveBeenCalled();
    fail = false;
    await user.click(screen.getByRole('button', { name: '次の問題へ' }));
    await vi.waitFor(() => expect(probe.onNext).toHaveBeenCalledTimes(1));
  });

  it('MAKA の欄は、閉じたまま。入れなくても進める。打牌を選ぶと、Mortal の 1 位と同じか・食い違いかが出る', async () => {
    const { user, probe } = renderQuiz();
    await answer(user, drawn);
    const details = document.querySelector('details.q-maka') as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect(screen.getByRole('button', { name: '次の問題へ' })).toBeEnabled();
    await user.click(within(details).getByText('MAKA の推した打牌'));
    expect(details.open).toBe(true);
    expect(within(details).getByText('入れなくても先へ進めます。MAKA は、自分の答えを出したあとに見てください。')).toBeInTheDocument();
    // 手牌の種類（赤五は普通の五）が 1 つずつ並ぶ
    const tiles = within(details).getAllByRole('button');
    expect(tiles).toHaveLength(10);
    await user.click(within(details).getByRole('button', { name: '七索' }));
    expect(details.querySelector('.maka-note')?.textContent).toBe('MAKA：打7sMortal の1位と同じ');
    expect(within(details).getByRole('button', { name: '七索' })).toHaveAttribute('aria-pressed', 'true');
    await user.click(within(details).getByRole('button', { name: '三萬' }));
    expect(details.querySelector('.maka-note')?.textContent).toBe('MAKA：打3mMortal の1位（打7s）と食い違い');
    expect(probe.notes.map((call) => call.patch)).toEqual([{ maka_move: '7s' }, { maka_move: '3m' }]);
    // もう一度押すと外れる。取り消すと前の入力に戻る
    await user.click(within(details).getByRole('button', { name: '三萬' }));
    expect(details.querySelector('.maka-note')?.textContent).toContain('入れなくても');
    expect(probe.notes.at(-1)?.patch).toEqual({ maka_move: null });
  });
});

describe('F3 巡目を戻して見る（2〜3 巡前から）', () => {
  it('「前の巡目」「次の巡目」で盤面を行き来する。過去の盤面は手牌を押せず、「過去の盤面」の印が出る。判断より先へは進めない', async () => {
    const { user } = renderQuiz();
    const turn = () => document.querySelector('.turn')?.textContent;
    const prev = screen.getByRole('button', { name: /前の巡目/ });
    const next = screen.getByRole('button', { name: /次の巡目/ });
    expect(turn()).toBe('13巡目');
    expect(prev).toBeEnabled();
    expect(next).toBeDisabled();
    await user.click(prev);
    expect(turn()).toBe('12巡目');
    expect(document.querySelector('.board-col')?.getAttribute('data-view')).toBe('past');
    expect(document.querySelector('.hand-wrap')?.hasAttribute('inert')).toBe(true);
    // 見出しの局・巡目は、問題のまま
    expect(screen.getByRole('heading', { level: 1, name: '東4局 13巡目' })).toBeInTheDocument();
    await user.click(prev);
    await user.click(prev);
    expect(turn()).toBe('10巡目');
    expect(prev).toBeDisabled();
    // 端で押せなくなったとき、キーボードの位置は、もう一方のボタンへ
    expect(next).toHaveFocus();
    await user.click(next);
    await user.click(next);
    await user.click(next);
    expect(turn()).toBe('13巡目');
    expect(document.querySelector('.board-col')?.getAttribute('data-view')).toBe('now');
    expect(document.querySelector('.hand-wrap')?.hasAttribute('inert')).toBe(false);
  });

  it('過去の盤面にいる間に牌を選んでも、答えにならない（判断の盤面の手牌だけが答えになる）', async () => {
    const { user } = renderQuiz();
    await user.click(screen.getByRole('button', { name: /前の巡目/ }));
    // 過去の盤面の手牌は、牌のボタンにならない
    expect(screen.queryAllByRole('button', { name: /を切る$/ })).toHaveLength(0);
    expect(submit()).toBeDisabled();
  });
});

describe('U-16 鳴き（チー・ポン・スルー）の判断', () => {
  // FX-4 東2局1本場 8巡目: 対面の東をポンするか、スルーするか（実戦はポン）
  const find = (d: Decision) => d.kind === 'call' && d.kyokuLabel === '東2局1本場' && d.junme === 8;
  const options = (): HTMLElement[] => screen.getAllByRole('radio');

  it('雀魂と同じ並びのボタン（ポン・スルー）で答える。AI の順位は出さない。鳴く牌は手牌の右に離して置く', async () => {
    renderQuiz({ report: 'fx4', find });
    expect(screen.getByText('実戦：東をポン')).toBeInTheDocument();
    const radios = options();
    expect(radios.map((radio) => radio.querySelector('.c-name')?.textContent)).toEqual(['ポン', 'スルー']);
    expect(radios.map((radio) => radio.getAttribute('aria-checked'))).toEqual(['false', 'false']);
    expect(radios[0]?.getAttribute('aria-label')).toBe('東をポン');
    // 鳴く牌と、持ち主の呼び名
    expect(document.querySelector('.cap-top')?.textContent).toBe('対面の打牌');
    // 手牌の右の鳴く牌と、答えのボタンの中の鳴く牌
    expect(screen.getAllByRole('img', { name: '東（対面の打牌）' })).toHaveLength(2);
    expect(screen.getByText('鳴ける牌')).toBeInTheDocument();
    expect(document.querySelector('[data-ai]')).toBeNull();
    expect(gate()).toBe('ポン・スルーのどちらかを選ぶと押せます');
  });

  it('1 つの radiogroup。矢印キーは動かすだけ（選ぶのは Space）で、通り道で選び直しの回数を増やさない。Tab の止まり場所は 1 つ', async () => {
    const { user, probe } = renderQuiz({ report: 'fx4', find });
    const [pon, pass] = options() as [HTMLElement, HTMLElement];
    expect(screen.getByRole('radiogroup')).toBeInTheDocument();
    expect(pon.tabIndex).toBe(0);
    expect(pass.tabIndex).toBe(-1);
    pon.focus();
    await user.keyboard('{ArrowDown}');
    expect(pass).toHaveFocus();
    expect(pass).toHaveAttribute('aria-checked', 'false');
    await user.keyboard('{ArrowUp}');
    expect(pon).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(pon).toHaveAttribute('aria-checked', 'true');
    // 選んだものが、Tab の止まり場所
    expect(options().map((radio) => radio.tabIndex)).toEqual([0, -1]);
    await user.type(reasonBox(), '門前を保つ');
    await user.click(pass);
    await user.click(pon);
    await user.click(submit());
    await revealed();
    expect(probe.recorded[0]?.reselect_count).toBe(2);
    expect(probe.recorded[0]?.choice).toEqual({ type: 'option', id: 'pon' });
  });

  it('選ぶと、手牌から出す牌が持ち上がる（ポンは東 2 枚）。スルーは何も持ち上げない', async () => {
    const { user } = renderQuiz({ report: 'fx4', find });
    const [pon, pass] = options() as [HTMLElement, HTMLElement];
    await user.click(pon);
    expect(document.querySelectorAll('.slot[data-use]')).toHaveLength(2);
    await user.click(pass);
    expect(document.querySelectorAll('.slot[data-use]')).toHaveLength(0);
  });

  it('答え合わせ: AI の評価はボタンごとの棒（ポン・スルー）。受け入れ枚数・MAKA は出さない', async () => {
    const { user } = renderQuiz({ report: 'fx4', find });
    await user.click(options()[0] as HTMLElement);
    await user.type(reasonBox(), '東は役牌');
    await user.click(submit());
    await revealed();
    const bars = [...document.querySelectorAll('[data-ai="candidate"]')];
    expect(bars.map((bar) => bar.querySelector('.lab b')?.textContent).sort()).toEqual(['スルー', 'ポン']);
    expect(bars.find((bar) => bar.querySelector('.lab b')?.textContent === 'ポン')?.querySelector('.btag')?.textContent).toMatch(/自分/);
    expect(document.querySelector('[data-ai="ukeire-box"]')).toBeNull();
    expect(screen.queryByText('MAKA の推した打牌')).toBeNull();
    expect(screen.getByRole('checkbox', { name: '受け入れ枚数' })).toBeInTheDocument();
    expect(document.querySelector('.what')?.textContent).toBe('自分東をポン');
  });
});

describe('U-16 和了・カンの判断も、雀魂と同じ並びのボタンで答える（リーチの判断は U-61）', () => {
  const labelsOf = () => screen.getAllByRole('radio').map((radio) => radio.querySelector('.c-name')?.textContent);

  it('和了: ツモ（またはロン）→ スキップ', () => {
    const win = decisionOf('fx1a', { key: 'k1h0e11' });
    const first = answerOptions(win)[0];
    expect(['ツモ', 'ロン']).toContain(first?.label);
    renderQuiz({ report: 'fx1a', key: 'k1h0e11' });
    expect(labelsOf()).toEqual([first?.label, 'スキップ']);
  });

  it('カン: カン → しない（暗槓・加槓。手牌から出す牌が見える）', async () => {
    const { user } = renderQuiz({ report: 'fx1a', key: 'k4h0e9' });
    expect(labelsOf()).toEqual(['カン', 'しない']);
    await user.click(screen.getAllByRole('radio')[0] as HTMLElement);
    expect(document.querySelectorAll('.slot[data-use]').length).toBeGreaterThan(0);
  });
});

describe('U-61 リーチの出題（E-63）: 手牌を押してダマ、「リーチ」を押すと宣言牌を選ぶ', () => {
  /** 002c の南…（位置 3）の 5巡目。リーチ 99.5%・宣言牌の局面あり（8m 84.9%・5m 15.1%）。実戦はリーチ（宣言牌 8m）。 */
  const WITH_DECLARATION = { report: 'fx1d' as const, find: (d: Decision) => d.kind === 'riichi' && d.kyokuPosition === 3 && d.entryIndex === 5 };
  /** 002c の位置 2 の 8巡目。リーチ 0.17%・ダマの 1位は 7s 93.5%。宣言牌の局面は無い。実戦はダマ。 */
  const DAMA_BEST = { report: 'fx1d' as const, find: (d: Decision) => d.kind === 'riichi' && d.kyokuPosition === 2 && d.entryIndex === 13 };
  /** 002c の位置 2 の 9巡目。リーチ 50.7%・ダマ 49.3%。宣言牌の局面は無い。実戦はダマ。 */
  const COINFLIP = { report: 'fx1d' as const, find: (d: Decision) => d.kind === 'riichi' && d.kyokuPosition === 2 && d.entryIndex === 14 };
  /** f9da の東2局…（位置 1）の 10巡目。実戦はリーチ。宣言牌の局面は無い（宣言牌の選択肢が 1 つだけ）。 */
  const REACH_NO_DECLARATION = { report: 'fx1a' as const, key: 'k1h0e10' };

  const toggle = () => screen.getByRole('button', { name: 'リーチ' });
  const handTile = (tile: string) =>
    screen.getAllByRole('button', { name: new RegExp(`^${tileName(tile)}(（ツモ牌）)?を切る`) })[0] as HTMLElement;
  const pickText = () => document.querySelector('.pick')?.textContent ?? '';

  it('ボタンは「リーチ」の切り替え 1 つだけ（しない、は無い）。手牌は打牌の判断と同じく全部押せる。答える前に AI の情報は無い（U-1）', () => {
    renderQuiz(WITH_DECLARATION);
    expect(screen.queryAllByRole('radio')).toHaveLength(0);
    expect(screen.queryByRole('button', { name: 'しない' })).toBeNull();
    expect(toggle()).toHaveAttribute('aria-pressed', 'false');
    expect(handButtons()).toHaveLength(14);
    for (const button of handButtons()) expect(button).toBeEnabled();
    expect(gate()).toBe('切る牌を選ぶか、「リーチ」を押すと押せます');
    expect(submit()).toBeDisabled();
    expect(pickText()).toBe('切る牌を選ぶか、「リーチ」を押してください');
    expect(document.querySelector('[data-ai]')).toBeNull();
    expect(document.body.textContent).not.toMatch(/\d\s*%|Mortal/);
    // 見出しの実戦の行動は、リーチ（宣言牌つき）
    expect(screen.getByText('実戦：リーチ（打8m）')).toBeInTheDocument();
  });

  it('手牌を押すとダマで切る答え。AI の1位（リーチ）と違う側なので不正解。答え合わせは「リーチ 99.5%・ダマ 0.5%」の 1 行と、手牌の上のダマの棒、宣言牌の候補', async () => {
    const { user, probe } = renderQuiz(WITH_DECLARATION);
    await user.click(handTile('8m'));
    expect(pickText()).toBe('打8m');
    expect(gate()).toBe('AIの評価が出ます。出したあとは答えを変えられません');
    await user.type(reasonBox(), 'ダマで十分');
    await user.click(submit());
    await revealed();
    expect(probe.recorded[0]?.choice).toEqual({ type: 'dahai', tile: '8m' });
    expect(probe.recorded[0]?.correct).toBe(false);
    const verdict = document.querySelector('[data-ai="verdict"]') as HTMLElement;
    expect(verdict.getAttribute('data-result')).toBe('ng');
    expect(verdict.querySelector('.v-text')?.textContent).toMatch(/^打8m は AI が 0\.\d\d% の確率で選ぶ手です正解は、リーチかダマかが確率の大きいほう（リーチ 99\.5%・ダマ 0\.5%）で/);
    expect(document.querySelector('[data-ai="riichi-line"]')?.textContent).toBe('リーチ 99.5%・ダマ 0.5%');
    expect(document.querySelectorAll('.hand [data-ai="bar"]')).toHaveLength(14);
    // 実戦がリーチだったので、宣言牌の候補も出る（実戦の牌 8m は、AI の1位でもある）
    const rows = [...document.querySelectorAll('[data-ai="candidate"]')];
    expect(rows).toHaveLength(2);
    expect(rows[0]?.querySelector('.btag')?.textContent).toBe('実戦・AI');
    expect(screen.getByText('リーチしたときの宣言牌の候補')).toBeInTheDocument();
    expect(document.querySelector('.what')?.textContent).toBe('自分打8m');
  });

  it('「リーチ」を押すと宣言牌を選ぶ段になり、宣言牌の候補に無い牌は押せない（薄く出る）。もう一度押すとダマに戻る', async () => {
    const { user } = renderQuiz(WITH_DECLARATION);
    await user.click(toggle());
    expect(toggle()).toHaveAttribute('aria-pressed', 'true');
    expect(gate()).toBe('宣言牌を選ぶと押せます');
    expect(pickText()).toBe('宣言牌を選んでください');
    const enabled = handButtons().filter((button) => !(button as HTMLButtonElement).disabled);
    expect(enabled.length).toBeGreaterThanOrEqual(1);
    expect(enabled.length).toBeLessThan(handButtons().length);
    for (const button of enabled) expect(button.getAttribute('aria-label')).toMatch(/^(八萬|五萬)/);
    for (const button of handButtons().filter((b) => (b as HTMLButtonElement).disabled)) expect(button).toHaveAttribute('data-off', '1');
    // Tab の止まり場所は、押せる牌の中に 1 つ
    expect(handButtons().filter((button) => button.tabIndex === 0)).toHaveLength(1);
    expect(handButtons().find((button) => button.tabIndex === 0)).toBeEnabled();
    await user.click(toggle());
    expect(toggle()).toHaveAttribute('aria-pressed', 'false');
    for (const button of handButtons()) expect(button).toBeEnabled();
    expect(gate()).toBe('切る牌を選ぶか、「リーチ」を押すと押せます');
  });

  it('宣言牌を選んで答える: リーチ（打8m）は、リーチが大きい側で、宣言牌も 1位なので一発正解（3日後）。選び直しの回数は、ダマ → リーチで 1 回', async () => {
    const { user, probe } = renderQuiz(WITH_DECLARATION);
    await user.click(handTile('5m'));
    await user.click(toggle());
    await user.click(handTile('8m'));
    expect(pickText()).toBe('リーチ 打8m');
    expect(handTile('8m')).toHaveAttribute('aria-pressed', 'true');
    await user.type(reasonBox(), '良形の聴牌');
    await user.click(submit());
    await revealed();
    expect(probe.recorded[0]).toMatchObject({ choice: { type: 'riichi', tile: '8m' }, correct: true, reselect_count: 1 });
    const verdict = document.querySelector('[data-ai="verdict"]') as HTMLElement;
    expect(verdict.getAttribute('data-result')).toBe('ok');
    expect(verdict.querySelector('.v-text')?.textContent).toMatch(/^リーチ（打8m） は AI が \d+\.\d\d% の確率で選ぶ手です/);
    expect(document.querySelector('.what')?.textContent).toBe('自分リーチ（打8m）');
    // 選び直したので、一発正解にはならない（1日後）
    expect(probe.recorded[0]?.interval_days).toBe(1);
    // 答えの牌に、自分の印
    expect(screen.getByRole('button', { name: /^八萬.*（自分・実戦・AI）$/ })).toBeDisabled();
    // 役の欄: 自分（リーチ・打8m）が、行動の見出しに「リーチ」と牌で出る。ダマの行動は「打」と牌だけ
    await user.click(within(document.querySelector('[data-ai="yaku-box"]') as HTMLElement).getByRole('button', { name: '役' }));
    const heads = [...document.querySelectorAll('[data-ai="yaku-box"] .yk-dis')].map((el) => el.textContent);
    expect(heads).toEqual(['リーチ打']);
    expect(document.querySelector('[data-ai="yaku-box"] .yk-dis img')?.getAttribute('alt')).toBe(tileName('8m'));
  });

  it('宣言牌の局面の候補の 2 位（5m 15.1%）は、1位の半分に届かないので不正解（リーチの側は合っている）', async () => {
    const { user, probe } = renderQuiz(WITH_DECLARATION);
    await user.click(toggle());
    await user.click(handTile('5m'));
    await user.click(submit());
    await revealed();
    expect(probe.recorded[0]).toMatchObject({ choice: { type: 'riichi', tile: '5m' }, correct: false, reselect_count: 0 });
    expect(document.querySelector('.what')?.textContent).toBe('自分リーチ（打5m）');
  });

  it('リーチの宣言牌を選ぶ段で、選んだ牌をもう一度押すと答えが外れる', async () => {
    const { user } = renderQuiz(WITH_DECLARATION);
    await user.click(toggle());
    await user.click(handTile('8m'));
    expect(submit()).toBeEnabled();
    await user.click(handTile('8m'));
    expect(submit()).toBeDisabled();
    expect(pickText()).toBe('宣言牌を選んでください');
  });

  it('ダマが大きい側（リーチ 0.17%）: ダマの候補の 1位を切れば一発正解（3日後）。AI の評価は「リーチ 0.2%・ダマ 99.8%」。実戦もダマなので宣言牌の候補は出ない', async () => {
    const { user, probe } = renderQuiz(DAMA_BEST);
    await user.click(handTile('7s'));
    await user.click(submit());
    await revealed();
    expect(probe.recorded[0]).toMatchObject({ choice: { type: 'dahai', tile: '7s' }, correct: true, interval_days: 3 });
    expect(document.querySelector('[data-ai="riichi-line"]')?.textContent).toBe('リーチ 0.2%・ダマ 99.8%');
    expect(screen.queryByText('リーチしたときの宣言牌の候補')).toBeNull();
    expect(document.querySelector('[data-ai="riichi-note"]')).toBeNull();
    expect(document.querySelector('[data-ai="verdict"] .v-rule')?.textContent).toBe('AI の1位の手です（リーチかダマかと、切る牌が、どちらも1位）');
  });

  it('宣言牌の局面が無く、実戦もダマの問題: 「リーチ」を押すとそれで答えが決まり（牌は選ばない）、答え合わせに、宣言牌の AI の評価が無いわけを 1 行で出す', async () => {
    const { user, probe } = renderQuiz(COINFLIP);
    expect(gate()).toBe('切る牌を選ぶか、「リーチ」を押すと押せます');
    await user.click(toggle());
    expect(toggle()).toHaveAttribute('aria-pressed', 'true');
    expect(pickText()).toBe('リーチ');
    expect(submit()).toBeEnabled();
    // 手牌はそのまま押せる
    for (const button of handButtons()) expect(button).toBeEnabled();
    await user.click(submit());
    await revealed();
    expect(probe.recorded[0]).toMatchObject({ choice: { type: 'riichi', tile: null }, correct: true });
    expect(document.querySelector('[data-ai="riichi-line"]')?.textContent).toBe('リーチ 50.7%・ダマ 49.3%');
    expect(document.querySelector('[data-ai="riichi-note"]')?.textContent).toBe('実戦ではリーチしなかったので、宣言牌の AI の評価はありません。');
    expect(document.querySelector('.what')?.textContent).toBe('自分リーチ');
    // 手牌の上のダマの棒は出る
    expect(document.querySelectorAll('.hand [data-ai="bar"]')).toHaveLength(14);
  });

  it('宣言牌の局面が無いとき、「リーチ」を押したあとに手牌を押すと、ダマの答えに替わる（答えは 1 つ）。もう一度「リーチ」を押すと外れる', async () => {
    const { user } = renderQuiz(COINFLIP);
    await user.click(toggle());
    await user.click(handButtons()[0] as HTMLElement);
    expect(toggle()).toHaveAttribute('aria-pressed', 'false');
    expect(pickText()).toMatch(/^打/);
    await user.click(toggle());
    expect(pickText()).toBe('リーチ');
    await user.click(toggle());
    expect(submit()).toBeDisabled();
    expect(pickText()).toBe('切る牌を選ぶか、「リーチ」を押してください');
  });

  it('実戦でリーチしたが宣言牌の局面が牌譜に無い問題: 実戦は「リーチ」、答え合わせの一言は、宣言牌の選択肢が 1 つだけだったこと', async () => {
    const { user, probe } = renderQuiz(REACH_NO_DECLARATION);
    expect(screen.getByText(/^実戦：リーチ$/)).toBeInTheDocument();
    await user.click(toggle());
    await user.click(submit());
    await revealed();
    expect(probe.recorded[0]).toMatchObject({ choice: { type: 'riichi', tile: null }, correct: true });
    expect(document.querySelector('[data-ai="riichi-note"]')?.textContent).toBe('実戦では宣言牌の選択肢が 1 つだけだったので、宣言牌の AI の評価はありません。');
  });

  it('「リーチ」は、キーボードで押せる（Tab で手牌のあとに止まり、Space で入り、もう一度で外れる）', async () => {
    const { user } = renderQuiz(WITH_DECLARATION);
    toggle().focus();
    expect(toggle()).toHaveFocus();
    await user.keyboard(' ');
    expect(toggle()).toHaveAttribute('aria-pressed', 'true');
    await user.keyboard('{Enter}');
    expect(toggle()).toHaveAttribute('aria-pressed', 'false');
  });

  it('前の形（ボタン「リーチ」「しない」）で保存した答えは、開くと今までどおり「リーチ」「リーチしない」と出て、保存した正誤のまま', () => {
    const decision = decisionOf('fx1d', WITH_DECLARATION);
    const key = keyOfDecision(decision);
    const reach = renderQuiz({ ...WITH_DECLARATION, existing: answerRow({ id: 5, session_id: 'sess', decision_key: key, choice: { type: 'option', id: 'reach' }, correct: true }) });
    expect(document.querySelector('.qz')?.getAttribute('data-state')).toBe('revealed');
    expect(document.querySelector('.what')?.textContent).toBe('自分リーチ');
    expect(document.querySelector('[data-ai="verdict"]')?.getAttribute('data-result')).toBe('ok');
    const labels = [...document.querySelectorAll('[data-ai="candidate"] .lab b')].map((b) => b.textContent);
    expect(labels).toEqual(expect.arrayContaining(['リーチ', 'しない']));
    expect(document.querySelector('[data-ai="riichi-line"]')).toBeNull();
    reach.unmount();
    renderQuiz({ ...WITH_DECLARATION, existing: answerRow({ id: 6, session_id: 'sess', decision_key: key, choice: { type: 'option', id: 'pass' }, correct: false }) });
    expect(document.querySelector('.what')?.textContent).toBe('自分リーチしない');
    expect(document.querySelector('[data-ai="verdict"]')?.getAttribute('data-result')).toBe('ng');
    expect(document.querySelector('[data-ai="verdict"] .v-rule')?.textContent).toMatch(/^正解は、AI の1位（リーチ [\d.]+%）か、その半分の [\d.]+% 以上の手$/);
  });
});

describe('E-62 鳴きの判断の正解: 確率が最大のボタンだけ（ポン 55.8%・スルー 44.2%）', () => {
  /** f9da の東3局1本場 1巡目: ポン 55.8%・スルー 44.2%。実戦もポン。 */
  const PON_OR_PASS = { report: 'fx1a' as const, find: (d: Decision) => d.kind === 'call' && d.kyokuPosition === 4 && d.entryIndex === 1 };
  const radioOf = (id: string) => document.querySelector<HTMLElement>(`[data-option="${id}"]`) as HTMLElement;

  it('スルーは不正解（前の決まりなら、半分以上で正解だった）。正解の一言は「確率が最大のボタン（ポン …）だけです」。1日後に出す', async () => {
    const { user, probe } = renderQuiz(PON_OR_PASS);
    await user.click(radioOf('pass'));
    await user.click(submit());
    await revealed();
    expect(probe.recorded[0]).toMatchObject({ choice: { type: 'option', id: 'pass' }, correct: false, interval_days: 1 });
    const verdict = document.querySelector('[data-ai="verdict"]') as HTMLElement;
    expect(verdict.getAttribute('data-result')).toBe('ng');
    expect(verdict.querySelector('.v-rule')?.textContent).toMatch(/^正解は、確率が最大のボタン（.+をポン 55\.\d\d%）だけです$/);
  });

  it('ポンは正解で、AI の1位と同じ手なので一発正解（3日後）', async () => {
    const { user, probe } = renderQuiz(PON_OR_PASS);
    await user.click(radioOf('pon'));
    await user.click(submit());
    await revealed();
    expect(probe.recorded[0]).toMatchObject({ choice: { type: 'option', id: 'pon' }, correct: true, interval_days: 3 });
    expect(document.querySelector('[data-ai="verdict"] .v-rule')?.textContent).toBe('AI の1位の手です（確率が最大のボタンだけが正解）');
  });
});

describe('U-17 解き直し', () => {
  it('実戦の行動と AI の答えは、答え合わせまで画面にも DOM にも出さない。見出しに「解き直し · 今日の期限」と 1 / 6', () => {
    renderQuiz({ mode: 'review', previousIntervalDays: 3, progress: { current: 1, total: 6 } });
    expect(document.querySelector('.kicker')?.textContent).toBe('解き直し · 今日の期限 6問');
    expect(document.querySelector('.progress')?.textContent).toBe('1 / 6');
    expect(screen.queryByText(/実戦/)).toBeNull();
    expect(document.querySelector('[data-ai]')).toBeNull();
    expect(document.body.innerHTML).not.toMatch(/data-ai|data-mark/);
    expect(document.body.textContent).not.toMatch(/\d\s*%|Mortal|実戦/);
    // 答えを選ぶまでは押せない（理由は任意）
    expect(submit()).toBeDisabled();
  });

  it('不正解: 結果・確率の文・次の解き直しの日と間隔（1日に戻る）。間違えた答えの確率を出す', async () => {
    const { user, probe } = renderQuiz({ mode: 'review', previousIntervalDays: 7 });
    await user.click(handButtons()[5] as HTMLElement); // 3p など、AI が選ばない牌
    await user.type(reasonBox(), '試験');
    await user.click(submit());
    await revealed();
    const verdict = document.querySelector('[data-ai="verdict"]') as HTMLElement;
    expect(verdict.getAttribute('data-result')).toBe(probe.recorded[0]?.correct ? 'ok' : 'ng');
    expect(verdict.querySelector('.v-badge')?.textContent).toBe(probe.recorded[0]?.correct ? '正解' : '不正解');
    // 正解の決まり（E-59）: 1位の手と確率、その半分の確率
    expect(verdict.querySelector('.v-text')?.textContent).toMatch(
      / は AI が (\d+\.\d\d%|<0\.01%) の確率で選ぶ手です正解は、AI の1位（打\S+ \d+\.\d\d%）か、その半分の \d+\.\d\d% 以上の手$/,
    );
    if (probe.recorded[0]?.correct === false) {
      expect(verdict.querySelector('.v-line')?.textContent).toBe('次の解き直し 1日後（10月10日）');
      expect(verdict.querySelector('.v-why')?.textContent).toBe('間違えたので、間隔を 1日に戻します');
    }
    // 見出しの「実戦」は、答え合わせのあとの評価に出る（AI の評価の棒）
    expect(screen.getAllByText('実戦', { exact: false }).length).toBeGreaterThan(0);
  });

  it('正解: 間隔が伸びる（3日 → 7日。10月9日の 7日後は 10月16日）', async () => {
    const { user } = renderQuiz({ mode: 'review', previousIntervalDays: 3 });
    // 打7s は、この場面で AI が選ぶ手（打1s は 2.28% で、正解の基準 5% に届かない）
    await user.click(screen.getAllByRole('button', { name: '七索を切る' })[0] as HTMLElement);
    await user.type(reasonBox(), '孤立牌を切る');
    await user.click(submit());
    await revealed();
    const verdict = document.querySelector('[data-ai="verdict"]') as HTMLElement;
    expect(verdict.getAttribute('data-result')).toBe('ok');
    expect(verdict.querySelector('.v-badge')?.textContent).toBe('正解');
    expect(verdict.querySelector('.v-line')?.textContent).toBe('次の解き直し 7日後（10月16日）');
    expect(verdict.querySelector('.v-why')?.textContent).toBe('間隔 3日 → 7日');
  });

  it('正解でも選び直したら、間隔は伸ばさない', async () => {
    const { user } = renderQuiz({ mode: 'review', previousIntervalDays: 3 });
    await user.click(handButtons()[0] as HTMLElement);
    await user.click(screen.getAllByRole('button', { name: '七索を切る' })[0] as HTMLElement);
    await user.type(reasonBox(), '考え直した');
    await user.click(submit());
    await revealed();
    const verdict = document.querySelector('[data-ai="verdict"]') as HTMLElement;
    expect(verdict.getAttribute('data-result')).toBe('ok');
    expect(verdict.querySelector('.v-line')?.textContent).toBe('次の解き直し 3日後（10月12日）');
    expect(verdict.querySelector('.v-why')?.textContent).toBe('答えを選び直したので、間隔は伸ばしません（3日のまま）');
  });
});

describe('すでに答えた問題を開く', () => {
  it('保存してある答えから、答え合わせのあとの形で開く（理由・時間・選び直しの回数・原因）。キーボードの位置は奪わない', () => {
    const existing = answerRow({
      id: 3,
      session_id: 'sess',
      decision_key: 'k3h0e15',
      choice: { type: 'dahai', tile: '1s' },
      reason: '前に書いた理由',
      duration_ms: 42_000,
      reselect_count: 2,
      causes: ['value', 'shape'],
      principle: '孤立牌から',
    });
    renderQuiz({ existing });
    expect(document.querySelector('.qz')?.getAttribute('data-state')).toBe('revealed');
    expect(screen.getByText('前に書いた理由')).toBeInTheDocument();
    expect(document.querySelector('.meta')?.textContent).toBe('答えるまで 0:42 · 選び直し 2回');
    expect(screen.getByRole('checkbox', { name: '形の質' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: '打点' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: '守備' })).not.toBeChecked();
    expect(screen.getByLabelText('学んだ原則（1行）')).toHaveValue('孤立牌から');
    expect(screen.getByRole('heading', { level: 2, name: '自分の答え' })).not.toHaveFocus();
    expect(screen.queryByRole('button', { name: '答え合わせ' })).toBeNull();
  });
});

describe('E-59 前の決まり（確率 5% 以上で正解）で判定して保存した答え', () => {
  /** 1位の確率の半分より低く、5% 以上の打牌がある判断（前の決まりでは正解、いまの決まりでは不正解になる手）。 */
  const isBetween = (decision: Decision) => {
    if (decision.kind !== 'discard') return false;
    const [top, ...rest] = discardCandidates(decision.entry);
    return top !== undefined && rest.some((c) => c.probability >= 0.05 && c.probability < top.probability / 2);
  };

  it('保存した判定（正解）のまま出し、いまの決まりと違うことを一言添える。いまの決まりで答えた答えには添えない', () => {
    const decision = decisionOf('fx1a', { find: isBetween });
    const [top, ...rest] = discardCandidates(decision.entry);
    const tile = rest.find((c) => c.probability >= 0.05 && c.probability < (top?.probability ?? 0) / 2)?.tile as string;
    const existing = answerRow({
      id: 9,
      session_id: 'sess',
      decision_key: keyOfDecision(decision),
      choice: { type: 'dahai', tile: tile as never },
      correct: true,
    });
    renderQuiz({ key: keyOfDecision(decision), existing });
    const verdict = document.querySelector('[data-ai="verdict"]') as HTMLElement;
    expect(verdict.getAttribute('data-result')).toBe('ok');
    expect(verdict.querySelector('.v-badge')?.textContent).toBe('正解');
    expect(verdict.querySelector('.v-old')?.textContent).toBe('この答えは、前の決まり（AI の確率 5% 以上で正解）で判定しました');
    cleanup();
    // いまの決まりで不正解と判定して保存した同じ答えには、添えない
    renderQuiz({ key: keyOfDecision(decision), existing: { ...existing, correct: false } });
    const again = document.querySelector('[data-ai="verdict"]') as HTMLElement;
    expect(again.querySelector('.v-badge')?.textContent).toBe('不正解');
    expect(again.querySelector('.v-old')).toBeNull();
  });
});

describe('U-19 ドラを目立たせる', () => {
  const kindsOf = (decision: Decision) => doraKinds(decision.board.doraMarkers);

  it('既定は切: ページの印は off。どの牌にも is-dora が付かない', () => {
    renderQuiz();
    expect(document.querySelector('.qz')?.getAttribute('data-dora')).toBe('off');
    expect(document.querySelectorAll('.is-dora')).toHaveLength(0);
    // 凡例の「ドラ」の見本も、設定が切のときは出さない（凡例は、卓の上の説明のアイコンの中）
    expect(document.querySelector('.lg-dora')).toBeNull();
  });

  it('入にすると: ドラ表示牌が指す牌（手牌・河・副露）にだけ is-dora。ドラ表示牌そのものと、鳴かれて薄くなった牌には付けない', () => {
    // FX-4 東2局1本場 6巡目: 手牌に、ドラ表示牌が指す 3p がある
    const { decision } = renderQuiz({ report: 'fx4', key: 'k1h1e6', highlightDora: true });
    expect(document.querySelector('.qz')?.getAttribute('data-dora')).toBe('on');
    const kinds = kindsOf(decision);
    expect(kinds.size).toBeGreaterThan(0);
    const dora = [...document.querySelectorAll('.is-dora')].filter((tile) => tile.closest('.legend') === null);
    expect(dora.length).toBeGreaterThan(0);
    // ドラ表示牌と、それが指すドラ（中央の箱）は付けない。凡例には「ドラ」の見本が出る
    expect(document.querySelector('.dora-t .is-dora, .info-strip .is-dora')).toBeNull();
    expect(document.querySelector('.legend .lg-dora .is-dora')).not.toBeNull();
    // 鳴かれた牌（薄い牌）には付けない
    expect(document.querySelector('.called.is-dora')).toBeNull();
    // 付いた牌は、読み上げに「（ドラ）」が入る
    for (const tile of dora) {
      const label = tile.getAttribute('aria-label') ?? tile.querySelector('img')?.getAttribute('alt') ?? '';
      expect(label).toMatch(/（ドラ）/);
    }
    // 手牌で付く牌は、ドラ表示牌が指す種類の牌とちょうど同じ（ツモ牌を含む）
    const { hand, drawn } = decision.board;
    const expected = [...hand, ...(drawn === null ? [] : [drawn])].filter((tile) => kinds.has(tileKind(tile))).length;
    expect(expected).toBeGreaterThan(0);
    expect(document.querySelectorAll('.hand .tile-btn.is-dora')).toHaveLength(expected);
    for (const button of document.querySelectorAll('.hand .tile-btn.is-dora')) {
      expect(button.getAttribute('aria-label')).toMatch(/（ドラ）/);
    }
  });
});
