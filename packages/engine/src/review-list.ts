/**
 * 解き直しに出す問題の絞り込みと並び（E-66、F25）。
 *
 * 期限が今日までの問題のうち、次のどちらかに当たるものだけを出す:
 * - 一度でも一発正解でない答え（不正解・選び直した正解・AI の1位でない正解）をした問題
 * - 僅差の局面（`close-call.ts`。割合は設定）の問題
 * 答えがすべて一発正解で、僅差でもない問題は、期限が来ても出さない（答えの記録も予定も消さない）。
 * 並びは、期限の古い順を保ちつつ、同じ局の問題を隣り合わせない（`spreadStable`）。
 *
 * 「解き直しを先に解く」（U-62）の一覧は、期限が明日以降で、今日答えていない、上の条件に当たる問題を、期限の近い順に並べる。
 */
import { isCloseCall } from './close-call';
import type { Decision } from './decision';
import { problemId, type AnswerLike } from './problems';
import { type QuizChoice, matchesTopChoice } from './quiz-choice';
import { isFirstTryCorrect, studyDate } from './srs';

/** 答えの記録 1 件から、解き直しに出すかを決めるのに要る項目。 */
export interface AnswerOutcome {
  /** 正解か。 */
  correct: boolean;
  /** 選び直した回数。 */
  reselectCount: number;
  /** 選んだ答え。 */
  choice: QuizChoice;
}

/** その答えが一発正解か（正解で、選び直しなしで、AI の1位と同じ答え。E-57）。 */
export function isFirstTryAnswer(decision: Pick<Decision, 'kind' | 'entry' | 'board'>, answer: AnswerOutcome): boolean {
  return isFirstTryCorrect(answer.correct, answer.reselectCount, matchesTopChoice(decision, answer.choice));
}

/**
 * 解き直しに出す問題か。`decision` は問題の判断（見つからないときは null。そのときは出す）、`answers` はその問題の保存してある答えすべて
 * （出題でも解き直しでも）。
 */
export function belongsInReview(
  decision: Pick<Decision, 'kind' | 'entry' | 'board'> | null,
  answers: readonly AnswerOutcome[],
  closeCallRatio: number,
): boolean {
  if (decision === null) return true;
  if (answers.some((answer) => !isFirstTryAnswer(decision, answer))) return true;
  return isCloseCall(decision, closeCallRatio);
}

/** 日付 `day`（`studyDate` の日付）に答えた問題の `problemId` の集まり。 */
export function answeredOnDay(answers: ReadonlyArray<{ sessionId: string; key: string; answeredAt: number }>, day: string): Set<string> {
  const ids = new Set<string>();
  for (const answer of answers) {
    if (studyDate(new Date(answer.answeredAt)) === day) ids.add(problemId(answer));
  }
  return ids;
}

/**
 * 「解き直しを先に解く」の候補: 問題ごとの最後の答え `latest`（`latestAnswers`）のうち、期限が `today` より後で、今日答えておらず、
 * 解決していないもの。期限の近い順（同じ期限なら、答えた時刻の古い順）。解き直しに出す問題かどうか（`belongsInReview`）は、呼ぶ側が絞る。
 */
export function aheadAnswers<T extends AnswerLike>(
  latest: readonly T[],
  today: string,
  answeredToday: ReadonlySet<string>,
  resolved: ReadonlySet<string> = new Set(),
): T[] {
  return latest
    .filter((a) => a.dueDate > today && !answeredToday.has(problemId(a)) && !resolved.has(problemId(a)))
    .sort((a, b) => (a.dueDate < b.dueDate ? -1 : a.dueDate > b.dueDate ? 1 : a.answeredAt - b.answeredAt));
}
