//! Photoshop action control flow. Dialogs and individual editor commands
//! stay with the view. Probe commands when they are reached, as a preceding
//! step can change the active page, dimensions or available layers.
mod params;
use std::cell::RefCell;
const CANCEL: i32 = -4;
const DISABLED: i32 = -3;
const HARMLESS: i32 = -2;
const INVALID: i32 = -1;
const DONE: u32 = 0;
const PLAY: u32 = 1;
const STOP: u32 = 2;
const REJECT: u32 = 3;
const MAX_ACTIONS: usize = 131072;
const STEPS_PER_FRAME: u32 = 48;

#[derive(Default)]
struct Frame {
    index: u32,
    end: u32,
}
impl Frame {
    fn take(&mut self) -> Option<u32> {
        if self.index >= self.end {
            return None;
        }
        self.index += 1;
        Some(self.index - 1)
    }
}

// Depth-first preflight, visiting each called action at most once.
// Reject a missing effect at its exact step in the nested action.
fn check(
    from: u32,
    mut length: impl FnMut(usize) -> u32,
    mut inspect: impl FnMut(usize, u32) -> i32,
) -> Option<[u32; 2]> {
    let mut stack = vec![(
        0_usize,
        Frame {
            index: from,
            end: length(0),
        },
    )];
    let mut seen = vec![true];
    while let Some((id, frame)) = stack.last_mut() {
        let Some(index) = frame.take() else {
            stack.pop();
            continue;
        };
        let call = inspect(*id, index);
        if call == INVALID {
            return Some([*id as u32, index]);
        }
        if call > 0 {
            let target = call as usize;
            if target >= MAX_ACTIONS {
                return None;
            }
            if target >= seen.len() {
                seen.resize(target + 1, false);
            }
            if !std::mem::replace(&mut seen[target], true) {
                stack.push((
                    target,
                    Frame {
                        index: 0,
                        end: length(target),
                    },
                ));
            }
        }
    }
    Some([u32::MAX, 0])
}

#[derive(Default)]
struct Player {
    frames: Vec<Frame>,
    last: f64,
    count: u32,
    slow: bool,
    pending: [u32; 4],
}
impl Player {
    fn enter(&mut self, count: u32, depth: usize, limit: usize, now: f64) -> bool {
        if depth > limit || limit > 64 || depth > self.frames.len() {
            return false;
        }
        if depth == 0 {
            self.last = now;
            self.count = 0;
            self.slow = false;
        }
        self.frames.truncate(depth);
        self.frames.push(Frame {
            index: 0,
            end: count,
        });
        true
    }
    fn next(&mut self, depth: usize, pace: u32, mut inspect: impl FnMut(u32) -> i32) -> [u32; 4] {
        let mut skipped = 0;
        let Some(frame) = self.frames.get_mut(depth) else {
            return [STOP, 0, 0, 0];
        };
        while let Some(index) = frame.take() {
            match inspect(index) {
                CANCEL => return [STOP, index, skipped, 0],
                DISABLED => skipped += 1,
                HARMLESS => continue,
                INVALID => return [REJECT, index, skipped, 0],
                _ => {
                    let delay = if pace > 0 && std::mem::replace(&mut self.slow, true) {
                        pace.min(61) * 1000
                    } else {
                        0
                    };
                    return [PLAY, index, skipped, delay];
                }
            }
        }
        [DONE, 0, skipped, 0]
    }
    fn present(&mut self, now: f64, force: bool) -> bool {
        self.count += 1;
        // A batch of cheap synchronous edits should not cost one whole
        // display interval each. Bound cancellation latency by elapsed
        // work and by command count even with coarse clock precision.
        force || self.count >= STEPS_PER_FRAME || now - self.last >= 8.
    }
    fn shown(&mut self, now: f64) {
        self.last = now;
        self.count = 0;
    }
}

thread_local! {static PLAYER:RefCell<Player>=RefCell::new(Player::default());}
#[unsafe(no_mangle)]
pub extern "C" fn action_check(from: u32) -> *const u32 {
    let Some(pair) = check(
        from,
        |id| super::host::action_count(id),
        |id, i| super::host::action_kind(id, i),
    ) else {
        return std::ptr::null();
    };
    PLAYER.with_borrow_mut(|p| {
        p.pending[..2].copy_from_slice(&pair);
        p.pending.as_ptr()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn action_enter(n: u32, depth: usize, max: usize, now: f64) -> bool {
    PLAYER.with_borrow_mut(|p| p.enter(n, depth, max, now))
}
#[unsafe(no_mangle)]
pub extern "C" fn action_next(depth: usize, pace: u32) -> *const u32 {
    PLAYER.with_borrow_mut(|p| {
        p.pending = p.next(depth, pace, |i| super::host::action_kind(depth, i));
        p.pending.as_ptr()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn action_paint(now: f64, force: bool) -> bool {
    PLAYER.with_borrow_mut(|p| p.present(now, force))
}
#[unsafe(no_mangle)]
pub extern "C" fn action_shown(now: f64) {
    PLAYER.with_borrow_mut(|p| p.shown(now))
}
#[unsafe(no_mangle)]
pub extern "C" fn action_dirty() -> bool {
    PLAYER.with_borrow(|p| p.count > 0)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn preflight_skips_cycles_and_preserves_depth_first_order() {
        let calls = [
            vec![INVALID, 1, 2],
            vec![DISABLED, 3, INVALID],
            vec![INVALID],
            vec![1, 2],
        ];
        let mut visited = Vec::new();
        let found = check(
            1,
            |i| calls[i].len() as u32,
            |id, n| {
                visited.push((id, n));
                calls[id][n as usize]
            },
        );
        assert_eq!(found, Some([2, 0]));
        assert_eq!(visited, [(0, 1), (1, 0), (1, 1), (3, 0), (3, 1), (2, 0)]);
        assert_eq!(
            check(
                0,
                |_| 1,
                |i, _| if i < 65535 { i as i32 + 1 } else { INVALID }
            ),
            Some([65535, 0])
        );
        assert_eq!(check(0, |_| 1, |_, _| i32::MAX), None);
    }
    #[test]
    fn step_pause_cancel_and_return_to_the_calling_action() {
        let mut p = Player::default();
        assert!(!p.enter(2, 1, 8, 3.));
        assert!(p.enter(6, 0, 8, 5.));
        let code = [DISABLED, HARMLESS, 0, DISABLED, 0, 0];
        let play = |i: u32| code[i as usize];
        assert_eq!(p.next(0, 3, play), [PLAY, 2, 1, 0]);
        assert!(p.enter(3, 1, 8, 13.));
        assert_eq!(p.next(1, 3, |_| 0), [PLAY, 0, 0, 3000]);
        assert_eq!(p.next(1, 1, |_| INVALID), [REJECT, 1, 0, 0]);
        assert_eq!(p.next(0, 1, play), [PLAY, 4, 1, 1000]);
        assert_eq!(p.next(0, 1, |_| CANCEL), [STOP, 5, 0, 0]);
        assert_eq!(p.next(0, 0, play), [DONE, 0, 0, 0]);
        assert!(!p.enter(2, 2, 1, 15.));
        assert!(p.enter(40, 0, 8, 15.));
        for _ in 1..STEPS_PER_FRAME {
            assert!(!p.present(16., false));
        }
        assert!(p.present(16., false));
        p.shown(17.);
        assert!(p.present(25., false));
        p.shown(26.);
        assert!(p.present(26., true));
        assert_eq!(p.next(0, 0, |_| 0), [PLAY, 0, 0, 0]);
        assert_eq!(p.next(0, 2, |_| 0), [PLAY, 1, 0, 0]);
        assert_eq!(p.next(0, 200, |_| 0), [PLAY, 2, 0, 61000]);
    }
}
