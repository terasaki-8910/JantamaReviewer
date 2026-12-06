/**
 * Epsilon の候補（結果 JSON の行動の言葉）の、一覧に出す名前と牌。Mortal の答えのボタンの名前（チー・ポン・カン・リーチ・ツモ・ロン・
 * スルー・スキップ・しない。エンジンの `answerOptions`）と同じ言い方にそろえる。打牌は牌だけ。
 */
import type { ActionEvent, DecisionKind, Tile } from '@jantama/engine';

export interface CandidateLabel {
  /** ボタンの名前。打牌は null（牌だけ）。 */
  text: string | null;
  tiles: readonly Tile[];
}

const PASS_LABEL: Readonly<Record<DecisionKind, string>> = {
  call: 'スルー',
  win: 'スキップ',
  riichi: 'しない',
  kan: 'しない',
  discard: 'しない',
};

/**
 * 答えのボタンの鍵（`optionIdOfAction`）の行の、名前と牌。Mortal の答えのボタンが無い鍵のときだけ使う（ふだんは、Mortal の一覧と同じ名前と牌を
 * `answerOptions` から引く）。「スルー・しない・スキップ」の行は、代表の候補が打牌でも、牌でなく名前を出す。
 */
export function epsilonOptionLabel(id: string, action: ActionEvent, kind: DecisionKind): CandidateLabel {
  if (id === 'pass') return { text: PASS_LABEL[kind], tiles: [] };
  return epsilonCandidateLabel(action, kind);
}

export function epsilonCandidateLabel(action: ActionEvent, kind: DecisionKind): CandidateLabel {
  switch (action.type) {
    case 'dahai':
      return { text: null, tiles: [action.pai] };
    case 'chi':
      return { text: 'チー', tiles: action.consumed };
    case 'pon':
      return { text: 'ポン', tiles: action.consumed };
    case 'daiminkan':
    case 'kakan':
      return { text: 'カン', tiles: [action.pai] };
    case 'ankan':
      // Epsilon の候補は、どのカンも 4 枚の暗槓の形。同じ種類の牌 1 枚で示す
      return { text: 'カン', tiles: action.consumed.slice(0, 1) };
    case 'reach':
      return { text: 'リーチ', tiles: [] };
    case 'hora':
      return { text: action.actor === action.target ? 'ツモ' : 'ロン', tiles: [] };
    case 'ryukyoku':
      return { text: '九種九牌', tiles: [] };
    case 'none':
      return { text: PASS_LABEL[kind], tiles: [] };
  }
}
