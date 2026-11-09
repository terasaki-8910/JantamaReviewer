/**
 * 手牌の上の AI の評価の棒の帯を、押して隠す・出す部品（通して見る画面の、答える場面でない自分の打牌の手番。F25、U-66）。
 * 帯は、手牌の上にいつも取ってある高さ（`--band`）。出しているあいだは、帯の全体が 1 つのボタンで、押すと棒が消える。
 * 隠れているあいだは、帯の高さはそのままで、点線の真ん中に小さな文字のボタン「AI の評価を出す」が出る。
 * 手牌の外に置く（手牌は、押せない手番では inert のため）。位置は卓の列の格子（quiz.css の `.ai-band`）で、手牌の帯の上に重ねる。
 */
export interface AiBandControl {
  /** 隠しているか。 */
  hidden: boolean;
  onToggle: () => void;
}

export function AiBand({ hidden, onToggle }: AiBandControl) {
  if (hidden) {
    return (
      <div className="ai-band is-off">
        <button type="button" className="link-btn ai-band-show" onClick={onToggle}>
          AI の評価を出す
        </button>
      </div>
    );
  }
  return <button type="button" className="ai-band" aria-label="AI の評価を隠す" title="AI の評価を隠す" onClick={onToggle} />;
}
