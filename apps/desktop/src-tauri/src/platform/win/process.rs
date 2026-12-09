//! 子のプロセス（解析エンジン。`reads::engine_runner`）を起こすときの、Windows の設定。

use std::os::windows::process::CommandExt;
use std::process::Command;

/// コンソールの窓を作らない（Windows の `CREATE_NO_WINDOW`）。エンジンはコンソールのプログラムなので、
/// 画面のアプリから起こすと、黒い窓が一瞬出てしまう。
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// 優先度を「標準より低い」にして起こす（Windows の `BELOW_NORMAL_PRIORITY_CLASS`）。
const BELOW_NORMAL_PRIORITY_CLASS: u32 = 0x0000_4000;

/// `command` で起こす子のプロセスが、コンソールの窓を出さないようにする。
pub fn hide_console_window(command: &mut Command) {
    command.creation_flags(CREATE_NO_WINDOW);
}

/// `command` で起こす子のプロセスを、裏で動かす形にする（F26。Epsilon の解析エンジン）: コンソールの窓を出さず、優先度を標準より低くする
/// （解析は数秒から十数秒、CPU を使う。検討画面や対局の邪魔をしない）。
pub fn background_process(command: &mut Command) {
    command.creation_flags(CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS);
}

/// 今のユーザーへのインストール先（`%LOCALAPPDATA%\Programs`）。Epsilon AI Reviewer を探す場所（F26）。設定のフォルダは使わない。
pub fn epsilon_install_root(_config_dir: &std::path::Path) -> Option<std::path::PathBuf> {
    let base = std::env::var_os("LOCALAPPDATA").filter(|value| !value.is_empty())?;
    Some(std::path::PathBuf::from(base).join("Programs"))
}
