//! Link text layers to script rows without guessing between repeated lines.
//! Keep the exact, compact and word-preserving indexes independent. Most
//! pastes only need to compare one row and never allocate a search table.
use super::{MAX, white};
use std::cell::RefCell;
use std::collections::HashMap;
use std::ops::Range;

const LIMIT: usize = 131_072;
const MISSING: i32 = -1;
const AMBIGUOUS: i32 = -2;
const AUTOMATIC: i32 = i32::MIN;
const COMPACT: usize = 0;
const WORDS: usize = 1;
const DISABLED: u32 = 1 << 31;

fn key(source: &[u16], kind: usize, out: &mut Vec<u16>) {
    out.clear();
    let mut at = 0;
    let mut space = false;
    while let Some(&c) = source.get(at) {
        at += 1;
        if c == 45 {
            if source.get(at) == Some(&13) {
                at += 1;
                if kind == COMPACT && source.get(at) == Some(&10) {
                    at += 1;
                }
                continue;
            }
            if kind == COMPACT && source.get(at) == Some(&10) {
                at += 1;
                continue;
            }
        }
        if white(c) {
            space = kind == WORDS && !out.is_empty();
            continue;
        }
        if space {
            out.push(32);
            space = false;
        }
        out.push(c);
    }
}

#[derive(Default)]
struct Row {
    text: Range<usize>,
    usable: bool,
}
#[derive(Default)]
struct Links {
    data: Vec<u16>,
    rows: Vec<Row>,
    index: [Option<HashMap<Vec<u16>, i32>>; 2],
    edges: Vec<u32>,
    query: Vec<u16>,
    buffer: Vec<u16>,
    other: Vec<u16>,
    results: Vec<i32>,
}
impl Links {
    fn build(&mut self) -> bool {
        self.index = Default::default();
        self.rows.clear();
        let mut start = 0;
        for &bound in &self.edges {
            let end = (bound & !DISABLED) as usize;
            if start > end || end > self.data.len() {
                self.rows.clear();
                return false;
            }
            let usable = bound & DISABLED == 0 && self.data[start..end].iter().any(|&c| !white(c));
            self.rows.push(Row {
                text: start..end,
                usable,
            });
            start = end;
        }
        start == self.data.len()
    }
    fn lookup(&mut self, kind: usize) -> i32 {
        if kind >= self.index.len() {
            return MISSING;
        }
        let index = self.index[kind].get_or_insert_with(|| {
            let mut index = HashMap::with_capacity(self.rows.len());
            for (i, row) in self.rows.iter().enumerate() {
                if row.usable {
                    key(&self.data[row.text.clone()], kind, &mut self.other);
                    index
                        .entry(self.other.clone())
                        .and_modify(|v| *v = AMBIGUOUS)
                        .or_insert(i as i32);
                }
            }
            index
        });
        *index.get(&self.buffer).unwrap_or(&MISSING)
    }
    // A reference identifies a particular script row. Searching its
    // neighbours is only allowed when no such reference was supplied.
    fn bind(&mut self, mut cursor: i32) -> bool {
        self.results.clear();
        let mut start = 0;
        for i in 0..self.edges.len() / 2 {
            let end = self.edges[2 * i] as usize;
            let position = self.edges[2 * i + 1] as i32;
            if position != AUTOMATIC {
                cursor = position;
            }
            if cursor < 0 {
                cursor = 0;
            }
            while self.rows.get(cursor as usize).is_some_and(|r| !r.usable) {
                cursor += 1;
            }
            let Some(source) = self.query.get(start..end) else {
                return false;
            };
            key(source, COMPACT, &mut self.buffer);
            let mut found = MISSING;
            if !self.buffer.is_empty() {
                if let Some(row) = self.rows.get(cursor as usize) {
                    key(&self.data[row.text.clone()], COMPACT, &mut self.other);
                    if self.other == self.buffer {
                        found = cursor;
                    }
                }
                if found == MISSING && position == AUTOMATIC {
                    found = self.lookup(COMPACT).max(MISSING);
                }
            }
            self.results.push(found);
            cursor = cursor.saturating_add(1);
            start = end;
        }
        start == self.query.len()
    }
}

thread_local! {static LINKS:RefCell<Links>=RefCell::new(Links::default());}
#[unsafe(no_mangle)]
pub extern "C" fn link_input(length: usize, count: usize, query: bool) -> *mut u16 {
    if length > MAX || count > LIMIT {
        return std::ptr::null_mut();
    }
    LINKS.with_borrow_mut(|s| {
        s.edges.resize(if query { count * 2 } else { count }, 0);
        let target = if query { &mut s.query } else { &mut s.data };
        target.resize(length, 0);
        target.as_mut_ptr()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn link_edges() -> *mut u32 {
    LINKS.with_borrow_mut(|s| s.edges.as_mut_ptr())
}
#[unsafe(no_mangle)]
pub extern "C" fn link_build() -> bool {
    LINKS.with_borrow_mut(Links::build)
}
#[unsafe(no_mangle)]
pub extern "C" fn link_find(kind: usize) -> i32 {
    LINKS.with_borrow_mut(|s| {
        key(&s.query, kind, &mut s.buffer);
        s.lookup(kind)
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn link_paste(cursor: i32) -> *const i32 {
    LINKS.with_borrow_mut(|s| {
        if s.bind(cursor) {
            s.results.as_ptr()
        } else {
            std::ptr::null()
        }
    })
}
// Raw JS strings already have interned identities. Count those dense
// identities in one linear pass without copying another version of the
// script across the Wasm boundary. Zero represents a skipped line.
fn unique(ids: &[u32], result: &mut Vec<i32>) -> bool {
    result.clear();
    result.resize(ids.len(), MISSING);
    for (i, &id) in ids.iter().enumerate() {
        if id == 0 {
            continue;
        }
        let Some(row) = result.get_mut((id - 1) as usize) else {
            return false;
        };
        *row = if *row == MISSING { i as i32 } else { AMBIGUOUS };
    }
    true
}
#[unsafe(no_mangle)]
pub extern "C" fn link_unique(n: usize) -> *const i32 {
    LINKS.with_borrow_mut(|s| {
        if n > LIMIT || n > s.edges.len() || !unique(&s.edges[..n], &mut s.results) {
            return std::ptr::null();
        }
        s.results.as_ptr()
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().collect()
    }
    fn keys(s: &str, kind: usize) -> String {
        let mut out = vec![];
        key(&wide(s), kind, &mut out);
        String::from_utf16(&out).unwrap()
    }
    #[test]
    fn exact_matching_uses_row_ids_and_a_separate_ambiguity_marker() {
        let mut result = vec![];
        assert!(unique(&[3, 1, 2, 2, 0, 1, 2, 4], &mut result));
        assert_eq!(&result[..5], &[AMBIGUOUS, AMBIGUOUS, 0, 7, MISSING]);
        assert!(!unique(&[4], &mut result));
    }
    #[test]
    fn rejoin_hyphens_without_losing_real_word_boundaries() {
        assert_eq!(
            keys("  La-\r\n bas\téc-\nlat-\rante ", COMPACT),
            "Labaséclatante"
        );
        assert_eq!(
            keys("  La-\r\n bas\téc-\nlat-\rante ", WORDS),
            "La bas éc- latante"
        );
        assert_eq!(keys(" \u{feff}A \u{85}\u{2006}\tB \n", WORDS), "A \u{85} B");
        let mut out = vec![];
        key(&[0xD800, 13, 0xDC00], COMPACT, &mut out);
        assert_eq!(out, [0xD800, 0xDC00]);
    }
    #[test]
    fn only_a_unique_usable_match_can_move_between_rows() {
        let mut s = Links::default();
        for (i, p) in [
            "page", "Aleph", "Guide", "Aleph", "Guide", " ", "Al eph", "Last",
        ]
        .iter()
        .enumerate()
        {
            s.data.extend(wide(p));
            s.edges
                .push(s.data.len() as u32 | if i == 0 || i == 2 { DISABLED } else { 0 });
        }
        assert!(s.build());
        for (raw, kind, want) in [
            ("Guide", WORDS, 4),
            ("Aleph", WORDS, AMBIGUOUS),
            (" ", WORDS, MISSING),
            ("Aleph", COMPACT, AMBIGUOUS),
            ("Al eph", WORDS, 6),
            ("page", WORDS, MISSING),
        ] {
            key(&wide(raw), kind, &mut s.buffer);
            assert_eq!(s.lookup(kind), want);
        }
        s.edges.clear();
        for (p, at) in [
            ("Al eph", AUTOMATIC),
            ("Gu ide", AUTOMATIC),
            ("Aleph", AUTOMATIC),
            ("Last", 4),
            ("Aleph", AUTOMATIC),
            ("Aleph", 12),
            ("Al eph", AUTOMATIC),
            ("Last", AUTOMATIC),
        ] {
            s.query.extend(wide(p));
            s.edges.extend([s.query.len() as u32, at as u32]);
        }
        assert!(s.bind(0));
        // "Guide" is found on line 4, but the next cursor still advances
        // from the attempted row 3. Aleph has no unique fallback at 4.
        assert_eq!(s.results, [1, 4, -1, -1, 6, -1, -1, 7]);
        s.edges[2] = u32::MAX;
        assert!(!s.bind(0));
        assert!(link_input(MAX + 1, 0, false).is_null());
        assert!(link_input(0, LIMIT + 1, true).is_null());
    }
}
