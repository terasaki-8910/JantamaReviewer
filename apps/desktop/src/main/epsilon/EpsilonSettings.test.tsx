/**
 * F26 設定のページの「Epsilon の解析」の欄（docs/epsilon-ui.md の 6 章）。状態の 1 行（使える・使えない・Mac）、エンジンのフォルダ（選ぶ・選びを外す）、
 * 自動の解析のチェック、結果の無い半荘のまとめての解析（進み具合・止める・返り値の数）、失敗の理由、本体の状態が読めない間は何も出さないことを確かめる。
 */
import { open } from '@tauri-apps/plugin-dialog';
import { act, cleanup, configure, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { baseSettings, installTauriMock, type TauriMock } from '../../../tests/tauri-mock';
import type { EpsilonStatus } from '../../api/epsilon';
import { SettingsPage } from '../SettingsPage';
import { EPSILON_HELP, EPSILON_HELP_MAC, SECTION_TITLE, epsilonHelp, queuedText, statusText } from './EpsilonSettings';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), convertFileSrc: (path: string) => path }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn() }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn(), save: vi.fn() }));

configure({ asyncUtilTimeout: 5000 });

afterEach(() => {
  cleanup();
  vi.mocked(open).mockReset();
});

const MODEL = { id: 'epsilon-prism', revision: 'v760', displayName: 'Epsilon-Prism', version: 'v760' };

const AVAILABLE: EpsilonStatus = {
  supported: true,
  available: true,
  engineDir: 'C:/Epsilon/resources/engine',
  source: 'installed',
  model: MODEL,
  reason: null,
  auto: true,
  running: false,
  busy: 0,
};
const MISSING: EpsilonStatus = { ...AVAILABLE, available: false, engineDir: null, source: null, model: null, reason: 'Epsilon の解析エンジンが見つかりません' };
const UNSUPPORTED: EpsilonStatus = { ...MISSING, supported: false, reason: 'この OS では使えません' };

type Handlers = NonNullable<Parameters<typeof installTauriMock>[0]>['handlers'];

function setup(handlers: Handlers = {}, settings: Record<string, unknown> = {}): TauriMock {
  return installTauriMock({ settings: { ...baseSettings, ...settings }, handlers });
}

async function openSection(): Promise<HTMLElement> {
  render(<SettingsPage />);
  const group = await screen.findByRole('group', { name: SECTION_TITLE });
  return group;
}

describe('F26 設定: Epsilon の解析の欄', () => {
  it('使えるとき: 状態の 1 行は「使えます: モデル 版（見つけた場所）」。エンジンのフォルダと 3 つの操作が出る', async () => {
    setup({ epsilon_status: () => AVAILABLE });
    const group = await openSection();
    expect(group.textContent).toContain('使えます: Epsilon-Prism v760（インストール先）');
    expect(within(group).getByText('C:/Epsilon/resources/engine', { exact: false }).textContent).toBe('エンジンのフォルダ: C:/Epsilon/resources/engine');
    expect(within(group).getByRole('button', { name: 'フォルダを選ぶ' })).toBeEnabled();
    expect(within(group).queryByRole('button', { name: '選びを外す' })).toBeNull();
    expect(within(group).getByRole('checkbox', { name: '取り込んだら Epsilon で解析する' })).toBeChecked();
    expect(within(group).getByRole('button', { name: '結果の無い半荘を解析する' })).toBeEnabled();
    expect(within(group).getByRole('button', { name: 'Epsilon の解析の説明' })).toBeInTheDocument();
  });

  it('見つけた場所の名前は 3 つ（設定で選んだフォルダ・環境変数・インストール先）', () => {
    expect(statusText({ ...AVAILABLE, source: 'setting' })).toBe('使えます: Epsilon-Prism v760（設定で選んだフォルダ）');
    expect(statusText({ ...AVAILABLE, source: 'env' })).toBe('使えます: Epsilon-Prism v760（環境変数）');
    expect(statusText({ ...AVAILABLE, source: 'installed' })).toBe('使えます: Epsilon-Prism v760（インストール先）');
  });

  it('使えないとき: 「使えません: 理由」。フォルダを選ぶことはできるが、解析は押せない', async () => {
    setup({ epsilon_status: () => MISSING });
    const group = await openSection();
    expect(group.textContent).toContain('使えません: Epsilon の解析エンジンが見つかりません');
    expect(group.textContent).not.toContain('エンジンのフォルダ');
    expect(within(group).getByRole('button', { name: 'フォルダを選ぶ' })).toBeEnabled();
    expect(within(group).getByRole('button', { name: '結果の無い半荘を解析する' })).toBeDisabled();
  });

  it('使えない OS: 「この OS では使えません」の 1 行だけ。ボタンもチェックも無い（Windows と macOS は使える）', async () => {
    setup({ epsilon_status: () => UNSUPPORTED });
    const group = await openSection();
    expect(group.textContent).toContain('この OS では使えません');
    expect(group.textContent).not.toContain('Windows だけ');
    expect(within(group).queryAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual(['Epsilon の解析の説明']);
    expect(within(group).queryByRole('checkbox')).toBeNull();
  });

  it('本体の状態が読めない間（命令に答えが無い）は、欄ごと出さない', async () => {
    setup({});
    render(<SettingsPage />);
    await screen.findByRole('checkbox', { name: 'ドラを目立たせる' });
    await new Promise((done) => setTimeout(done, 40));
    expect(screen.queryByRole('group', { name: SECTION_TITLE })).toBeNull();
    expect(document.body.textContent).not.toContain('Epsilon');
  });

  it('説明のアイコンの文は、設計のとおり', async () => {
    setup({ epsilon_status: () => AVAILABLE });
    const group = await openSection();
    const tip = within(group).getByRole('button', { name: 'Epsilon の解析の説明' });
    const text = document.getElementById(tip.getAttribute('aria-describedby') ?? '')?.textContent;
    expect(text).toBe(EPSILON_HELP);
    expect(EPSILON_HELP).toBe(
      'Epsilon AI Reviewer（KoutaChan 作、GPL-3.0）を別にインストールして使います。JantamaReviewer には入っていません。解析はこの PC の中だけで動き、通信しません。モデルが新しくなったら、結果の無い半荘を解析し直します。',
    );
  });

  it('macOS の説明の文は、Akagi 用の bot の ZIP と、その置き場と、Finder で展開しないことを書く', () => {
    expect(epsilonHelp('windows')).toBe(EPSILON_HELP);
    expect(epsilonHelp('macos')).toBe(EPSILON_HELP_MAC);
    for (const words of ['epsilon-prism-macos-arm64.zip', 'epsilon/engine', 'Finder', 'GPL-3.0', '通信しません']) {
      expect(EPSILON_HELP_MAC).toContain(words);
    }
  });

  it('フォルダを選ぶ: ダイアログで選んだパスを本体に渡し、返った状態に替わる（「選びを外す」が出る）。ダイアログをやめたら、何もしない', async () => {
    let current: EpsilonStatus = AVAILABLE;
    const mock = setup({
      epsilon_status: () => current,
      choose_epsilon_engine_dir: (args) => {
        const path = (args as { path: string | null }).path;
        current = path === null ? AVAILABLE : { ...AVAILABLE, engineDir: path, source: 'setting' };
        return current;
      },
    });
    const group = await openSection();
    const user = userEvent.setup();
    vi.mocked(open).mockResolvedValueOnce(null);
    await user.click(within(group).getByRole('button', { name: 'フォルダを選ぶ' }));
    expect(mock.calls().filter((call) => call.cmd === 'choose_epsilon_engine_dir')).toEqual([]);
    vi.mocked(open).mockResolvedValueOnce('D:/engine');
    await user.click(within(group).getByRole('button', { name: 'フォルダを選ぶ' }));
    await waitFor(() => expect(within(group).getByText('D:/engine', { exact: false }).textContent).toBe('エンジンのフォルダ: D:/engine'));
    expect(mock.calls().filter((call) => call.cmd === 'choose_epsilon_engine_dir')).toEqual([{ cmd: 'choose_epsilon_engine_dir', args: { path: 'D:/engine' } }]);
    expect(group.textContent).toContain('（設定で選んだフォルダ）');
    await user.click(within(group).getByRole('button', { name: '選びを外す' }));
    await waitFor(() => expect(within(group).queryByRole('button', { name: '選びを外す' })).toBeNull());
    expect(mock.calls().filter((call) => call.cmd === 'choose_epsilon_engine_dir').at(-1)).toEqual({ cmd: 'choose_epsilon_engine_dir', args: { path: null } });
  });

  it('使えないフォルダを選ぶと、本体が返した理由をそのまま出し、状態は変わらない', async () => {
    setup({
      epsilon_status: () => AVAILABLE,
      choose_epsilon_engine_dir: () => {
        throw 'このフォルダには、解析エンジンがありません';
      },
    });
    const group = await openSection();
    vi.mocked(open).mockResolvedValueOnce('D:/wrong');
    await userEvent.setup().click(within(group).getByRole('button', { name: 'フォルダを選ぶ' }));
    expect((await within(group).findByRole('alert')).textContent).toBe('このフォルダには、解析エンジンがありません');
    expect(group.textContent).toContain('使えます: Epsilon-Prism v760');
  });

  it('自動の解析のチェック: 設定の epsilon_auto を保存する（無ければ入）', async () => {
    const mock = setup({ epsilon_status: () => AVAILABLE });
    const group = await openSection();
    const check = within(group).getByRole('checkbox', { name: '取り込んだら Epsilon で解析する' });
    expect(check).toBeChecked();
    await userEvent.setup().click(check);
    await waitFor(() => expect(check).not.toBeChecked());
    const saved = mock.calls().filter((call) => call.cmd === 'set_settings');
    expect(saved).toHaveLength(1);
    expect((saved[0]?.args as { settings: { epsilon_auto: boolean } }).settings.epsilon_auto).toBe(false);
  });

  it('設定に epsilon_auto が切で入っていれば、チェックは外れている', async () => {
    setup({ epsilon_status: () => AVAILABLE }, { epsilon_auto: false });
    const group = await openSection();
    expect(within(group).getByRole('checkbox', { name: '取り込んだら Epsilon で解析する' })).not.toBeChecked();
  });

  it('結果の無い半荘を解析する: 名前を渡さずに頼み、返り値の数（足した・解析済み・結果を取り込む前）を 1 行で出す', async () => {
    const mock = setup({
      epsilon_status: () => AVAILABLE,
      epsilon_analyze: () => ({ queued: ['a', 'b', 'c'], alreadyQueued: 0, alreadyDone: 2, withoutReport: 1, unknown: [] }),
    });
    const group = await openSection();
    await userEvent.setup().click(within(group).getByRole('button', { name: '結果の無い半荘を解析する' }));
    await within(group).findByText('足した 3・解析済み 2・結果を取り込む前 1');
    expect(mock.calls().filter((call) => call.cmd === 'epsilon_analyze')).toEqual([{ cmd: 'epsilon_analyze', args: { sessionIds: null } }]);
    expect(queuedText({ queued: [], alreadyQueued: 0, alreadyDone: 0, withoutReport: 0, unknown: [] })).toBe('足した 0・解析済み 0・結果を取り込む前 0');
  });

  it('解析している間: 進み具合「解析中 3/12」と「止める」。止めると、本体に頼み、進み具合は消える。解析のボタンは押せない', async () => {
    let running = { running: true, busy: 9 };
    const mock = setup({
      epsilon_status: () => ({ ...AVAILABLE, ...running }),
      epsilon_cancel: () => {
        running = { running: false, busy: 0 };
        return null;
      },
    });
    const group = await openSection();
    expect(within(group).getByRole('button', { name: '結果の無い半荘を解析する' })).toBeDisabled();
    expect(group.textContent).toContain('解析中');
    act(() => mock.emit('epsilon-progress', { sessionId: 's1', done: 3, total: 12, state: 'running', error: null }));
    await within(group).findByText('解析中 3/12');
    await userEvent.setup().click(within(group).getByRole('button', { name: '止める' }));
    await waitFor(() => expect(within(group).queryByRole('button', { name: '止める' })).toBeNull());
    expect(mock.calls().filter((call) => call.cmd === 'epsilon_cancel')).toHaveLength(1);
    expect(within(group).getByRole('button', { name: '結果の無い半荘を解析する' })).toBeEnabled();
  });
});
