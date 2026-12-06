//! Epsilon の解析の待ち行列と、動いている処理の管理（F26）。
//!
//! 解析する半荘の名前を「待ち」に足し、裏の担当（ワーカー）が 1 つだけ、待ちを取り出して順に解析する。ワーカーが動いている間に足した半荘は、
//! 次のまとまりとして、同じワーカーが続けて解析する（エンジンのプロセスは、まとまりごとに起こす）。取り消しの旗は、いま動いているまとまりと、
//! エンジンのプロセスの両方が見る。

use std::collections::BTreeSet;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

#[derive(Default)]
struct Inner {
    /// まだ取り出していない半荘（足した順）。
    pending: Vec<String>,
    /// いま解析しているまとまりの半荘。
    current: BTreeSet<String>,
    /// ワーカーが動いているか。
    running: bool,
}

fn locked<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// アプリの状態に置く、Epsilon の解析の管理。複製しても、同じものを指す。
#[derive(Clone, Default)]
pub struct EpsilonState {
    inner: Arc<Mutex<Inner>>,
    cancel: Arc<AtomicBool>,
}

/// 待ちに足した結果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Enqueued {
    /// 新しく待ちに入った半荘。
    pub queued: Vec<String>,
    /// すでに待っている・解析している半荘の数。
    pub already_queued: usize,
    /// ワーカーを、いま起こす必要があるか（動いていなければ、`true`。呼ぶ側が起こす）。
    pub start_worker: bool,
}

/// 管理の状態（画面に見せる分）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Snapshot {
    pub running: bool,
    /// 解析している・待っている半荘の数。
    pub busy: usize,
}

impl EpsilonState {
    /// 待ちに足す。すでに待っている・解析している半荘は足さない。ワーカーが動いていなければ、動いたことにして、`start_worker` を返す。
    pub fn enqueue(&self, ids: impl IntoIterator<Item = String>) -> Enqueued {
        let mut inner = locked(&self.inner);
        let mut queued = Vec::new();
        let mut already_queued = 0;
        for id in ids {
            if inner.current.contains(&id) || inner.pending.contains(&id) || queued.contains(&id) {
                already_queued += 1;
            } else {
                queued.push(id);
            }
        }
        inner.pending.extend(queued.iter().cloned());
        let start_worker = !queued.is_empty() && !inner.running;
        if start_worker {
            inner.running = true;
        }
        Enqueued {
            queued,
            already_queued,
            start_worker,
        }
    }

    /// 次のまとまりを取り出す。待ちが空なら、ワーカーが終わったことにして、空を返す（ワーカーは、そこで終わる）。
    /// まとまりを返すときは、取り消しの旗を下ろす（前のまとまりへの取り消しを、引き継がない）。
    pub fn next_batch(&self) -> Vec<String> {
        let mut inner = locked(&self.inner);
        if inner.pending.is_empty() {
            inner.running = false;
            inner.current.clear();
            return Vec::new();
        }
        let batch = std::mem::take(&mut inner.pending);
        inner.current = batch.iter().cloned().collect();
        self.cancel.store(false, Ordering::SeqCst);
        batch
    }

    /// 取り消す: 待っている半荘を捨て、動いているまとまりに、止まるよう旗で知らせる。捨てた半荘の名前を返す。
    pub fn cancel(&self) -> Vec<String> {
        let mut inner = locked(&self.inner);
        let dropped = std::mem::take(&mut inner.pending);
        if inner.running {
            self.cancel.store(true, Ordering::SeqCst);
        }
        dropped
    }

    /// 取り消しの旗（エンジンのプロセスと、まとめて解析する処理が見る）。
    pub fn cancel_flag(&self) -> Arc<AtomicBool> {
        Arc::clone(&self.cancel)
    }

    pub fn snapshot(&self) -> Snapshot {
        let inner = locked(&self.inner);
        Snapshot {
            running: inner.running,
            busy: inner.pending.len() + inner.current.len(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ids(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn the_first_enqueue_starts_the_worker_and_later_ones_join_its_queue() {
        let state = EpsilonState::default();
        let first = state.enqueue(ids(&["a", "b"]));
        assert_eq!(first.queued, ids(&["a", "b"]));
        assert!(first.start_worker);
        // 動いている間に足しても、ワーカーはもう 1 つ起こさない。重なりは足さない
        let second = state.enqueue(ids(&["b", "c", "c"]));
        assert_eq!(second.queued, ids(&["c"]));
        assert_eq!(second.already_queued, 2);
        assert!(!second.start_worker);
        assert_eq!(
            state.snapshot(),
            Snapshot {
                running: true,
                busy: 3
            }
        );
    }

    #[test]
    fn the_worker_takes_everything_waiting_then_a_later_batch_then_ends() {
        let state = EpsilonState::default();
        state.enqueue(ids(&["a", "b"]));
        assert_eq!(state.next_batch(), ids(&["a", "b"]));
        // まとまりの解析中に足した半荘は、次のまとまりになる。解析中の半荘は、重ねて足せない
        let during = state.enqueue(ids(&["a", "c"]));
        assert_eq!(during.queued, ids(&["c"]));
        assert_eq!(during.already_queued, 1);
        assert!(!during.start_worker);
        assert_eq!(state.next_batch(), ids(&["c"]));
        assert!(state.next_batch().is_empty());
        assert_eq!(
            state.snapshot(),
            Snapshot {
                running: false,
                busy: 0
            }
        );
        // 終わったあとは、次に足したときに、また起こす
        assert!(state.enqueue(ids(&["a"])).start_worker);
    }

    #[test]
    fn cancel_drops_the_waiting_games_and_raises_the_flag_only_while_running() {
        let state = EpsilonState::default();
        // 動いていないときの取り消しは、旗を立てない
        assert!(state.cancel().is_empty());
        assert!(!state.cancel_flag().load(Ordering::SeqCst));
        state.enqueue(ids(&["a"]));
        let batch = state.next_batch();
        assert_eq!(batch, ids(&["a"]));
        state.enqueue(ids(&["b", "c"]));
        let dropped = state.cancel();
        assert_eq!(dropped, ids(&["b", "c"]));
        assert!(state.cancel_flag().load(Ordering::SeqCst));
        // 取り消したあとに足した半荘は、動く。次のまとまりを取り出すとき、旗は下りる
        state.enqueue(ids(&["d"]));
        assert_eq!(state.next_batch(), ids(&["d"]));
        assert!(!state.cancel_flag().load(Ordering::SeqCst));
    }
}
