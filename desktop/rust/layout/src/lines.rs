//! Manual breaks address graphemes, Photoshop styles address UTF-16
//! positions. Keep the two coordinates separate, including across rows
//! removed or inserted in a preview. Each shaped run retains its own id.
use std::cell::RefCell;
use unicode_segmentation::UnicodeSegmentation;

const MAX: usize = 1024 * 1024;
const SYNTHETIC: u32 = 1 << 31;
const HYPHEN: u16 = 45;
const SPACE: u16 = 32;
const CR: u16 = 13;

#[derive(Default)]
struct Lines {
    source: Vec<u16>,
    runs: Vec<[u32; 3]>,
    rows: Vec<[u32; 2]>,
    glyphs: Vec<[u32; 3]>,
    indices: Vec<u32>,
    output: Vec<u16>,
    ranges: Vec<[u32; 3]>,
    cuts: Vec<[u32; 4]>,
}

fn graphemes(raw: &[u16], mut emit: impl FnMut(usize)) -> bool {
    let Ok(s) = String::from_utf16(raw) else {
        return false;
    };
    for g in s.graphemes(true) {
        emit(g.encode_utf16().count());
    }
    true
}

impl Lines {
    fn split(&mut self) -> bool {
        self.indices.clear();
        let mut stop = 0;
        graphemes(&self.source, |len| {
            stop += len as u32;
            self.indices.push(stop);
        })
    }

    fn model(&mut self, mut finish: impl FnMut(usize, &[u16], usize, usize, u32) -> u32) -> bool {
        self.indices.clear();
        self.glyphs.clear();
        self.output.clear();
        let mut previous = 0;
        let mut position = 0;
        let mut word = 0;
        for (row, &[end, flags]) in self.rows.iter().enumerate() {
            let end = end as usize;
            if end < previous || end > self.runs.len() {
                return false;
            }
            for run in previous..end {
                let [stop, cluster, _] = self.runs[run];
                let stop = stop as usize;
                if stop < position || stop > self.source.len() {
                    return false;
                }
                let text = &self.source[position..stop];
                self.output.extend_from_slice(text);
                let mut push = |len: usize| {
                    let next = position + len;
                    if len == 1 && self.source[position] == SPACE {
                        word = self.output.len() - (stop - next);
                    }
                    self.glyphs.push([position as u32, next as u32, run as u32]);
                    position = next;
                };
                if cluster != 0 {
                    if !graphemes(text, &mut push) {
                        return false;
                    }
                } else {
                    for _ in text {
                        push(1);
                    }
                }
            }
            previous = end;
            if row + 1 == self.rows.len() {
                break;
            }
            let Some(&[start, end, owner]) = self.glyphs.last() else {
                continue;
            };
            let n = self.glyphs.len();
            let len = if owner & SYNTHETIC != 0 {
                1
            } else {
                (end - start) as usize
            };
            let action = if flags & 1 != 0 {
                // The composer explicitly marked this as a soft hyphen.
                2
            } else if self.output.len() == word {
                0
            } else {
                finish(row, &self.output[word..], len, n, flags)
            };
            match action {
                0 => {}
                1 => {
                    self.glyphs.push([0, 0, owner | SYNTHETIC]);
                    self.output.push(SPACE);
                    word = self.output.len();
                }
                2 => {
                    self.glyphs.pop();
                    self.output.truncate(self.output.len() - len);
                    if word > self.output.len() {
                        word = self
                            .output
                            .iter()
                            .rposition(|&x| x == SPACE)
                            .map_or(0, |i| i + 1);
                    }
                }
                _ => return false,
            }
            let at = self.glyphs.len() as u32;
            if self.indices.last() != Some(&at) {
                self.indices.push(at);
            }
        }
        previous == self.runs.len() && position == self.source.len()
    }
}

thread_local! {static MANUAL:RefCell<Lines>=RefCell::default();}
#[unsafe(no_mangle)]
pub extern "C" fn manual_input(units: usize, runs: usize, rows: usize) -> *mut u16 {
    if units > MAX || rows > MAX || runs > MAX {
        return std::ptr::null_mut();
    }
    MANUAL.with_borrow_mut(|s| {
        s.source.resize(units, 0);
        s.runs.resize(runs, [0; 3]);
        s.rows.resize(rows, [0; 2]);
        s.source.as_mut_ptr()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn manual_runs() -> *mut u32 {
    MANUAL.with_borrow_mut(|s| s.runs.as_mut_ptr().cast())
}
#[unsafe(no_mangle)]
pub extern "C" fn manual_rows() -> *mut u32 {
    MANUAL.with_borrow_mut(|s| s.rows.as_mut_ptr().cast())
}
#[unsafe(no_mangle)]
pub extern "C" fn manual_split() -> usize {
    MANUAL.with_borrow_mut(|s| if s.split() { s.indices.len() } else { 0 })
}
#[unsafe(no_mangle)]
pub extern "C" fn manual_model() -> *const u32 {
    MANUAL.with_borrow_mut(|s| {
        if !s.model(|row, word, len, n, flags| {
            crate::host::row_end(row, word.as_ptr() as usize, word.len(), len, n, flags)
        }) {
            return std::ptr::null();
        }
        s.glyphs.as_ptr().cast()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn manual_letters() -> usize {
    MANUAL.with_borrow(|s| s.glyphs.len())
}
#[unsafe(no_mangle)]
pub extern "C" fn manual_breaks() -> *const u32 {
    MANUAL.with_borrow(|s| s.indices.as_ptr())
}
#[unsafe(no_mangle)]
pub extern "C" fn manual_count() -> usize {
    MANUAL.with_borrow(|s| s.indices.len())
}
// For a requested cut inside a word the pasted text is recoverable from
// the two word fragments. A cut at a space records the next *line* prefix,
// which can be shorter when there are two cuts in the same word.
const BREAK: u32 = 1;
const BARE: u32 = 2;
fn dot(s: &[u16]) -> bool {
    matches!(s, [46 | 0x2026])
}
fn push(style: u32, text: &[u16], output: &mut Vec<u16>, ranges: &mut Vec<[u32; 3]>) {
    let from = output.len() as u32;
    output.extend_from_slice(text);
    let to = output.len() as u32;
    if let Some(last) = ranges.last_mut().filter(|v| v[2] == style) {
        last[1] = to;
    } else {
        ranges.push([from, to, style]);
    }
}
impl Lines {
    fn apply(&mut self) -> bool {
        self.cuts.clear();
        self.output.clear();
        self.ranges.clear();
        self.indices.clear();
        let mut start = 0;
        // Remember the next word end for each position. This prevents
        // repeated scans of one long word during repeated cuts.
        for (i, &[end, style, _]) in self.runs.iter().enumerate() {
            let end = end as usize;
            if end <= start || end > self.source.len() || style as usize > i {
                return false;
            }
            if self.source[start..end]
                .iter()
                .copied()
                .any(super::runs::white)
            {
                self.indices.resize(i + 1, start as u32);
            }
            start = end;
        }
        if start != self.source.len() {
            return false;
        }
        self.indices.resize(self.runs.len(), start as u32);
        let mut word = 0;
        let mut before_word = 0;
        let mut next = 0;
        let end = |count: usize| {
            if count == 0 {
                0
            } else {
                self.runs[count - 1][0] as usize
            }
        };
        for (i, &[stop, style, flags]) in self.runs.iter().enumerate() {
            let start = end(i);
            let stop = stop as usize;
            let unit = &self.source[start..stop];
            if i > 0 && flags & BREAK != 0 {
                let previous = end(i - 1);
                let before = &self.source[previous..start];
                let prior = self.runs[i - 1][1];
                if before == [SPACE] {
                    if flags & BARE != 0 && i > 1 {
                        next = next.max(i + 1);
                        while next < self.runs.len() && self.runs[next][2] & BREAK == 0 {
                            next += 1;
                        }
                        self.cuts.push([
                            1,
                            before_word,
                            previous as u32,
                            self.indices[i].min(end(next) as u32),
                        ]);
                    }
                } else if dot(before) && dot(unit) {
                    self.cuts.push([2, i as u32, 0, 0]);
                } else if before != [HYPHEN] && flags & BARE == 0 {
                    push(prior, &[HYPHEN], &mut self.output, &mut self.ranges);
                    self.cuts.push([3, word, start as u32, self.indices[i]]);
                }
                push(prior, &[CR], &mut self.output, &mut self.ranges);
            }
            if unit.iter().copied().any(super::runs::white) {
                before_word = word;
                word = stop as u32;
            }
            let consumed =
                unit == [SPACE] && self.runs.get(i + 1).is_some_and(|x| x[2] & BREAK != 0);
            if !consumed {
                push(style, unit, &mut self.output, &mut self.ranges);
            }
        }
        true
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn manual_apply() -> *const u16 {
    MANUAL.with_borrow_mut(|s| {
        if s.apply() {
            s.output.as_ptr()
        } else {
            std::ptr::null()
        }
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn manual_size() -> usize {
    MANUAL.with_borrow(|s| s.output.len())
}
#[unsafe(no_mangle)]
pub extern "C" fn manual_range_count() -> usize {
    MANUAL.with_borrow(|s| s.ranges.len())
}
#[unsafe(no_mangle)]
pub extern "C" fn manual_ranges() -> *const u32 {
    MANUAL.with_borrow(|s| s.ranges.as_ptr().cast())
}
#[unsafe(no_mangle)]
pub extern "C" fn manual_cut_count() -> usize {
    MANUAL.with_borrow(|s| s.cuts.len())
}
#[unsafe(no_mangle)]
pub extern "C" fn manual_cuts() -> *const u32 {
    MANUAL.with_borrow(|s| s.cuts.as_ptr().cast())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn combine_only_inside_a_style_and_keep_utf16_offsets() {
        let mut set = Lines {
            source: "a\u{301}👩🏽‍🚀🚩ab".encode_utf16().collect(),
            runs: vec![[2, 1, 0], [9, 1, 0], [13, 1, 0]],
            rows: vec![[2, 0], [3, 0]],
            ..Default::default()
        };
        assert!(set.model(|row, word, last, count, flags| {
            assert_eq!((row, last, count, flags), (0, 7, 2, 0));
            assert_eq!(String::from_utf16(word).unwrap(), "a\u{301}👩🏽‍🚀");
            1
        }));
        assert_eq!(set.indices, [3]);
        assert_eq!(
            set.glyphs,
            [
                [0, 2, 0],
                [2, 9, 1],
                [0, 0, 1 | SYNTHETIC],
                [9, 11, 2],
                [11, 12, 2],
                [12, 13, 2]
            ]
        );
        assert_eq!(String::from_utf16(&set.output).unwrap(), "a\u{301}👩🏽‍🚀 🚩ab");
        set.runs[1][0] = 3;
        assert!(!set.model(|_, _, _, _, _| 0));
    }
    #[test]
    fn repeated_cuts_do_not_split_a_pair_or_consume_the_space_style() {
        let mut set = Lines {
            source: "a🖋 t….".encode_utf16().collect(),
            runs: vec![
                [1, 0, 0],
                [3, 0, BREAK],
                [4, 2, 0],
                [5, 3, BREAK],
                [6, 3, 0],
                [7, 3, BREAK],
            ],
            ..Default::default()
        };
        assert!(set.apply());
        assert_eq!(String::from_utf16(&set.output).unwrap(), "a-\r🖋\rt…\r.");
        assert_eq!(set.cuts, [[3, 0, 1, 3], [2, 5, 0, 0]]);
        assert_eq!(set.ranges, [[0, 5, 0], [5, 6, 2], [6, 10, 3]]);
        set.runs[1][0] = 0;
        assert!(!set.apply());
    }
    #[test]
    fn word_at_a_restored_space_stops_at_the_next_cut() {
        let mut set = Lines {
            source: "語次 後文終".encode_utf16().collect(),
            runs: vec![
                [1, 0, 0],
                [2, 0, 0],
                [3, 0, 0],
                [4, 0, BREAK | BARE],
                [5, 0, 0],
                [6, 0, BREAK | BARE],
            ],
            ..Default::default()
        };
        assert!(set.apply());
        assert_eq!(set.cuts, [[1, 0, 2, 5]]);
        assert_eq!(String::from_utf16(&set.output).unwrap(), "語次\r後文\r終");
    }
}
