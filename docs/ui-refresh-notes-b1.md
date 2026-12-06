# UI の一新 段階 B: 半荘のページ（B1）の記録

branch `feature/ui-refresh-b1`（`feature/ui-refresh` の b1c25d8 から）。作ったのは、項目ごとに 1 つのコミット。
`docs/ui-refresh.md` の第 8 節に、マージのあとで取り込む。

## 1. この半荘の数の帯

### 作ったもの
- 見出し（`header.head.session-head`）の、題・副題（`.head-l`）と主な操作（`.head-actions`）の下に、全幅の `div.metric-strip.session-strip`
  （`role="group"`、`aria-label="この半荘の数"`）。欄は 段階・Rating / AI 一致率 / 類似度 / 悪手率 / 迷い。DOM は依頼書のとおり。
- 帯を出すのは、取り込んだ結果を読めたとき（`ready !== null`）だけ。段階・Rating の欄は段階があるときだけ。AI との比べの欄（`div.head-metrics` ごと）は
  `aiMetrics.decisions > 0` のときだけ。迷いの欄はいつも。取り込む前は帯が無く、副題「取り込み前 · 迷い N · 評価 M」のまま。
- `.session-strip .head-metrics { display: contents; }`（hanchan.css）。`div.head-metrics` の class は `head-metrics` だけ、中に div なし
  （`tests/fit-line.ts` の `AI_METRICS_LINE` は最初の `</div>` まで外す）。
- 見出しの下の罫線は無くした（帯が区切りになる）。

### 決めたこと・ずれ
- D1-1: 説明のアイコン（InfoTip）は、AI との比べの div の中にあるため、帯の欄としては数えない。悪手率の欄の右に、負の余白で重ねて置く（幅 0）。
  広い幅（本文 600px 以上）は欄の右下（説明が帯の下に出る）、狭い幅は欄の右上。狭い幅では、説明が帯の上の欄に重なる（アイコンにはかからない）。
- D1-2: 帯の数（`.ms-value`）は、設計 4.2 のとおり本文の書体の太字。U-48 の 1 行で等幅（`.mono`）だった値は、等幅にしない。Rating（`.rate-num`）も同じ。
- D1-3: 割合の「%」は単位（`.ms-unit`）に分ける。文字としては「88.6%」のまま（試験は `textContent` で確かめる）。

### 試験の変更（項目 1）
| 場所 | 前の確かめ | 後の確かめ | 許される理由 |
| --- | --- | --- | --- |
| `src/main/AiMetrics.test.tsx` U-48 の全体 | 題の下の 1 行（`DIV.head-metrics` が `.head-l` の子）、`<ul aria-label="AI との比べ">`、`.metric-lbl` / `.metric-val.mono` / `.metric-sep`、テキスト `AI 一致率 88.6% · 類似度 93.0 · 悪手率 7.1%` | 帯の形（`.head.session-head` の子は `.head-l` と `.session-strip`、帯の子の並び、`ms-cell` の文字、`ms-label` / `ms-value` / `ms-unit`、`.mono` が無いこと）。値・説明の文・出る条件の確かめは同じ | 設計 3.3 が U-48 の「1 行」を帯に変えた（形を変える節）。値・文言・出る条件は変えていない |
| 同上 | 「設定の基準を 10% にすると…」（名前だけで、中は 5% の値を見ていた） | 「f9da: 判断 178・一致 135・悪手 19…」（中身は同じ。名前を中身に合わせた） | 名前の訂正（偶然の値） |
| 同上（新しく足した） | - | `head-metrics` の class 属性・中に div が無いこと・帯の残りに `%`・確率・順位・rank・data-ai が無いこと／迷いの欄／段階が無いまとめ | 帯の作りの決まりを守るため（足すだけ） |
| `src/main/SessionPage.test.tsx` U-8（取り込み済みの見出し） | `getByText('Rating')` | `getByText('段階・Rating')` | 見出しの文字が 設計 3.3 の帯のラベルになった（帯の欄の名前） |
| `src/main/Sessions.test.tsx` U-8 | `getByText('Rating')` / `queryByText('Rating')` | `getByText('段階・Rating')` / `queryByText('段階・Rating')` | 同上 |
| `tests/browser/hanchan.browser.test.ts` の U-48 の全体 | 1 行の位置（`.head-l` の中・副題の下）、`.metric-list` の矩形、等幅の書体、axe を `.head-metrics` に限る、説明の重なりが 1 行（`.metric-list`）にかからない、取り込む前の `.head-l > *` が 2 つ、`list` の名前「AI との比べ」 | 帯の位置（見出しの全幅・題と主な操作の下）、欄の並び・重ならない、`display: contents`、ラベル `--muted`・値 `--ink`・26px・太字・等幅でない、axe（全体と帯）、説明は窓の中・アイコンにかからない、1280px では帯にかからない（狭い幅では帯の上の欄に重なってよい）、取り込む前は帯が無い | 設計 3.3 の形の変更。説明の重なりが「1 行にかからない」は、1 行の形のときの値（偶然の値）で、帯では狭い幅で欄の上に出るため、1280px だけ残した |

## 2. 見る順（別のコミット。断られたらこのコミットだけを外す）

### 作ったもの
- `ReviewOrder.tsx`（新）と `ReviewOrder.test.tsx`（新）。`SessionPage.tsx` の迷いの節の前に差し込み、`MyShantenTrack.tsx` の牌譜の再生（`modelOf`）を `gameModelOf` として出して使い回す（同じ結果は 1 回しか再生しない）。CSS は `hanchan.css` の終わりの 1 つのブロック。
- 並びは 細かいミス → 悪手 → 迷い（細かいミスでないもの）。細かいミスで悪手でもある場面は、細かいミスの段。同じ段は牌譜の順。
- 行は 1 つのボタン（`.list-row.ro-row`）。札（`sceneTags`）・局と本場と巡目・2 行目（`sceneSubText` + `KIND_NAME`）。押すと `onOpenReplay(session.id, key)`（迷いのカードの「この局面を解く」と同じ呼び出し）。
- 初めは 5 行、残りは「ほか N 件」。開くとそのボタンは無くなり、キーボードの位置は最初に増えた行へ。
- 結果を取り込んで読めていて、通して見る画面を開ける半荘（`replayable`）だけ。迷いだけの設定でも出す。場面が 1 つも無いときは出さない。

### 決めたこと・ずれ
- D2-1: 場面の一覧は `includeAll: false` に固定（通して見る画面の「悪手を広げる」設定は使わない）。見る順は、標準の線（AI の確率 5% 未満）の悪手だけ。設定を読む（`useReplaySettings`）と、別の画面の部品に頼るため。
- D2-2: 設計の図にあった見出しの説明のアイコン (i) は付けない（新しい文を足さないため）。
- D2-3: 解決した場面は、薄く（`data-resolved`、場所と札を `--muted`）するだけでなく、通して見る画面の一覧と同じ言葉の「解決」（既存の文）を 2 行目に足す。色だけで区別しないため。新しい文ではない。
- D2-4: 悪手の札（`.tag.mis`）の見た目（透明の地・墨の縁）は、`replay.css`（B4 の持ち物）に頼らず、`.ro-row .tag.mis` に同じ値で書いた。
- D2-5: 開いたあとに「閉じる」は無い（新しい文を足さないため）。

### 試験
- 新しい試験だけ（`ReviewOrder.test.tsx` 15 件、`hanchan.browser.test.ts` に「見る順」の節 9 件）。既存の試験は変えていない。

## 3. 迷いのカードを 1 行 1 枚の横長に

### 作ったもの
- `MarkCard.tsx`: 「この局面を解く」を、カードの下端（`.msolve`）から 1 行目（`.mtop`）の右端へ。クラスは `btn solve`（副のボタン。`btn tonal` をやめた）。ラベル・`aria-label`・押したときの動きは同じ。
  「選び直す」は `link-btn` から `btn quiet sm`（静かなボタン）。ラベル・`aria-label` は同じ。
- `hanchan.css`: `.marks` は 1 列。`.mcard` は左に写真の列（`clamp(16rem, 36%, 24rem)`）、右に本文（左に細い罫）。写真の列は、カードの高さいっぱいの淡い地（`--hover`）で、写真の箱（16:9・contain）はその中の真ん中。
  本文の幅が 600px 未満（390px の窓など）は、写真が上・本文が下の 1 列。メモの 2 つの欄（候補・理由）は、幅が足りれば横に並ぶ（`auto-fit`）。
  迷いマークの無い迷い（`ExtraMemos`）のカードも、同じクラスなので同じ形。

### 決めたこと・ずれ
- D3-1: 「局面」の行（`.mwhat`）は、設計の図のように 1 行目には入れず、2 行目のまま。試験が `.mtop + .mwhat + .mread + .msub` の並びを固定しているため（SessionPage.test.tsx:308-315・1073）。1 行目は「迷いN」・時刻・「この局面を解く」。
- D3-2: 写真と羅列の見た目の共有部品（`.mthumb`・`.mthumb-empty`）は、出題・通して見る画面も使うので、横長の並びは `.mcard` の中の規則だけに書いた。
- D3-3: 「この局面を解く」は 36px（`.btn`）のまま。

### 試験の変更（項目 3）
| 場所 | 前の確かめ | 後の確かめ | 許される理由 |
| --- | --- | --- | --- |
| `tests/browser/hanchan.browser.test.ts` F9「1280px では 3 列、390px では 1 列」 | 1280px で左端が 3 通り（3 列） | どの幅でも 1 列。1280px は写真が左・本文が右、390px は写真が上 | 設計 3.3 が、カードの形を変える（3 列の縦長 → 1 行 1 枚の横長）。画像の比（1.77〜1.79・contain）と、同じ大きさの箱の確かめは、そのまま |
| 同上「「選び直す」は、どのカードでも…」 | セレクタ `.msub .link-btn` | `.msub .btn.quiet`（確かめの中身は同じ） | クラス名だけ（偶然の値）。設計 5.2 が「選び直す」を静かなボタンにする |
| 同上 E-27「1 行と札がカードに収まり…」（幅 1280px の 2 件） | 離れている 1 行が、カードの幅（390px の 1 列でも、1280px の 3 列でも）で 2 行以上に折り返す | 390px は 2 行以上のまま、1280px は 1 行以上（アイコンが 1 行目の高さ・文字と同じ色・カードに収まる・axe は同じ） | 折り返しの数は、カードの幅から出る偶然の値。1280px の横長のカードは本文が広く、1 行に収まる（設計 3.3 でカードの形を変える） |

### 外の変更が要るもの
- `replay.css` の `.mcard .msolve`・`.mcard .msolve .btn`・`.mcard .msolve .btn .ic` は、`.msolve` が無くなったので使われない（B4 の持ち物。消してよい）。
