import type { ReactNode } from 'react';

/**
 * 出題の画面が、まだ出せないとき（読み込み中・見つからない・空）の本文。見出しと 1 つの知らせ。
 * doc を渡すと、文書のページの見出し（.page-head。今日の出題・ログ・週の集計・成績）にする。narrow は読むページの幅（960px）。
 * 渡さないとき（出題・通して見る・解き直しの画面）は、今の見出し（.head）のまま。
 */
export function StudyNotice({
  title,
  children,
  alert = false,
  doc,
}: {
  title: string;
  children: ReactNode;
  alert?: boolean;
  doc?: 'narrow' | 'wide';
}) {
  const message = (
    <p className="empty" role={alert ? 'alert' : undefined}>
      {children}
    </p>
  );
  if (doc !== undefined) {
    const width = doc === 'narrow' ? ' narrow' : '';
    return (
      <>
        <header className={`page-head${width}`}>
          <div className="page-lead">
            <h1 className="page-title">{title}</h1>
          </div>
        </header>
        <div className={`page${width}`}>{message}</div>
      </>
    );
  }
  return (
    <>
      <header className="head qhead">
        <div className="q-main">
          <div className="q-l">
            <h1 className="title">{title}</h1>
          </div>
        </div>
      </header>
      <div className="page">{message}</div>
    </>
  );
}
