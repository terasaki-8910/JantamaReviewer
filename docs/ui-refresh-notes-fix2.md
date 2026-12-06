# 修正 2 回目（独立した評価 1 回目の指摘 5 件）の記録

枝 `feature/ui-refresh-fix2`（`feature/ui-refresh` の aeb6653 から）。対象は `docs/ui-refresh-review-c1.md` の 3・4・7 と、8 の「設定」「ログの正解・不正解の箱」。項目ごとに 1 つのコミット（このメモは 6 つ目のコミット）。
`docs/ui-refresh.md` の 8 章には触れていない（マージのあとで取り込む前提の下書き）。

## 触ったファイル

- 1: `apps/desktop/src/styles/hanchan.css`、`apps/desktop/tests/browser/hanchan.browser.test.ts`（2 か所を main の形に戻した）。
- 2: `apps/desktop/src/main/Sidebar.tsx`、`apps/desktop/src/main/App.tsx`、`apps/desktop/src/styles/app.css`、`apps/desktop/src/main/ImportPage.test.tsx`。
- 3: `apps/desktop/src/styles/log.css`（CSS だけ）。
- 4: `apps/desktop/src/styles/app.css`（共通の行の規則だけ。設定の TSX は触っていない）。
- 5: `apps/desktop/src/main/ReviewOrder.tsx`、`apps/desktop/src/main/ReviewOrder.test.tsx`、`apps/desktop/src/styles/hanchan.css`（`.ro-more .ic` の 6 行）。
- 触らなかったもの: 半荘の帯（`div.head-metrics` と CSS）・`AnswerPanel.tsx`・`NowPanel`・設定の TSX・`tour.browser.test.ts` と runner。AI を隠す検査（`data-ai`・確率の正規表現・`tests/fit-line.ts` とその写し）は一切触っていない。

## 1. 迷いのカードを 3 列の縦長に戻す（指摘 3）

### 作ったもの
- 先に確かめた: 縦長の形（写真が上・本文が下）は、`@container main (width < 600px)` の中にすでにあった。マークアップ（`MarkCard.tsx`）は、「この局面を解く」を 1 行目へ動かした差だけで、カードの構造（写真 → 本文）は main と同じ。なので CSS だけで戻せた（マークアップは触っていない）。
- `.marks` を main と同じ `repeat(auto-fill, minmax(264px, 1fr))`・間隔 `--s4` に戻した。列の数は main と同じ幅で変わる（1 枚 264px 以上: 1280px で 3 列、768px と 390px は 1 列）。
- `.mcard` を `grid-template-rows: auto 1fr`・背景 `--surface` に戻した。横長のために足した `--photo-w`・写真の列の地（グラデーション）・本文の左の罫・`.mcard > .mthumb` の寄せ・`@container main (width < 600px)` の上書きは外した。
- 残したもの（指示どおり）: 静かな「この局面を解く」（`btn solve`。1 行目の右端）、静かな「選び直す」（`btn quiet sm`）、札、文字の大きさ、余白のトークン、`.msub .btn.quiet` の位置。

### 決めたこと
- D1-1: 1 行目（「迷いN」・時刻・「この局面を解く」）の折り返し。`.mcard .mtop` は `flex-wrap: wrap`。ボタンは `flex: none`（縮めない）・`margin-left: auto`（右端）。3 つが収まらないときは、ボタンが次の行の右端へ回る。測った値: 1280px（1 枚 314px）は 1 行に収まる。1 枚が 265px・281px（窓 1130px・1180px。3 列の最小に近い幅）では、「迷いN」と時刻が 1 行目、ボタンが 2 行目の右端（`迷い10` と 2 桁にしても同じ）。はみ出さず、ボタンの幅も縮まない。
- D1-2: 横長の形のために足した、メモの 2 つの欄を横に並べる規則（`.mcard .memo` の `auto-fit minmax(13rem, 1fr)` と、その `> .quiet`）は外した。3 列の 1 枚の本文（約 240〜290px）では並ばない規則で、1 列のとき（768px）だけ並んで、同じカードの中身が窓の幅で変わるため。main は縦に並べていた。
- D1-3: `replay.css` の `.mcard .msolve` の 3 つの規則（B1 の記録が「使われない。消してよい」とした物）は、依頼の範囲外なので消していない。
- D1-4: 取り込み前の半荘（`hanchan` の「recorded」の半荘）や、画像の無いカード（`.mthumb-empty`）の同じ大きさの箱は、main の規則のまま変わらない。

### 試験の直し（hanchan.browser.test.ts）
| 場所 | 前の確かめ（B1 が書き換えた形） | 今の確かめ | 理由 |
| --- | --- | --- | --- |
| F9「1280px では 3 列、390px では 1 列。画像のない迷いも、同じ大きさの箱」 | どの幅でも 1 列。1280px は写真が左・本文が右、390px は写真が上 | main の形に戻した: 1280px で左端が 3 通り（3 列）、390px で左端が 1 通り（1 列）、画像のない迷いの箱は同じ大きさ。B1 が足した 390px の「写真が本文の上」の確かめも、main に無いので外れた | 依頼で指示された、受け入れ済み（R7-4）の 3 列の確かめへの復元 |
| E-27「1 行と札がカードに収まり…」の折り返しの行（幅 1280px・390px の 2 件） | 390px は 2 行以上、1280px は 1 行以上 | 「カードの幅（390px の 1 列でも、1280px の 3 列でも）では 2 行に折り返す」と `toBeGreaterThanOrEqual(2)`（どちらの幅も） | 同上 |

B1 の、ほかの書き換え（「選び直す」のセレクタ `.msub .btn.quiet` など）は残してある。

## 2. サイドバーの「検討結果を取り込む」（指摘 4）

### 作ったもの
- `Sidebar.tsx` に `importPrimary: boolean` を足した。`true` のとき `className="btn primary import"`、`false` のとき `btn import`（今までの縁のボタン）。
- `App.tsx` が、半荘の一覧（`buildListRows` の `imported`）から決める: `sessions !== null && !rows.some((row) => row.imported)`。半荘が 1 つも無いか、全部が「取り込み前」のとき true。
- `app.css`: 塗りのとき、緑のアイコン（`.btn.import .ic`）は塗りの上で見えないので、`.btn.primary.import .ic { color: inherit }` を足した。高さは項目の行と同じ 36px のまま（main は 40px だったが、一新の寸法を保った）。
- 画面の中（空の画面の本文）には、ボタンを足していない。

### 決めたこと
- D2-1: 「取り込んだ」は `report_path` があること（`imported`）で数える。結果を読めた（`status === 'ready'`）ではない。読み込み中・読めなかった半荘も、取り込んである半荘なので、縁のまま。
- D2-2: 半荘の一覧を読むまで（`sessions === null`）は、縁のまま。取り込み済みの人に、起動のたびに塗りが一瞬出るのを避けるため。初めて起動した人は、一覧が空で届いた時点で塗りになる。
- D2-3（見えたこと。変えていない）: 取り込み前だけの半荘が並ぶ状態では、半荘のページの「この半荘に検討結果を取り込む」（塗り）と、サイドバーのボタン（塗り）が同時に出る。取り込みのページを開いている間も、ページの「mjai で検討する」（塗り）と同時に出る。依頼の「そのあいだは、サイドバーのボタンを塗りにする」に従った結果で、1 画面に塗り 1 つの決まりとは、この状態だけ合わない。
- D2-4: 固定の決定の一覧（`jr-locked-ui-list.md`）1-1 の行「SPEC 7 サイドバーの並び」は、このボタンの**位置**（アイコンの行とナビの間）だけを決めていて、塗りか縁かは決めていない。位置は変えていない。下の `ImportPage.test.tsx` の 1 件目の書き換えは、一新（段階 B）が自分で縁のボタンに合わせて書いた確かめを、この直しで塗りに戻したもの。
- D2-5（見えたこと。変えていない）: 幅 390px はサイドバーが引き出しなので、閉じている間、初めての起動の画面には塗りのボタンが見えない（引き出しを開くと塗りで出る）。

### 試験の直し（ImportPage.test.tsx）
| 場所 | 前の確かめ | 今の確かめ | 理由 |
| --- | --- | --- | --- |
| 「サイドバーの『検討結果を取り込む』」の 1 件目（半荘が無い起動） | `btn`・`import` の class があり、`primary` が**無い**（一新が、縁のボタンにしたため書き換えた確かめ） | 一覧を読んだあとに `primary` が**ある**。見出しの下の並び・押すと取り込みのページ・`aria-current` の確かめは同じ | 依頼: 半荘が無いあいだは塗りにする |
| 同（足した 2 件） | - | 取り込み前だけの半荘（`report_path` なし）で `primary` / 取り込み済みの半荘が 1 つでもあれば `primary` が無く、一覧を読む前も無い | 2 つの状態（塗り・縁）の両方を確かめるため |

## 3. ログの「正解」「不正解」の箱（指摘 8）

- `.l-res` に、答えの欄の結果の印（`quiz.css` の `.v-badge`）と同じ縁・角丸・余白を戻した: `border: 1px solid var(--ink)`・`border-radius: var(--r2)`・`padding: 0 12px 0 10px`。正解（`.ok`）は `--accent-fill` の塗りと `--accent` の縁（`.verdict[data-result="ok"] .v-badge` と同じ）。文字の大きさは一新の `--fs-2`（13px）のまま。
- D3-1: 文字の色。一新は正解を `--accent`、不正解を `--ink` の文字色にしていたが、箱が戻ったので外し、答えの欄と同じく両方 `--ink`（箱の縁・塗り・✓ ✕ の形で見分ける）。`--accent` の文字を `--accent-fill` の上に置くコントラストの確認を避けられる。
- `LogPage.test.tsx` は触っていない（`.l-res` の文字「正解」「不正解」は同じ）。CSS だけ。
- 見た: `06-log-list` の 1280 ダーク（正解の箱が `--accent-fill` の塗りと緑の縁、不正解が縁だけで読める）・768 ライト・390 ライト、`06-log-answers` の 1280 ライト、`06-log-filtered` の 1280 ライト。390px で箱は文字の幅（引き伸ばされない）。

## 4. 設定: 部品を名前のすぐ右に（指摘 8）

### 分かったこと（依頼とのずれ）
- 依頼は「行を 640〜720px に絞る」だったが、`.settings` はすでに `max-width: 720px` で、1280px の写真の行は 720px の幅だった。絞っても、部品は名前から 450〜590px 離れたまま（測った値は下）。そこで、依頼の見出し「部品を名前の隣に」を満たす形にした。行の幅（720px）は、そのまま。

### 作ったもの
`app.css` の `@container main (width >= 640px)`（共通の行の規則）だけ。設定の TSX は触っていない。
- `.setting.split`（選択肢の行）: 名前の列を 10rem にして、部品をその右に続ける（`grid-template-columns: 10rem auto; justify-content: start`）。説明は両方の列にまたがって行の下（`grid-column: 1 / -1`、62ch まで）。
- `.settings > .setting > .check`（チェックの行）: `justify-self: start` にして、名前（ラベル）の幅を中身だけにし、チェックを名前の文字のすぐ後ろに置く（`flex-direction: row-reverse` は今のまま）。間隔は `--s3`。
- 足す設定の行は、`.setting.split` か `.settings > .setting > .check` のクラスだけで、同じ並びになる。新しいトークンは足していない。

### 測った値（1280px、名前の文字の右端から、部品の左端まで）
| 行 | 前 | 後 |
| --- | --- | --- |
| 迷いだけを記録する（チェック） | 577px | 12px |
| ウィジェットの形（選択肢） | 469px | 83px |
| 迷いを記録したら音を鳴らす（チェック） | 524px | 12px |
| 1日に出す数（選択肢） | 314px | 106px |
| 僅差の局面（選択肢） | 293px | 114px |
| AI の1位と違う判断も、飛び先に入れる（チェック） | 455px | 12px |
| ドラを目立たせる（チェック） | 593px | 12px |

選択肢の行は、名前の長さにかかわらず、部品の左端を 3 行ともそろえた（名前の列が一定）。行の高さは、僅差の局面で 137px → 117px（説明が広く使えて行数が減る）。

### 決めたこと
- D4-1: 名前の列の幅は 10rem（160px）。いちばん長い今の名前「ウィジェットの形」（約 112px）が収まり、12rem では部品が名前から遠くなったため 10rem にした。もっと長い名前は、列の中で折り返す。
- D4-2: 幅 640px 未満（`@container main` の外）は、今までの 1 列のまま。768px・390px の写真は変わらない。

## 5. 「ほか N 件」（指摘 7）

- 文字のあとに、今のアイコン集（`Icon.tsx`）の `chevronDown`（下向きの山形。16px。`.review-order .ro-more .ic`）を置いた。静かなボタン（`btn quiet ro-more`）のまま。
- 文字（「ほか N 件」）・読み上げの名前・押したあと最初に増えた行へキーボードの位置が移る動きは変えていない。
- `aria-expanded="false"` を足した。押すとボタンは無くなる（開いたあとに残らない）ので、見えているあいだはいつも false。
- D5-1: 開閉を繰り返すボタン（開いたあと「閉じる」になる）にはしていない。依頼は「見た目の手がかり」だけで、開いたあとの動き（ボタンが無くなる）は設計 5.2 のまま。
- 試験: `ReviewOrder.test.tsx` の「初めは 5 行まで…」の中に、`aria-expanded="false"`・文字が「ほか 2 件」のまま・アイコンが最後の子で `aria-hidden`・山形の線が `chevronDown` と同じ、の確かめを足した（足すだけ。ほかの確かめは変えていない）。

## 試験の結果

（実行したコマンドと数は、最終報告に書いた。下は、このメモを書いた時点の値。）
- `pnpm exec vitest run --exclude "tests/browser/**"`: 122 ファイル・1982 件が通った。この全体の実行は、2 つ目の直しの試験の文字の誤り（`ImportPage.test.tsx` の report_path の `\` の書き方）を直す前に走らせた。直したあとは、`ImportPage.test.tsx`（40 件）と 3 つの lint を動かし直して、通った。
- `pnpm lint:eslint`・`pnpm lint:style`・`pnpm lint:types`: 通った。
- 実ブラウザの試験は 1 ファイルずつ、`--maxWorkers=2`: 下の表。

| ファイル | 件数 | 結果 |
| --- | --- | --- |
| `hanchan` | 166 | 通った（1 回目に、2 件が 30 秒の待ちで落ちた: 他の窓のブラウザが動いていて重く、ページの読み込み（`waitForMainReady`）などが 30 秒を超えた。同じファイルを 1 つだけで動かし直すと 166 件とも通った） |
| `log` | 20 | 通った |
| `shell` | 17 | 通った |
| `pages`（設定のページの幅・axe・Tab を持つ） | 99 | 通った |
| `study-flow` | 34 | 通った（1 回目に、1 件が同じ 30 秒の待ちで落ち、1 つだけで動かし直すと 34 件とも通った） |
| `reads-settings`・`records`・`sync`・`update`（設定の欄を持つ） | 43・10・20・49 | 通った |
| `marks-memo`（迷いのカードの中のメモの欄） | 53 | 通った |
| `tour`（`JR_TOUR_ONLY=01-hanchan,06-log,09-settings,12-empty-first`） | 写真 104 枚 | 失敗した場面 0・画面の誤り 0 |

## 見た写真（`〔作業用フォルダ〕/ui-tour/after-fix2/`）

下に書いたものは、このメモを書き終える前に、実際に開いて見た写真だけ。撮った残り（ほかの幅・配色・場面）は、開いていない。

- 半荘のページ: `01-hanchan-top-full-1280-light`（ページの高さ 2075px。直す前 2500px、main 1771px。局の評価の表の見出しは、y=2000 付近から 1565 付近へ上がった。3 列・「ほか 5 件」の山形が見える）・`01-hanchan-top-1280-dark`（山形がダークでも読める）・`01-hanchan-top-768-light`・`01-hanchan-top-390-light`（768px・390px は 1 列、迷いのカードの前の「見る順」の「ほか 5 件」に山形）。
- ログ: `06-log-list-1280-dark`・`06-log-list-768-light`・`06-log-list-390-light`・`06-log-answers-1280-light`・`06-log-filtered-1280-light`。
- 設定: `09-settings-top-1280-light`・`09-settings-top-1280-dark`・`09-settings-top-768-light`・`09-settings-bottom-390-light`（390px は今までの 1 列のまま）。
- 初めての起動: `12-empty-first-main-1280-light`・`12-empty-first-main-1280-dark`（サイドバーの「検討結果を取り込む」が塗り）。
- 取り込みのページ（この直しの撮影の対象外。サイドバーの塗りのボタンを確かめるために `JR_TOUR_ONLY=10-import-link`・幅 1280px だけを撮った）: `10-import-link-1280-light`・`10-import-link-1280-dark`。サイドバーの塗り（現在のページでも塗りのまま。`aria-current` で色が変わる規則は無い）と、ページの「mjai で検討する」の塗りが同時に出る（D2-3）。
- 見たあとに直したもの: 設定の名前の列を 12rem から 10rem に。それ以外は、見て直すものが無かった。
- 一時の確かめ（コミットしていない試験で、窓 1130px・1135px・1180px の迷いのカードの 1 行目を撮り、`迷い10` の 2 桁と一緒に測った）。
- 作業用の写真（`ui-tour/scratch-fix2`。5 件目の直す前に撮った物）は、消せなかったのでそのまま残してある。消してよい。

## 取りまとめた人の直し（12月6日）

報告を読み、写真を見て、2 つを変えた。

- 2 の範囲を狭めた: サイドバーの「検討結果を取り込む」を塗りにするのは、**半荘がまだ 1 つも無い**あいだだけ（初めて起動したとき）。「取り込み前」の半荘があるときは、その半荘のページに塗りの「この半荘に検討結果を取り込む」（`TargetImport.tsx` の `btn primary`）があるので、縁のまま（塗りのボタンが 2 つ並ばない）。取り込みのページを開いているあいだも、いまのページの印の縁（そのページの「mjai で検討する」と競わない）。`ImportPage.test.tsx` の 2 つ目の試験を、「取り込み前の半荘しか無いときは縁」に書き直し、1 つ目に「取り込みのページを開くと縁」を足した。
- 4 のチェックの行: 四角を、名前の後ろから**名前の前**に戻した（今までの並び。Windows・macOS のチェックの並び）。`.settings > .setting > .check` の `flex-direction: row-reverse` を消しただけ。選択肢の行（名前の列 10rem の右に部品）はそのまま。
- 確かめ: 試験（ブラウザ以外）122 ファイル・1982 件、ブラウザの shell 17・pages 99・reads-settings 43、lint 3 つ。写真は `ui-tour/after-fix2b` の 09-settings・12-empty-first・10-import（1280 ライト）を見た。
