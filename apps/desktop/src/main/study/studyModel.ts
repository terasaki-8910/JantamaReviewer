/**
 * 出題（今日の出題・解き直し）の、画面に出すもの。取り込んだ半荘・答えの記録・設定・その日の組から、純粋に組み立てる。
 *
 * - 問題: 悪手と、迷いマークを結びつけた判断（結びつけは、半荘のページと同じ `resolveMarks`）と、僅差の局面（実戦が AI の1位のもの。F25）。
 *   一覧の並びは、細かいミス → ほかの迷い → 悪手 → 僅差（E-46、E-65）。今日の組は、この段の順に、同じ段の中はランダムに選ぶ
 * - 今日の出題: その日の組（保存してあるもの。まだ無ければ、これから作る組 `plannedSet`）と、「残り」。解決した局面（F16）は、
 *   新しく組に入れず、残りにも出さない（すでに組に入っているものは、印を付けて残す）。組を全部答えたら、「もう N 問」で足せる数（`moreCount`）
 * - 解き直し: 問題ごとの最後の答えの期限が、今日までのもの（期限の古い順。同じ局を隣り合わせない）のうち、一度でも一発正解でない答えがある問題と、
 *   僅差の局面の問題だけ（E-66）。解決した局面は出さない。「先に解く」（`ahead`）は、期限が明日以降の同じ条件の問題を、期限の近い順に
 * - 僅差の局面だけを解く（試しのモード。U-63）: 候補は `CollectedProblems.closeCalls`（実戦の打牌を問わない）。選び方と持ち方は `StudyProvider`
 * 消した半荘（一覧に無い半荘）の問題は、どこにも出ない（答えの記録は、置き場にある間、残してある）。
 */
import {
  actualProbability,
  aheadAnswers,
  answeredOnDay,
  belongsInReview,
  buildDailySet,
  chooseProblems,
  DEFAULT_CLOSE_CALL_RATIO,
  dueAnswers,
  findDecisionByKey,
  latestAnswers,
  listCloseCallProblems,
  listProblems,
  pickSeed,
  problemGroup,
  problemId,
  restOfProblems,
  spreadStable,
  type AnswerLike,
  type Decision,
  type ImportedGame,
  type MainJudge,
  type Problem,
  type ProblemRef,
  type ProblemSource,
} from '@jantama/engine';

import type { AnswerRow, SessionRecord, StoredProblemRef } from '../../api/types';
import { resolveMarks } from '../markCards';
import type { GameMap } from './gameStore';

/** 今日の組の 1 問。`answer` は、その問題の出題での最後の答え（まだ答えていなければ null）。 */
export interface TodayItem {
  problem: Problem;
  answer: AnswerRow | null;
  /** 解決した局面か（F16）。組に入ったあとに解決したものは、印を付けて残し、「次の問題へ」で飛ばす。 */
  resolved: boolean;
}

/** 解き直しに出る 1 問。`answer` は、その問題の最後の答え（期限と間隔を持つ）。 */
export interface DueEntry {
  sessionId: string;
  key: string;
  decision: Decision;
  game: ImportedGame;
  session: SessionRecord;
  answer: AnswerRow;
  /** いまも問題の一覧にあるときは、その問題（迷いの番号を持つ）。 */
  problem: Problem | null;
}

export interface TodayModel {
  items: TodayItem[];
  /** 組の中の、答えた問題の数。 */
  answered: number;
  /** 組の中の、まだ答えていない問題の数（解決した問題は数えない）。 */
  unanswered: number;
  /** 組の中の、答えないまま解決した問題の数（F16）。 */
  resolvedOnly: number;
  /** 組に入っていない、まだ答えていない問題（「残り」）。 */
  rest: Problem[];
  /** 結びつけが決まっていない迷いの数（結果を取り込んだ半荘の、局面を手で選ぶ迷い）。 */
  undecidedMarks: number;
  /** 組の問題が属する半荘の数。 */
  sessionCount: number;
  /**
   * 「もう N 問」の N（U-62）。組を全部答えた（解決したものを除く）あとの、1 日に出す数と、組に入っていない残りの数の小さいほう。
   * 組を全部答えていない間と、残りが無いときは 0（ボタンを出さない）。
   */
  moreCount: number;
}

export interface StudyModel {
  problems: Problem[];
  today: TodayModel;
  due: DueEntry[];
  /** 「解き直しを先に解く」の問題（U-62）。期限が明日以降で、今日答えておらず、解き直しに出す条件に当たるもの。期限の近い順。 */
  ahead: DueEntry[];
  /** 今日より先の、いちばん近い解き直しの日（YYYY-MM-DD）。無ければ null。 */
  nextDue: string | null;
}

export interface StudyInput {
  sessions: readonly SessionRecord[];
  games: GameMap;
  answers: readonly AnswerRow[];
  /** 悪手の基準（5% 固定）。 */
  threshold: number;
  /** その日の保存してある組。まだ作っていなければ null。 */
  daily: readonly StoredProblemRef[] | null;
  /** 今日（午前 4 時までは前の日。YYYY-MM-DD）。 */
  today: string;
  /** 解決した問題の `problemId`（F16）。省略時は、解決したものは無い。 */
  resolved?: ReadonlySet<string>;
  /** 1 日に出す数（「もう N 問」の N の上限）。省略時は 5。 */
  dailyCount?: number;
  /** 僅差の局面の割合（設定「僅差の局面」。解き直しに出す条件に使う）。省略時は 1/4。 */
  closeCallRatio?: number;
  /**
   * 「Epsilon を主にする」設定のとき、半荘の名前から、その半荘の判断を Epsilon で読む関数を引く（結果の無い半荘は undefined。Mortal で判定する）。
   * 省略時は、いままでどおり（Mortal で判定する）。
   */
  mainJudge?: (sessionId: string) => MainJudge | undefined;
}

const NO_RESOLVED: ReadonlySet<string> = new Set();

const refOf = (item: StoredProblemRef): ProblemRef => ({ sessionId: item.session_id, key: item.decision_key });

/** 答えの記録（snake_case）を、エンジンの答えの形にする。 */
export function toAnswerLike(row: AnswerRow): AnswerLike & { row: AnswerRow } {
  return {
    sessionId: row.session_id,
    key: row.decision_key,
    answeredAt: row.answered_at,
    intervalDays: row.interval_days,
    dueDate: row.due_date,
    row,
  };
}

/** 結果を読み終えた半荘（問題を数える相手）と、迷いマークごとの結びつけ。 */
function sourcesOf(
  sessions: readonly SessionRecord[],
  games: GameMap,
  mainJudge?: (sessionId: string) => MainJudge | undefined,
): { sources: ProblemSource[]; undecided: number } {
  const sources: ProblemSource[] = [];
  let undecided = 0;
  for (const session of sessions) {
    const state = games.get(session.id);
    if (state === undefined || state.status !== 'ready') continue;
    const resolved = resolveMarks(state.game.report, session);
    // 判断が決まっていない迷い: 手で選ぶものと、局だけ分かって巡目が決まらないもの（E-30。選ぶまでは問題に入らない）
    for (const mark of resolved) if (mark.resolution.kind !== 'linked') undecided++;
    const main = mainJudge?.(session.id);
    sources.push({
      sessionId: session.id,
      startedMs: session.started_ms,
      game: state.game,
      markKeys: resolved.map((mark) => (mark.resolution.kind === 'linked' ? mark.resolution.ref.key : null)),
      ...(main === undefined ? {} : { main }),
    });
  }
  return { sources, undecided };
}

/** 問題の一覧に無い判断（基準を変えた・結びつけを変えたあとの、その日の組の問題）を、問題として作る。 */
function problemOf(session: SessionRecord, game: ImportedGame, key: string, main?: MainJudge): Problem | null {
  const decision = findDecisionByKey(game, key);
  if (decision === undefined) return null;
  return {
    sessionId: session.id,
    key,
    kind: 'disagreement',
    markNumber: null,
    startedMs: session.started_ms,
    probability: main?.(decision)?.actualProbability ?? actualProbability(decision.entry),
    fineMiss: false,
    decision,
  };
}

/** 出題で答えた問題の最後の答え（問題ごと）。 */
function latestQuizAnswers(answers: readonly AnswerRow[]): Map<string, AnswerRow> {
  const latest = new Map<string, AnswerRow>();
  for (const row of answers) {
    if (row.mode !== 'quiz') continue;
    const id = problemId({ sessionId: row.session_id, key: row.decision_key });
    const found = latest.get(id);
    if (found === undefined || row.answered_at >= found.answered_at) latest.set(id, row);
  }
  return latest;
}

/** 答えた問題（出題でも解き直しでも、答えがある問題）の識別の集まり。 */
export function answeredIds(answers: readonly AnswerRow[]): Set<string> {
  return new Set(answers.map((row) => problemId({ sessionId: row.session_id, key: row.decision_key })));
}

/**
 * これから保存する、今日の組（まだ組を作っていないとき）。まだ答えていない問題の先頭から、1 日に出す数まで。解決した問題は入れない（F16）。
 * 半荘の結果を、すべて読み終えたあとに作る（読み込み中に作ると、一部の半荘だけの組になる）。
 */
export function plannedSet(
  problems: readonly Problem[],
  answers: readonly AnswerRow[],
  count: number,
  resolved: ReadonlySet<string> = NO_RESOLVED,
  date = '',
): StoredProblemRef[] {
  return buildDailySet(problems, answeredIds(answers), count, resolved, date).map(toStoredRef);
}

/** 問題を、保存する形（snake_case）にする。 */
export function toStoredRef(problem: ProblemRef): StoredProblemRef {
  return { session_id: problem.sessionId, decision_key: problem.key };
}

/** 問題の一覧と、結びつけが決まっていない迷いの数。 */
export interface CollectedProblems {
  problems: Problem[];
  /** 試しのモード（U-63）の候補: 僅差の局面すべて（実戦の打牌を問わない。答えた問題・解決した問題も入っている）。 */
  closeCalls: Problem[];
  undecided: number;
}

/**
 * 結果を読み終えた半荘から、問題を集める（並びは、段の順）。`closeCallRatio` は、設定の僅差の局面の割合。
 */
export function collectProblems(
  sessions: readonly SessionRecord[],
  games: GameMap,
  closeCallRatio: number = DEFAULT_CLOSE_CALL_RATIO,
  mainJudge?: (sessionId: string) => MainJudge | undefined,
): CollectedProblems {
  const { sources, undecided } = sourcesOf(sessions, games, mainJudge);
  return {
    problems: listProblems(sources, { closeCallRatio }),
    closeCalls: listCloseCallProblems(sources, closeCallRatio),
    undecided,
  };
}

/**
 * 試しのモード「僅差の局面だけを解く」で、次に出す N 問を選ぶ（U-63）。候補は、答えた問題・解決した問題・もう出した問題を除いたもの。
 * 選び方は今日の組と同じ（`chooseProblems`）。乱数の種は、日付 + close（最初）、続きは出した数も足す。出した最後の問題の局を先頭にしない。
 */
export function nextCloseCalls(
  candidates: readonly Problem[],
  answered: ReadonlySet<string>,
  resolved: ReadonlySet<string>,
  shown: readonly ProblemRef[],
  count: number,
  date: string,
  last: Pick<Problem, 'sessionId' | 'decision'> | null,
): Problem[] {
  const open = openCloseCalls(candidates, answered, resolved, shown);
  return chooseProblems(open, Math.min(count, open.length), pickSeed(date, 'close', shown.length), {
    previousGroup: last === null ? null : problemGroup(last),
  });
}

/** 試しのモードで、まだ出していない候補（答えていない・解決していない・もう出していないもの）。 */
export function openCloseCalls(
  candidates: readonly Problem[],
  answered: ReadonlySet<string>,
  resolved: ReadonlySet<string>,
  shown: readonly ProblemRef[],
): Problem[] {
  const out = new Set(shown.map(problemId));
  return candidates.filter((p) => !answered.has(problemId(p)) && !resolved.has(problemId(p)) && !out.has(problemId(p)));
}

/** 出題の答え（問題ごとの、出題での最後の答え）。 */
export function quizAnswerMap(answers: readonly AnswerRow[]): Map<string, AnswerRow> {
  return latestQuizAnswers(answers);
}

export function buildStudyModel(input: StudyInput, collected?: CollectedProblems): StudyModel {
  const { sessions, games, answers, daily, today } = input;
  const resolved = input.resolved ?? NO_RESOLVED;
  const dailyCount = input.dailyCount ?? 5;
  const closeCallRatio = input.closeCallRatio ?? DEFAULT_CLOSE_CALL_RATIO;
  const mainJudge = input.mainJudge;
  const { problems, undecided } = collected ?? collectProblems(sessions, games, closeCallRatio, mainJudge);
  const byId = new Map(problems.map((p) => [problemId(p), p] as const));
  const sessionById = new Map(sessions.map((s) => [s.id, s] as const));
  const quiz = latestQuizAnswers(answers);

  // 今日の組: 保存してあるものを、そのまま（順番も）使う。消した半荘・見つからない判断は、出さない
  const items: TodayItem[] = [];
  for (const stored of daily ?? []) {
    const ref = refOf(stored);
    const id = problemId(ref);
    let problem = byId.get(id) ?? null;
    if (problem === null) {
      const session = sessionById.get(ref.sessionId);
      const state = games.get(ref.sessionId);
      if (session !== undefined && state !== undefined && state.status === 'ready') {
        problem = problemOf(session, state.game, ref.key, mainJudge?.(ref.sessionId));
      }
    }
    if (problem !== null) items.push({ problem, answer: quiz.get(id) ?? null, resolved: resolved.has(id) });
  }
  const answered = items.filter((item) => item.answer !== null).length;
  // 答えないまま解決した問題は、解いていない数にも数えない（F16）
  const resolvedOnly = items.filter((item) => item.answer === null && item.resolved).length;
  const rest = restOfProblems(
    problems,
    answeredIds(answers),
    items.map((item) => ({ sessionId: item.problem.sessionId, key: item.problem.key })),
    resolved,
  );

  // 解き直し: 問題ごとの最後の答えの期限が今日までのもの（結果が読めない・消した半荘の問題は出さない）。
  // そのうち、一度でも一発正解でない答えがある問題と、僅差の局面の問題だけを出す（E-66）
  const present = answers.filter((row) => {
    const state = games.get(row.session_id);
    return sessionById.has(row.session_id) && state !== undefined && state.status === 'ready';
  });
  const rowsOf = new Map<string, AnswerRow[]>();
  for (const row of present) {
    const id = problemId({ sessionId: row.session_id, key: row.decision_key });
    const list = rowsOf.get(id);
    if (list === undefined) rowsOf.set(id, [row]);
    else list.push(row);
  }
  const latest = latestAnswers(present.map(toAnswerLike));
  /** 解き直しに出す問題 1 つ。判断が見つからない問題・出す条件に当たらない問題は null。 */
  const entryOf = (entry: ReturnType<typeof toAnswerLike>): DueEntry | null => {
    const session = sessionById.get(entry.sessionId);
    const state = games.get(entry.sessionId);
    if (session === undefined || state === undefined || state.status !== 'ready') return null;
    const decision = findDecisionByKey(state.game, entry.key);
    if (decision === undefined) return null;
    const outcomes = (rowsOf.get(problemId(entry)) ?? []).map((row) => ({
      correct: row.correct,
      reselectCount: row.reselect_count,
      choice: row.choice,
    }));
    // 「Epsilon を主にする」設定のとき、一発正解（AI の1位と同じ答え）と僅差の局面は、Epsilon の判断で決める（保存してある正誤は、そのまま）
    const judged = mainJudge?.(entry.sessionId)?.(decision)?.decision ?? decision;
    if (!belongsInReview(judged, outcomes, closeCallRatio)) return null;
    return {
      sessionId: entry.sessionId,
      key: entry.key,
      decision,
      game: state.game,
      session,
      answer: entry.row,
      problem: byId.get(problemId(entry)) ?? null,
    };
  };
  const worthy = latest.flatMap((entry) => {
    const found = entryOf(entry);
    return found === null ? [] : [{ entry, found }];
  });
  const foundOf = new Map(worthy.map(({ entry, found }) => [problemId(entry), found] as const));
  const asDueEntries = (list: ReadonlyArray<{ sessionId: string; key: string }>): DueEntry[] =>
    list.flatMap((item) => {
      const found = foundOf.get(problemId(item));
      return found === undefined ? [] : [found];
    });
  // 解決した問題は、解き直しにも、「次の解き直しは…」の日にも出さない（切ると、元の期限で戻る。F16）。出さない問題の期限も、日には数えない
  const later = worthy
    .filter(({ entry }) => !resolved.has(problemId(entry)))
    .map(({ entry }) => entry.dueDate)
    .filter((date) => date > today);
  // 期限の古い順を保ちつつ、同じ局の問題を隣り合わせない
  const due = spreadStable(
    asDueEntries(
      dueAnswers(
        worthy.map(({ entry }) => entry),
        today,
        resolved,
      ),
    ),
    (entry) => `${entry.sessionId}/${entry.decision.kyoku}/${entry.decision.honba}`,
  );
  // 先に解く: 期限が明日以降で、今日答えておらず、解決していない問題（期限の近い順）
  const doneToday = answeredOnDay(
    answers.map((row) => ({ sessionId: row.session_id, key: row.decision_key, answeredAt: row.answered_at })),
    today,
  );
  const ahead = asDueEntries(
    aheadAnswers(
      worthy.map(({ entry }) => entry),
      today,
      doneToday,
      resolved,
    ),
  );

  const unanswered = items.length - answered - resolvedOnly;
  // 「もう N 問」: 組を全部答えたとき（解決したものを除く）だけ。N は 1 日に出す数と残りの数の小さいほう
  const moreCount = items.length > 0 && unanswered === 0 ? Math.min(Math.max(0, Math.floor(dailyCount)), rest.length) : 0;

  return {
    problems,
    today: {
      items,
      answered,
      unanswered,
      resolvedOnly,
      rest,
      undecidedMarks: undecided,
      sessionCount: new Set(items.map((item) => item.problem.sessionId)).size,
      moreCount,
    },
    due,
    ahead,
    nextDue: later.length === 0 ? null : later.reduce((a, b) => (a <= b ? a : b)),
  };
}
