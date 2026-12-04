// The locks the main thread takes too: the scene's and the windows' state (scene.rs, windows.rs),
// which commands and window events read. Nothing may wait on the main thread with one held: it may
// be waiting for that very lock, and then neither ever ends (#1425, the shell that hung as the
// desktop opened). Tauri's window getters wait without a timeout, `hwnd` among them, so a call
// inside an argument list is enough: read what it answers first, then take the lock.
// A debug build (`pnpm desktop dev`, the tests, the self-test) panics where a lock is held and
// the main thread is waited on (windows.rs, hwnd, on_main, close_and_wait and builder), whether
// or not the main thread happened to want it then.
use std::cell::Cell;
use std::ops::{Deref, DerefMut};
use std::sync::{Mutex, MutexGuard};

thread_local! {
    static HELD: Cell<usize> = const { Cell::new(0) };
}

/// A lock the main thread takes too, held by this thread.
pub struct Held<'a, T>(MutexGuard<'a, T>);

pub fn lock<T>(m: &Mutex<T>) -> Held<'_, T> {
    let guard = m.lock().unwrap_or_else(|e| e.into_inner());
    HELD.set(HELD.get() + 1);
    Held(guard)
}

/// Called before this thread waits on the main thread.
pub fn none_before_waiting() {
    debug_assert!(
        HELD.get() == 0,
        "waits on the main thread with a lock held that the main thread takes too"
    );
}

impl<T> Deref for Held<'_, T> {
    type Target = T;
    fn deref(&self) -> &T {
        &self.0
    }
}

impl<T> DerefMut for Held<'_, T> {
    fn deref_mut(&mut self) -> &mut T {
        &mut self.0
    }
}

impl<T> Drop for Held<'_, T> {
    fn drop(&mut self) {
        HELD.set(HELD.get() - 1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn waiting_on_the_main_thread_is_refused_only_while_a_shared_lock_is_held() {
        let m = Mutex::new(Vec::new());
        none_before_waiting();
        lock(&m).push(1);
        none_before_waiting();
        // As #1425's line did: the lock is taken before the argument that waits.
        let waits = || {
            none_before_waiting();
            2
        };
        let refused = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            lock(&m).push(waits());
        }));
        assert!(refused.is_err());
        // Let go by the panic, and free again.
        none_before_waiting();
        assert_eq!(*lock(&m), [1]);
    }
}
