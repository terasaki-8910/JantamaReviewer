# 第三者のソフトウェアの表示

このアプリが使っている、第三者のソフトウェアのうち、著作権と許諾の表示を残す決まりのあるものです。
最初の 2 つは MIT ライセンスで、許諾の全文は、それぞれの下に原文のまま書きます。そのあとの書体（Zen Maru Gothic。アプリに同梱）は SIL Open Font License 1.1 で、
著作権の表示を書体の項に書き、許諾の全文は、末尾に 1 回、原文のまま書きます（書体のフォルダの `OFL.txt` にも同じ文があります）。
ほかの依存パッケージ（`@fontsource` の書体・牌の画像・Tauri・React など）は、[README.md](README.md) のライセンスの節と、それぞれのパッケージのライセンスに従います。

## @kobalab/majiang-core 1.4.1

- 何に使っているか: 答え合わせのタブ「待ちと打点」の、和了の役・飜・符・点数の計算と、待ちの形の判定（面子の分解）。npm のパッケージとして、版を 1.4.1 に固定して依存に入れ、
  エンジンの 1 つのファイル（`packages/engine/src/majiang-adapter.ts`）の中だけで読み込みます。ほかに、試験が、役の判定の 2 つ目の正解として使います。
- 入手先: npm の `@kobalab/majiang-core`（リポジトリは kobalab/majiang-core。電脳麻将）。

```
MIT License

Copyright (c) 2021 Satoshi Kobayashi

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## mahjong（Python のライブラリ。MahjongRepository/mahjong 2.0.0）

- 何に使っているか: 符の内訳（`fu_details`）の数え方を、TypeScript に移したものを、エンジンに持っています（`packages/engine/src/fu-detail.ts`。実行時に Python は使いません）。
  また、試験の正解表（`packages/engine/tests/fixtures/*-oracle.json` など）を作る道具として、Python のまま使います（`generate_*.py`）。
- 入手先: PyPI の `mahjong`（リポジトリは MahjongRepository/mahjong）。

```
MIT License

Copyright (c) 2017 mahjong Python library contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Zen Maru Gothic（書体。SIL Open Font License 1.1）

- 何に使っているか: アプリの本文・見出し・ボタンなど、画面の日本語の文字全部の書体です（`--font-body` と `--font-head`。確認シート 19 回目 R19-7「全部を丸ゴシックに」で承認）。数の列と時刻だけは、等幅の IBM Plex Mono です。
  `apps/desktop/src/assets/fonts/zenmarugothic/` に woff2 で入れ、`apps/desktop/src/assets/fonts/fonts.css` の `@font-face` で読み込みます（検討画面とウィジェットの両方。同じフォルダのファイルだけで、通信しません）。
  元の TTF から、アプリに出る字（JIS X 0208 の全部・ASCII・アプリの文言・使っている記号）だけに絞って woff2 にしました（字の形は変えず、使わない字を落としただけ。著作権とライセンスの文の記録は残してあります）。400・700。
  元の書体に無い字は、OS のゴシックで出ます（ソースにある字では `✕`・`碰`。画面に出るのはこの 2 つで、`≤`・`≥`・`▾`・`✓` はコメントにだけあります）。
- 入手先: Google Fonts の配布（github.com/google/fonts のコミット 4662aa00aa3cbe69de11428b65ead922c2ab9683）。元のファイルの sha256: `ZenMaruGothic-Regular.ttf`（a0c0b53543e0993ae2225e629c833f3d51495ad31720694ff112ce4ce11111ef）・`ZenMaruGothic-Bold.ttf`（fe24426b9c8b5523a0146a8235c8674eccf0493af354a53ec895c3596d9eb745）。
  同梱の woff2 の sha256: `ZenMaruGothic-Regular.woff2`（b14380bcbaf3d8f84ae1f26d9566564a27a4681d60809ea19150abe6410185dd）・`ZenMaruGothic-Bold.woff2`（877981b6640a57137907161d22faccb0cad96c1ce6c76aeeb9bd2b2e04b55076）。
- 著作権の表示: Copyright 2021 The Zen Maru Gothic Project Authors (https://github.com/googlefonts/zen-marugothic)（Reserved Font Name の宣言は無い）
- ライセンスの全文: 末尾の SIL Open Font License 1.1 と、`apps/desktop/src/assets/fonts/zenmarugothic/OFL.txt`。

## SIL Open Font License 1.1（上の書体 Zen Maru Gothic の許諾。原文のまま）

```
This Font Software is licensed under the SIL Open Font License, Version 1.1.
This license is copied below, and is also available with a FAQ at:
https://scripts.sil.org/OFL


-----------------------------------------------------------
SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007
-----------------------------------------------------------

PREAMBLE
The goals of the Open Font License (OFL) are to stimulate worldwide
development of collaborative font projects, to support the font creation
efforts of academic and linguistic communities, and to provide a free and
open framework in which fonts may be shared and improved in partnership
with others.

The OFL allows the licensed fonts to be used, studied, modified and
redistributed freely as long as they are not sold by themselves. The
fonts, including any derivative works, can be bundled, embedded, 
redistributed and/or sold with any software provided that any reserved
names are not used by derivative works. The fonts and derivatives,
however, cannot be released under any other type of license. The
requirement for fonts to remain under this license does not apply
to any document created using the fonts or their derivatives.

DEFINITIONS
"Font Software" refers to the set of files released by the Copyright
Holder(s) under this license and clearly marked as such. This may
include source files, build scripts and documentation.

"Reserved Font Name" refers to any names specified as such after the
copyright statement(s).

"Original Version" refers to the collection of Font Software components as
distributed by the Copyright Holder(s).

"Modified Version" refers to any derivative made by adding to, deleting,
or substituting -- in part or in whole -- any of the components of the
Original Version, by changing formats or by porting the Font Software to a
new environment.

"Author" refers to any designer, engineer, programmer, technical
writer or other person who contributed to the Font Software.

PERMISSION & CONDITIONS
Permission is hereby granted, free of charge, to any person obtaining
a copy of the Font Software, to use, study, copy, merge, embed, modify,
redistribute, and sell modified and unmodified copies of the Font
Software, subject to the following conditions:

1) Neither the Font Software nor any of its individual components,
in Original or Modified Versions, may be sold by itself.

2) Original or Modified Versions of the Font Software may be bundled,
redistributed and/or sold with any software, provided that each copy
contains the above copyright notice and this license. These can be
included either as stand-alone text files, human-readable headers or
in the appropriate machine-readable metadata fields within text or
binary files as long as those fields can be easily viewed by the user.

3) No Modified Version of the Font Software may use the Reserved Font
Name(s) unless explicit written permission is granted by the corresponding
Copyright Holder. This restriction only applies to the primary font name as
presented to the users.

4) The name(s) of the Copyright Holder(s) or the Author(s) of the Font
Software shall not be used to promote, endorse or advertise any
Modified Version, except to acknowledge the contribution(s) of the
Copyright Holder(s) and the Author(s) or with their explicit written
permission.

5) The Font Software, modified or unmodified, in part or in whole,
must be distributed entirely under this license, and must not be
distributed under any other license. The requirement for fonts to
remain under this license does not apply to any document created
using the Font Software.

TERMINATION
This license becomes null and void if any of the above conditions are
not met.

DISCLAIMER
THE FONT SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO ANY WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT
OF COPYRIGHT, PATENT, TRADEMARK, OR OTHER RIGHT. IN NO EVENT SHALL THE
COPYRIGHT HOLDER BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
INCLUDING ANY GENERAL, SPECIAL, INDIRECT, INCIDENTAL, OR CONSEQUENTIAL
DAMAGES, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
FROM, OUT OF THE USE OR INABILITY TO USE THE FONT SOFTWARE OR FROM
OTHER DEALINGS IN THE FONT SOFTWARE.
```
