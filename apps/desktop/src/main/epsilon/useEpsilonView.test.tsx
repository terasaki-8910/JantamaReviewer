/**
 * 半荘の Epsilon の結果の用意（F26。下書き）の試験。結果のコマンドの偽物の上で、用意の順（置いてある結果 → 読み取り → 判断への当てはめ）・
 * 結果が無いとき・解析の知らせ（待っている間・終わったら読み直す・失敗）・別の半荘の知らせを見ないこと・読めない文書の理由を確かめる。
 */
import { listen } from '@tauri-apps/api/event';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { fx4EpsilonText, fx4Game } from '../../../tests/epsilon-fixtures';
import { installTauriMock } from '../../../tests/tauri-mock';
import { useEpsilonView } from './useEpsilonView';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn() }));

afterEach(() => {
  vi.restoreAllMocks();
});

const game = fx4Game();
const stored = { fileName: 'epsilon-prism@v760.json.gz', text: fx4EpsilonText() };

describe('F26 Epsilon の結果の用意', () => {
  it('使わないあいだ（切・半荘がまだ無い）は、何も呼ばない', () => {
    const mock = installTauriMock({ handlers: { read_epsilon_result: () => stored } });
    const off = renderHook(() => useEpsilonView('s1', game, false));
    expect(off.result.current.load).toEqual({ kind: 'idle' });
    const noGame = renderHook(() => useEpsilonView('s1', null));
    expect(noGame.result.current.load).toEqual({ kind: 'idle' });
    expect(noGame.result.current.alignment).toBeNull();
    expect(mock.calls()).toEqual([]);
  });

  it('置いてある結果を読み、半荘の判断に当てはめる（FX-4 の判断 70 が、全部当てはまる）', async () => {
    const mock = installTauriMock({ handlers: { read_epsilon_result: () => stored } });
    const { result } = renderHook(() => useEpsilonView('s1', game));
    expect(result.current.load).toEqual({ kind: 'loading' });
    await waitFor(() => expect(result.current.load).toEqual({ kind: 'ready' }));
    expect(result.current.fileName).toBe('epsilon-prism@v760.json.gz');
    expect(result.current.result?.format).toBe(6);
    expect(result.current.alignment?.unaligned).toEqual([]);
    expect(result.current.alignment?.problems).toEqual([]);
    expect(result.current.alignment?.judgements).toHaveLength(70);
    expect(mock.calls()).toEqual([{ cmd: 'read_epsilon_result', args: { sessionId: 's1' } }]);
  });

  it('結果が無ければ none。解析の知らせで待っている間は analyzing、終わったら読み直して ready。別の半荘の知らせは見ない', async () => {
    let text: typeof stored | null = null;
    const mock = installTauriMock({ handlers: { read_epsilon_result: () => text } });
    const { result } = renderHook(() => useEpsilonView('s1', game));
    await waitFor(() => expect(result.current.load).toEqual({ kind: 'none' }));
    await waitFor(() => expect(vi.mocked(listen)).toHaveBeenCalled());
    act(() => mock.emit('epsilon-progress', { sessionId: 'other', done: 1, total: 2, state: 'running', error: null }));
    expect(result.current.load).toEqual({ kind: 'none' });
    act(() => mock.emit('epsilon-progress', { sessionId: 's1', done: 0, total: 2, state: 'running', error: null }));
    expect(result.current.load).toEqual({ kind: 'analyzing', done: 0, total: 2 });
    text = stored;
    act(() => mock.emit('epsilon-progress', { sessionId: 's1', done: 1, total: 2, state: 'done', error: null }));
    await waitFor(() => expect(result.current.load).toEqual({ kind: 'ready' }));
    expect(mock.count('read_epsilon_result')).toBe(2);
    expect(result.current.alignment?.judgements).toHaveLength(70);
  });

  it('解析が失敗したと知らされたら、その理由を持つ。もう一度読むと、結果を探し直す', async () => {
    let text: typeof stored | null = null;
    const mock = installTauriMock({ handlers: { read_epsilon_result: () => text } });
    const { result } = renderHook(() => useEpsilonView('s1', game));
    await waitFor(() => expect(result.current.load).toEqual({ kind: 'none' }));
    await waitFor(() => expect(vi.mocked(listen)).toHaveBeenCalled());
    act(() => mock.emit('epsilon-progress', { sessionId: 's1', done: 1, total: 1, state: 'failed', error: 'エンジンが止まりました' }));
    expect(result.current.load).toEqual({ kind: 'error', message: 'エンジンが止まりました' });
    text = stored;
    act(() => result.current.reload());
    await waitFor(() => expect(result.current.load).toEqual({ kind: 'ready' }));
  });

  it('読めない文書（知らない形の番号）は、理由を持つ。コマンドの失敗も、理由にする', async () => {
    installTauriMock({ handlers: { read_epsilon_result: () => ({ fileName: 'x.json.gz', text: '{"format": 5}' }) } });
    const bad = renderHook(() => useEpsilonView('s1', game));
    await waitFor(() => expect(bad.result.current.load.kind).toBe('error'));
    expect(bad.result.current.load).toMatchObject({ message: expect.stringContaining('読めません') });
    expect(bad.result.current.alignment).toBeNull();
    installTauriMock({
      handlers: {
        read_epsilon_result: () => {
          throw new Error('半荘が見つかりません: s1');
        },
      },
    });
    const failing = renderHook(() => useEpsilonView('s1', game));
    await waitFor(() => expect(failing.result.current.load).toEqual({ kind: 'error', message: '半荘が見つかりません: s1' }));
  });

  it('半荘を替えると、その半荘の結果を読む（前の半荘の結果は見せない）', async () => {
    const mock = installTauriMock({
      handlers: { read_epsilon_result: (args) => ((args as { sessionId: string }).sessionId === 's1' ? stored : null) },
    });
    const { result, rerender } = renderHook(({ id }) => useEpsilonView(id, game), { initialProps: { id: 's1' } });
    await waitFor(() => expect(result.current.load).toEqual({ kind: 'ready' }));
    rerender({ id: 's2' });
    expect(result.current.result).toBeNull();
    expect(result.current.load).toEqual({ kind: 'loading' });
    await waitFor(() => expect(result.current.load).toEqual({ kind: 'none' }));
    expect(mock.calls().filter((call) => call.cmd === 'read_epsilon_result').map((call) => call.args)).toEqual([
      { sessionId: 's1' },
      { sessionId: 's2' },
    ]);
  });

  it('画面を離れたあとに読み終わっても、落ちない', async () => {
    let release: (value: typeof stored) => void = () => undefined;
    installTauriMock({ handlers: { read_epsilon_result: () => new Promise<typeof stored>((resolve) => (release = resolve)) } });
    const { result, unmount } = renderHook(() => useEpsilonView('s1', game));
    unmount();
    release(stored);
    await Promise.resolve();
    expect(result.current.load).toEqual({ kind: 'loading' });
  });
});
