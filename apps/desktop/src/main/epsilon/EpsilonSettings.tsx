/**
 * 設定の「Epsilon の解析」の欄（F26。docs/epsilon-ui.md の 6 章）。Epsilon AI Reviewer の解析エンジンの状態と出どころ・エンジンのフォルダの選び・
 * 使うモデル（使っているモデルと、エンジンが 2 つ以上並べているときの選び。10 章）・取り込んだら自動で解析するかの入切・判定に使う AI の選び
 * （Mortal か Epsilon。10 章）・結果の無い半荘のまとめての解析（進み具合と止める）を出す。見つける・動かすのは本体（Rust）で、ここはコマンドを呼ぶだけ。
 * 本体の状態が読めない間（試験の偽物など）は、何も出さない（読みのモデルの欄と同じ）。使えない OS では、使えない旨の 1 行だけ。
 * エンジンは、Windows は Epsilon AI Reviewer、macOS は Akagi 用の Epsilon-Prism の bot（説明の文だけが OS で替わる）。
 */
import type { MainAi } from '@jantama/engine';
import { open } from '@tauri-apps/plugin-dialog';
import { useCallback, useEffect, useRef, useState } from 'react';

import {
  epsilonApi,
  epsilonModelKey,
  epsilonModelsOf,
  onEpsilonProgress,
  type EpsilonEngineSource,
  type EpsilonModelInfo,
  type EpsilonProgress,
  type EpsilonQueued,
  type EpsilonStatus,
} from '../../api/epsilon';
import { errorMessage } from '../../api/tauri';
import type { Os } from '../../api/types';
import { platform } from '../../shared/platform';
import { Icon } from '../Icon';
import { InfoTip } from '../InfoTip';
import { MenuSelect } from '../MenuSelect';

export const SECTION_TITLE = 'Epsilon の解析';

const SOURCE_NAME: Readonly<Record<EpsilonEngineSource, string>> = {
  setting: '設定で選んだフォルダ',
  env: '環境変数',
  installed: 'インストール先',
};

export const EPSILON_HELP =
  'Epsilon AI Reviewer（KoutaChan 作、GPL-3.0）を別にインストールして使います。JantamaReviewer には入っていません。解析はこの PC の中だけで動き、通信しません。モデルが新しくなったら、結果の無い半荘を解析し直します。';

/** macOS の説明の文（エンジンは Akagi 用の Epsilon-Prism の bot。置き場は、設定のフォルダの epsilon/engine）。 */
export const EPSILON_HELP_MAC =
  'Epsilon-Prism の macOS 版（Akagi 用の bot の ZIP「epsilon-prism-macos-arm64.zip」。KoutaChan 作の Epsilon、GPL-3.0）を別に入れて使います。JantamaReviewer には入っていません。ZIP は ditto か unzip で展開し（Finder で展開すると、macOS が同梱の Java を止めます）、設定のフォルダの epsilon/engine に置くか、「フォルダを選ぶ」で選びます。解析はこの Mac の中だけで動き、通信しません。打牌の確率は、Windows の版と同じく、損失から作ります。モデルが新しくなったら、結果の無い半荘を解析し直します。';

/** OS ごとの説明の文。 */
export function epsilonHelp(os: Os): string {
  return os === 'macos' ? EPSILON_HELP_MAC : EPSILON_HELP;
}

/** 状態の 1 行。 */
export function statusText(status: EpsilonStatus): string {
  if (!status.supported) return 'この OS では使えません';
  if (!status.available) return status.reason === null ? '使えません' : `使えません: ${status.reason}`;
  const model = status.model === null ? 'Epsilon' : `${status.model.displayName} ${status.model.version}`;
  const source = status.source === null ? '' : `（${SOURCE_NAME[status.source]}）`;
  return `使えます: ${model}${source}`;
}

/** 押したあとの返り値の数（足した・解析済み・結果を取り込む前）の 1 行。 */
export function queuedText(queued: EpsilonQueued): string {
  return `足した ${queued.queued.length}・解析済み ${queued.alreadyDone}・結果を取り込む前 ${queued.withoutReport}`;
}

/** 判定に使う AI の選び（設定 `main_ai`）。 */
export const MAIN_AI_TITLE = '判定に使う AI';
export const MAIN_AI_CHOICES: ReadonlyArray<{ value: MainAi; label: string }> = [
  { value: 'mortal', label: 'Mortal（Epsilon の評価は横に出す）' },
  { value: 'epsilon', label: 'Epsilon（Mortal の評価は横に出す）' },
];
export const MAIN_AI_HELP =
  'Epsilon を選ぶと、Epsilon の結果がある半荘は、正解・悪手・細かいミス・僅差の局面を Epsilon の評価で決めます。結果の無い半荘は、Mortal のままです。答えた記録の正誤は、あとで替えても変わりません。';

/**
 * 判定に使う AI の選択肢が、押せないか。エンジンが使えないときは、どちらも押せない。ただし、いま Epsilon を選んでいて、エンジンが使えなくなったときは
 * （見つからなくなった・フォルダを外した）、Mortal に戻す道を残す（結果の文書は残っているので、Epsilon のままでも判定はできるが、戻せなくなるのを避ける）。
 */
export function mainAiDisabled(available: boolean, current: MainAi, choice: MainAi): boolean {
  if (available) return false;
  return !(current === 'epsilon' && choice === 'mortal');
}

export const MODEL_TITLE = 'モデル';

/** モデルの表示（名前と版）。 */
export function modelText(model: Pick<EpsilonModelInfo, 'displayName' | 'version'>): string {
  return `${model.displayName} ${model.version}`;
}

interface EpsilonSettingsProps {
  /** 取り込んだら自動で解析するか（`epsilon_auto`。無ければ入）。 */
  auto: boolean;
  /** 自動の入切を保存する（設定ページの保存）。 */
  onAuto: (auto: boolean) => Promise<void> | void;
  /** 判定に使う AI（`main_ai`。無ければ Mortal）。 */
  mainAi?: MainAi;
  /** 判定に使う AI を保存する。渡さなければ、この選びを出さない。 */
  onMainAi?: (ai: MainAi) => Promise<void> | void;
  /** 使うモデルを保存する（`epsilon_model`。エンジンの既定のモデルを選んだときは null）。渡さなければ、モデルの選びを出さない。 */
  onModel?: (model: string | null) => Promise<void> | void;
}

export function EpsilonSettings({ auto, onAuto, mainAi = 'mortal', onMainAi, onModel }: EpsilonSettingsProps) {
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

  const pickModel = async (key: string, isDefault: boolean) => {
    if (onModel === undefined) return;
    setError(null);
    setBusy(true);
    try {
      await onModel(isDefault ? null : key);
      await refresh();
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
  const models = epsilonModelsOf(status);
  const defaultKey = status.defaultModel === undefined || status.defaultModel === null ? null : epsilonModelKey(status.defaultModel);
  const shown = running && progress !== null ? `解析中 ${progress.done}/${progress.total}` : running ? '解析中' : null;

  return (
    <div className="setting" role="group" aria-labelledby="epsilon-title" aria-busy={busy || running}>
      <div className="ex-head">
        <span className="lbl field-label" id="epsilon-title">
          {SECTION_TITLE}
        </span>
        <InfoTip label="Epsilon の解析の説明" id="epsilon-help">
          {epsilonHelp(platform().os)}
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

          {status.available && status.model !== null && (
            <div className="setting-row eps-model" role="group" aria-labelledby="epsilon-model-title">
              <span className="eps-sub-lbl" id="epsilon-model-title">
                {MODEL_TITLE}
              </span>
              {models.length > 1 && onModel !== undefined ? (
                <MenuSelect
                  className="sel-btn"
                  label={`${MODEL_TITLE} ${modelText(status.model)}`}
                  menuLabel={MODEL_TITLE}
                  disabled={busy || running}
                  items={models.map((model) => {
                    const key = epsilonModelKey(model);
                    const isDefault = key === defaultKey;
                    return {
                      key,
                      label: modelText(model),
                      ...(isDefault ? { hint: '既定' } : {}),
                      checked: key === epsilonModelKey(status.model as EpsilonModelInfo),
                      onSelect: () => void pickModel(key, isDefault),
                    };
                  })}
                >
                  <span className="sel-v">{modelText(status.model)}</span>
                  <Icon name="chevronDown" className="sel-ic" />
                </MenuSelect>
              ) : (
                <span className="selectable">{modelText(status.model)}</span>
              )}
              {status.modelNote !== undefined && status.modelNote !== null && (
                <p className="quiet selectable" role="status">
                  {status.modelNote}
                </p>
              )}
            </div>
          )}

          <label className="check">
            <input type="checkbox" checked={auto} onChange={(event) => void onAuto(event.target.checked)} />
            取り込んだら Epsilon で解析する
          </label>

          {onMainAi !== undefined && (
            <fieldset className="pills-set eps-sub" aria-describedby="epsilon-main-help">
              <legend>{MAIN_AI_TITLE}</legend>
              <div className="pills">
                {MAIN_AI_CHOICES.map((choice) => (
                  <label className="pill" key={choice.value}>
                    <input
                      type="radio"
                      name="main-ai"
                      value={choice.value}
                      checked={mainAi === choice.value}
                      disabled={mainAiDisabled(status.available, mainAi, choice.value)}
                      onChange={() => void onMainAi(choice.value)}
                    />
                    <span>{choice.label}</span>
                  </label>
                ))}
              </div>
              <p className="quiet" id="epsilon-main-help">
                {status.available ? MAIN_AI_HELP : `Epsilon の解析エンジンが使えないので、選べません。${status.reason === null ? '' : `（${status.reason}）`}`}
              </p>
            </fieldset>
          )}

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
