# 確認シート

決定を聞くためのページ。公開先: 16回目まで https://claude.ai/artifact/NxJBRZW5kzaXb2VG1ZiJR2、17回目から https://claude.ai/artifact/JNtsGWVq7qT6a6rE2t5DLc
回答はページのデータベースの `answers/round<N>` に保存される。決定は docs/decisions.md に写す。

- `jantama-sheet.src.html`: ページの元。回ごとに質問を書き換える。
- `build.py`: SPEC.md と ACCEPTANCE.md を差し込んで `jantama-sheet.html` を作る（`uv run --with markdown python docs/sheet/build.py`）。
- `tiles/`: 牌の画像（FluffyStuff/riichi-mahjong-tiles、パブリックドメイン）。
- `samples/`: 2回目のシートに載せた画面サンプルのスクショ（サンプル本体は作業用フォルダにあり、リポジトリには入れていない）。

17回目（2026-11-10）からは新しいページ。公開中のページ（仕様書と受け入れ基準を埋め込んだ 150KB）は、更新の前に全部を読む決まりで読み切れないため、埋め込みをやめて軽くした。
- `round17/jantama-sheet.html`: 17回目に出したページ（build.py を通さない。画像は作業用フォルダの `samples/round17/*.png` を `files` で一緒に出した）。次の回は、このファイルを書き換えて同じ URL に出す。
- `round18/`: 18回目（2026-12-06）。ページの元は `round18/src/`（17回目のページを土台に、本文 `body.html`・質問 `q.js`・画像の一覧 `consts.js`・足した見た目 `extra.css`・足した動き `extra.js`・差し込む値 `fill.json`）。`python -I docs/sheet/round18/src/build.py .` で `round18/jantama-sheet.html` を作る（`@@名前@@` が残っていると書かない。`--draft` なら残したまま `.draft.html` に書く）。画像は作業用フォルダ `〔作業用フォルダ〕\sheet-r18\samples\round18\` にあり、ページと一緒に出す（リポジトリには入れていない）。消すものの台本 `round18/src/cleanup-t33.sh` は、WSL の `〔データフォルダ〕/cleanup-t33.sh` に置いたものと同じ。
