//! Status of the active line in a TypeR script. All offsets are UTF-16
//! so even a script in the middle of an IME edit can be indexed losslessly.
mod links;
use super::runs::white;
use std::cell::RefCell;
const MAX: usize = 4 * 1024 * 1024;
const INTERVAL: usize = 64;
const SAFE: u64 = (1 << 53) - 1;

fn trim(mut s: &[u16]) -> &[u16] {
    while s.first().is_some_and(|&ch| white(ch)) {
        s = &s[1..];
    }
    while s.last().is_some_and(|&ch| white(ch)) {
        s = &s[..s.len() - 1];
    }
    s
}
fn prefix(s: &[u16]) -> usize {
    match s {
        [mark @ (42 | 95), ..] => s.iter().take_while(|ch| *ch == mark).count(),
        [126, 126, ..] => 2,
        _ => 0,
    }
}
fn bare(s: &[u16]) -> &[u16] {
    let s = &s[prefix(s)..];
    let end = match s {
        [.., mark @ (42 | 95)] => s.iter().rev().take_while(|ch| *ch == mark).count(),
        [.., 126, 126] => 2,
        _ => 0,
    };
    trim(&s[..s.len() - end])
}
fn heading(s: &[u16]) -> Option<u64> {
    let mut s = trim(s);
    if !matches!(s.first(), Some(80 | 112 | 35 | 42 | 95 | 126 | 91)) {
        return None;
    }
    let start = s.iter().take_while(|&&ch| ch == 35).count();
    if (1..=6).contains(&start) && s.get(start).is_some_and(|&ch| white(ch)) {
        s = trim(&s[start..]);
    }
    let end = s.iter().rev().take_while(|&&ch| ch == 35).count();
    if end > 0 && end < s.len() && white(s[s.len() - end - 1]) {
        s = trim(&s[..s.len() - end]);
    }
    s = bare(s);
    if let [91, inner @ .., 93] = s {
        s = bare(trim(inner));
    }
    let [80 | 112, 65 | 97, 71 | 103, 69 | 101, gap, rest @ ..] = s else {
        return None;
    };
    if !white(*gap) {
        return None;
    }
    let mut digits = trim(rest);
    let mut page = 0u64;
    while let [ch @ 48..=57, next @ ..] = digits {
        page = page * 10 + u64::from(*ch - 48);
        if page > SAFE {
            return None;
        }
        digits = next;
    }
    if page == 0 {
        return None;
    }
    let tail = trim(&digits[prefix(digits)..]);
    match tail {
        [] | [46] => Some(page),
        [58 | 45 | 0x2013 | 0x2014, body @ ..]
            if !body.iter().any(|c| matches!(c, 10 | 13 | 0x2028 | 0x2029)) =>
        {
            Some(page)
        }
        _ => None,
    }
}

// One pass per ignored tag, in the order specified by the panel.
// A tag exposed by removing another tag must be removed as well.
fn erase(s: &mut Vec<u16>, tag: &[u16]) {
    if tag.is_empty() || tag.len() > s.len() {
        return;
    }
    let mut from = 0;
    let mut to = 0;
    while let Some(at) = s[from..].iter().position(|&x| x == tag[0]) {
        let first = from + at;
        let matched = s[first..].starts_with(tag);
        let len = at + usize::from(!matched);
        if from != to {
            s.copy_within(from..from + len, to);
        }
        to += len;
        from += len + if matched { tag.len() } else { 0 };
    }
    if from != to {
        s.copy_within(from.., to);
        s.truncate(to + s.len() - from);
    }
}

#[derive(Default, Clone, Copy)]
struct Anchor {
    page: u64,
    count: u32,
    start: u32,
}
#[derive(Default)]
struct Script {
    source: Vec<u16>,
    input: Vec<u16>,
    edges: Vec<u32>,
    // skip prefixes, strings removed anywhere, longest style prefixes
    rules: [Vec<Vec<u16>>; 3],
    restart: bool,
    anchors: Vec<Anchor>,
    shown: Vec<u16>,
    page: u64,
}

impl Script {
    // When the text changes keep checkpoints preceding the first edit.
    // The line counter itself depends on the active filters as well.
    fn update(&mut self, n: usize, skip: usize, tags: usize, restart: bool) -> bool {
        if n > self.input.len() || skip > self.edges.len() || tags > self.edges.len() - skip {
            return false;
        }
        let mut from = n;
        let mut rules: [Vec<Vec<u16>>; 3] = Default::default();
        for (i, &end) in self.edges.iter().enumerate() {
            let end = end as usize;
            if end <= from || end > self.input.len() {
                return false;
            }
            let kind = if i < skip {
                0
            } else if i < skip + tags {
                1
            } else {
                2
            };
            rules[kind].push(self.input[from..end].to_vec());
            from = end;
        }
        if from != self.input.len() {
            return false;
        }
        if restart != self.restart || self.rules != rules {
            self.anchors.clear();
        } else {
            let same = self
                .source
                .iter()
                .zip(&self.input[..n])
                .take_while(|(a, b)| a == b)
                .count();
            self.anchors
                .truncate(self.anchors.partition_point(|p| p.start as usize <= same));
        }
        if self.anchors.is_empty() {
            self.anchors.push(Anchor::default());
        }
        self.rules = rules;
        self.restart = restart;
        self.input.truncate(n);
        std::mem::swap(&mut self.source, &mut self.input);
        true
    }

    fn status(&mut self, target: usize) -> i32 {
        if self.anchors.is_empty() {
            return -1;
        }
        if target > self.source.len() {
            return 0;
        }
        let block = (target / INTERVAL).min(self.anchors.len() - 1);
        let mut p = self.anchors[block];
        let [skip, tags, prefixes] = &self.rules;
        for i in block * INTERVAL..=target {
            let remaining = &self.source[p.start as usize..];
            let length = remaining
                .iter()
                .position(|&u| u == 10)
                .unwrap_or(remaining.len());
            let raw = &remaining[..length];
            let now = target == i;
            if let Some(page) = heading(raw) {
                p.page = page;
                if self.restart {
                    p.count = 0;
                }
                if now {
                    return 0;
                }
            } else if raw.is_empty() || skip.iter().any(|x| raw.starts_with(x)) {
                if now {
                    return 0;
                }
            } else {
                let first = match raw {
                    [47, 47, 58, ..] => 3,
                    [47, 47, ..] => 2,
                    _ => prefixes
                        .iter()
                        .find(|x| raw.starts_with(x))
                        .map_or(0, Vec::len),
                };
                let bare = &raw[first..];
                let line = if tags.is_empty() {
                    trim(bare)
                } else {
                    self.shown.clear();
                    self.shown.extend_from_slice(bare);
                    for tag in tags {
                        erase(&mut self.shown, tag);
                    }
                    trim(&self.shown)
                };
                if !line.is_empty() {
                    p.count += 1;
                }
                if now {
                    if line.is_empty() {
                        return 0;
                    }
                    self.page = p.page;
                    if tags.is_empty() {
                        self.shown.clear();
                        self.shown.extend_from_slice(trim(bare));
                    } else {
                        let len = line.len();
                        let begin = self.shown.iter().take_while(|&&ch| white(ch)).count();
                        self.shown.copy_within(begin..begin + len, 0);
                        self.shown.truncate(len);
                    }
                    return p.count as i32;
                }
            }
            if length == remaining.len() {
                break;
            }
            p.start += (length + 1) as u32;
            if (i + 1).is_multiple_of(INTERVAL) && (i + 1) / INTERVAL == self.anchors.len() {
                self.anchors.push(p);
            }
        }
        0
    }
}
thread_local! {static SCRIPT:RefCell<Script>=RefCell::default();}
#[unsafe(no_mangle)]
pub extern "C" fn script_input(len: usize, count: usize) -> *mut u16 {
    if len > MAX || count > 16384 {
        return std::ptr::null_mut();
    }
    SCRIPT.with_borrow_mut(|s| {
        s.edges.resize(count, 0);
        s.input.resize(len, 0);
        s.input.as_mut_ptr()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn script_edges() -> *mut u32 {
    SCRIPT.with_borrow_mut(|s| s.edges.as_mut_ptr())
}
#[unsafe(no_mangle)]
pub extern "C" fn script_update(n: usize, skip: usize, tags: usize, restart: bool) -> bool {
    SCRIPT.with_borrow_mut(|s| s.update(n, skip, tags, restart))
}
#[unsafe(no_mangle)]
pub extern "C" fn script_line(index: usize) -> i32 {
    SCRIPT.with_borrow_mut(|s| s.status(index))
}
#[unsafe(no_mangle)]
pub extern "C" fn script_page() -> f64 {
    SCRIPT.with_borrow(|s| s.page as f64)
}
#[unsafe(no_mangle)]
pub extern "C" fn script_text() -> *const u16 {
    SCRIPT.with_borrow(|s| s.shown.as_ptr())
}
#[unsafe(no_mangle)]
pub extern "C" fn script_length() -> usize {
    SCRIPT.with_borrow(|s| s.shown.len())
}
#[cfg(test)]
mod tests {
    use super::*;
    fn words(s: &str) -> Vec<u16> {
        s.encode_utf16().collect()
    }
    #[test]
    fn headings_have_markup_limits_and_safe_page_numbers() {
        for value in [
            "Page 34",
            "###### **[__pAgE\u{feff}034__]** ###",
            "Page 34_: text",
            "Page 34 – abc",
            "[Page 34.]",
            "~~Page 34~~",
            "Page 34**.",
        ] {
            assert_eq!(heading(&words(value)), Some(34), "{value}");
        }
        for value in [
            "Page 0",
            "####### Page 34",
            "Page -34",
            "Page 34: Oui\rou non",
            "Page 3b",
            "Page 9007199254740992",
            "Page 3..",
            "[Page 22]x",
        ] {
            assert_eq!(heading(&words(value)), None, "{value}");
        }
        assert_eq!(heading(&words("Page 9007199254740991")), Some(SAFE));
    }
    #[test]
    fn edit_a_previous_page_and_invalidate_only_its_suffix() {
        let mut s = Script::default();
        for (middle, expected) in [("Page 80", 96), ("##", 224), ("Page 14", 96)] {
            let text = format!(
                "{}{}\n{}",
                "Page 2\n".to_owned() + &"A\n".repeat(128),
                middle,
                "B\n".repeat(96)
            );
            s.input = words(&text);
            let n = s.input.len();
            s.input.extend(words("##"));
            s.edges = vec![s.input.len() as u32];
            assert!(s.update(n, 1, 0, true));
            assert_eq!(s.status(225), expected);
            assert_eq!(s.anchors.len(), 4);
            assert_eq!(s.status(5), 5);
            assert_eq!(s.page, 2);
            assert_eq!(s.status(99999), 0);
        }
    }
    #[test]
    fn nonoverlapping_tag_removal() {
        let mut v = words("aaaab aYb c");
        erase(&mut v, &words("aaa"));
        erase(&mut v, &words("Y"));
        erase(&mut v, &words("ab"));
        assert_eq!(v, words("  c"));
    }
}
