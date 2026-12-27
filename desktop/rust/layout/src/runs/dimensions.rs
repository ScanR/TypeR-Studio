//! Converting a frame to point text keeps each rendered row, including
//! hidden rows. A new line separator inherits the last visible style.
//! When scaling the box, count every UTF-16 position in both versions,
//! even in documents with gaps or overlapping Photoshop style ranges.
use super::{MAX, RUNS, Workspace};
#[derive(Default)]
pub(super) struct Sizes {
    input: Vec<[f64; 3]>,
    before: Vec<u32>,
}

impl Workspace {
    fn sizes_at(&mut self, n: usize, start: usize, end: usize) {
        self.ranges.clear();
        self.ranges.extend(
            self.sizes.input[start..end]
                .iter()
                .enumerate()
                .map(|(i, &[from, to, _])| [from as u32, to as u32, (start + i) as u32]),
        );
        self.assign(n);
    }
    fn ratio(&mut self, n: usize, split: usize) -> f64 {
        if n > MAX || split == 0 || split >= self.sizes.input.len() {
            return f64::NAN;
        }
        self.sizes_at(n, 0, split);
        std::mem::swap(&mut self.owners, &mut self.sizes.before);
        self.sizes_at(n, split, self.sizes.input.len());
        let mut sum = 0.;
        let mut count = 0;
        // Keep the addition order. A tiny change in width can push
        // punctuation to a new line in a closely fitted box.
        for (&prev, &now) in self.sizes.before.iter().zip(&self.owners) {
            let from = self.sizes.input[prev as usize][2];
            if from > 0. {
                sum += self.sizes.input[now as usize][2] / from;
                count += 1;
            }
        }
        if count == 0 {
            1.
        } else {
            sum / f64::from(count)
        }
    }
    fn fix_lines(&mut self, lines: usize) -> usize {
        self.results.clear();
        if lines > MAX || self.ranges.len() > MAX {
            return 0;
        }
        let mut previous = 0;
        let mut offset = 0;
        for (i, &[row, length, id]) in self.ranges.iter().enumerate() {
            let row = row as usize;
            if row >= lines || row < previous || length as usize > MAX || id as usize > i + 1 {
                return 0;
            }
            let start = offset + (row - previous) as u32;
            previous = row;
            if let Some(last) = self.results.last_mut() {
                last[1] = start;
            } else if start > 0 {
                self.results.push([0, start, 0, 0]);
            }
            offset = start + length;
            if offset > MAX as u32 {
                return 0;
            }
            if length > 0 {
                if let Some(last) = self.results.last_mut().filter(|v| v[2] == id) {
                    last[1] = offset;
                } else {
                    self.results.push([start, offset, id, 0]);
                }
            }
        }
        let end = offset + lines.saturating_sub(previous + 1) as u32;
        if end > MAX as u32 {
            return 0;
        }
        if let Some(last) = self.results.last_mut() {
            last[1] = end;
        } else {
            self.results.push([0, end, 0, 0]);
        }
        self.results.len()
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn runs_sizes(count: usize) -> *mut f64 {
    if !(2..=MAX).contains(&count) {
        return std::ptr::null_mut();
    }
    RUNS.with_borrow_mut(|s| {
        s.sizes.input.resize(count, [0.; 3]);
        s.sizes.input.as_mut_ptr().cast()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn runs_ratio(n: usize, split: usize) -> f64 {
    RUNS.with_borrow_mut(|s| s.ratio(n, split))
}
#[unsafe(no_mangle)]
pub extern "C" fn runs_lines(lines: usize) -> usize {
    RUNS.with_borrow_mut(|s| s.fix_lines(lines))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn scale_only_valid_letters_with_first_match_and_last_fallback() {
        let mut s = Workspace::default();
        s.sizes.input = vec![
            [2., 4., 5.],
            [0., 3., 0.],
            [8., 12., 10.],
            [1., 3., 10.],
            [2., 4., 15.],
            [3., 5., 20.],
        ];
        assert_eq!(s.ratio(5, 3), (2. + 3. + 2.) / 3.);
        assert_eq!(s.ratio(2, 3), 1.);
        assert_eq!(s.ratio(0, 3), 1.);
        assert!(s.ratio(1, 6).is_nan());
    }
    #[test]
    fn lines_keep_empty_leading_trailing_and_invisible_rows() {
        let mut s = Workspace {
            ranges: vec![[1, 4, 1], [2, 0, 2], [3, 2, 1], [3, 3, 3]],
            ..Default::default()
        };
        assert_eq!(s.fix_lines(6), 3);
        assert_eq!(s.results, [[0, 1, 0, 0], [1, 9, 1, 0], [9, 14, 3, 0]]);
        s.ranges.clear();
        assert_eq!(s.fix_lines(5), 1);
        assert_eq!(s.results, [[0, 4, 0, 0]]);
        s.ranges.extend([[0, MAX as u32, 1], [1, 1, 2]]);
        assert_eq!(s.fix_lines(2), 0);
    }
}
