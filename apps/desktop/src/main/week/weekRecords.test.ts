/**
 * 来週の重点（ACCEPTANCE の U-30）の、入力の読み取り・確かめの単体試験。
 * 保存（SQLite）は src-tauri の study の試験、画面からの入力・保存・復元は WeekPage.test.tsx が確かめる。
 */
import { describe, expect, it } from 'vitest';

import type { WeekRecord } from '../../api/types';
import { FOCUS_MAX_LINES, FOCUS_MAX_LINE_CHARS, parseFocus, withFocus } from './weekRecords';

describe('U-30 来週の重点（1〜3 行。任意）', () => {
  it('空の行と、行の前後の空白を除く。空は「書いていない」', () => {
    expect(parseFocus('')).toEqual({ ok: true, value: '' });
    expect(parseFocus(' \n  \n')).toEqual({ ok: true, value: '' });
    expect(parseFocus('  受け入れを数える。 \r\n\r\n 押し引きは現物から。\n')).toEqual({
      ok: true,
      value: '受け入れを数える。\n押し引きは現物から。',
    });
  });

  it('4 行目・1 行が 101 文字を超えるときは、断る（3 行と 100 文字は通る）', () => {
    expect(FOCUS_MAX_LINES).toBe(3);
    expect(FOCUS_MAX_LINE_CHARS).toBe(100);
    expect(parseFocus('a\nb\nc').ok).toBe(true);
    const four = parseFocus('a\nb\nc\nd');
    expect(!four.ok && four.message).toBe('重点は 3 行までです');
    expect(parseFocus('あ'.repeat(100)).ok).toBe(true);
    const long = parseFocus('あ'.repeat(101));
    expect(!long.ok && long.message).toBe('重点の 1 行は 100 文字までです');
  });
});

describe('U-30 記録の作り方（重点だけ替える）', () => {
  const current: WeekRecord = { week: '2026-10-05', stats: { rank4: 20.4, avg: 2.41 }, focus: '重点' };

  it('重点を替える。前に入れた成績（手入力の欄をやめる前の値）は、そのまま残す', () => {
    expect(withFocus(current, '2026-10-05', '新しい重点')).toEqual({
      week: '2026-10-05',
      stats: { rank4: 20.4, avg: 2.41 },
      focus: '新しい重点',
    });
    expect(withFocus(undefined, '2026-10-12', 'a')).toEqual({ week: '2026-10-12', stats: {}, focus: 'a' });
  });
});
