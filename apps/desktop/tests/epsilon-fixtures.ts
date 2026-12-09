/**
 * Epsilon の解析結果（F26）の固定データ。FX-4 の半荘（5b821c8a048ff791）の、Epsilon-Prism v760（形 6）の結果の文書の文字と、
 * 取り込み済みの半荘。エンジンの試験の固定データ（packages/engine/tests/fixtures/epsilon）を、そのまま読む。
 * 試験のデータで、画面の部品ではない（Node 側で動く試験からだけ読む）。
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';

import { importReportText, type ImportedGame } from '@jantama/engine';

import type { ReportKey } from './fake-sessions';
import { FX4_ID, FX4_TEXT } from './import-fixtures';

const FIXTURES = resolve(import.meta.dirname, '../../../packages/engine/tests/fixtures');

/** 結果の文書の文字（FX-4 の判断 70 が全部入っている）。 */
export function fx4EpsilonText(): string {
  return gunzipSync(readFileSync(resolve(FIXTURES, 'epsilon', `${FX4_ID}.json.gz`))).toString('utf8');
}

/** 半荘の見本（`REPORT_TEXTS` の名前）の、結果の JSON の名前。Epsilon の結果の固定データも、同じ名前で置いてある。 */
const REPORT_IDS: Readonly<Record<ReportKey, string>> = {
  fx4: FX4_ID,
  fx5: '20261011-153540',
  fx1a: 'f9da87cbcd7af5e9',
  fx1b: 'f738896995c33fed',
  fx1c: 'be0a2a523fdd7758',
  fx1d: '002ca97adccc486d',
  fx1e: '3a36dac7c7fc18ce',
};

/** 半荘の見本ごとの、結果の文書の文字（7 つの半荘とも、判断が全部入っている）。 */
export function epsilonTextOf(report: ReportKey): string {
  return gunzipSync(readFileSync(resolve(FIXTURES, 'epsilon', `${REPORT_IDS[report]}.json.gz`))).toString('utf8');
}

/**
 * macOS の bot（Akagi 用の Epsilon-Prism）で解析し、本体が組み立てた結果の文書（形 7）の文字。固定データは FX-4 と FX-5 だけ
 * （packages/engine/tests/fixtures/epsilon-mac）。
 */
export function epsilonMacTextOf(report: 'fx4' | 'fx5'): string {
  return gunzipSync(readFileSync(resolve(FIXTURES, 'epsilon-mac', `${REPORT_IDS[report]}.json.gz`))).toString('utf8');
}

/** FX-4 の取り込み済みの半荘。 */
export function fx4Game(): ImportedGame {
  const imported = importReportText(FX4_TEXT);
  if (!imported.ok) throw new Error(imported.error.message);
  return imported.value;
}
