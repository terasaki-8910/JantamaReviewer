/** 迷いのうち、実戦の行動が AI の1位と違う「細かいミス」（E-46）。 */
import { actualButtonChoice, actualChoice, type QuizDecision, sameChoice, topButtonChoice, topChoice } from './quiz-choice';

/**
 * 実戦の行動が AI の1位と違うか。AI の候補が無ければ false。
 * リーチの判断は、リーチするかどうか（ボタンの「リーチ／しない」）だけで比べる。宣言牌は、宣言牌の局面（別の打牌の判断）で比べるため。
 */
export function isFineMiss(decision: QuizDecision): boolean {
  const riichi = decision.kind === 'riichi';
  const top = riichi ? topButtonChoice(decision) : topChoice(decision);
  return top !== null && !sameChoice(riichi ? actualButtonChoice(decision) : actualChoice(decision), top);
}
