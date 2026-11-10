/**
 * 出題の画面（今日の出題の 1 問、または、残りから追加で解く 1 問、解き直しの 1 問を直接開いたとき）。
 * 出題は、今日の組の何問目かを見出しに出し、答え合わせのあとは「次の問題へ」で、今日の次の問題に進む。
 * 組の最後（または組に入っていない問題）では、今日の出題に戻る。不正解だった問題があれば、その前に、もう一度解く（U-55）。
 * 試しのモード「僅差の局面だけを解く」の一覧から開いた問題（`from` が `close`）は、その一覧の次の問題へ進み、最後は一覧に戻る（U-63）。
 */
import type { AnswerMode, AnswerRow } from '../../api/types';
import { QuizScreen } from './QuizScreen';
import { retryLabel } from './RetryFlow';
import { StudyNotice } from './StudyNotice';
import { useStudy } from './StudyProvider';

interface QuizPageProps {
  sessionId: string;
  decisionKey: string;
  mode: AnswerMode;
  /** 試しのモード「僅差の局面だけを解く」の一覧から開いた問題か。 */
  from?: 'close';
  /** 今日の次の問題を開く（試しのモードの問題は、その一覧の次の問題）。 */
  onOpen: (sessionId: string, key: string) => void;
  /** 今日の出題（試しのモードの問題は、その一覧）に戻る。 */
  onToday: () => void;
  onReview: () => void;
  /** もう一度の画面を開く。 */
  onRetry: () => void;
}

/** その問題の、いちばん新しい答え（`mode` を渡せば、その種類の中で）。無ければ null。 */
export function latestAnswerFor(
  answers: readonly AnswerRow[],
  sessionId: string,
  key: string,
  mode?: AnswerMode,
): AnswerRow | null {
  let latest: AnswerRow | null = null;
  for (const row of answers) {
    if (row.session_id !== sessionId || row.decision_key !== key) continue;
    if (mode !== undefined && row.mode !== mode) continue;
    if (latest === null || row.answered_at >= latest.answered_at) latest = row;
  }
  return latest;
}

/** `row` の答えの、すぐ前の答え（同じ問題）。無ければ null。 */
function answerBefore(answers: readonly AnswerRow[], row: AnswerRow): AnswerRow | null {
  let found: AnswerRow | null = null;
  for (const other of answers) {
    if (other.session_id !== row.session_id || other.decision_key !== row.decision_key || other.id === row.id) continue;
    if (other.answered_at > row.answered_at || (other.answered_at === row.answered_at && other.id > row.id)) continue;
    if (found === null || other.answered_at >= found.answered_at) found = other;
  }
  return found;
}

export function QuizPage({ sessionId, decisionKey, mode, from, onOpen, onToday, onReview, onRetry }: QuizPageProps) {
  const study = useStudy();
  if (!study.ready) {
    return <StudyNotice title="出題">読み込み中です。</StudyNotice>;
  }
  const located = study.locate(sessionId, decisionKey);
  if (located === null) {
    return (
      <StudyNotice title="出題">
        この問題を開けませんでした。半荘を消したか、取り込んだ結果を読み出せなかったためです。
      </StudyNotice>
    );
  }

  const { today, problems } = study.model;
  // 試しのモードの問題は、その一覧（メモリの中の、出した問題）の中で数える
  const items = from === 'close' ? study.closeCalls.items : today.items;
  const index = items.findIndex((item) => item.problem.sessionId === sessionId && item.problem.key === decisionKey);
  const key = `${sessionId}/${decisionKey}/${mode}`;

  if (mode === 'review') {
    // 解き直しで答えた問題（検討ログの行から開いたとき）は、保存した答えで開く。その前の間隔は、その答えのすぐ前の答えのもの
    const saved = latestAnswerFor(study.answers, sessionId, decisionKey, 'review');
    const previous = saved === null ? latestAnswerFor(study.answers, sessionId, decisionKey) : answerBefore(study.answers, saved);
    return (
      <QuizScreen
        key={key}
        located={located}
        mode="review"
        kicker={<p className="kicker">解き直し</p>}
        markNumber={null}
        existing={saved}
        previousIntervalDays={previous === null ? null : previous.interval_days}
        nextLabel="解き直しに戻る"
        onNext={onReview}
      />
    );
  }

  const inSet = index >= 0 ? items[index] : undefined;
  const inPool = problems.find((p) => p.sessionId === sessionId && p.key === decisionKey) ?? null;
  // 迷い・悪手の札は、問題の一覧のもの（試しのモードの問題は、一覧に無ければ札を付けない）
  const problem = from === 'close' ? (inPool ?? inSet?.problem ?? null) : (inSet?.problem ?? inPool);
  const existing = inSet !== undefined ? inSet.answer : latestAnswerFor(study.answers, sessionId, decisionKey, 'quiz');
  // 今日の次の問題: いまの問題より後ろの、まだ答えていない問題。無ければ、前の側の答えていない問題
  const isOther = (_: unknown, at: number) => at !== index;
  // 解決した問題は飛ばす（F16。解決した問題は、組に残っていても、次の問題にならない）
  const pending = items
    .map((item, at) => ({ item, at }))
    .filter(({ item, at }) => item.answer === null && !item.resolved && isOther(item, at));
  const nextItem = (pending.find(({ at }) => at > index) ?? pending[0])?.item;
  const retries = study.retryQueue.length;
  const openNext = () => {
    // 答えた直後の一覧を見る（画面の描き直しを待たずに、いまの答えの数で決める）
    if (nextItem !== undefined) onOpen(nextItem.problem.sessionId, nextItem.problem.key);
    else if (retries > 0) onRetry();
    else onToday();
  };

  return (
    <QuizScreen
      key={key}
      located={located}
      mode="quiz"
      progress={index >= 0 ? { current: index + 1, total: items.length } : null}
      markNumber={problem?.markNumber ?? null}
      fineMiss={problem?.fineMiss ?? false}
      badMove={problem?.kind === 'disagreement'}
      existing={existing}
      previousIntervalDays={null}
      nextLabel={
        nextItem !== undefined
          ? '次の問題へ'
          : retries > 0
            ? retryLabel(retries)
            : from === 'close'
              ? '僅差の局面の一覧に戻る'
              : '今日の出題に戻る'
      }
      onNext={openNext}
      onAnswered={(row) => {
        if (!row.correct) study.addRetry({ sessionId: row.session_id, key: row.decision_key, mode: 'quiz' });
      }}
    />
  );
}
