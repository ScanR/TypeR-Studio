//! Edits use UTF-16 offsets, including an explicit selection to distinguish
//! identical letters on both sides of the caret. Never split the input into
//! Unicode scalar values or replace an unpaired surrogate on the boundary.
use super::{MAX, RUNS, Workspace};
const KERNED: u32 = 1 << 31;
const PATCH: u32 = u32::MAX - 1;
const REMOVE: u32 = u32::MAX;

#[derive(Default)]
pub(super) struct Edit {
    source: Vec<u16>,
    changes: Vec<[u32; 4]>, // original range, replacement start and length
    markers: Vec<u32>,
    output: Vec<u16>,
    typed: Vec<[u32; 2]>,
}
fn locate(before: &[u16], after: &[u16], start: usize, end: usize) -> [u32; 4] {
    let n = before.len();
    let m = after.len();
    let (a, b) = if start <= end
        && end <= n
        && m >= n - (end - start)
        && after.starts_with(&before[..start])
        && after.ends_with(&before[end..])
    {
        (start, n - end)
    } else {
        let prefix = before.iter().zip(after).take_while(|(a, b)| a == b).count();
        let suffix = before[prefix..]
            .iter()
            .rev()
            .zip(after[prefix..].iter().rev())
            .take_while(|(a, b)| a == b)
            .count();
        (prefix, suffix)
    };
    [a as u32, (n - b) as u32, (n + a) as u32, (m - a - b) as u32]
}

// Word separators follow ECMAScript's \s, including U+FEFF and excluding U+0085.
pub(crate) fn white(c: u16) -> bool {
    matches!(c,9..=13 |32|160|0x1680|0x2000..=0x200a|0x2028|0x2029|0x202f|0x205f|0x3000|0xfeff)
}
// A correction with the same word count keeps manual line breaks, even
// when the replacement uses different spacing. Longer rewrites use the
// unchanged prefix and suffix after the optional paragraph reflow.
fn words(s: &[u16]) -> impl Iterator<Item = (usize, &[u16])> {
    let mut at = 0;
    std::iter::from_fn(move || {
        while at < s.len() && white(s[at]) {
            at += 1;
        }
        if at == s.len() {
            return None;
        }
        let start = at;
        while at < s.len() && !white(s[at]) {
            at += 1;
        }
        Some((start, &s[start..at]))
    })
}
const REFLOW: i32 = -1;
const INVALID: i32 = -2;
fn revise(
    source: &[u16],
    n: usize,
    changes: &mut Vec<[u32; 4]>,
    unboxed: bool,
    wrapped: bool,
) -> i32 {
    changes.clear();
    let Some((before, after)) = source.split_at_checked(n) else {
        return INVALID;
    };
    if !wrapped && !after.contains(&13) {
        if !before.windows(2).any(|s| s == [45, 13]) {
            let mut left = words(before);
            let mut right = words(after);
            for count in 0..=256 {
                match (left.next(), right.next()) {
                    (None, None) => return changes.len() as i32,
                    (Some((a, old)), Some((b, new))) if count < 256 => {
                        if old != new {
                            changes.push([
                                a as u32,
                                (a + old.len()) as u32,
                                (n + b) as u32,
                                new.len() as u32,
                            ]);
                        }
                    }
                    _ => break,
                }
            }
            changes.clear();
        }
        if unboxed && before.contains(&13) {
            return REFLOW;
        }
    }
    changes.push(locate(before, after, usize::MAX, usize::MAX));
    1
}
#[unsafe(no_mangle)]
pub extern "C" fn edit_revision(unboxed: bool, wrapped: bool) -> i32 {
    RUNS.with_borrow_mut(|s| {
        revise(
            &s.edit.source,
            s.mask.len(),
            &mut s.edit.changes,
            unboxed,
            wrapped,
        )
    })
}

impl Edit {
    fn unwrap_lines(
        &mut self,
        n: usize,
        owners: &[u32],
        mut lines: Lines<'_>,
        mut decide: impl FnMut(usize, &[u16], u16) -> u32,
    ) -> bool {
        if self.source.len() != n {
            return false;
        }
        let mut word = 0;
        self.output.clear();
        self.markers.clear();
        for (i, (&ch, &owner)) in self.source.iter().zip(owners).enumerate() {
            let mut add = ch;
            if matches!(ch, 10 | 13) {
                add = 32;
                if let Some(&prev) = self.output.last() {
                    // A removed discretionary hyphen or a bare break joins
                    // the words for the next decision as well.
                    match decide(i, &self.output[word..], prev) {
                        0 => continue,
                        1 => {}
                        2 if prev == 45 => {
                            self.output.pop();
                            self.markers.pop();
                            continue;
                        }
                        _ => return false,
                    }
                }
            }
            self.output.push(add);
            self.markers.push(owner);
            if white(add) {
                word = self.output.len()
            }
        }
        lines.append(&self.markers, 0);
        if lines.0.is_empty() {
            lines.0.push([0; 4]);
        }
        true
    }
}

struct Lines<'a>(&'a mut Vec<[u32; 4]>);
impl Lines<'_> {
    fn push(&mut self, len: usize, id: u32, adjustment: u32) {
        if len == 0 {
            return;
        }
        let mut start = 0;
        let key = id & !KERNED;
        if let Some(last) = self.0.last_mut() {
            if last[2] == key && last[3] == adjustment {
                last[1] += len as u32;
                return;
            }
            start = last[1];
        }
        self.0.push([start, start + len as u32, key, adjustment]);
    }
    fn append(&mut self, owners: &[u32], adjustment: u32) {
        let mut pos = 0;
        while pos < owners.len() {
            let first = pos;
            let source = owners[pos];
            pos += 1;
            while pos < owners.len() && owners[pos] == source {
                pos += 1;
            }
            self.push(pos - first, source, adjustment);
        }
    }
}

fn plain(id: u32) -> Option<u32> {
    if id & KERNED == 0 { Some(id + 1) } else { None }
}
impl Edit {
    // Replacement takes the first removed character's style. Insertion
    // takes its left neighbour instead. Manual kerning belongs to the old
    // pair. Restore automatic kerning from the nearest unaffected style.
    // Compute these choices right to left, as in successive keyboard edits,
    // before copying text or styles. A later replacement can itself supply
    // the first plain run when every earlier character was kerned.
    fn plan(&mut self, n: usize, owners: &[u32], ranges: &[[u32; 3]]) -> bool {
        let first = owners[..n].iter().position(|&id| plain(id).is_some());
        let mut fallback = ranges.iter().find_map(|r| plain(r[2]));
        let mut suffix = None;
        let mut nearest = n;
        let mut right = n;
        let mut length = n;
        self.typed.resize(self.changes.len(), [0; 2]);
        for (&[start, end, source, len], style) in self.changes.iter().zip(&mut self.typed).rev() {
            let (start, end) = (start as usize, end as usize);
            if start > end
                || end > right
                || start == end && self.changes.len() > 1
                || source as usize > self.source.len()
                || len as usize > self.source.len() - source as usize
            {
                return false;
            }
            length = length - (end - start) + len as usize;
            if length > MAX * 2 {
                return false;
            }
            let base = owners[if start == end {
                start.saturating_sub(1)
            } else {
                start
            }];
            let repair = if base & KERNED == 0 {
                0
            } else {
                nearest = nearest.min(start.saturating_sub(1));
                while nearest > 0 && owners[nearest - 1] & KERNED != 0 {
                    nearest -= 1;
                }
                if nearest != 0 {
                    owners[nearest - 1] + 1
                } else {
                    fallback.unwrap_or(REMOVE)
                }
            };
            *style = [base, repair];
            suffix = if len > 0 {
                Some(if repair == 0 { base + 1 } else { repair })
            } else {
                owners[end..right]
                    .iter()
                    .find_map(|&id| plain(id))
                    .or(suffix)
            };
            fallback = first
                .filter(|&i| i < start)
                .map(|i| owners[i] + 1)
                .or(suffix);
            right = start;
        }
        length <= MAX
    }

    fn replace(
        &mut self,
        n: usize,
        owners: &[u32],
        ranges: &[[u32; 3]],
        mut out: Lines,
        copy: bool,
    ) -> bool {
        if !self.plan(n, owners, ranges) {
            return false;
        }
        self.output.clear();
        let mut pos = 0;
        for (job, &[id, adjustment]) in self.changes.iter_mut().zip(&self.typed) {
            let [a, b, source, len] = job.map(|v| v as usize);
            out.append(&owners[pos..a], 0);
            out.push(len, id, adjustment);
            if copy {
                self.output.extend_from_slice(&self.source[pos..a]);
                self.output
                    .extend_from_slice(&self.source[source..source + len]);
                // Reuse the consumed source offset to map paragraph ends.
                job[2] = self.output.len() as u32;
            }
            pos = b;
        }
        out.append(&owners[pos..n], 0);
        if out.0.is_empty() {
            let source = if self.changes.len() > 1 {
                owners[0] & !KERNED
            } else {
                0
            };
            out.0.push([0, 0, source, 0]);
        }
        if copy {
            self.output.extend_from_slice(&self.source[pos..n]);
            for at in &mut self.markers {
                let left = self.changes.partition_point(|job| job[0] < *at);
                if left != 0 {
                    let [_, end, to, _] = self.changes[left - 1];
                    let Some(value) = to.checked_add(at.saturating_sub(end)) else {
                        return false;
                    };
                    *at = value;
                }
            }
        }
        true
    }
}

impl Workspace {
    fn apply_edit(&mut self, operation: u32, start: u32, end: u32) -> bool {
        let n = self.mask.len();
        if self.ranges.is_empty()
            || self.ranges.len() > MAX
            || self
                .ranges
                .iter()
                .enumerate()
                .any(|(i, r)| r[2] & !KERNED != i as u32)
        {
            return false;
        }
        self.assign(n.max(1));
        self.results.clear();
        let mut lines = Lines(&mut self.results);
        match operation {
            0 | 1 => {
                if self.edit.source.len() < n {
                    return false;
                }
                if operation == 0 {
                    let (before, after) = self.edit.source.split_at(n);
                    self.edit.changes.clear();
                    self.edit
                        .changes
                        .push(locate(before, after, start as usize, end as usize));
                }
                self.edit
                    .replace(n, &self.owners, &self.ranges, lines, operation == 1)
            }
            2 => {
                let a = (start as usize).min(n);
                let b = (end as usize).clamp(a, n);
                lines.append(&self.owners[..a], 0);
                lines.append(&self.owners[a..b], PATCH);
                lines.append(&self.owners[b..n], 0);
                if n == 0 {
                    lines.0.push([0; 4]);
                }
                true
            }
            3 => {
                // Split, reorder or copy a subset of the original letters.
                let Some(&[_, _, fallback]) = self.ranges.last() else {
                    return false;
                };
                for &at in &self.edit.markers {
                    let source = self.owners.get(at as usize).copied().unwrap_or(fallback);
                    lines.push(1, source, 0);
                }
                if lines.0.is_empty() {
                    lines.0.push([0; 4]);
                }
                true
            }
            4 => self
                .edit
                .unwrap_lines(n, &self.owners, lines, |i, left, prev| {
                    crate::host::join_line(i, left.as_ptr() as usize, left.len(), u32::from(prev))
                }),
            _ => false,
        }
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn edit_input(
    n: usize,
    count: usize,
    units: usize,
    jobs: usize,
    markers: usize,
) -> *mut u16 {
    if n > MAX || count == 0 || count > MAX || units > 2 * MAX || jobs > MAX || markers > MAX {
        return std::ptr::null_mut();
    }
    RUNS.with_borrow_mut(|s| {
        s.mask.resize(n, 0);
        s.ranges.resize(count, [0; 3]);
        s.edit.source.resize(units, 0);
        s.edit.changes.resize(jobs, [0; 4]);
        s.edit.markers.resize(markers, 0);
        s.edit.source.as_mut_ptr()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn edit_changes() -> *mut u32 {
    RUNS.with_borrow_mut(|s| s.edit.changes.as_mut_ptr().cast())
}
#[unsafe(no_mangle)]
pub extern "C" fn edit_markers() -> *mut u32 {
    RUNS.with_borrow_mut(|s| s.edit.markers.as_mut_ptr())
}
#[unsafe(no_mangle)]
pub extern "C" fn edit_apply(operation: u32, start: u32, end: u32) -> usize {
    RUNS.with_borrow_mut(|s| {
        if s.apply_edit(operation, start, end) {
            s.results.len()
        } else {
            0
        }
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn edit_size() -> usize {
    RUNS.with_borrow(|s| s.edit.output.len())
}
#[unsafe(no_mangle)]
pub extern "C" fn edit_text() -> *const u16 {
    RUNS.with_borrow(|s| s.edit.output.as_ptr())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn short_corrections_keep_handmade_breaks_and_gaps() {
        let mut jobs = vec![];
        let mut check = |a: &str, b: &str, unboxed, wrapped| {
            let mut src = a.encode_utf16().collect::<Vec<_>>();
            let len = src.len();
            src.extend(b.encode_utf16());
            (revise(&src, len, &mut jobs, unboxed, wrapped), jobs.clone())
        };
        assert_eq!(
            check("Gasp!\r   A 🐱", "Gasp! A\t🐱", true, false),
            (0, vec![])
        );
        assert_eq!(
            check("Gasp!\r   A 🐱", "Stop!   A\t🐶", true, false),
            (2, vec![[0, 5, 13, 5], [11, 13, 23, 2]])
        );
        assert_eq!(
            check("bon-\rjour", "bonjour", true, false),
            (REFLOW, vec![])
        );
        assert_eq!(
            check("bon-\rjour", "bonjour", true, true),
            (1, vec![[3, 5, 12, 0]])
        );
        assert_eq!(check("La\rnuit", "La nuit tombe", true, false).0, REFLOW);
        assert_eq!(check("La\rnuit", "La nuit tombe", false, false).0, 1);
        assert_eq!(
            check(&"x ".repeat(256), &"y ".repeat(256), false, false).0,
            256
        );
        assert_eq!(
            check(&"x ".repeat(257), &"y ".repeat(257), false, false).0,
            1
        );
        assert_eq!(revise(&[], 1, &mut jobs, true, false), INVALID);
    }
    #[test]
    fn joining_resolves_successive_cuts_on_the_already_joined_word() {
        let mut edit = Edit {
            source: "a-\rb-\rc\r".encode_utf16().collect(),
            ..Default::default()
        };
        let mut out = vec![];
        assert!(edit.unwrap_lines(
            8,
            &[0, 1, 1, 2, 2, 2, 0, 2],
            Lines(&mut out),
            |i, left, prev| {
                assert_eq!(
                    String::from_utf16(left).unwrap(),
                    match i {
                        2 => "a-",
                        5 => "ab-",
                        7 => "abc",
                        _ => unreachable!(),
                    }
                );
                if prev == 45 { 2 } else { 1 }
            }
        ));
        assert_eq!(String::from_utf16(&edit.output).unwrap(), "abc ");
        assert_eq!(
            out,
            [[0, 1, 0, 0], [1, 2, 2, 0], [2, 3, 0, 0], [3, 4, 2, 0]]
        );
    }
    fn document() -> Workspace {
        let mut s = Workspace {
            mask: vec![0; 10],
            ranges: vec![[0, 2, KERNED], [2, 5, 1], [5, 7, KERNED | 2], [7, 10, 3]],
            ..Default::default()
        };
        s.edit.source = "aa abccdebO".encode_utf16().collect();
        s
    }
    #[test]
    fn neighbouring_selection_beats_longer_common_prefix() {
        let text = "aaa".encode_utf16().collect::<Vec<_>>();
        assert_eq!(locate(&text, &text[1..], 0, 1), [0, 1, 3, 0]);
        assert_eq!(locate(&text, &text[1..], 0, 0), [2, 3, 5, 0]);
        assert_eq!(locate(&text, &[], 3, 2), [0, 3, 3, 0]);
    }
    #[test]
    fn paragraph_ends_and_adjacent_replacements() {
        let mut s = document();
        s.edit.changes = vec![[0, 2, 10, 1], [2, 3, 10, 0], [5, 7, 10, 1]];
        s.edit.markers = (0..=10).collect();
        assert!(s.apply_edit(1, 0, 0));
        assert_eq!(s.edit.markers, [0, 1, 1, 1, 2, 3, 4, 4, 5, 6, 7]);
        assert_eq!(
            s.results,
            [[0, 1, 0, 2], [1, 3, 1, 0], [3, 4, 2, 2], [4, 7, 3, 0]]
        );
        assert_eq!(String::from_utf16(&s.edit.output).unwrap(), "OabOdeb");
    }
    #[test]
    fn insertion_deletion_style_and_reordering() {
        let mut s = document();
        s.edit.changes = vec![[6, 6, 10, 1]];
        assert!(s.apply_edit(1, 0, 0));
        assert_eq!(s.results[3], [6, 7, 2, 2]);
        s.edit.changes = vec![[0, 10, 10, 0]];
        assert!(s.apply_edit(1, 0, 0));
        assert_eq!(s.results, [[0; 4]]);
        assert!(s.apply_edit(2, 1, 4));
        assert_eq!(s.results[1], [1, 2, 0, PATCH]);
        s.edit.markers = vec![7, 9, 8, 2, 0, 1];
        assert!(s.apply_edit(3, 0, 0));
        assert_eq!(s.results, [[0, 3, 3, 0], [3, 4, 1, 0], [4, 6, 0, 0]]);
    }
    #[test]
    fn bad_ranges_and_text_dont_mutate_input() {
        let mut s = document();
        for row in [
            [3, 2, 0, 0],
            [0, 11, 0, 0],
            [4, 7, 10, 2],
            [0, 1, u32::MAX, 0],
        ] {
            s.edit.changes = vec![row];
            assert!(!s.apply_edit(1, 0, 0));
        }
        s.edit.changes = vec![[0, 4, 10, 1], [3, 8, 10, 1]];
        assert!(!s.apply_edit(1, 0, 0));
        assert_eq!(String::from_utf16(&s.edit.source).unwrap(), "aa abccdebO");
    }
}
