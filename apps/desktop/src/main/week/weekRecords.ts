/**
 * 来週の重点（U-30）の、入力の読み取りと確かめ。画面にも Tauri にも依存しない。
 * 保存は Rust 側（study.sqlite の weeks 表）が、同じ決まりで確かめ直す。ここは、画面に理由を出すために先に確かめる。
 *
 * - 重点: 空の行を除いて 3 行まで、1 行は 100 文字まで。空は「書いていない」
 * 週の成績（手入力）の欄は 2026-11-03 にやめた。前に入れた成績は、記録（`WeekRecord.stats`）に残し、重点を保存しても消さない。
 */
import type { WeekRecord } from '../../api/types';

export const FOCUS_MAX_LINES = 3;
export const FOCUS_MAX_LINE_CHARS = 100;

export type Parsed<T> = { ok: true; value: T } | { ok: false; message: string };

/** 重点を、空の行と行の前後の空白を除いた形にして確かめる（保存する形）。 */
export function parseFocus(text: string): Parsed<string> {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '');
  if (lines.length > FOCUS_MAX_LINES) return { ok: false, message: `重点は ${FOCUS_MAX_LINES} 行までです` };
  if (lines.some((line) => Array.from(line).length > FOCUS_MAX_LINE_CHARS)) {
    return { ok: false, message: `重点の 1 行は ${FOCUS_MAX_LINE_CHARS} 文字までです` };
  }
  return { ok: true, value: lines.join('\n') };
}

/** 重点を替えた記録。前に入れた成績は、そのまま残す。 */
export function withFocus(current: WeekRecord | undefined, week: string, focus: string): WeekRecord {
  return { week, stats: { ...(current?.stats ?? {}) }, focus };
}
