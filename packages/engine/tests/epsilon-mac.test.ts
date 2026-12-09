import { readFileSync } from 'node:fs';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';

import { describe, expect, it } from 'vitest';

import { type EpsilonResult, alignEpsilon, epsilonActionKey, epsilonMetrics, importReportText, readEpsilonResultText } from '../src/index';
import { EPSILON_AUTHOR_BAD_MOVE_RULE } from '../src/epsilon-view';
import { loadEpsilonText } from './helpers/epsilon-fixtures';
import { FIXTURES_DIR, loadReportText } from './helpers/fixtures';

// macOS の Epsilon（Akagi 用の Epsilon-Prism の bot。F26）で解析し、本体（src-tauri/src/epsilon/bridge.rs）が組み立てた結果の文書（形の番号 7）。
// 固定データ（fixtures/epsilon-mac）は、本物の bot で `tests/epsilon_engine.rs` の `bridge_*` を動かして写したもの。
// 同じ半荘の Windows の版の結果（fixtures/epsilon。形の番号 6）と、当てはめと表示の確率が同じになることを確かめる。

const MAC_IDS = ['5b821c8a048ff791', '20261011-153540'] as const;

function loadGame(id: string) {
  const imported = importReportText(loadReportText(id));
  if (!imported.ok) throw new Error(imported.error.message);
  return imported.value;
}

function read(text: string): EpsilonResult {
  const result = readEpsilonResultText(text);
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

function macText(id: string): string {
  return gunzipSync(readFileSync(path.join(FIXTURES_DIR, 'epsilon-mac', `${id}.json.gz`))).toString('utf-8');
}

describe('Epsilon: macOS の bot の結果文書（形の番号 7）', () => {
  for (const id of MAC_IDS) {
    describe(id, () => {
      const game = loadGame(id);
      const mac = read(macText(id));
      const windows = read(loadEpsilonText(id));
      const macAlignment = alignEpsilon(game, mac);
      const windowsAlignment = alignEpsilon(game, windows);

      it('形の番号 7・同じモデルの名前・表示の温度 0.002 で読め、局の位置が取り込んだ局と同じ', () => {
        expect(mac.format).toBe(7);
        expect(mac.model).toEqual({ modelId: 'epsilon-prism', revision: 'v760', displayName: 'Epsilon-Prism', version: 'v760' });
        expect(mac.temperature).toBe(0.002);
        expect(mac.rounds.map((round) => round.firstEvent)).toEqual(game.kyokus.map((kyoku) => kyoku.startIndex));
        expect(mac.record.names).toEqual(windows.record.names);
      });

      it('自分の判断が、Windows の版の結果と同じだけ当てはまり、問題が無い', () => {
        expect(macAlignment.problems).toEqual([]);
        expect(macAlignment.unaligned.length).toBe(windowsAlignment.unaligned.length);
        expect(macAlignment.judgements.map((j) => j.decisionIndex)).toEqual(windowsAlignment.judgements.map((j) => j.decisionIndex));
        // 実際の手（chosen）は、どの判断でも牌譜の実戦の手と同じ
        expect(macAlignment.judgements.every((j) => j.chosenMatches === true)).toBe(true);
      });

      it('打牌の判断の確率（%）は、和が 1 で、Windows の版とほとんど同じ', () => {
        const byIndex = new Map(windowsAlignment.judgements.map((j) => [j.decisionIndex, j]));
        let compared = 0;
        let close = 0;
        for (const judgement of macAlignment.judgements) {
          if (judgement.logged.type !== 'dahai' || judgement.declaration) continue;
          const total = judgement.candidates.reduce((sum, candidate) => sum + candidate.prob, 0);
          expect(total).toBeCloseTo(1, 5);
          const other = byIndex.get(judgement.decisionIndex);
          if (other === undefined) continue;
          compared += 1;
          const probs = new Map(other.candidates.map((candidate) => [epsilonActionKey(candidate.action), candidate.prob]));
          const worst = Math.max(...judgement.candidates.map((candidate) => Math.abs(candidate.prob - (probs.get(epsilonActionKey(candidate.action)) ?? 0))));
          if (worst < 0.01) close += 1;
        }
        expect(compared).toBeGreaterThan(40);
        // 版の違い（リーチの宣言牌への応答など）は打牌の判断にはほとんど出ない
        expect(close / compared).toBeGreaterThan(0.98);
      });

      it('一致率と悪手の数は、Windows の版とほとんど同じ', () => {
        const a = epsilonMetrics(macAlignment.judgements, EPSILON_AUTHOR_BAD_MOVE_RULE);
        const b = epsilonMetrics(windowsAlignment.judgements, EPSILON_AUTHOR_BAD_MOVE_RULE);
        expect(a.decisions).toBe(b.decisions);
        expect(Math.abs(a.agreed - b.agreed)).toBeLessThanOrEqual(2);
        expect(Math.abs(a.badMoves - b.badMoves)).toBeLessThanOrEqual(2);
      });
    });
  }
});
