/**
 * 問題と、今日の出題・解き直しの期限（E-24、E-25、E-64、E-65、F2・F7・F25）。
 *
 * 問題は、取り込んだ半荘の判断のうち、次のいずれかに当たるもの（半荘の名前 `sessionId` と判断の鍵 `key` で 1 つに決まる）:
 * - 迷いの問題: 迷いマークを結びつけた判断（推定でも、ユーザーが選んだものでも。結びつけは、半荘のページと同じもの）
 * - 悪手の問題: AI が実戦の行動に付けた確率が 5% 未満の判断（E-4）
 * - 僅差の問題: 僅差の局面（`close-call.ts`。割合は設定）で、実戦の打牌が AI の1位だったもの（上の 2 つに当たらないもの）
 * 複数に当たる判断は、迷いを優先して 1 問として数える。同じ判断に迷いマークが 2 つ結びついていても 1 問（先の迷い）。
 *
 * 段は、細かいミスの迷い・ほかの迷い・悪手・僅差の順（`problemTier`）。`listProblems` は、この段の順に並べる。
 * 今日の出題の組は、上の段から選び、同じ段の中はランダム（`chooseProblems`。乱数は日付から作る種で決まる）。
 * 同じ局（半荘・局・本場が同じ）の問題は、ほかの局で数が足りるかぎり組に 1 問まで。並びもランダムで、同じ局の問題を隣り合わせない。
 * 作った組は、その日のうちは入れ替えない（保存は Rust 側。ここは選び方と並びを決めるだけ）。消した半荘の問題は、呼ぶ側が渡さない。
 *
 * 解き直しは、答えた問題の最後の答えの期限が今日までのものを、期限の古い順に並べる（出す問題の絞り込みは `review-list.ts`）。
 */
import { DEFAULT_CLOSE_CALL_RATIO, isCloseCall, isPlayedTopCloseCall } from './close-call';
import type { Decision } from './decision';
import { decisionKey } from './decision-ref';
import type { MainJudge } from './epsilon-main';
import type { ImportedGame } from './import';
import { actualProbability, DEFAULT_DISAGREEMENT_LIMIT, DEFAULT_DISAGREEMENT_THRESHOLD } from './disagreement';
import { isFineMiss } from './fine-miss';
import { arrangeApart, createRng, shuffleInPlace } from './seeded-pick';

/** 1 日に出す数の既定値（設定で変えられる）。 */
export const DEFAULT_DAILY_COUNT = DEFAULT_DISAGREEMENT_LIMIT;

export type ProblemKind = 'mark' | 'disagreement' | 'close';

/** 問題を数える相手の半荘（結果を取り込んだもの）。 */
export interface ProblemSource {
  /** 半荘の名前（フォルダの名前）。 */
  sessionId: string;
  /** 半荘の始まりの時刻（ミリ秒。新しい半荘を先にするため）。 */
  startedMs: number;
  game: ImportedGame;
  /**
   * 迷いマークごとに、結びつけた判断の鍵（記録の順。迷いの番号は、この並びの位置 + 1）。
   * 結びつけが決まっていないもの（手で選ぶ必要があるもの）は null。
   */
  markKeys: ReadonlyArray<string | null>;
  /**
   * 「Epsilon を主にする」設定のとき、この半荘の判断を Epsilon で読む関数（`epsilon-main.ts`。結果が無い半荘は渡さない）。
   * 渡すと、悪手（実戦の手の損失が 0.005 以上）・細かいミス・僅差の局面を、Epsilon の判断で決める。Epsilon の評価が当てはまらない判断は、Mortal のまま。
   * 渡さなければ、いままでどおり（Mortal の確率）。
   */
  main?: MainJudge;
}

export interface Problem {
  sessionId: string;
  /** 判断の鍵（例: k2h1e14）。 */
  key: string;
  kind: ProblemKind;
  /** 迷いの問題のとき、何番目の迷いか（1 から）。 */
  markNumber: number | null;
  /** 半荘の始まりの時刻。 */
  startedMs: number;
  /** AI が実戦の行動に付けた確率。並べ替えにだけ使う（答える前の画面には出さない。U-1）。 */
  probability: number;
  /** 迷いの問題で、実戦の行動が AI の1位と違うか。 */
  fineMiss: boolean;
  decision: Decision;
}

/** 問題 1 つの識別（半荘の名前と判断の鍵）。 */
export interface ProblemRef {
  sessionId: string;
  key: string;
}

/** 問題の識別を 1 つの文字列にする（集合や表の鍵に使う）。 */
export function problemId(ref: ProblemRef): string {
  return `${ref.sessionId}/${ref.key}`;
}

/** 判断の鍵（局の通し番号・本場・局の中の判断の番号）。 */
export function keyOfDecision(decision: Pick<Decision, 'kyoku' | 'honba' | 'entryIndex'>): string {
  return decisionKey(decision.kyoku, decision.honba, decision.entryIndex);
}

/** 半荘の中から、鍵の判断を探す。無ければ undefined。 */
export function findDecisionByKey(game: ImportedGame, key: string): Decision | undefined {
  return game.decisions.find((d) => keyOfDecision(d) === key);
}

/** `listProblems` の設定。 */
export interface ListProblemsOptions {
  /** 僅差の局面の割合（既定 1/4。設定「僅差の局面」）。 */
  closeCallRatio?: number;
}

/**
 * 問題の一覧。並びは、段の順（細かいミス、ほかの迷い、悪手、僅差）。段の中は決まった並び（迷いの順、確率の低い順など）で、
 * 今日の組を選ぶときに、段の中をランダムに選び直す（`chooseProblems`）。答えたかどうかは見ない（呼ぶ側が、答えた問題を除く）。
 */
export function listProblems(sources: readonly ProblemSource[], options: ListProblemsOptions = {}): Problem[] {
  const threshold = DEFAULT_DISAGREEMENT_THRESHOLD;
  const closeRatio = options.closeCallRatio ?? DEFAULT_CLOSE_CALL_RATIO;
  const marks: Problem[] = [];
  const disagreements: Problem[] = [];
  const closeCalls: Problem[] = [];
  for (const source of sources) {
    const byKey = new Map<string, Decision>();
    for (const d of source.game.decisions) byKey.set(keyOfDecision(d), d);
    const marked = new Set<string>();
    source.markKeys.forEach((key, index) => {
      if (key === null || marked.has(key)) return;
      const decision = byKey.get(key);
      if (decision === undefined) return;
      marked.add(key);
      const main = source.main?.(decision) ?? null;
      marks.push({
        sessionId: source.sessionId,
        key,
        kind: 'mark',
        markNumber: index + 1,
        startedMs: source.startedMs,
        probability: main === null ? actualProbability(decision.entry) : main.actualProbability,
        fineMiss: isFineMiss(main === null ? decision : main.decision),
        decision,
      });
    });
    for (const decision of source.game.decisions) {
      // 主の AI が Epsilon のとき、Epsilon の評価が当てはまる判断は、Epsilon の判断（`main.decision`）と悪手の決まり（損失 0.005 以上）で決める
      const main = source.main?.(decision) ?? null;
      const probability = main === null ? actualProbability(decision.entry) : main.actualProbability;
      const key = keyOfDecision(decision);
      if (marked.has(key)) continue;
      if (main === null ? probability < threshold : main.badMove) {
        disagreements.push({
          sessionId: source.sessionId,
          key,
          kind: 'disagreement',
          markNumber: null,
          startedMs: source.startedMs,
          probability,
          fineMiss: false,
          decision,
        });
      } else if (isPlayedTopCloseCall(main === null ? decision : main.decision, closeRatio)) {
        closeCalls.push({
          sessionId: source.sessionId,
          key,
          kind: 'close',
          markNumber: null,
          startedMs: source.startedMs,
          probability,
          fineMiss: false,
          decision,
        });
      }
    }
  }
  const newerFirst = (a: Problem, b: Problem) => b.startedMs - a.startedMs;
  const fineMarks = marks.filter((problem) => problem.fineMiss);
  const otherMarks = marks.filter((problem) => !problem.fineMiss);
  fineMarks.sort((a, b) => newerFirst(a, b) || (a.markNumber ?? 0) - (b.markNumber ?? 0));
  otherMarks.sort((a, b) => newerFirst(a, b) || (a.markNumber ?? 0) - (b.markNumber ?? 0));
  disagreements.sort(
    (a, b) =>
      a.probability - b.probability || newerFirst(a, b) || a.decision.index - b.decision.index,
  );
  closeCalls.sort((a, b) => newerFirst(a, b) || a.decision.index - b.decision.index);
  return [...fineMarks, ...otherMarks, ...disagreements, ...closeCalls];
}

/**
 * 試しのモード「僅差の局面だけを解く」の候補（U-63）。僅差の局面すべて（割合は設定のもの）を、実戦の打牌を問わずに集める
 * （1位でない手を打った局面も、迷い・悪手の問題になる判断も入る）。答えた問題・解決した問題を除くのは、呼ぶ側。
 * 並びは、新しい半荘から、半荘の中の順（選ぶときに、種つきの乱数で選び直す）。
 */
export function listCloseCallProblems(sources: readonly ProblemSource[], ratio: number = DEFAULT_CLOSE_CALL_RATIO): Problem[] {
  const found: Problem[] = [];
  for (const source of sources) {
    for (const decision of source.game.decisions) {
      const main = source.main?.(decision) ?? null;
      if (!isCloseCall(main === null ? decision : main.decision, ratio)) continue;
      found.push({
        sessionId: source.sessionId,
        key: keyOfDecision(decision),
        kind: 'close',
        markNumber: null,
        startedMs: source.startedMs,
        probability: main === null ? actualProbability(decision.entry) : main.actualProbability,
        fineMiss: false,
        decision,
      });
    }
  }
  return found.sort((a, b) => b.startedMs - a.startedMs || a.decision.index - b.decision.index);
}

/** 段の数。 */
export const PROBLEM_TIERS = 4;

/** 問題の段（0 が先）: 細かいミスの迷い・ほかの迷い・悪手・僅差。 */
export function problemTier(problem: Pick<Problem, 'kind' | 'fineMiss'>): number {
  if (problem.kind === 'mark') return problem.fineMiss ? 0 : 1;
  return problem.kind === 'disagreement' ? 2 : 3;
}

/** 同じ局の鍵（半荘の名前・局の通し番号・本場）。同じ局の問題は、組に 1 問まで入れ、隣り合わせない。 */
export function problemGroup(problem: Pick<Problem, 'sessionId' | 'decision'>): string {
  return `${problem.sessionId}/${problem.decision.kyoku}/${problem.decision.honba}`;
}

/** 組の選び方に使う種の文字列。同じ日付・同じ目的からは同じ種になる（日付は `studyDate` の YYYY-MM-DD）。 */
export function pickSeed(date: string, purpose: 'daily' | 'more' | 'close', count = 0): string {
  if (purpose === 'daily') return `${date}/daily`;
  // 「もう N 問」は日付 + 足す前の組の長さ、試しのモードは日付 + close（続きの N 問は、出した数も足す）
  return purpose === 'close' && count === 0 ? `${date}/close` : `${date}/${purpose}/${count}`;
}

/** 選ぶ前に、問題を `problemId` の順にそろえる（入力の並びに左右されないように）。 */
function byProblemId(a: Problem, b: Problem): number {
  const x = problemId(a);
  const y = problemId(b);
  return x < y ? -1 : x > y ? 1 : 0;
}

export interface ChooseOptions {
  /** 先頭に置かない局の鍵（足す前の最後の問題の局。`problemGroup`）。 */
  previousGroup?: string | null;
}

/**
 * `candidates`（答えた・解決した問題を除いたもの）から、`count` 問を選んで並べる（E-65）。
 * - 上の段から選び、同じ段の中はランダム
 * - 同じ局の問題は、ほかの局で数が足りるかぎり 1 問まで（足りないときだけ、2 問目、3 問目を入れる）
 * - 並びはランダムで、同じ局の問題を隣り合わせない（そう並べられる問題の組なら必ず）。`previousGroup` の局を先頭にしない
 * 乱数は `seed` の文字列から作る。同じ種・同じ問題からは、入力の並びが違っても、同じ組・同じ並びになる。
 */
export function chooseProblems(
  candidates: readonly Problem[],
  count: number,
  seed: string,
  options: ChooseOptions = {},
): Problem[] {
  const size = Math.max(0, Math.floor(count));
  if (size === 0 || candidates.length === 0) return [];
  const rng = createRng(seed);
  const sorted = [...candidates].sort(byProblemId);
  const ordered: Problem[] = [];
  for (let tier = 0; tier < PROBLEM_TIERS; tier++) {
    ordered.push(...shuffleInPlace(sorted.filter((problem) => problemTier(problem) === tier), rng));
  }
  // 同じ局は 1 問まで（1 周目）。数が足りなければ、2 周目で 2 問目まで、3 周目で 3 問目まで
  const taken = new Set<Problem>();
  const perGroup = new Map<string, number>();
  const chosen: Problem[] = [];
  for (let round = 0; chosen.length < size && round < ordered.length; round++) {
    for (const problem of ordered) {
      if (chosen.length >= size) break;
      if (taken.has(problem)) continue;
      const group = problemGroup(problem);
      if ((perGroup.get(group) ?? 0) > round) continue;
      taken.add(problem);
      perGroup.set(group, (perGroup.get(group) ?? 0) + 1);
      chosen.push(problem);
    }
  }
  return arrangeApart(chosen, problemGroup, rng, options.previousGroup ?? null);
}

/**
 * 今日の出題の組を作る。`problems` は `listProblems` の一覧で、`answered` は答えた問題の `problemId`。
 * まだ答えていない・解決していない問題から、`chooseProblems` で `count` 問（既定 5）を選んで並べる。
 * `date` は、その日の日付（`studyDate`）。乱数の種になる（同じ日付・同じ問題からは同じ組・同じ並び）。
 */
export function buildDailySet(
  problems: readonly Problem[],
  answered: ReadonlySet<string>,
  count: number = DEFAULT_DAILY_COUNT,
  resolved: ReadonlySet<string> = new Set(),
  date = '',
): Problem[] {
  const open = problems.filter((p) => !answered.has(problemId(p)) && !resolved.has(problemId(p)));
  return chooseProblems(open, count, pickSeed(date, 'daily'));
}

/**
 * 今日の組を全部答えたあとに足す問題を選ぶ（「もう N 問」。U-62）。`rest` は「残り」（答えていない・解決していない・組に入っていない問題）、
 * `setLength` は足す前の組の長さ（乱数の種に使う）、`last` は足す前の組の最後の問題（その局を先頭にしない）。
 */
export function chooseMoreProblems(
  rest: readonly Problem[],
  count: number,
  date: string,
  setLength: number,
  last: Pick<Problem, 'sessionId' | 'decision'> | null,
): Problem[] {
  return chooseProblems(rest, Math.min(count, rest.length), pickSeed(date, 'more', setLength), {
    previousGroup: last === null ? null : problemGroup(last),
  });
}

/** 今日の組に入っていない、まだ答えていない問題（「残り」。並びは問題の並びのまま）。 */
export function restOfProblems(
  problems: readonly Problem[],
  answered: ReadonlySet<string>,
  daily: readonly ProblemRef[],
  resolved: ReadonlySet<string> = new Set(),
): Problem[] {
  const inDaily = new Set(daily.map(problemId));
  return problems.filter((p) => !answered.has(problemId(p)) && !inDaily.has(problemId(p)) && !resolved.has(problemId(p)));
}

/** 答えの記録 1 件から、問題ごとの最後の答えを選ぶのに要る項目。 */
export interface AnswerLike extends ProblemRef {
  /** 答えた時刻（ミリ秒）。 */
  answeredAt: number;
  /** この答えのあとの、次の解き直しまでの間隔（日）。 */
  intervalDays: number;
  /** 次に解き直す日（YYYY-MM-DD）。 */
  dueDate: string;
}

/** 問題ごとの、最後の答え（答えた時刻が最も新しいもの。同じ時刻なら、あとのもの）。 */
export function latestAnswers<T extends AnswerLike>(answers: readonly T[]): T[] {
  const latest = new Map<string, T>();
  for (const answer of answers) {
    const id = problemId(answer);
    const found = latest.get(id);
    if (found === undefined || answer.answeredAt >= found.answeredAt) latest.set(id, answer);
  }
  return [...latest.values()];
}

/**
 * 解き直しの期限が今日までの問題を、期限の古い順に返す（同じ期限なら、答えた時刻の古い順）。
 * `answers` は、問題ごとに最後の答えだけにしたもの（`latestAnswers`）。
 */
export function dueAnswers<T extends AnswerLike>(answers: readonly T[], today: string, resolved: ReadonlySet<string> = new Set()): T[] {
  return answers
    .filter((a) => a.dueDate <= today && !resolved.has(problemId(a)))
    .sort((a, b) => (a.dueDate < b.dueDate ? -1 : a.dueDate > b.dueDate ? 1 : a.answeredAt - b.answeredAt));
}
