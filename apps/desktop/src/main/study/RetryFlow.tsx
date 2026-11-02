/**
 * もう一度（U-55）。今日の出題と解き直しで不正解だった問題を、その回の最後に、正解するまで解く。
 * 答えは記録しない（答えの行を増やさず、間隔も期限も変えない）。不正解なら後ろに回り、全部外れたら `onDone`。
 * 答え合わせのあとも、「次へ」を押すまで、同じ問題の画面に留まる（正解すると、一覧からは先に外れる）。
 */
import { problemId } from '@jantama/engine';
import { useState } from 'react';

import { QuizScreen } from './QuizScreen';
import { StudyNotice } from './StudyNotice';
import { useStudy, type RetryEntry } from './StudyProvider';

/** もう一度へ進むボタンの文字。 */
export function retryLabel(count: number): string {
  return `もう一度解く（${count}問）`;
}

interface RetryFlowProps {
  /** 全部外れたあとのボタンの文字。 */
  doneLabel: string;
  onDone: () => void;
}

export function RetryFlow({ doneLabel, onDone }: RetryFlowProps) {
  const study = useStudy();
  const { retryQueue, settleRetry } = study;
  const [current, setCurrent] = useState<RetryEntry | null>(() => retryQueue[0] ?? null);
  // 同じ問題が続けて出るときも、答える前の画面に作り直す
  const [attempt, setAttempt] = useState(0);
  const located = current === null ? null : study.locate(current.sessionId, current.key);

  if (current === null || located === null) {
    return <StudyNotice title="もう一度">もう一度解く問題はありません。</StudyNotice>;
  }

  const problem =
    current.mode === 'quiz'
      ? study.model.problems.find((p) => p.sessionId === current.sessionId && p.key === current.key)
      : undefined;
  return (
    <QuizScreen
      key={`${problemId(current)}/${attempt}`}
      located={located}
      mode={current.mode}
      kicker={
        <p className="kicker">
          もう一度<span aria-hidden="true"> · </span>残り <b>{retryQueue.length}</b>問
        </p>
      }
      markNumber={problem?.markNumber ?? null}
      fineMiss={problem?.fineMiss ?? false}
      badMove={problem?.kind === 'disagreement'}
      existing={null}
      previousIntervalDays={null}
      nextLabel={retryQueue.length === 0 ? doneLabel : '次へ'}
      onNext={() => {
        const next = retryQueue[0];
        if (next === undefined) {
          onDone();
          return;
        }
        setCurrent(next);
        setAttempt((n) => n + 1);
      }}
      practice={{ onSettled: (correct) => settleRetry(current, correct) }}
    />
  );
}

/** もう一度の画面（今日の出題から開く）。 */
export function RetryPage({ onDone }: { onDone: () => void }) {
  const study = useStudy();
  if (!study.ready) return <StudyNotice title="もう一度">読み込み中です。</StudyNotice>;
  return <RetryFlow doneLabel="今日の出題に戻る" onDone={onDone} />;
}
