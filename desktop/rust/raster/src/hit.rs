//! Bounding volume hierarchy for the stacking order. A layer that needs a
//! pixel, curve or mask test uses an unbounded leaf. This makes the next
//! candidate below a transparent pixel cheap without ever changing z-order.
use std::cell::RefCell;

type Bounds = [f64; 4];
const EMPTY: Bounds = [
    f64::INFINITY,
    f64::INFINITY,
    f64::NEG_INFINITY,
    f64::NEG_INFINITY,
];
fn contains(b: Bounds, x: f64, y: f64) -> bool {
    x >= b[0] && y >= b[1] && x <= b[2] && y <= b[3]
}
#[derive(Default)]
struct Layers {
    boxes: Vec<Bounds>,
    len: usize,
    built: bool,
}
impl Layers {
    fn prepare(&mut self, n: usize) -> *mut Bounds {
        self.built = false;
        if !(1..=65536).contains(&n) {
            return std::ptr::null_mut();
        }
        self.len = n;
        let base = n.next_power_of_two();
        self.boxes.resize(2 * base, EMPTY);
        self.boxes[base..].fill(EMPTY);
        self.boxes[base..].as_mut_ptr()
    }
    fn build(&mut self) {
        for i in (1..self.boxes.len() / 2).rev() {
            let a = self.boxes[2 * i];
            let b = self.boxes[2 * i + 1];
            self.boxes[i] = [
                a[0].min(b[0]),
                a[1].min(b[1]),
                a[2].max(b[2]),
                a[3].max(b[3]),
            ];
        }
        self.built = true;
    }
    fn pick(&self, x: f64, y: f64, before: usize) -> i32 {
        if !self.built || self.len == 0 || before == 0 {
            return -1;
        }
        self.find(1, 0, self.boxes.len() / 2, x, y, before.min(self.len))
    }
    // The stack is traversed from the top. Each node represents a whole
    // contiguous run that can be discarded with a single box test.
    fn find(&self, i: usize, base: usize, len: usize, x: f64, y: f64, before: usize) -> i32 {
        if !contains(self.boxes[i], x, y) {
            return -1;
        }
        if len == 1 {
            return base as i32;
        }
        let half = len / 2;
        if before > base + half {
            let top = self.find(i * 2 + 1, base + half, half, x, y, before);
            if top >= 0 {
                return top;
            }
        }
        self.find(i * 2, base, half, x, y, before)
    }
}
thread_local! {static TREE:RefCell<Layers>=RefCell::default();}
#[unsafe(no_mangle)]
pub extern "C" fn hit_boxes(n: usize) -> *mut Bounds {
    TREE.with_borrow_mut(|s| s.prepare(n))
}
#[unsafe(no_mangle)]
pub extern "C" fn hit_index() {
    TREE.with_borrow_mut(Layers::build);
}
#[unsafe(no_mangle)]
pub extern "C" fn hit_next(x: f64, y: f64, before: usize) -> i32 {
    TREE.with_borrow(|s| s.pick(x, y, before))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn traversal_matches_the_stack_including_missing_and_unbounded_leaves() {
        let mut tree = Layers::default();
        for n in [15usize, 17, 31, 9, 512, 1, 93, 3789, 2, 7] {
            assert!(!tree.prepare(n).is_null());
            assert_eq!(tree.pick(0., 0., n), -1);
            let mut rows = vec![];
            for i in 0..n {
                let x = (i * 79 % 170) as f64 - 23.25;
                let y = (i * 53 % 117) as f64 - 12.;
                let b = if i % 17 == 0 {
                    EMPTY
                } else if i % 31 == 0 {
                    [
                        f64::NEG_INFINITY,
                        f64::NEG_INFINITY,
                        f64::INFINITY,
                        f64::INFINITY,
                    ]
                } else {
                    [x, y, x + 14., y + 17.]
                };
                tree.boxes[n.next_power_of_two() + i] = b;
                rows.push(b);
            }
            tree.build();
            for i in 0..257 {
                let x = (i * 13 % 200) as f64 - 23.25;
                let y = (i * 37 % 171) as f64 - 13.;
                let mut before = n;
                for (idx, &b) in rows.iter().enumerate().rev() {
                    if contains(b, x, y) {
                        assert_eq!(tree.pick(x, y, before), idx as i32);
                        before = idx;
                    }
                }
                assert_eq!(tree.pick(x, y, before), -1);
            }
        }
        assert!(tree.prepare(65537).is_null());
        assert_eq!(tree.pick(0., 0., 5), -1);
    }
}
