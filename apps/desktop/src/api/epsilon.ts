/**
 * Epsilon の解析（F26）の、Rust 側のコマンドの窓口と、やり取りするデータの型。
 * 画面（webview）から通信やエンジンには触れず、すべてこのコマンド越しに行う。呼べるのは検討画面だけ（ウィジェットは呼ばない）。
 * 型のフィールド名は、Rust 側の JSON（`src-tauri/src/epsilon/commands.rs`。camelCase）に合わせている。
 * 結果の文書（`read_epsilon_result` の `text`）の読み取りと、JantamaReviewer の判断への当てはめは、`@jantama/engine` の `epsilon`。
 */
import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';

/** 半荘ごとの解析の進み具合を知らせるイベントの名前。 */
export const EVENT_EPSILON_PROGRESS = 'epsilon-progress';

/** エンジンの「これから使うモデル」。設定で選んだモデルか、選んでいなければエンジンの `models.json` の `defaultModel`。 */
export interface EpsilonModelInfo {
  id: string;
  revision: string;
  displayName: string;
  version: string;
}

/** どこでエンジンを見つけたか。`setting` は設定で選んだフォルダ、`env` は環境変数、`installed` は今のユーザーへのインストール先。 */
export type EpsilonEngineSource = 'setting' | 'env' | 'installed';

/** エンジンの状態。通信しない（フォルダの中のファイルを調べるだけ）。 */
export interface EpsilonStatus {
  /** この OS で使えるか（Windows と macOS）。 */
  supported: boolean;
  /** 解析できる状態か（エンジンが見つかり、モデルを読めた）。 */
  available: boolean;
  engineDir: string | null;
  source: EpsilonEngineSource | null;
  model: EpsilonModelInfo | null;
  /** 使えない理由（使えるときは null）。 */
  reason: string | null;
  /** 取り込み後の自動解析の入切（設定の `epsilon_auto`）。 */
  auto: boolean;
  /** 解析の処理が動いているか。 */
  running: boolean;
  /** 解析している・待っている半荘の数。 */
  busy: number;
  /**
   * エンジンの一覧にある、使えるモデルすべて（`models.json` の並び。R19）。`model` は、このうちの使っている 1 つ。
   * 古い形（この項目が無い）の返り値は、`model` だけのモデルとして読む。
   */
  models?: EpsilonModelInfo[];
  /** エンジンの既定のモデル（`defaultModel`）。 */
  defaultModel?: EpsilonModelInfo | null;
  /** 設定で選んだモデルが、エンジンの一覧に無くて、既定のモデルに戻したときの理由（R19）。 */
  modelNote?: string | null;
}

/** モデルを選ぶ鍵（設定 `epsilon_model` の書き方。`<モデル>@<版>`）。 */
export function epsilonModelKey(model: Pick<EpsilonModelInfo, 'id' | 'revision'>): string {
  return `${model.id}@${model.revision}`;
}

/** 状態から、エンジンの一覧にある使えるモデルすべて（無ければ、使っているモデルだけ。使えないときは空）。 */
export function epsilonModelsOf(status: Pick<EpsilonStatus, 'model' | 'models'>): EpsilonModelInfo[] {
  if (status.models !== undefined && status.models.length > 0) return status.models;
  return status.model === null ? [] : [status.model];
}

/** 半荘 1 つの解析の状態。 */
export type EpsilonGameState = 'queued' | 'running' | 'done' | 'skipped' | 'failed' | 'cancelled';

/** `epsilon-progress` の知らせ。`done` は、いまのまとまりで終わった半荘の数、`total` はまとまりの半荘の数。 */
export interface EpsilonProgress {
  sessionId: string;
  done: number;
  total: number;
  state: EpsilonGameState;
  /** 失敗の理由（`state` が `failed` のとき）。 */
  error: string | null;
}

/** `epsilon_analyze` の返り値: 待ちに足した結果。解析は、これから裏で動く。 */
export interface EpsilonQueued {
  queued: string[];
  alreadyQueued: number;
  alreadyDone: number;
  withoutReport: number;
  unknown: string[];
}

/** 半荘の結果（開いた文書の文字と、置いてあるファイルの名前）。 */
export interface EpsilonResultText {
  fileName: string;
  text: string;
}

export const epsilonApi = {
  /** エンジンの状態（見つかったか・モデル・使えない理由・自動解析の入切）。 */
  status: () => invoke<EpsilonStatus>('epsilon_status'),
  /**
   * 使うエンジンのフォルダを選ぶ（画面が、フォルダを選ぶダイアログで選んだパスを渡す）。使えないフォルダは、理由を投げる。
   * `null` なら、選びを外す（環境変数・インストール先から探す）。
   */
  chooseEngineDir: (path: string | null) => invoke<EpsilonStatus>('choose_epsilon_engine_dir', { path }),
  /** 解析を待ちに足す。名前を渡さなければ、「このモデルの結果がまだ無い半荘すべて」。進み具合は `onEpsilonProgress` で来る。 */
  analyze: (sessionIds?: string[]) => invoke<EpsilonQueued>('epsilon_analyze', { sessionIds: sessionIds ?? null }),
  /** 待っている半荘を捨て、動いている解析を止める。 */
  cancel: () => invoke<void>('epsilon_cancel'),
  /** 半荘の結果。まだ無ければ null。 */
  readResult: (sessionId: string) => invoke<EpsilonResultText | null>('read_epsilon_result', { sessionId }),
};

export function onEpsilonProgress(handler: (progress: EpsilonProgress) => void): Promise<UnlistenFn> {
  return listen<EpsilonProgress>(EVENT_EPSILON_PROGRESS, (event) => handler(event.payload));
}
