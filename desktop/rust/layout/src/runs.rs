//! Map Photoshop's possibly overlapping style ranges to flat display
//! runs. Styles are referred to by identity. The first covering range
//! always wins, with the final style used for gaps and the trailing end.
mod dimensions;
mod edit;
pub(super) use edit::white;
use std::cell::RefCell;
const MAX: usize = 1024 * 1024;
#[derive(Default)]
struct Workspace {
    mask: Vec<u8>,
    edit: edit::Edit,
    sizes: dimensions::Sizes,
    ranges: Vec<[u32; 3]>,
    owners: Vec<u32>,
    next: Vec<usize>,
    results: Vec<[u32; 4]>,
    lines: usize,
}

fn next_open(links: &mut [usize], mut i: usize) -> usize {
    while links[i] != i {
        links[i] = links[links[i]];
        i = links[i];
    }
    i
}

impl Workspace {
    fn assign(&mut self, n: usize) {
        self.owners.clear();
        let fallback = self.ranges.last().map_or(u32::MAX, |q| q[2]);
        self.owners.resize(n, fallback);
        // Sorted adjacent ranges from the editor take the direct path.
        // Overlapping ranges in imported documents skip resolved positions.
        if self.ranges.windows(2).all(|p| p[0][1] <= p[1][0]) {
            for &[a, b, id] in &self.ranges {
                let end = (b as usize).min(n);
                if (a as usize) < end {
                    self.owners[a as usize..end].fill(id);
                }
            }
        } else {
            self.next.clear();
            self.next.extend(0..=n);
            for &[a, b, id] in &self.ranges {
                let end = (b as usize).min(n);
                let mut start = (a as usize).min(n);
                if start >= end {
                    continue;
                }
                start = next_open(&mut self.next, start);
                let after = next_open(&mut self.next, end);
                while start < end {
                    self.owners[start] = id;
                    let old = self.next[start + 1];
                    self.next[start] = after;
                    start = next_open(&mut self.next, old);
                }
            }
        }
    }
    fn parse(&mut self) {
        self.results.clear();
        self.assign(self.mask.len());
        let mut line = 0;
        let mut current = None;
        let mut i = 0;
        while i < self.mask.len() {
            let mark = self.mask[i];
            if mark >= 2 {
                if mark == 2 && self.mask.get(i + 1) == Some(&3) {
                    i += 1;
                }
                line += 1;
                current = None;
            } else {
                let id = self.owners[i];
                if current.is_some() && (mark == 1 || (current == Some(id) && id != u32::MAX)) {
                    self.results.last_mut().unwrap()[2] = i as u32 + 1;
                } else {
                    self.results.push([line, i as u32, i as u32 + 1, id]);
                    current = Some(id);
                }
            }
            i += 1;
        }
        self.lines = line as usize + 1;
    }
}
thread_local! {static RUNS:RefCell<Workspace>=RefCell::default();}
#[unsafe(no_mangle)]
pub extern "C" fn runs_mask(n: usize, ranges: usize) -> *mut u8 {
    if n == 0 || n > MAX || ranges > MAX {
        return std::ptr::null_mut();
    }
    RUNS.with_borrow_mut(|s| {
        s.mask.resize(n, 0);
        s.mask.fill(0);
        s.ranges.resize(ranges, [0; 3]);
        s.mask.as_mut_ptr()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn runs_styles() -> *mut u32 {
    RUNS.with_borrow_mut(|s| s.ranges.as_mut_ptr().cast())
}
#[unsafe(no_mangle)]
pub extern "C" fn runs_split() -> usize {
    RUNS.with_borrow_mut(|s| {
        s.parse();
        s.results.len()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn runs_count() -> usize {
    RUNS.with_borrow(|s| s.lines)
}
#[unsafe(no_mangle)]
pub extern "C" fn runs_data() -> *const u32 {
    RUNS.with_borrow(|s| s.results.as_ptr().cast())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn arbitrary_priorities_and_default_style() {
        let mut s = Workspace {
            mask: vec![0; 111],
            ..Default::default()
        };
        let mut seed = 137u32;
        let mut step = || {
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            seed % 127
        };
        for n in 0..109 {
            s.ranges.clear();
            for id in 0..n {
                s.ranges.push([step(), step(), id % 13]);
            }
            s.assign(s.mask.len());
            for (i, &v) in s.owners.iter().enumerate() {
                let at = i as u32;
                let expect = s
                    .ranges
                    .iter()
                    .find(|row| at >= row[0] && at < row[1])
                    .or(s.ranges.last())
                    .map_or(u32::MAX, |q| q[2]);
                assert_eq!(v, expect);
            }
        }
    }
    #[test]
    fn surrogate_and_diacritic_follow_owner_even_across_a_style_boundary() {
        let mut s = Workspace {
            mask: vec![0, 1, 1, 0, 2, 3, 3, 0, 2],
            ranges: vec![[0, 1, 3], [1, 8, 7]],
            ..Default::default()
        };
        s.parse();
        assert_eq!(s.results, [[0, 0, 3, 3], [0, 3, 4, 7], [2, 7, 8, 7]]);
        assert_eq!(s.lines, 4);
    }
}
