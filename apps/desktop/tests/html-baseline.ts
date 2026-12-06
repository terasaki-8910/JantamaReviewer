/**
 * 画面の HTML を、文字として比べられる形にする道具（試験のデータで、画面の部品ではない）。
 * Epsilon が使えないとき、検討の画面の HTML が、Epsilon を足す前と同じことを確かめる試験（src/main/epsilon/unavailable-*.test.tsx）が使う。
 * 比べる元（`src/main/epsilon/__baseline__/*.txt`）は、Epsilon の部品を足す前の画面から取った。
 * React の自動の id（`_r_3_`・`:r3:`）は、描いた順の番号に置き換える（試験の順で番号がずれても、同じ画面が同じ文字になる）。
 */
export function normalizedBodyHtml(): string {
  const ids = new Map<string, string>();
  const html = document.body.innerHTML.replace(/(_r_[0-9a-z]+_|:r[0-9a-z]+:)/g, (id) => {
    const known = ids.get(id);
    if (known !== undefined) return known;
    const next = `<id${ids.size}>`;
    ids.set(id, next);
    return next;
  });
  // 1 つの要素ごとに行を分ける（差が出たとき、どこが違うか読めるように）
  return `${html.replace(/></g, '>\n<')}\n`;
}
