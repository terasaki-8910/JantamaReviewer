/**
 * 「Epsilon を主にする」設定（`main_ai = "epsilon"`。docs/epsilon-ui.md の 10 章。確認シート 19 回目 R19-5 で承認）のとき、半荘ごとの Epsilon の結果を、判定のために先に読んでおく。
 * 判定は答えを保存するとき（答え合わせ）と、今日の出題・解き直しの問題の一覧を作るときに要る。そのどちらも、画面が Epsilon の結果を
 * 読む（答え合わせのあとに、判断の表示のために読む。`useEpsilonView`）より前なので、設定が `epsilon` のときだけ、出題のデータ（`StudyProvider`）が
 * この置き場で、再生した半荘ごとに 1 回ずつ読み、判断への当てはめ（`alignEpsilon`）と判定の関数（`createEpsilonMain`）まで作っておく。
 * 設定が `mortal`（既定）のときは、何も読まない（コマンドを 1 つも呼ばない）。
 *
 * - 結果の読み込みは、半荘ごとに順番に行い、1 つ終えるたびに画面へ譲る（`GameStore` と同じ作り）
 * - 結果が無い・読めない半荘は `none`（理由つき）。そのとき、その半荘は Mortal で判定する
 * - 解析が終わった半荘（`reload`）は、前の状態を残したまま読み直して、読めたときに入れ替える（読み直しの間、問題の一覧を空にしない）
 * - 選んだモデル・再生した半荘が替わったら、その半荘は最初から読み直す
 */
import {
  alignEpsilon,
  createEpsilonMain,
  readEpsilonResultText,
  type ImportedGame,
  type MainJudge,
} from '@jantama/engine';

import type { GameMap } from './gameStore';

export type EpsilonMainState =
  | { status: 'loading' }
  | { status: 'ready'; judge: MainJudge; fileName: string }
  /** 結果が無い・読めない。`reason` は読めなかった理由（結果が無いだけなら null）。 */
  | { status: 'none'; reason: string | null };

/** 半荘の名前 → Epsilon の判定の状態。再生した半荘だけが入る。 */
export type EpsilonMainMap = ReadonlyMap<string, EpsilonMainState>;

/** 半荘の Epsilon の結果（開いた文書の文字と、ファイル名）を返す。無ければ null。 */
export type ResultLoader = (sessionId: string) => Promise<{ text: string; fileName: string } | null | undefined>;

function messageOf(error: unknown): string {
  if (typeof error === 'string') return error;
  if (error instanceof Error) return error.message;
  return String(error);
}

function yieldToUi(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/** 結果の文書の文字から、判定の状態を作る。 */
export function mainStateOf(game: ImportedGame, found: { text: string; fileName: string } | null | undefined): EpsilonMainState {
  if (found === null || found === undefined) return { status: 'none', reason: null };
  try {
    const read = readEpsilonResultText(found.text);
    if (!read.ok) return { status: 'none', reason: read.error.message };
    return { status: 'ready', judge: createEpsilonMain(alignEpsilon(game, read.value)), fileName: found.fileName };
  } catch (error) {
    return { status: 'none', reason: messageOf(error) };
  }
}

interface Entry {
  game: ImportedGame;
  model: string;
  token: number;
  state: EpsilonMainState;
}

export class EpsilonMainStore {
  private readonly entries = new Map<string, Entry>();
  private snapshot: EpsilonMainMap = new Map();
  private queue: string[] = [];
  private tokens = 0;
  private pumping = false;
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly load: ResultLoader,
    private readonly pause: () => Promise<void> = yieldToUi,
  ) {}

  getSnapshot = (): EpsilonMainMap => this.snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /**
   * 再生した半荘（`games`）と、選んでいるモデルの鍵（設定 `epsilon_model`。選んでいなければ空）から、読む半荘を決める。
   * 無くなった半荘・再生し直した半荘・モデルが替わった半荘は、最初から読み直す。まだ再生している半荘は、再生を終えてから読む。
   */
  sync(games: GameMap, model: string): void {
    const wanted = new Map<string, ImportedGame>();
    for (const [id, state] of games) if (state.status === 'ready') wanted.set(id, state.game);
    let changed = false;
    for (const [id, entry] of this.entries) {
      const game = wanted.get(id);
      if (game === undefined || game !== entry.game || entry.model !== model) {
        this.entries.delete(id);
        changed = true;
      }
    }
    for (const [id, game] of wanted) {
      if (!this.entries.has(id)) {
        this.tokens += 1;
        this.entries.set(id, { game, model, token: this.tokens, state: { status: 'loading' } });
        this.queue.push(id);
        changed = true;
      }
    }
    if (changed) this.publish();
    void this.pump();
  }

  /** 半荘の解析が終わった。前の状態を残したまま、結果を読み直す（読めたら入れ替える）。 */
  reload(sessionId: string): void {
    const entry = this.entries.get(sessionId);
    if (entry === undefined) return;
    this.tokens += 1;
    entry.token = this.tokens;
    if (!this.queue.includes(sessionId)) this.queue.push(sessionId);
    void this.pump();
  }

  /** すべて忘れる（設定が `mortal` に戻ったとき）。何も覚えていなければ、知らせない。 */
  clear(): void {
    this.queue = [];
    if (this.entries.size === 0) return;
    this.entries.clear();
    this.publish();
  }

  private publish(): void {
    this.snapshot = new Map([...this.entries].map(([id, entry]) => [id, entry.state] as const));
    for (const listener of [...this.listeners]) listener();
  }

  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    try {
      for (let id = this.queue.shift(); id !== undefined; id = this.queue.shift()) {
        const entry = this.entries.get(id);
        if (entry === undefined) continue;
        const { token, game } = entry;
        let result: EpsilonMainState;
        try {
          result = mainStateOf(game, await this.load(id));
        } catch (error) {
          result = { status: 'none', reason: messageOf(error) };
        }
        const current = this.entries.get(id);
        if (current === undefined || current.token !== token) continue;
        current.state = result;
        this.publish();
        await this.pause();
      }
    } finally {
      this.pumping = false;
    }
  }
}

/** 半荘の名前から、判定の関数を引く（結果が読めた半荘だけ。それ以外は Mortal で判定するので、undefined）。 */
export function mainJudgeOf(states: EpsilonMainMap | undefined): ((sessionId: string) => MainJudge | undefined) | undefined {
  if (states === undefined) return undefined;
  return (sessionId) => {
    const state = states.get(sessionId);
    return state !== undefined && state.status === 'ready' ? state.judge : undefined;
  };
}
