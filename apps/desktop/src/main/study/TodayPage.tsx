/**
 * 今日の出題の一覧（U-15）。今日の組（保存してあるもの）の問題を、局・巡目・迷いの印・種類・向聴数・どの半荘かと
 * いっしょに並べ、解いた数と「続きから」を出す。今日の分のほかは「残り N問」に畳み、開けば、追加で解ける。
 * 結びつけが決まっていない迷いがあれば、その数と、半荘のページで決めると入ることを出す。
 * 解決した問題（F16）は、「解決」の札を付けて薄くする（押せば開ける）。「続きから」と、サイドバーの数には数えない。
 * 答えるまで、AI の情報は何も出さない（並べ替えの確率も、ここには出さない。U-1）。
 *
 * 今日の組を全部答えたら（解決したものを除く）、「もう N 問」（組の後ろに同じ選び方の問題を足して保存する）と、
 * 「解き直しを先に解く（N問）」（期限が明日以降の解き直し）を出す（U-62）。数が 0 のボタンは出さない。
 * 一覧の下には、試しのモード「僅差の局面だけを解く（試し）」への小さなボタン（U-63）。
 */
import { shantenTag, type Problem } from '@jantama/engine';
import { useEffect, useRef, useState, type CSSProperties } from 'react';

import { Icon } from '../Icon';
import { formatSessionShort } from '../format';
import { KIND_NAME } from './labels';
import { retryLabel } from './RetryFlow';
import { StudyNotice } from './StudyNotice';
import { useStudy } from './StudyProvider';

interface TodayPageProps {
  /** 問題を開く（半荘の名前と判断の鍵）。 */
  onOpen: (sessionId: string, key: string) => void;
  /** もう一度の画面を開く（U-55）。 */
  onRetry: () => void;
  /** 「解き直しを先に解く」を開く（U-62）。 */
  onReviewAhead: () => void;
  /** 試しのモード「僅差の局面だけを解く」の一覧を開く（U-63）。 */
  onCloseCalls: () => void;
}

interface RowProps {
  n: number;
  problem: Problem;
  answered: boolean;
  /** 解決した問題か（F16）。 */
  resolved: boolean;
  next: boolean;
  onOpen: TodayPageProps['onOpen'];
}

/** 一覧の 1 行（今日の出題と、試しのモードの一覧が使う）。 */
export function ProblemRow({ n, problem, answered, resolved, next, onOpen }: RowProps) {
  const { decision } = problem;
  return (
    <li>
      <button
        type="button"
        className={`qrow list-row${answered ? ' done' : ''}${next ? ' next' : ''}${resolved ? ' resolved' : ''}`}
        data-resolved={resolved ? '1' : undefined}
        onClick={() => onOpen(problem.sessionId, problem.key)}
      >
        <span className="no">{n}</span>
        <span className="main-l">
          <span className="l1">
            <span className="t">
              {decision.kyokuLabel} {decision.junme}巡目
            </span>
            {problem.markNumber !== null && <span className="q-tag tag doubt">迷い{problem.markNumber}</span>}
          </span>
          <span className="l2">
            {KIND_NAME[decision.kind]} · {shantenTag(decision.shanten)} · <span className="nw">{formatSessionShort(problem.startedMs)} の半荘</span>
          </span>
        </span>
        <span className="st">
          {resolved && (
            <span className="st-resolved">
              <Icon name="check" />
              解決
            </span>
          )}
          {answered ? (
            <>
              <Icon name="check" />
              解答済み
            </>
          ) : next ? (
            '次はここから'
          ) : null}
        </span>
      </button>
    </li>
  );
}

/** 組の説明の 1 行（段の順・ランダム・同じ局は続けない）。僅差の局面の問題が無いときは、僅差の局面に触れない。 */
export function ruleLine(hasCloseCalls: boolean): string {
  const order = hasCloseCalls ? '迷いを先に、次に悪手、最後に僅差の局面を、' : '迷いを先に、次に悪手を、';
  return `${order}それぞれランダムに選んでいます。同じ局の問題は続けて出しません。1日に出す数は設定で変えられます。`;
}

/** 試しのモードへの小さなボタン（一覧の下）。 */
function CloseCallsLink({ onCloseCalls }: { onCloseCalls: () => void }) {
  return (
    <div className="q-tools">
      <button type="button" className="btn sm" onClick={onCloseCalls}>
        僅差の局面だけを解く（試し）
      </button>
    </div>
  );
}

export function TodayPage({ onOpen, onRetry, onReviewAhead, onCloseCalls }: TodayPageProps) {
  const study = useStudy();
  // 「もう N 問」を押したあと、増えた組の続きのボタンへキーボードの位置を移す（押したボタンは、組が増えると別のボタンに替わる）
  const continueRef = useRef<HTMLButtonElement>(null);
  const [moreBusy, setMoreBusy] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  const [focusContinue, setFocusContinue] = useState(false);
  const itemCount = study.model.today.items.length;
  useEffect(() => {
    if (!focusContinue) return;
    const button = continueRef.current;
    if (button === null) return;
    button.focus();
    setFocusContinue(false);
  }, [focusContinue, itemCount]);

  if (!study.ready) {
    return study.error === null ? (
      <StudyNotice title="今日の出題" doc="narrow">読み込み中です。</StudyNotice>
    ) : (
      <StudyNotice title="今日の出題" alert doc="narrow">
        答えの記録を読めませんでした: {study.error}
      </StudyNotice>
    );
  }
  const { today } = study.model;
  const { items, answered, resolvedOnly, rest, undecidedMarks, moreCount } = today;
  // 出せる僅差の局面が無いときは、試しのモードのボタンを出さない（操作する相手の無い部品を残さない）
  const closeAvailable = study.closeCalls.items.length > 0 || study.closeCalls.remaining > 0;
  if (items.length === 0 && rest.length === 0) {
    return (
      <>
        <StudyNotice title="今日の出題" doc="narrow">
          出す問題がありません。検討結果を取り込んだ半荘に、AIとの差が大きい局面や、迷いに結びついた局面があると、ここに出ます。
        </StudyNotice>
        {closeAvailable && (
          <div className="page narrow">
            <CloseCallsLink onCloseCalls={onCloseCalls} />
          </div>
        )}
        {undecidedMarks > 0 && <UndecidedNote count={undecidedMarks} />}
      </>
    );
  }
  // 続きは、まだ答えていない、解決していない問題から。答えないまま解決した問題は、進み具合の分母にも入れない（解決は、もう出さない印）
  const firstUnanswered = items.findIndex((item) => item.answer === null && !item.resolved);
  const total = items.length - resolvedOnly;
  const retries = study.retryQueue.length;
  // 組を全部答えたあとの 2 つ（数が 0 のものは出さない。U-62）
  const allDone = firstUnanswered < 0;
  const aheadCount = study.model.ahead.length;
  const showMore = allDone && moreCount > 0;
  const showAhead = allDone && aheadCount > 0;
  // 主なボタンは 1 つだけ: 続きから → もう N 問 → もう一度解く の順に、あるものの先頭
  const retryIsPrimary = allDone && !showMore;
  const retryButton = retries > 0 && (
    <button type="button" className={retryIsPrimary ? 'btn primary lg' : 'btn lg'} onClick={onRetry}>
      {retryLabel(retries)}
    </button>
  );
  const pressMore = async () => {
    setMoreBusy(true);
    setMoreError(null);
    const failure = await study.appendMore();
    setMoreBusy(false);
    if (failure === null) setFocusContinue(true);
    else setMoreError(failure);
  };
  return (
    <>
      <header className="page-head narrow">
        <div className="page-lead">
          <h1 className="page-title">今日の出題</h1>
        </div>
      </header>
      <div className="page narrow">
        <div className="q-top">
          <div className="q-prog">
            <div className="nums">
              <b>{answered}</b> / {total} 問を解きました
              {resolvedOnly > 0 && <span className="q-resolved-n">（解決 {resolvedOnly}問を除く）</span>}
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
                ref={continueRef}
                onClick={() => {
                  const item = items[firstUnanswered];
                  if (item !== undefined) onOpen(item.problem.sessionId, item.problem.key);
                }}
              >
                {answered > 0 ? `続きから（${firstUnanswered + 1}問目）` : '出題を始める'}
              </button>
            )}
            {showMore && (
              <button type="button" className="btn primary lg" disabled={moreBusy} onClick={() => void pressMore()}>
                もう {moreCount}問
              </button>
            )}
            {retryIsPrimary && retryButton}
            {showAhead && (
              <button type="button" className="btn lg" onClick={onReviewAhead}>
                解き直しを先に解く（{aheadCount}問）
              </button>
            )}
            {!retryIsPrimary && retryButton}
          </div>
        </div>
        {moreError !== null && (
          <p className="q-note" role="alert">
            <Icon name="info" />
            <span>{moreError}</span>
          </p>
        )}
        {/* 一覧と説明は、組に問題があるかぎり出す（全部を答えないまま解決しても、「解決」の札を付けた行を残し、開いて解決を切れるように） */}
        {items.length > 0 && <p className="q-rule">{ruleLine(study.model.problems.some((problem) => problem.kind === 'close'))}</p>}
        {items.length > 0 && (
          <ol className="qlist" aria-label="今日の出題">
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
        )}
        {rest.length > 0 && (
          <details className="qrest">
            <summary>
              <Icon name="chevronRight" className="chev" />
              残り{rest.length}問
            </summary>
            <ol className="qlist" aria-label="残りの出題">
              {rest.map((problem, index) => (
                <ProblemRow
                  key={`${problem.sessionId}/${problem.key}`}
                  n={items.length + index + 1}
                  problem={problem}
                  answered={false}
                  resolved={false}
                  next={false}
                  onOpen={onOpen}
                />
              ))}
            </ol>
          </details>
        )}
        {closeAvailable && <CloseCallsLink onCloseCalls={onCloseCalls} />}
        {undecidedMarks > 0 && <UndecidedNote count={undecidedMarks} />}
      </div>
    </>
  );
}

function UndecidedNote({ count }: { count: number }) {
  return (
    <p className="q-note">
      <Icon name="info" />
      <span>迷い{count}件は、どの局面か決まっていません。半荘のページで選ぶと、ここに入ります。</span>
    </p>
  );
}
