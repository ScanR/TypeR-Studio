//! Recover Photoshop's line endings from the widths of its saved
//! bitmap. Evaluate the original top-down dynamic program with a bounded
//! explicit stack so a long caption cannot overflow WebAssembly's stack.
use std::cell::RefCell;
use std::collections::HashMap;

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
struct Key {
    paragraph: usize,
    from: u32,
    row: usize,
}
#[derive(Clone, Copy)]
struct Choice {
    cost: f64,
    stop: u32,
    next: Key,
}
struct Search {
    key: Key,
    i: usize,
    best: Option<Choice>,
}
impl Search {
    fn new(key: Key) -> Self {
        Self {
            key,
            i: 0,
            best: None,
        }
    }
}
#[derive(Default)]
struct Workspace {
    widths: Vec<f64>,
    ranges: Vec<[u32; 3]>,
    lengths: Vec<u32>,
    lines: Vec<[u32; 3]>,
}
impl Workspace {
    fn prepare(&mut self, rows: usize, blocks: usize, stops: usize) -> *mut f64 {
        self.lines.clear();
        self.widths.clear();
        self.ranges.clear();
        self.lengths.clear();
        if rows == 0 || rows > 65536 || blocks == 0 || blocks > 65536 || stops > 524288 {
            return std::ptr::null_mut();
        }
        self.widths.resize(rows, 0.);
        self.ranges.resize(stops, [0; 3]);
        self.lengths.resize(blocks, 0);
        self.widths.as_mut_ptr()
    }
    fn solve(
        &mut self,
        reach: f64,
        size: f64,
        mut measure: impl FnMut(usize, u32, u32) -> f64,
    ) -> bool {
        self.lines.clear();
        if !(reach >= 0. && size > 0.) || self.widths.is_empty() || self.lengths.is_empty() {
            return false;
        }
        let mut spans = Vec::with_capacity(self.lengths.len());
        let mut j = 0;
        for &n in &self.lengths {
            if n as usize > self.ranges.len() - j {
                return false;
            }
            let last = j + n as usize;
            spans.push(&self.ranges[j..last]);
            j = last;
        }
        let first = Key {
            paragraph: 0,
            from: 0,
            row: 0,
        };
        let mut pending = vec![Search::new(first)];
        let mut costs: HashMap<Key, Option<Choice>> = HashMap::new();
        let mut widths = HashMap::new();
        let mut budget = 2_000_000;
        while !pending.is_empty() {
            if budget == 0
                || costs.len() > 262144
                || widths.len() > 262144
                || pending.len() > 131072
            {
                return false;
            }
            budget -= 1;
            let frame = pending.last_mut().unwrap();
            let state = frame.key;
            let p = state.paragraph;
            let stops = spans[p];
            let widest = self.widths.get(state.row).copied().unwrap_or(0.);
            let mut k = frame.i;
            if k == 0 && !stops.is_empty() {
                k = stops.partition_point(|stop| stop[0] <= state.from);
                frame.i = k;
            }
            if k >= stops.len().max(1) {
                costs.insert(state, frame.best);
                pending.pop();
                continue;
            }
            let (diff, stop, next) = if stops.is_empty() {
                let next = Key {
                    paragraph: p + 1,
                    from: 0,
                    row: state.row + 1,
                };
                (widest, u32::MAX, next)
            } else {
                let [end, start, flags] = stops[k];
                let key = (p, state.from, end, flags & 1);
                let wide = *widths
                    .entry(key)
                    .or_insert_with(|| measure(p, state.from, k as u32));
                if !wide.is_finite() {
                    return false;
                }
                if wide > widest + reach + size {
                    frame.i = stops.len();
                    continue;
                }
                let last = flags & 2 != 0;
                if !last && start <= state.from {
                    return false;
                }
                let next = Key {
                    paragraph: p + usize::from(last),
                    from: if last { 0 } else { start },
                    row: state.row + 1,
                };
                ((wide - widest).abs(), k as u32, next)
            };
            if diff > reach {
                frame.i += 1;
                continue;
            }
            let tail = if next.paragraph == spans.len() {
                (next.row >= self.widths.len()).then_some(0.)
            } else if let Some(found) = costs.get(&next) {
                found.map(|q| q.cost)
            } else {
                pending.push(Search::new(next));
                continue;
            };
            if let Some(cost) = tail {
                let cost = cost + diff;
                if frame.best.is_none_or(|old| cost < old.cost) {
                    frame.best = Some(Choice { cost, stop, next });
                }
            }
            frame.i += 1;
        }
        let mut key = first;
        while key.paragraph < spans.len() {
            let Some(Some(q)) = costs.get(&key) else {
                return false;
            };
            self.lines.push([key.paragraph as u32, key.from, q.stop]);
            key = q.next;
        }
        true
    }
}
thread_local! {static DOC:RefCell<Workspace>=RefCell::default();}
#[unsafe(no_mangle)]
pub extern "C" fn recover_widths(n: usize, p: usize, k: usize) -> *mut f64 {
    DOC.with_borrow_mut(|s| s.prepare(n, p, k))
}
#[unsafe(no_mangle)]
pub extern "C" fn recover_ranges() -> *mut u32 {
    DOC.with_borrow_mut(|s| s.ranges.as_mut_ptr().cast())
}
#[unsafe(no_mangle)]
pub extern "C" fn recover_sizes() -> *mut u32 {
    DOC.with_borrow_mut(|s| s.lengths.as_mut_ptr())
}
#[unsafe(no_mangle)]
pub extern "C" fn recover_run(reach: f64, size: f64) -> usize {
    DOC.with_borrow_mut(|s| {
        if s.solve(reach, size, |p, from, k| {
            super::host::width(p, from as usize, k)
        }) {
            s.lines.len()
        } else {
            0
        }
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn recover_lines() -> *const u32 {
    DOC.with_borrow(|s| s.lines.as_ptr().cast())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn equal_cost_is_stable_and_blank_rows_count() {
        let mut s = Workspace {
            widths: vec![10., 10., 0., 10.],
            ranges: vec![[1, 1, 1], [2, 3, 0], [4, 4, 2], [2, 2, 2]],
            lengths: vec![3, 0, 1],
            ..Default::default()
        };
        let mut calls = 0;
        assert!(s.solve(3., 10., |p, a, m| {
            calls += 1;
            if p == 0 && a == 0 && m == 2 { 22. } else { 10. }
        }));
        assert_eq!(s.lines, [[0, 0, 0], [0, 1, 2], [1, 0, u32::MAX], [2, 0, 0]]);
        assert!(calls <= 7);
    }
    #[test]
    fn long_paragraphs_never_recurse() {
        let n = 20000;
        let mut s = Workspace {
            widths: vec![23.; n],
            ranges: (1..=n)
                .map(|k| [k as u32, k as u32, if k == n { 2 } else { 0 }])
                .collect(),
            lengths: vec![n as u32],
            ..Default::default()
        };
        assert!(s.solve(4., 8., |_, a, m| 23. * (m + 1 - a) as f64));
        assert_eq!(s.lines.len(), n);
    }
    #[test]
    fn guarded_empty_or_malformed_imports() {
        let mut s = Workspace::default();
        assert!(!s.solve(3., 6., |_, _, _| 0.));
        s.prepare(2, 1, 1);
        s.ranges[0] = [1, 0, 1];
        s.lengths[0] = 1;
        assert!(!s.solve(3., 6., |_, _, _| 0.));
    }
}
