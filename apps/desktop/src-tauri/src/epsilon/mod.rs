//! Epsilon-Prism の解析（F26）の、本体の側。
//!
//! Epsilon-Prism（GPL-3.0。KoutaChan 氏の別のプログラム）の解析エンジンを、インストール済みのものを探して、別のプロセスとして呼ぶ。
//! エンジンは同梱せず、複製もしない。Windows は Epsilon AI Reviewer の解析エンジン（`resources\engine`）で、結果の文書（エンジンが返した gzip）を
//! そのまま置く。macOS は Akagi 用の Epsilon-Prism の bot（`epsilon-prism-macos-arm64`）の bridge で、局面ごとの評価から、同じ形の文書を
//! 本体が組み立てる（`bridge`）。どちらも、取り込んだ半荘ごとに解析し、`games/<半荘>/epsilon/<モデル>@<版>.json.gz` に置く。
//! 結果の読み取りと、JantamaReviewer の判断への当てはめは、画面の側（`packages/engine`）。
//!
//! - `locate`: エンジンのフォルダを探して確かめる（設定 → 環境変数 → インストール先。モデルの一覧を読む）。動かさない
//! - `frames`: 標準入出力の枠の符号化（`[頭の長さ][頭の JSON][本文の長さ][本文]`）
//! - `runner`: エンジンの子のプロセス（決まった引数と環境。窓なし・低い優先度）と、1 つの呼び出し。本体がエンジンを起こすのは、ここだけ（S-5）
//! - `analyze`: 半荘 1 つの解析（牌譜 → 取り込み → 開始 → 待つ → 結果 → 置く）
//! - `bridge`: macOS の bot での半荘 1 つの解析（4 席ぶん、牌譜を 1 つずつ送る → 判断を集める → 文書を組み立てる → 置く）
//! - `batch`: まとめて解析する（エンジンのプロセスを使い回す・失敗の扱い・取り消し）と、「まだ結果の無い半荘」の数え上げ
//! - `result_file`: 結果の置き場（確かめてから `.part` 経由で置く）。同期にも書き出しにも入れない（D-8）
//! - `state`: 待ち行列と、動いている処理の管理
//! - `commands`: 画面から呼ぶ Tauri のコマンド（検討画面だけ）と、取り込み後の自動の待ち入れ

pub mod analyze;
pub mod batch;
pub mod bridge;
pub mod commands;
pub mod error;
pub mod frames;
pub mod locate;
pub mod result_file;
pub mod runner;
pub mod state;

pub use state::EpsilonState;
