/**
 * R19 設定の「Epsilon の解析」の欄に足した 2 つ（docs/epsilon-ui.md の 10 章）: 「判定に使う AI」の選び（設定 main_ai）と、「モデル」の行（設定 epsilon_model）。
 * 選びは Epsilon の欄の中にだけ出る（欄が出ないとき＝Mac・本体の状態が読めないときは出ない）。使えないときは、理由つきで押せない。
 * モデルの行は、使っているモデルを出し、エンジンの一覧に 2 つ以上あるときだけ選べる。
 */
import { cleanup, configure, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { baseSettings, installTauriMock, type TauriMock } from '../../../tests/tauri-mock';
import type { EpsilonStatus } from '../../api/epsilon';
import { SettingsPage } from '../SettingsPage';
import { UndoProvider } from '../undo/UndoProvider';
import { MAIN_AI_CHOICES, MAIN_AI_HELP, MAIN_AI_TITLE, MODEL_TITLE, SECTION_TITLE, mainAiDisabled } from './EpsilonSettings';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), convertFileSrc: (path: string) => path }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn() }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn(), save: vi.fn() }));

configure({ asyncUtilTimeout: 5000 });

afterEach(() => {
  cleanup();
});

const PRISM = { id: 'epsilon-prism', revision: 'v760', displayName: 'Epsilon-Prism', version: 'v760' };
const NEXT = { id: 'epsilon-prism', revision: 'v800', displayName: 'Epsilon-Prism', version: 'v800' };

const ONE_MODEL: EpsilonStatus = {
  supported: true,
  available: true,
  engineDir: 'C:/Epsilon/resources/engine',
  source: 'installed',
  model: PRISM,
  reason: null,
  auto: true,
  running: false,
  busy: 0,
  models: [PRISM],
  defaultModel: PRISM,
  modelNote: null,
};
const TWO_MODELS: EpsilonStatus = { ...ONE_MODEL, models: [PRISM, NEXT], defaultModel: PRISM };
const MISSING: EpsilonStatus = { ...ONE_MODEL, available: false, engineDir: null, source: null, model: null, reason: 'Epsilon の解析エンジンが見つかりません', models: [], defaultModel: null };
const MAC: EpsilonStatus = { ...MISSING, supported: false, reason: 'この OS では使えません' };

type Handlers = NonNullable<Parameters<typeof installTauriMock>[0]>['handlers'];

function setup(handlers: Handlers = {}, settings: Record<string, unknown> = {}): TauriMock {
  return installTauriMock({ settings: { ...baseSettings, ...settings }, handlers });
}

/** 設定のページを描く（選びのメニュー `Popup` は、取り消しの積み重ねの中で動く）。 */
function renderSettings() {
  return render(
    <UndoProvider>
      <SettingsPage />
    </UndoProvider>,
  );
}

async function openSection(): Promise<HTMLElement> {
  renderSettings();
  return screen.findByRole('group', { name: SECTION_TITLE });
}

const savedSettings = (mock: TauriMock) =>
  mock
    .calls()
    .filter((call) => call.cmd === 'set_settings')
    .map((call) => (call.args as { settings: Record<string, unknown> }).settings);

describe('R19 設定: 判定に使う AI', () => {
  it('Epsilon の欄の中に、題「判定に使う AI」と 2 つの選択肢。既定は Mortal', async () => {
    setup({ epsilon_status: () => ONE_MODEL });
    const group = await openSection();
    const choices = within(group).getByRole('group', { name: MAIN_AI_TITLE });
    const radios = within(choices).getAllByRole('radio');
    expect(radios.map((radio) => radio.parentElement?.textContent)).toEqual(['Mortal（Epsilon の評価は横に出す）', 'Epsilon（Mortal の評価は横に出す）']);
    expect(MAIN_AI_CHOICES.map((choice) => choice.label)).toEqual(['Mortal（Epsilon の評価は横に出す）', 'Epsilon（Mortal の評価は横に出す）']);
    expect(radios[0]).toBeChecked();
    expect(radios[1]).not.toBeChecked();
    expect(radios.every((radio) => (radio as HTMLInputElement).disabled === false)).toBe(true);
    expect(choices.textContent).toContain(MAIN_AI_HELP);
  });

  it('Epsilon を選ぶと、設定 main_ai に epsilon を保存する（ほかの設定は、そのまま）。Mortal に戻すと mortal', async () => {
    const mock = setup({ epsilon_status: () => ONE_MODEL });
    const group = await openSection();
    const user = userEvent.setup();
    await user.click(within(group).getByRole('radio', { name: /^Epsilon（Mortal/ }));
    await waitFor(() => expect(within(group).getByRole('radio', { name: /^Epsilon（Mortal/ })).toBeChecked());
    await user.click(within(group).getByRole('radio', { name: /^Mortal（Epsilon/ }));
    await waitFor(() => expect(within(group).getByRole('radio', { name: /^Mortal（Epsilon/ })).toBeChecked());
    const saved = savedSettings(mock);
    expect(saved.map((settings) => settings.main_ai)).toEqual(['epsilon', 'mortal']);
    expect(saved[0]?.daily_count).toBe(baseSettings.daily_count);
  });

  it('設定に main_ai が epsilon で入っていれば、Epsilon が選ばれている。知らない値は Mortal', async () => {
    setup({ epsilon_status: () => ONE_MODEL }, { main_ai: 'epsilon' });
    const group = await openSection();
    expect(within(group).getByRole('radio', { name: /^Epsilon（Mortal/ })).toBeChecked();
    cleanup();
    setup({ epsilon_status: () => ONE_MODEL }, { main_ai: 'kimi' });
    const again = await openSection();
    expect(within(again).getByRole('radio', { name: /^Mortal（Epsilon/ })).toBeChecked();
  });

  it('エンジンが使えないとき: 押せず、理由を添える（Mortal を選んでいるので、戻す道も要らない）', async () => {
    setup({ epsilon_status: () => MISSING });
    const group = await openSection();
    const choices = within(group).getByRole('group', { name: MAIN_AI_TITLE });
    for (const radio of within(choices).getAllByRole('radio')) expect(radio).toBeDisabled();
    expect(choices.textContent).toContain('Epsilon の解析エンジンが使えないので、選べません。（Epsilon の解析エンジンが見つかりません）');
    expect(choices.textContent).not.toContain(MAIN_AI_HELP);
  });

  it('Epsilon を選んでいてエンジンが使えなくなったとき: Epsilon は押せないが、Mortal に戻す道は残す', async () => {
    const mock = setup({ epsilon_status: () => MISSING }, { main_ai: 'epsilon' });
    const group = await openSection();
    const mortal = within(group).getByRole('radio', { name: /^Mortal（Epsilon/ });
    expect(mortal).toBeEnabled();
    expect(within(group).getByRole('radio', { name: /^Epsilon（Mortal/ })).toBeDisabled();
    await userEvent.setup().click(mortal);
    await waitFor(() => expect(mortal).toBeChecked());
    expect(savedSettings(mock).map((settings) => settings.main_ai)).toEqual(['mortal']);
    expect(mainAiDisabled(false, 'epsilon', 'mortal')).toBe(false);
    expect(mainAiDisabled(false, 'epsilon', 'epsilon')).toBe(true);
    expect(mainAiDisabled(false, 'mortal', 'mortal')).toBe(true);
    expect(mainAiDisabled(true, 'mortal', 'epsilon')).toBe(false);
  });

  it('Epsilon の欄が出ないとき（Mac・本体の状態が読めない間）は、選びも出ない', async () => {
    setup({ epsilon_status: () => MAC });
    const group = await openSection();
    expect(within(group).queryByRole('group', { name: MAIN_AI_TITLE })).toBeNull();
    expect(within(group).queryByRole('radio')).toBeNull();
    cleanup();
    setup({});
    renderSettings();
    await screen.findByRole('checkbox', { name: 'ドラを目立たせる' });
    await new Promise((done) => setTimeout(done, 40));
    expect(screen.queryByText(MAIN_AI_TITLE)).toBeNull();
  });
});

describe('R19 設定: モデル', () => {
  it('モデルが 1 つ: 使っているモデル（名前と版）を出すだけ。選ぶボタンは出ない', async () => {
    setup({ epsilon_status: () => ONE_MODEL });
    const group = await openSection();
    const row = within(group).getByRole('group', { name: MODEL_TITLE });
    expect(row.textContent).toBe('モデルEpsilon-Prism v760');
    expect(within(row).queryByRole('button')).toBeNull();
  });

  it('古い形の状態（モデルの一覧が無い）でも、使っているモデルを出す（選びは出ない）', async () => {
    const { models: _models, defaultModel: _default, modelNote: _note, ...old } = ONE_MODEL;
    setup({ epsilon_status: () => old });
    const group = await openSection();
    const row = within(group).getByRole('group', { name: MODEL_TITLE });
    expect(row.textContent).toBe('モデルEpsilon-Prism v760');
  });

  it('モデルが 2 つ: 選ぶボタン（いまのモデルが見える）。開くと 2 つ並び、既定に印が付く', async () => {
    setup({ epsilon_status: () => TWO_MODELS });
    const group = await openSection();
    const row = within(group).getByRole('group', { name: MODEL_TITLE });
    const button = within(row).getByRole('button', { name: 'モデルを選ぶ（いま Epsilon-Prism v760）' });
    expect(button.textContent).toBe('Epsilon-Prism v760');
    await userEvent.setup().click(button);
    const menu = screen.getByRole('menu', { name: MODEL_TITLE });
    const items = within(menu).getAllByRole('menuitemradio');
    expect(items.map((item) => item.textContent)).toEqual(['Epsilon-Prism v760既定', 'Epsilon-Prism v800']);
    expect(items[0]).toHaveAttribute('aria-checked', 'true');
    expect(items[1]).toHaveAttribute('aria-checked', 'false');
  });

  it('既定でないモデルを選ぶと、設定 epsilon_model に「モデル@版」を保存し、状態を読み直す。既定を選ぶと null', async () => {
    let chosen: string | null = null;
    const mock = setup(
      {
        epsilon_status: () => (chosen === null ? TWO_MODELS : { ...TWO_MODELS, model: NEXT }),
        set_settings: (args) => {
          chosen = (args as { settings: { epsilon_model: string | null } }).settings.epsilon_model ?? null;
          return (args as { settings: unknown }).settings;
        },
      },
      {},
    );
    const group = await openSection();
    const user = userEvent.setup();
    await user.click(within(group).getByRole('button', { name: 'モデルを選ぶ（いま Epsilon-Prism v760）' }));
    await user.click(within(screen.getByRole('menu', { name: MODEL_TITLE })).getByRole('menuitemradio', { name: 'Epsilon-Prism v800' }));
    await waitFor(() => expect(within(group).getByRole('button', { name: 'モデルを選ぶ（いま Epsilon-Prism v800）' })).toBeInTheDocument());
    expect(savedSettings(mock).map((settings) => settings.epsilon_model)).toEqual(['epsilon-prism@v800']);
    await user.click(within(group).getByRole('button', { name: 'モデルを選ぶ（いま Epsilon-Prism v800）' }));
    await user.click(within(screen.getByRole('menu', { name: MODEL_TITLE })).getByRole('menuitemradio', { name: /^Epsilon-Prism v760/ }));
    await waitFor(() => expect(within(group).getByRole('button', { name: 'モデルを選ぶ（いま Epsilon-Prism v760）' })).toBeInTheDocument());
    expect(savedSettings(mock).map((settings) => settings.epsilon_model)).toEqual(['epsilon-prism@v800', null]);
  });

  it('選んだモデルが一覧に無くて既定に戻したとき: 理由を、モデルの行に出す', async () => {
    const note = '選んだモデル（old@v1）はエンジンの一覧に無いので、既定の Epsilon-Prism v760 を使います';
    setup({ epsilon_status: () => ({ ...ONE_MODEL, modelNote: note }) }, { epsilon_model: 'old@v1' });
    const group = await openSection();
    const row = within(group).getByRole('group', { name: MODEL_TITLE });
    expect(within(row).getByRole('status').textContent).toBe(note);
  });

  it('エンジンが使えないとき: モデルの行は出さない（使うモデルが決まらない）', async () => {
    setup({ epsilon_status: () => MISSING });
    const group = await openSection();
    expect(within(group).queryByRole('group', { name: MODEL_TITLE })).toBeNull();
  });
});
