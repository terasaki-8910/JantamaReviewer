import { readFileSync } from 'node:fs';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';

import { FIXTURES_DIR } from './fixtures';

/**
 * Epsilon-Prism（v760。形の番号 6）の結果文書を付けた、7 つの結果 JSON の半荘（結果 JSON の名前と同じ）。
 * 結果文書は、Epsilon AI Reviewer の解析エンジンが書いたものを、そのまま gzip にした（fixtures/epsilon/<名前>.json.gz）。
 */
export const EPSILON_FIXTURE_IDS = [
  '002ca97adccc486d',
  '20261011-153540',
  '3a36dac7c7fc18ce',
  '5b821c8a048ff791',
  'be0a2a523fdd7758',
  'f738896995c33fed',
  'f9da87cbcd7af5e9',
] as const;

export function epsilonFixturePath(id: string): string {
  return path.join(FIXTURES_DIR, 'epsilon', `${id}.json.gz`);
}

/** gunzip した結果文書の文字。 */
export function loadEpsilonText(id: string): string {
  return gunzipSync(readFileSync(epsilonFixturePath(id))).toString('utf-8');
}

export function loadEpsilonJson(id: string): unknown {
  return JSON.parse(loadEpsilonText(id));
}
