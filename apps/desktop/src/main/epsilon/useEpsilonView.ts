/**
 * 半荘の Epsilon の結果を、JantamaReviewer の判断に当てはめて、画面に出す前に用意する（F26。下書きで、ユーザーの承認はまだ）。
 *
 * この時点では、画面の部品は、まだこれを使わない（見た目は、画面の作り直しのあとで決める）。呼ぶ側が決めた `enabled` と、取り込み済みの半荘（`game`）が
 * 揃ったときだけ、結果を読む（`epsilonApi.readResult`）。読んだ文書を `readEpsilonResultText` で読み取り、`alignEpsilon` で判断に当てはめる。
 * 結果がまだ無ければ `none`。解析は、取り込みの後に裏で動くので、`epsilon-progress` の、この半荘の知らせを受けて、待っている間は `analyzing`、
 * 終わったら読み直す（失敗したら `error`。`reload` でもう一度読む）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { alignEpsilon, readEpsilonResultText, type EpsilonAlignment, type EpsilonResult, type ImportedGame } from '@jantama/engine';

import { epsilonApi, onEpsilonProgress, type EpsilonProgress } from '../../api/epsilon';
import { errorMessage } from '../../api/tauri';

export type EpsilonLoad =
  /** 読まない（使わない設定・半荘がまだ読み込まれていない）。 */
  | { kind: 'idle' }
  /** 置いてある結果を探している。 */
  | { kind: 'loading' }
  /** 結果が無く、解析の待ちにも入っていない。 */
  | { kind: 'none' }
  /** 解析を待っている・解析している。 */
  | { kind: 'analyzing'; done: number; total: number }
  | { kind: 'error'; message: string }
  | { kind: 'ready' };

export interface EpsilonView {
  load: EpsilonLoad;
  /** 読み取った結果の文書（用意できていなければ null）。 */
  result: EpsilonResult | null;
  /** 置いてある結果のファイル名（`<モデル>@<版>.json.gz`）。 */
  fileName: string | null;
  /** 判断への当てはめ（用意できていなければ null）。当てはまらなかった判断は `unaligned`、理由は `problems`。 */
  alignment: EpsilonAlignment | null;
  /** もう一度読む（失敗のあと・解析を頼んだあと）。 */
  reload: () => void;
}

type Outcome =
  | { kind: 'none' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; result: EpsilonResult; fileName: string };

export function useEpsilonView(sessionId: string, game: ImportedGame | null, enabled = true): EpsilonView {
  const active = enabled && game !== null;
  const [attempt, setAttempt] = useState(0);
  // 読んだ結果（どの半荘の何回目の読みかの印つき。印が合わないものは、古いので見ない）
  const [stored, setStored] = useState<{ sessionId: string; key: string; outcome: Outcome } | null>(null);
  const [progress, setProgress] = useState<EpsilonProgress | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const key = `${sessionId}#${attempt}`;
  useEffect(() => {
    if (!active) return;
    let current = true;
    const put = (outcome: Outcome) => {
      if (current && alive.current) setStored({ sessionId, key, outcome });
    };
    void (async () => {
      try {
        const found = await epsilonApi.readResult(sessionId);
        if (found === null || found === undefined) {
          put({ kind: 'none' });
          return;
        }
        const read = readEpsilonResultText(found.text);
        put(read.ok ? { kind: 'ready', result: read.value, fileName: found.fileName } : { kind: 'error', message: read.error.message });
      } catch (failure) {
        put({ kind: 'error', message: errorMessage(failure) });
      }
    })();
    return () => {
      current = false;
    };
  }, [active, sessionId, key]);

  // この半荘の解析の知らせ: 終わったら読み直す。別の半荘の知らせは見ない
  useEffect(() => {
    if (!active) return;
    let current = true;
    let dispose: (() => void) | null = null;
    // 受け手の登録が約束を返さない環境（画面の試験の、返り値の無い偽物）でも、画面を壊さない
    void Promise.resolve(
      onEpsilonProgress((event) => {
        if (!current || event.sessionId !== sessionId) return;
        setProgress(event);
        if (event.state === 'done') setAttempt((count) => count + 1);
      }),
    )
      .then((stop) => {
        if (current) dispose = stop ?? null;
        else stop?.();
      })
      .catch(() => undefined);
    return () => {
      current = false;
      dispose?.();
    };
  }, [active, sessionId]);

  const reload = useCallback(() => {
    setProgress(null);
    setAttempt((count) => count + 1);
  }, []);

  const mine = stored !== null && stored.sessionId === sessionId ? stored : null;
  const ready = mine !== null && mine.outcome.kind === 'ready' ? mine.outcome : null;
  const alignment = useMemo<EpsilonAlignment | null>(
    () => (ready !== null && game !== null ? alignEpsilon(game, ready.result) : null),
    [ready, game],
  );

  let load: EpsilonLoad;
  const mineProgress = progress !== null && progress.sessionId === sessionId ? progress : null;
  if (!active) load = { kind: 'idle' };
  else if (ready !== null) load = { kind: 'ready' };
  else if (mineProgress !== null && (mineProgress.state === 'queued' || mineProgress.state === 'running')) {
    load = { kind: 'analyzing', done: mineProgress.done, total: mineProgress.total };
  } else if (mineProgress !== null && mineProgress.state === 'failed') {
    load = { kind: 'error', message: mineProgress.error ?? 'Epsilon の解析に失敗しました' };
  } else if (mine !== null && mine.key === key) load = mine.outcome.kind === 'ready' ? { kind: 'ready' } : mine.outcome;
  else load = { kind: 'loading' };

  return {
    load,
    result: ready?.result ?? null,
    fileName: ready?.fileName ?? null,
    alignment,
    reload,
  };
}
