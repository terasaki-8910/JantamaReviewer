# 確認シート

決定を聞くためのページ。公開先: 16回目まで https://claude.ai/artifact/NxJBRZW5kzaXb2VG1ZiJR2、17回目から https://claude.ai/artifact/JNtsGWVq7qT6a6rE2t5DLc
回答はページのデータベースの `answers/round<N>` に保存される。決定は docs/decisions.md に写す。

- `jantama-sheet.src.html`: ページの元。回ごとに質問を書き換える。
- `build.py`: SPEC.md と ACCEPTANCE.md を差し込んで `jantama-sheet.html` を作る（`uv run --with markdown python docs/sheet/build.py`）。
- `tiles/`: 牌の画像（FluffyStuff/riichi-mahjong-tiles、パブリックドメイン）。
- `samples/`: 2回目のシートに載せた画面サンプルのスクショ（サンプル本体は作業用フォルダにあり、リポジトリには入れていない）。

17回目（2026-11-10）からは新しいページ。公開中のページ（仕様書と受け入れ基準を埋め込んだ 150KB）は、更新の前に全部を読む決まりで読み切れないため、埋め込みをやめて軽くした。
- `round17/jantama-sheet.html`: 17回目に出したページ（build.py を通さない。画像は作業用フォルダの `samples/round17/*.png` を `files` で一緒に出した）。次の回は、このファイルを書き換えて同じ URL に出す。
- 18回目（2026-12-06）のページと元は、手元のフォルダの場所や研究のメモを含むため、v0.3.0 を出す前に、非公開の研究用リポジトリへ移した（R19-12）。19回目からは、はじめから非公開の研究用リポジトリで作っている。どちらも、上の 17回目からの URL に出し直している。
