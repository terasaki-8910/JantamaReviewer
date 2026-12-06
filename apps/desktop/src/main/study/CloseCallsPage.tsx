/**
 * 試しのモード「僅差の局面だけを解く」の一覧（U-63）。今日の組と同じ形の一覧で、僅差の局面（設定「僅差の局面」の割合。実戦の打牌は問わない）を、
 * まだ答えていない・解決していないものから、今日の組と同じ選び方で 1 日に出す数ずつ出す。「もう N 問」で、続きの N 問を足す。
 * 出した問題は、その日・その割合の間、メモリの中に持つ。問題は普通の出題の画面で開き、答えは出題の答えとして記録する。
 * 答えるまで、AI の情報は何も出さない（U-1）。
 */
import { useEffect, type CSSProperties } from 'react';

import { StudyNotice } from './StudyNotice';
import { useStudy } from './StudyProvider';
import { ProblemRow } from './TodayPage';

interface CloseCallsPageProps {
  /** 問題を開く（半荘の名前と判断の鍵）。 */
  onOpen: (sessionId: string, key: string) => void;
  /** 今日の出題に戻る。 */
  onToday: () => void;
}

/** 設定の割合の言い方。 */
function ratioText(ratio: number): string {
  return ratio === 0.5 ? '2位が1位の半分以上' : '2位が1位の 1/4 以上';
}

export function CloseCallsPage({ onOpen, onToday }: CloseCallsPageProps) {
  const study = useStudy();
  const { closeCalls } = study;
  // 開いたとき（その日・その割合で、まだ出していなければ）、最初の 1 日に出す数を出す
  useEffect(() => {
    if (study.ready) closeCalls.start();
  }, [study.ready, closeCalls]);

  if (!study.ready) {
    return study.error === null ? (
      <StudyNotice title="僅差の局面だけを解く（試し）">読み込み中です。</StudyNotice>
    ) : (
      <StudyNotice title="僅差の局面だけを解く（試し）" alert>
        答えの記録を読めませんでした: {study.error}
      </StudyNotice>
    );
  }
  const { items, answered, unanswered, moreCount } = closeCalls;
  if (items.length === 0 && closeCalls.remaining === 0) {
    return (
      <>
        <StudyNotice title="僅差の局面だけを解く（試し）">
          出せる僅差の局面がありません（{ratioText(study.closeCallRatio)}。7巡目以降の打牌の判断で、まだ答えていないもの）。割合は設定の「僅差の局面」で変えられます。
        </StudyNotice>
        <div className="page">
          <div className="q-tools">
            <button type="button" className="btn sm" onClick={onToday}>
              今日の出題に戻る
            </button>
          </div>
        </div>
      </>
    );
  }
  const firstUnanswered = items.findIndex((item) => item.answer === null && !item.resolved);
  const total = items.length - items.filter((item) => item.answer === null && item.resolved).length;
  return (
    <>
      <header className="head qhead">
        <div className="q-main">
          <p className="kicker">試しのモード</p>
          <div className="q-l">
            <h1 className="title">僅差の局面だけを解く</h1>
          </div>
        </div>
      </header>
      <div className="page">
        <div className="q-top">
          <div className="q-prog">
            <div className="nums">
              <b>{answered}</b> / {total} 問を解きました
            </div>
            <div className="track" aria-hidden="true">
              <span className="fill" style={{ '--p': total === 0 ? 0 : (answered / total).toFixed(3) } as CSSProperties} />
            </div>
          </div>
          <div className="q-acts">
            {firstUnanswered >= 0 && (
              <button
                type="button"
                className="btn primary lg"
                onClick={() => {
                  const item = items[firstUnanswered];
                  if (item !== undefined) onOpen(item.problem.sessionId, item.problem.key);
                }}
              >
                {answered > 0 ? `続きから（${firstUnanswered + 1}問目）` : '出題を始める'}
              </button>
            )}
            {moreCount > 0 && (
              <button type="button" className={unanswered === 0 ? 'btn primary lg' : 'btn lg'} onClick={closeCalls.showMore}>
                もう {moreCount}問
              </button>
            )}
          </div>
        </div>
        <p className="q-rule">
          {ratioText(study.closeCallRatio)}の打牌の判断を、実戦の打牌を問わず、ランダムに選んでいます。同じ局の問題は続けて出しません。答えは出題の答えとして記録します。
        </p>
        <ol className="qlist" aria-label="僅差の局面">
          {items.map((item, index) => (
            <ProblemRow
              key={`${item.problem.sessionId}/${item.problem.key}`}
              n={index + 1}
              problem={item.problem}
              answered={item.answer !== null}
              resolved={item.resolved}
              next={answered > 0 && index === firstUnanswered}
              onOpen={onOpen}
            />
          ))}
        </ol>
        <div className="q-tools">
          <button type="button" className="btn sm" onClick={onToday}>
            今日の出題に戻る
          </button>
        </div>
      </div>
    </>
  );
}
