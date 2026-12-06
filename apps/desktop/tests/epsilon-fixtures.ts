/**
 * Epsilon の解析結果（F26）の固定データ。FX-4 の半荘（5b821c8a048ff791）の、Epsilon-Prism v760（形 6）の結果の文書の文字と、
 * 取り込み済みの半荘。エンジンの試験の固定データ（packages/engine/tests/fixtures/epsilon）を、そのまま読む。
 * 試験のデータで、画面の部品ではない（Node 側で動く試験からだけ読む）。
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';

import { importReportText, type ImportedGame } from '@jantama/engine';

import { FX4_ID, FX4_TEXT } from './import-fixtures';

const FIXTURES = resolve(import.meta.dirname, '../../../packages/engine/tests/fixtures');

/** 結果の文書の文字（FX-4 の判断 70 が全部入っている）。 */
export function fx4EpsilonText(): string {
  return gunzipSync(readFileSync(resolve(FIXTURES, 'epsilon', `${FX4_ID}.json.gz`))).toString('utf8');
}

/** FX-4 の取り込み済みの半荘。 */
export function fx4Game(): ImportedGame {
  const imported = importReportText(FX4_TEXT);
  if (!imported.ok) throw new Error(imported.error.message);
  return imported.value;
}
