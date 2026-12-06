/**
 * 設定の「Epsilon の解析」の欄（F26。docs/epsilon-ui.md の 6 章）。Epsilon AI Reviewer の解析エンジンの状態と出どころ・エンジンのフォルダの選び・
 * 取り込んだら自動で解析するかの入切・結果の無い半荘のまとめての解析（進み具合と止める）を出す。見つける・動かすのは本体（Rust）で、ここはコマンドを呼ぶだけ。
 * 本体の状態が読めない間（試験の偽物など）は、何も出さない（読みのモデルの欄と同じ）。Mac は、使えない旨の 1 行だけ。
 */
import { open } from '@tauri-apps/plugin-dialog';
import { useCallback, useEffect, useRef, useState } from 'react';

import { epsilonApi, onEpsilonProgress, type EpsilonEngineSource, type EpsilonProgress, type EpsilonQueued, type EpsilonStatus } from '../../api/epsilon';
import { errorMessage } from '../../api/tauri';
import { InfoTip } from '../InfoTip';

export const SECTION_TITLE = 'Epsilon の解析';

const SOURCE_NAME: Readonly<Record<EpsilonEngineSource, string>> = {
  setting: '設定で選んだフォルダ',
  env: '環境変数',
  installed: 'インストール先',
};

export const EPSILON_HELP =
  'Epsilon AI Reviewer（KoutaChan 作、GPL-3.0）を別にインストールして使います。JantamaReviewer には入っていません。解析はこの PC の中だけで動き、通信しません。モデルが新しくなったら、結果の無い半荘を解析し直します。';

/** 状態の 1 行。 */
export function statusText(status: EpsilonStatus): string {
  if (!status.supported) return 'この OS では使えません（Windows だけ）';
  if (!status.available) return status.reason === null ? '使えません' : `使えません: ${status.reason}`;
  const model = status.model === null ? 'Epsilon' : `${status.model.displayName} ${status.model.version}`;
  const source = status.source === null ? '' : `（${SOURCE_NAME[status.source]}）`;
  return `使えます: ${model}${source}`;
}

/** 押したあとの返り値の数（足した・解析済み・結果を取り込む前）の 1 行。 */
export function queuedText(queued: EpsilonQueued): string {
  return `足した ${queued.queued.length}・解析済み ${queued.alreadyDone}・結果を取り込む前 ${queued.withoutReport}`;
}

interface EpsilonSettingsProps {
  /** 取り込んだら自動で解析するか（`epsilon_auto`。無ければ入）。 */
  auto: boolean;
  /** 自動の入切を保存する（設定ページの保存）。 */
  onAuto: (auto: boolean) => Promise<void> | void;
}

export function EpsilonSettings({ auto, onAuto }: EpsilonSettingsProps) {
  const [status, setStatus] = useState<EpsilonStatus | null>(null);
  const [progress, setProgress] = useState<EpsilonProgress | null>(null);
  const [queued, setQueued] = useState<EpsilonQueued | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(true);

  const refresh = useCallback(async () => {
    try {
      const next = await epsilonApi.status();
      if (alive.current) setStatus(next ?? null);
    } catch {
      // 読めなければ、前の状態のまま
    }
  }, []);

  useEffect(() => {
    alive.current = true;
    let dispose: (() => void) | null = null;
    let current = true;
    Promise.resolve(epsilonApi.status()).then(
      (next) => {
        if (current) setStatus(next ?? null);
      },
      () => undefined,
    );
    // 受け手の登録が約束を返さない環境（画面の試験の、返り値の無い偽物）でも、画面を壊さない
    void Promise.resolve(
      onEpsilonProgress((event) => {
        if (!current) return;
        setProgress(event);
        void refresh();
      }),
    )
      .then((stop) => {
        if (current) dispose = stop ?? null;
        else stop?.();
      })
      .catch(() => undefined);
    return () => {
      alive.current = false;
      current = false;
      dispose?.();
    };
  }, [refresh]);

  const choose = async () => {
    setError(null);
    let picked: string | string[] | null;
    try {
      picked = await open({ title: 'Epsilon の解析エンジンのフォルダを選ぶ', multiple: false, directory: true });
    } catch (failure) {
      setError(errorMessage(failure));
      return;
    }
    if (typeof picked !== 'string') return;
    setBusy(true);
    try {
      setStatus(await epsilonApi.chooseEngineDir(picked));
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  };

  const release = async () => {
    setError(null);
    setBusy(true);
    try {
      setStatus(await epsilonApi.chooseEngineDir(null));
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  };

  const analyzeAll = async () => {
    setError(null);
    setBusy(true);
    try {
      setQueued(await epsilonApi.analyze());
      void refresh();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  };

  const stop = async () => {
    setError(null);
    try {
      await epsilonApi.cancel();
      setProgress(null);
      void refresh();
    } catch (failure) {
      setError(errorMessage(failure));
    }
  };

  if (status === null) return null;

  const running = status.running || status.busy > 0;
  const shown = running && progress !== null ? `解析中 ${progress.done}/${progress.total}` : running ? '解析中' : null;

  return (
    <div className="setting" role="group" aria-labelledby="epsilon-title" aria-busy={busy || running}>
      <div className="ex-head">
        <span className="lbl field-label" id="epsilon-title">
          {SECTION_TITLE}
        </span>
        <InfoTip label="Epsilon の解析の説明" id="epsilon-help">
          {EPSILON_HELP}
        </InfoTip>
      </div>

      <div className="selectable" role="status" aria-live="polite">
        {statusText(status)}
      </div>

      {status.supported && (
        <>
          {status.engineDir !== null && (
            <div className="setting-row">
              <p className="path selectable">
                <span className="sr-only">エンジンのフォルダ: </span>
                {status.engineDir}
              </p>
            </div>
          )}
          <div className="setting-row">
            <button type="button" className="btn" disabled={busy} aria-describedby="epsilon-help" onClick={() => void choose()}>
              フォルダを選ぶ
            </button>
            {status.source === 'setting' && (
              <button type="button" className="btn" disabled={busy} aria-describedby="epsilon-help" onClick={() => void release()}>
                選びを外す
              </button>
            )}
          </div>

          <label className="check">
            <input type="checkbox" checked={auto} onChange={(event) => void onAuto(event.target.checked)} />
            取り込んだら Epsilon で解析する
          </label>

          <div className="setting-row">
            <button
              type="button"
              className="btn"
              disabled={busy || !status.available || running}
              aria-describedby="epsilon-help"
              onClick={() => void analyzeAll()}
            >
              結果の無い半荘を解析する
            </button>
            {shown !== null && (
              <>
                <span className="quiet" role="status" aria-live="polite">
                  {shown}
                </span>
                <button type="button" className="btn quiet" onClick={() => void stop()}>
                  止める
                </button>
              </>
            )}
          </div>
          {queued !== null && <p className="quiet selectable">{queuedText(queued)}</p>}
        </>
      )}

      {error !== null && (
        <p className="error ex-not selectable" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
