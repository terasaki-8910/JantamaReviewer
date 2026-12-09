#!/bin/sh
# Epsilon-Prism の macOS 版（Akagi 用の bot の ZIP「epsilon-prism-macos-arm64.zip」）を、JantamaReviewer が探す場所に入れる（F26）。
#
# 使い方: sh scripts/install-epsilon-mac.sh <epsilon-prism-macos-arm64.zip>
#
# 入れる場所: ~/Library/Application Support/io.github.terasaki-8910.jantama-reviewer/epsilon/engine/<ZIP の名前>
#   （環境変数 JANTAMA_CONFIG_DIR があれば、その下の epsilon/engine。試しに動かすとき用）
#   アプリの外の、設定のフォルダの下なので、JantamaReviewer を入れ直しても、そのまま見つかる（設定ページの「インストール先」）。
#
# - ZIP は ditto で展開する（Finder で展開すると、ダウンロードの印が付き、macOS が同梱の Java を止める）。
# - 展開したあと、同梱の FILES.sha256 で、すべてのファイルを確かめる。合わなければ、入れずに止める。
# - 同じ名前のフォルダがすでにあれば、新しいものと入れ替え、古いものは <名前>.old-<日時> として同じ場所に残す（消さない。
#   JantamaReviewer は、.old- の入ったフォルダと、. で始まる入れている途中のフォルダを使わない）。
# - 通信はしない。JantamaReviewer の設定・記録には触れない。
set -eu

if [ "$#" -ne 1 ]; then
  echo "使い方: sh $0 <epsilon-prism-macos-arm64.zip>" >&2
  exit 2
fi
zip_path=$1
if [ ! -f "$zip_path" ]; then
  echo "ZIP がありません: $zip_path" >&2
  exit 1
fi
if [ "$(uname -s)" != "Darwin" ] || [ "$(uname -m)" != "arm64" ]; then
  echo "この bot は Apple Silicon の Mac（macOS arm64）用です（このパソコン: $(uname -s) $(uname -m)）" >&2
  exit 1
fi

config_dir=${JANTAMA_CONFIG_DIR:-"$HOME/Library/Application Support/io.github.terasaki-8910.jantama-reviewer"}
root="$config_dir/epsilon/engine"
name=$(basename "$zip_path" .zip)
target="$root/$name"
staging="$root/.$name.installing"

mkdir -p "$root"
rm -rf "$staging"
mkdir "$staging"
echo "展開しています: $zip_path"
ditto -x -k "$zip_path" "$staging"

if [ ! -f "$staging/FILES.sha256" ] || [ ! -f "$staging/runtime/runtime.json" ]; then
  rm -rf "$staging"
  echo "Epsilon-Prism の bot の ZIP ではありません（FILES.sha256 か runtime/runtime.json がありません）" >&2
  exit 1
fi
echo "ファイルを確かめています（FILES.sha256）"
if ! (cd "$staging" && shasum -a 256 -c -s FILES.sha256); then
  rm -rf "$staging"
  echo "ZIP の中身が FILES.sha256 と合いません。ZIP を取り直してください" >&2
  exit 1
fi
if xattr -r "$staging" 2>/dev/null | grep -q com.apple.quarantine; then
  echo "注意: 展開したファイルに、ダウンロードの印（com.apple.quarantine）が付いています。JantamaReviewer が bot を起こせないときは、" >&2
  echo "  xattr -dr com.apple.quarantine \"$target\" で外してください" >&2
fi

if [ -e "$target" ]; then
  old="$target.old-$(date +%Y%m%d-%H%M%S)"
  mv "$target" "$old"
  echo "前の版を残しました: $old"
fi
mv "$staging" "$target"
echo "入れました: $target"
echo "JantamaReviewer の設定ページの「Epsilon の解析」が「使えます: Epsilon-Prism v760（インストール先）」になります。"
