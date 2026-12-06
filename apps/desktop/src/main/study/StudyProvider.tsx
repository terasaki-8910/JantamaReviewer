/**
 * 出題（今日の出題・解き直し・答え合わせ）が使うデータを、検討画面のシェルが 1 つだけ持つ。
 *
 * - 半荘ごとの再生した結果（`GameStore`）・答えの記録（`study.sqlite`）・設定（1日に出す数・ドラ）を読む
 * - 今日（午前 4 時までは前の日）の組を、まだ無ければ作って保存する（作ったら、その日のうちは入れ替えない。E-24）。
 *   組は、すべての半荘の結果を読み終えてから作る（読み込み中に作ると、一部の半荘だけの組になる）。
 *   組を全部答えたあとの「もう N 問」は、同じ選び方で選んだ問題を、保存した組の後ろに足す（`appendMore`。U-62）
 * - 僅差の局面だけを解く（試しのモード。U-63）で出した問題は、メモリの中に、その日・その割合の間だけ持つ（`closeCalls`）
 * - サイドバーの数（今日のまだ答えていない数・解き直しの期限の数）と、各ページが使う `StudyModel` を作る
 * - 答えの記録・答え合わせのあとに直す欄の保存。保存したら、画面のデータも更新する
 * - 解決した局面（F16）: 消していない半荘の `resolved.json` から、問題の識別（`problemId`）の集まりを作り、今日の出題・残り・解き直しに渡す。
 *   入れ切りは `setResolved`（取り消せる命令にして積む。U-11）
 */
import {
  STUDY_DAY_START_HOUR,
  chooseMoreProblems,
  DEFAULT_CLOSE_CALL_RATIO,
  DEFAULT_DISAGREEMENT_THRESHOLD,
  findDecisionByKey,
  normalizeCloseCallRatio,
  normalizeMainAi,
  problemId,
  studyDate,
  type Decision,
  type ImportedGame,
  type MainAi,
} from '@jantama/engine';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';

import { epsilonApi, onEpsilonProgress } from '../../api/epsilon';
import { api, errorMessage, onSettingsChanged } from '../../api/tauri';
import type { AnswerMode, AnswerNotes, AnswerRow, NewAnswer, SessionRecord, Settings, StoredProblemRef } from '../../api/types';
import { useUndo } from '../undo/UndoProvider';
import { EpsilonMainStore, mainJudgeOf, type EpsilonMainState } from './epsilonMainStore';
import { GameStore, type GameState } from './gameStore';
import { resolveCommand } from './resolveEdits';
import {
  answeredIds,
  buildStudyModel,
  collectProblems,
  nextCloseCalls,
  plannedSet,
  quizAnswerMap,
  toStoredRef,
  type StudyModel,
  type TodayItem,
} from './studyModel';

/** 次に「今日」が替わる（午前 4 時になる）までの、ミリ秒。 */
export function msUntilNextStudyDay(now: Date): number {
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate(), STUDY_DAY_START_HOUR, 0, 0, 0);
  if (next.getTime() <= now.getTime()) next.setDate(next.getDate() + 1);
  return next.getTime() - now.getTime();
}

/** 出題の「今日」（YYYY-MM-DD）。午前 4 時になったら、替わる。 */
export function useStudyDay(): string {
  const [day, setDay] = useState(() => studyDate(new Date()));
  useEffect(() => {
    const timer = window.setTimeout(() => setDay(studyDate(new Date())), msUntilNextStudyDay(new Date()) + 1000);
    return () => window.clearTimeout(timer);
  }, [day]);
  return day;
}

/** 設定。読み込み前は null。設定ページで変えたら（`settings-changed`）、すぐに替わる。 */
export function useSettings(): Settings | null {
  const [settings, setSettings] = useState<Settings | null>(null);
  useEffect(() => {
    let alive = true;
    let dispose: (() => void) | null = null;
    void api
      .getSettings()
      .then((value) => {
        if (alive) setSettings(value);
      })
      .catch(() => undefined);
    void onSettingsChanged((value) => setSettings(value)).then((fn) => {
      if (alive) dispose = fn;
      else fn();
    });
    return () => {
      alive = false;
      dispose?.();
    };
  }, []);
  return settings;
}

export interface Located {
  session: SessionRecord;
  game: ImportedGame;
  decision: Decision;
}

/** もう一度解く問題（U-55）。不正解だった回の答えの種類（出題は見出しに実戦の行動を出し、解き直しは出さない）。 */
export interface RetryEntry {
  sessionId: string;
  key: string;
  mode: AnswerMode;
}

/** 試しのモード「僅差の局面だけを解く」（U-63）の、これまでに出した問題と、続きの出し方。 */
export interface CloseCallsValue {
  /** これまでに出した問題（出した順。答えた・解決したものも残る）。 */
  items: TodayItem[];
  answered: number;
  /** 出した問題のうち、まだ答えていない問題の数（解決したものは数えない）。 */
  unanswered: number;
  /** まだ出していない候補の数（答えていない・解決していない問題）。 */
  remaining: number;
  /** 「もう N 問」の N（1 日に出す数と、まだ出していない候補の数の小さいほう。0 ならボタンを出さない）。 */
  moreCount: number;
  /** 最初の 1 日に出す数を出す（その日・その割合で、もう出していれば何もしない）。 */
  start: () => void;
  /** 続きの N 問を出す。 */
  showMore: () => void;
}

export interface StudyValue {
  /** 設定・答え・すべての半荘の結果を読み終えた（数と組を出してよい）。 */
  ready: boolean;
  /** 答えのファイルなどを読めなかった理由（読めたら null）。 */
  error: string | null;
  /** 今日（午前 4 時までは前の日）。 */
  studyDay: string;
  /** 悪手の基準と正解の下限（5% 固定）。 */
  threshold: number;
  dailyCount: number;
  /** 設定の「僅差の局面」の割合（0.25 か 0.5。F25）。 */
  closeCallRatio: number;
  /** 設定の「ドラを目立たせる」。 */
  highlightDora: boolean;
  /** 解決した問題の識別（`problemId`。消した半荘は入れない。F16）。 */
  resolvedIds: ReadonlySet<string>;
  /**
   * 設定の「迷いだけを記録する」（F0、W-15）。入なら、〇△✕（局の自己評価）と終局直後メモの画面の部品を出さない（記録は消さない）。
   * 設定を読み込むまでは false（出す。読めなかったときも、記録を隠さない）。
   */
  doubtOnly: boolean;
  answers: readonly AnswerRow[];
  model: StudyModel;
  /** サイドバーの数。読み終えるまでは null（出さない）。 */
  todayUnanswered: number | null;
  dueCount: number | null;
  /** 半荘の名前と判断の鍵から、半荘・再生した結果・判断を引く。無ければ null。 */
  locate: (sessionId: string, key: string) => Located | null;
  gameState: (sessionId: string) => GameState | undefined;
  session: (sessionId: string) => SessionRecord | undefined;
  /**
   * 判定に使う AI（設定の `main_ai`。R19 の見本）。無いとき・`mortal` のときは、いままでどおり Mortal で判定する。
   * `epsilon` のときは、Epsilon の結果を読み終えるまで `ready` は false。
   */
  mainAi?: MainAi;
  /** 半荘の Epsilon の判定の状態（`mainAi` が `epsilon` のときだけ。結果が読めた半荘は `ready`、無い半荘は `none`）。 */
  mainFor?: (sessionId: string) => EpsilonMainState | undefined;
  recordAnswer: (answer: NewAnswer) => Promise<AnswerRow>;
  /** 答え合わせのあとに直す欄を直す。渡した欄だけを替え、ほかは、いまの保存の値のまま。 */
  updateNotes: (id: number, patch: Partial<AnswerNotes>) => Promise<AnswerRow>;
  /**
   * 局面の解決を入れる・切る（F16）。保存して、半荘の一覧を読み直し、取り消せる命令（「解決」。Ctrl+Z・Ctrl+Y）として積む。
   * すでにその形のときは何もしない。失敗は、取り消しの積み重ねの知らせ（通知）に出るので、ここでは投げない。
   */
  setResolved: (sessionId: string, key: string, on: boolean) => Promise<void>;
  /**
   * 半荘の一覧を読み直す（半荘を通して見る画面の中で保存したもの、場面でのメモなどを、一覧に反映する）。
   * 保存のコマンドは、状態の変化も知らせるので、一覧はそれでも読み直される。これは、保存が済んだ直後に、確かに反映するため。
   */
  reloadSessions: () => Promise<void>;
  /**
   * 「もう N 問」（U-62）: 今日の組の後ろに、同じ選び方の問題を足して保存する。足せたら null、失敗したら理由の文を返す。
   * 組を全部答えていない・足せる問題が無いときは何もしない（null）。
   */
  appendMore: () => Promise<string | null>;
  /** 試しのモード「僅差の局面だけを解く」（U-63）。 */
  closeCalls: CloseCallsValue;
  /** 今日のもう一度解く問題（前から順に出す）。解決した問題・消した半荘の問題は入らない。アプリを閉じる・日が替わると消える。 */
  retryQueue: readonly RetryEntry[];
  /** 不正解だった問題を、もう一度の後ろに足す（もう入っていれば、何もしない）。 */
  addRetry: (entry: RetryEntry) => void;
  /** もう一度の答えを受ける。正解なら外し、不正解なら後ろに回す。 */
  settleRetry: (entry: RetryEntry, correct: boolean) => void;
}

const EMPTY_MODEL: StudyModel = {
  problems: [],
  today: { items: [], answered: 0, unanswered: 0, resolvedOnly: 0, rest: [], undecidedMarks: 0, sessionCount: 0, moreCount: 0 },
  due: [],
  ahead: [],
  nextDue: null,
};

const NO_ITEMS: TodayItem[] = [];

const StudyContext = createContext<StudyValue | null>(null);

/** 半荘の一覧・答えの記録が読み込み前のときの、空の一覧（毎回新しい配列を作らない）。 */
const NO_SESSIONS: readonly SessionRecord[] = [];
const NO_ANSWERS: readonly AnswerRow[] = [];

/** 解決した問題の識別の集まり。消していない半荘（一覧に出ているもの）の `resolved.json` から。 */
export function resolvedIdsOf(sessions: readonly SessionRecord[]): Set<string> {
  const ids = new Set<string>();
  for (const session of sessions) {
    for (const key of Object.keys(session.resolved.decisions)) ids.add(problemId({ sessionId: session.id, key }));
  }
  return ids;
}

export function StudyProvider({ value, children }: { value: StudyValue; children: ReactNode }) {
  return <StudyContext.Provider value={value}>{children}</StudyContext.Provider>;
}

export function useStudy(): StudyValue {
  const value = useContext(StudyContext);
  if (value === null) throw new Error('StudyProvider の中で使ってください');
  return value;
}

/**
 * 設定の「僅差の局面」の割合（F25）。答え合わせの一言「2位は1位の 0.42 倍」が使う。`StudyProvider` の外では既定の 1/4。
 */
export function useCloseCallRatio(): number {
  return useContext(StudyContext)?.closeCallRatio ?? DEFAULT_CLOSE_CALL_RATIO;
}

/**
 * 設定の「迷いだけを記録する」（F0）。〇△✕ の数を出すかどうかだけを知りたい部品が使う。`StudyProvider` の外では false（出す）。
 * 出題のデータ全体（`useStudy`）は、無いと投げるので、そこまで要らない部品は、こちらを使う。
 */
export function useDoubtOnly(): boolean {
  return useContext(StudyContext)?.doubtOnly ?? false;
}

/**
 * 判定に使う AI（設定の `main_ai`）。`StudyProvider` の外・値の無い試験の部品では `mortal`。
 * 答え合わせの欄の部品など、判定の中身までは要らず、どちらの AI が判定するかだけを知りたい部品が使う。
 */
export function useMainAi(): MainAi {
  return useContext(StudyContext)?.mainAi ?? 'mortal';
}

/**
 * 出題のデータを作る（検討画面のシェルが 1 回だけ呼び、結果を `StudyProvider` で配る）。
 * `sessions` は、消していない半荘（一覧に出ているもの）。読み込み前は null。
 */
export function useStudyData(sessions: readonly SessionRecord[] | null, reloadSessions: () => Promise<void>): StudyValue {
  const settings = useSettings();
  const studyDay = useStudyDay();
  const [answers, setAnswers] = useState<AnswerRow[] | null>(null);
  const [daily, setDaily] = useState<{ date: string; items: StoredProblemRef[] | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const answersRef = useRef<AnswerRow[]>([]);
  useEffect(() => {
    answersRef.current = answers ?? [];
  }, [answers]);

  const [store] = useState(() => new GameStore((id) => api.readReport(id)));
  useEffect(() => {
    if (sessions !== null) store.sync(sessions);
  }, [store, sessions]);
  const games = useSyncExternalStore(store.subscribe, store.getSnapshot);

  // 答えの記録を読む
  useEffect(() => {
    let alive = true;
    api.listAnswers().then(
      (rows) => {
        if (alive) setAnswers(rows);
      },
      (failure: unknown) => {
        if (!alive) return;
        setError(errorMessage(failure));
        setAnswers([]);
      },
    );
    return () => {
      alive = false;
    };
  }, []);

  const threshold = DEFAULT_DISAGREEMENT_THRESHOLD;
  const dailyCount = settings?.daily_count ?? 5;
  const closeCallRatio = normalizeCloseCallRatio(settings?.close_call_ratio);

  // 判定に使う AI（R19）。`epsilon` のときだけ、Epsilon の結果を、再生した半荘ごとに先に読む（`mortal` は、何も読まない）
  const mainAi = normalizeMainAi(settings?.main_ai);
  const epsilonModel = settings?.epsilon_model ?? '';
  const [mainStore] = useState(() => new EpsilonMainStore((id) => epsilonApi.readResult(id)));
  useEffect(() => {
    if (mainAi === 'epsilon') mainStore.sync(games, epsilonModel);
    else mainStore.clear();
  }, [mainStore, mainAi, games, epsilonModel]);
  useEffect(() => {
    if (mainAi !== 'epsilon') return undefined;
    let alive = true;
    let dispose: (() => void) | null = null;
    // 解析が終わった半荘は、結果を読み直す。受け手の登録が約束を返さない環境（画面の試験の偽物）でも、画面を壊さない
    void Promise.resolve(
      onEpsilonProgress((event) => {
        if (alive && event.state === 'done') mainStore.reload(event.sessionId);
      }),
    )
      .then((stop) => {
        if (alive) dispose = stop ?? null;
        else stop?.();
      })
      .catch(() => undefined);
    return () => {
      alive = false;
      dispose?.();
    };
  }, [mainStore, mainAi]);
  const mainStates = useSyncExternalStore(mainStore.subscribe, mainStore.getSnapshot);
  const mainStatesInUse = mainAi === 'epsilon' ? mainStates : undefined;

  const settled =
    sessions !== null &&
    sessions.every((s) => s.report_path === null || (games.get(s.id) !== undefined && games.get(s.id)?.status !== 'loading'));
  // Epsilon を主にするときは、再生できた半荘の Epsilon の結果を、読み終えてから（結果の有無は問わない）
  const mainSettled =
    mainAi !== 'epsilon' ||
    (sessions !== null &&
      sessions.every((s) => {
        if (games.get(s.id)?.status !== 'ready') return true;
        const state = mainStates.get(s.id);
        return state !== undefined && state.status !== 'loading';
      }));
  const ready = settings !== null && answers !== null && settled && mainSettled;

  const sessionList = useMemo(() => sessions ?? NO_SESSIONS, [sessions]);
  const resolvedIds = useMemo(() => resolvedIdsOf(sessionList), [sessionList]);
  const collected = useMemo(
    () => (ready ? collectProblems(sessionList, games, closeCallRatio, mainJudgeOf(mainStatesInUse)) : null),
    [ready, sessionList, games, closeCallRatio, mainStatesInUse],
  );

  // 今日の組を、まだ無ければ作って保存する（作ったら入れ替えない。保存先の側でも、その日の組があれば入れ替えない）
  const needsSet = ready && (daily === null || daily.date !== studyDay || daily.items === null);
  const planned = useMemo(
    () => (needsSet && collected !== null ? plannedSet(collected.problems, answers ?? [], dailyCount, resolvedIds, studyDay) : []),
    [needsSet, collected, answers, dailyCount, resolvedIds, studyDay],
  );
  useEffect(() => {
    if (!needsSet) return undefined;
    let alive = true;
    void (async () => {
      try {
        const stored = await api.getDailySet(studyDay);
        if (!alive) return;
        if (stored !== null) {
          setDaily({ date: studyDay, items: stored });
          return;
        }
        if (planned.length === 0) {
          setDaily({ date: studyDay, items: null });
          return;
        }
        const saved = await api.saveDailySet(studyDay, planned);
        if (alive) setDaily({ date: studyDay, items: saved });
      } catch (failure) {
        if (alive) setError(errorMessage(failure));
      }
    })();
    return () => {
      alive = false;
    };
  }, [needsSet, studyDay, planned]);

  const model = useMemo(() => {
    if (!ready || collected === null) return EMPTY_MODEL;
    return buildStudyModel(
      {
        sessions: sessionList,
        games,
        answers: answers ?? [],
        threshold,
        daily: daily !== null && daily.date === studyDay ? daily.items : null,
        today: studyDay,
        resolved: resolvedIds,
        dailyCount,
        closeCallRatio,
        mainJudge: mainJudgeOf(mainStatesInUse),
      },
      collected,
    );
  }, [ready, collected, sessionList, games, answers, threshold, daily, studyDay, resolvedIds, dailyCount, closeCallRatio, mainStatesInUse]);

  // 「もう N 問」: 今日の組を全部答えたあと、同じ選び方で選んだ問題を、保存した組の後ろに足す（U-62）
  const appending = useRef(false);
  const appendMore = useCallback(async (): Promise<string | null> => {
    const { items, rest, moreCount } = model.today;
    const stored = daily !== null && daily.date === studyDay ? daily.items : null;
    if (appending.current || stored === null || moreCount === 0) return null;
    const last = items[items.length - 1]?.problem ?? null;
    const chosen = chooseMoreProblems(rest, moreCount, studyDay, stored.length, last);
    if (chosen.length === 0) return null;
    appending.current = true;
    try {
      const saved = await api.appendDailySet(studyDay, chosen.map(toStoredRef));
      setDaily({ date: studyDay, items: saved });
      return null;
    } catch (failure) {
      return errorMessage(failure);
    } finally {
      appending.current = false;
    }
  }, [model, daily, studyDay]);

  // 試しのモード: 出した問題の鍵を、その日・その割合の間だけ、メモリに持つ（変えたら、最初から）
  const [closeShown, setCloseShown] = useState<{ key: string; refs: StoredProblemRef[] } | null>(null);
  const closeKey = `${studyDay}|${closeCallRatio}`;
  const shownRefs = closeShown !== null && closeShown.key === closeKey ? closeShown.refs : null;
  const closeCalls = useMemo<CloseCallsValue>(() => {
    const candidates = collected?.closeCalls ?? [];
    const answered = answeredIds(answers ?? []);
    const byId = new Map(candidates.map((problem) => [problemId(problem), problem] as const));
    const quiz = quizAnswerMap(answers ?? []);
    const refs = shownRefs ?? [];
    const items: TodayItem[] = ready
      ? refs.flatMap((ref) => {
          const id = problemId({ sessionId: ref.session_id, key: ref.decision_key });
          const problem = byId.get(id);
          return problem === undefined ? [] : [{ problem, answer: quiz.get(id) ?? null, resolved: resolvedIds.has(id) }];
        })
      : NO_ITEMS;
    const answeredCount = items.filter((item) => item.answer !== null).length;
    const resolvedOnly = items.filter((item) => item.answer === null && item.resolved).length;
    const shownIds = new Set(refs.map((ref) => problemId({ sessionId: ref.session_id, key: ref.decision_key })));
    const remaining = candidates.filter(
      (problem) => !answered.has(problemId(problem)) && !resolvedIds.has(problemId(problem)) && !shownIds.has(problemId(problem)),
    ).length;
    const pick = (): TodayItem['problem'][] => {
      const last = items[items.length - 1]?.problem ?? null;
      return nextCloseCalls(candidates, answered, resolvedIds, refs.map((ref) => ({ sessionId: ref.session_id, key: ref.decision_key })), dailyCount, studyDay, last);
    };
    return {
      items,
      answered: answeredCount,
      unanswered: items.length - answeredCount - resolvedOnly,
      remaining,
      moreCount: Math.min(dailyCount, remaining),
      start: () => {
        if (!ready || (shownRefs !== null && shownRefs.length > 0)) return;
        const first = pick();
        if (first.length > 0) setCloseShown({ key: closeKey, refs: first.map(toStoredRef) });
      },
      showMore: () => {
        if (!ready) return;
        const more = pick();
        if (more.length > 0) setCloseShown({ key: closeKey, refs: [...refs, ...more.map(toStoredRef)] });
      },
    };
  }, [ready, collected, answers, resolvedIds, shownRefs, dailyCount, studyDay, closeKey]);

  const recordAnswer = useCallback(async (answer: NewAnswer): Promise<AnswerRow> => {
    const row = await api.recordAnswer(answer);
    setAnswers((rows) => [...(rows ?? []), row]);
    return row;
  }, []);

  const updateNotes = useCallback(async (id: number, patch: Partial<AnswerNotes>): Promise<AnswerRow> => {
    const current = answersRef.current.find((row) => row.id === id);
    const notes: AnswerNotes = {
      causes: patch.causes ?? current?.causes ?? [],
      principle: patch.principle ?? current?.principle ?? '',
      maka_move: patch.maka_move === undefined ? (current?.maka_move ?? null) : patch.maka_move,
    };
    const row = await api.updateAnswerNotes(id, notes);
    setAnswers((rows) => (rows ?? []).map((r) => (r.id === row.id ? row : r)));
    return row;
  }, []);

  // 解決の入れ切り。いまの形は、画面が持っている半荘の一覧から読む（古い写しで二重に積まないよう、最新を参照で持つ）
  const undo = useUndo();
  const sessionsRef = useRef<readonly SessionRecord[]>(NO_SESSIONS);
  useEffect(() => {
    sessionsRef.current = sessionList;
  }, [sessionList]);
  const setResolved = useCallback(
    async (sessionId: string, key: string, on: boolean): Promise<void> => {
      const session = sessionsRef.current.find((s) => s.id === sessionId);
      const before = session !== undefined && Object.hasOwn(session.resolved.decisions, key);
      if (before === on) return;
      await undo.run(resolveCommand(api, reloadSessions, { sessionId, key, before, after: on })).catch(() => undefined);
    },
    [undo, reloadSessions],
  );

  const locate = useCallback(
    (sessionId: string, key: string): Located | null => {
      const session = sessionList.find((s) => s.id === sessionId);
      const state = games.get(sessionId);
      if (session === undefined || state === undefined || state.status !== 'ready') return null;
      const decision = findDecisionByKey(state.game, key);
      return decision === undefined ? null : { session, game: state.game, decision };
    },
    [sessionList, games],
  );

  // もう一度解く問題。記録しないので、メモリの中だけに持つ。日付つきで持って、日が替わったら無いものとして扱う
  const [retry, setRetry] = useState<{ day: string; entries: readonly RetryEntry[] }>({ day: studyDay, entries: [] });
  const sameRetry = (a: RetryEntry, b: RetryEntry) => a.sessionId === b.sessionId && a.key === b.key;
  const addRetry = useCallback(
    (entry: RetryEntry) => {
      setRetry((now) => {
        const entries = now.day === studyDay ? now.entries : [];
        return entries.some((other) => sameRetry(other, entry)) ? now : { day: studyDay, entries: [...entries, entry] };
      });
    },
    [studyDay],
  );
  const settleRetry = useCallback((entry: RetryEntry, correct: boolean) => {
    setRetry((now) => {
      const others = now.entries.filter((other) => !sameRetry(other, entry));
      return { day: now.day, entries: correct ? others : [...others, entry] };
    });
  }, []);
  const retryQueue = useMemo(
    () =>
      retry.day !== studyDay
        ? []
        : retry.entries.filter(
            (entry) => !resolvedIds.has(problemId({ sessionId: entry.sessionId, key: entry.key })) && locate(entry.sessionId, entry.key) !== null,
          ),
    [retry, studyDay, resolvedIds, locate],
  );

  const gameState = useCallback((sessionId: string) => games.get(sessionId), [games]);
  const session = useCallback((sessionId: string) => sessionList.find((s) => s.id === sessionId), [sessionList]);
  const mainFor = useCallback(
    (sessionId: string): EpsilonMainState | undefined => (mainStatesInUse === undefined ? undefined : mainStatesInUse.get(sessionId)),
    [mainStatesInUse],
  );

  const highlightDora = settings?.highlight_dora ?? false;
  const doubtOnly = settings?.doubt_only === true;
  const answerList = answers ?? NO_ANSWERS;
  // 描き直しのたびに別の値にならないよう、中身が変わったときだけ作り直す（配った先の画面が、無駄に描き直されない）
  return useMemo(
    () => ({
      ready,
      error,
      studyDay,
      threshold,
      dailyCount,
      closeCallRatio,
      highlightDora,
      resolvedIds,
      doubtOnly,
      answers: answerList,
      model,
      todayUnanswered: ready ? model.today.unanswered : null,
      dueCount: ready ? model.due.length : null,
      locate,
      gameState,
      session,
      mainAi,
      mainFor,
      recordAnswer,
      updateNotes,
      setResolved,
      reloadSessions,
      appendMore,
      closeCalls,
      retryQueue,
      addRetry,
      settleRetry,
    }),
    [
      ready,
      error,
      studyDay,
      threshold,
      dailyCount,
      closeCallRatio,
      highlightDora,
      resolvedIds,
      doubtOnly,
      answerList,
      model,
      locate,
      gameState,
      session,
      mainAi,
      mainFor,
      recordAnswer,
      updateNotes,
      setResolved,
      reloadSessions,
      appendMore,
      closeCalls,
      retryQueue,
      addRetry,
      settleRetry,
    ],
  );
}
