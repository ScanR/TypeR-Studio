//! Match the existing per-language patterns over UTF-16 offsets. At
//! each boundary the strongest applicable score wins. Odd means a cut.
use std::{cell::RefCell, collections::BTreeMap};
#[derive(Clone, Copy)]
struct Link {
    letter: u16,
    start: usize,
    len: usize,
    weight: usize,
}
struct Dictionary {
    keys: Vec<Link>,
    scores: Vec<Vec<u8>>,
    exceptions: BTreeMap<Vec<u16>, Vec<u16>>,
}
fn byte(data: &mut &[u8]) -> Option<usize> {
    Some(usize::from(*data.split_off_first()?))
}
fn unit(data: &mut &[u8]) -> Option<u16> {
    Some(u16::from_le_bytes(data.split_off(..2)?.try_into().ok()?))
}
impl Dictionary {
    fn read(mut d: &[u8]) -> Option<Self> {
        let n = unit(&mut d)? as usize;
        let m = unit(&mut d)? as usize;
        let e = unit(&mut d)? as usize;
        if n == 0 || d.len() < n * 8 + m + e * 2 {
            return None;
        }
        let mut keys = Vec::with_capacity(n);
        for i in 0..n {
            let letter = unit(&mut d)?;
            let start = unit(&mut d)? as usize;
            let len = unit(&mut d)? as usize;
            let weight = unit(&mut d)? as usize;
            if start + len > n || len != 0 && start <= i || weight > m {
                return None;
            }
            keys.push(Link {
                letter,
                start,
                len,
                weight,
            });
        }
        let mut scores = Vec::with_capacity(m + 1);
        scores.push(Vec::new());
        for _ in 0..m {
            let len = byte(&mut d)?;
            scores.push(d.split_off(..len)?.to_vec());
        }
        let mut exceptions = BTreeMap::new();
        for _ in 0..e {
            let word = byte(&mut d)?;
            let n = byte(&mut d)?;
            let values = (0..word)
                .map(|_| unit(&mut d))
                .collect::<Option<Vec<_>>>()?;
            // An exception in the Russian patterns ends one unit past
            // the word. Match String.slice, so it remains a trailing cut
            // and is filtered by the caller's minimum syllable length.
            let points = (0..n)
                .map(|_| unit(&mut d).map(|v| v.min(word as u16)))
                .collect::<Option<Vec<_>>>()?;
            exceptions.insert(values, points);
        }
        d.is_empty().then_some(Self {
            keys,
            scores,
            exceptions,
        })
    }
    fn markers(&self, word: &[u16], offset: usize, out: &mut Vec<u32>) {
        let n = word.len();
        if n < 4 {
            return;
        }
        if let Some(cuts) = self.exceptions.get(word) {
            out.extend(cuts.iter().map(|&v| offset as u32 + u32::from(v)));
            return;
        }
        let mut marks = vec![0u8; n + 1];
        for i in 0..n {
            let mut parent = self.keys[0];
            for j in i..=n + 1 {
                let next = if j == 0 || j > n {
                    b'.' as u16
                } else {
                    word[j - 1]
                };
                let nodes = &self.keys[parent.start..parent.start + parent.len];
                let child = if nodes.len() <= 5 {
                    nodes.iter().find(|k| k.letter == next)
                } else {
                    nodes
                        .binary_search_by_key(&next, |k| k.letter)
                        .ok()
                        .map(|idx| &nodes[idx])
                };
                let Some(&v) = child else {
                    break;
                };
                if v.weight != 0 {
                    let start = i.saturating_sub(1);
                    for (dst, &level) in marks[start..].iter_mut().zip(&self.scores[v.weight]) {
                        *dst = (*dst).max(level);
                    }
                }
                if v.len == 0 {
                    break;
                }
                parent = v;
            }
        }
        out.extend(
            (2..n - 1)
                .filter(|&j| marks[j] & 1 != 0)
                .map(|j| (offset + j) as u32),
        );
    }
    fn patterns(&self, word: &[u16], out: &mut Vec<u32>) {
        let mut start = 0;
        for i in 0..=word.len() {
            let sep = word.get(i).is_none_or(|&v| {
                v != 39
                    && (matches!(v,33..=64|91..=96|123..=126|0x2013..=0x203c)
                        || char::from_u32(u32::from(v)).is_some_and(char::is_whitespace))
            });
            if sep {
                let run = &word[start..i];
                if run.contains(&0xad) {
                    let mut removed = 0;
                    for (k, c) in run.iter().enumerate() {
                        if *c == 0xad {
                            out.push((start + k - removed) as u32);
                            removed += 1;
                        }
                    }
                } else {
                    self.markers(run, start, out);
                }
                start = i + 1;
            }
        }
    }
}

// French onsets which stay with the next vowel. A final mute e is a
// manual choice only. Runs are already lowercased by the text language.
fn vowel(c: u16) -> bool {
    char::from_u32(u32::from(c)).is_some_and(|c| "aeiouyàâäéèêëîïôöùûüÿœæ".contains(c))
}
fn consonant(word: &[u16], index: usize) -> bool {
    let c = word[index];
    if c == 121
        && index > 0
        && index + 1 < word.len()
        && vowel(word[index - 1])
        && vowel(word[index + 1])
    {
        return true;
    }
    !vowel(c) && char::from_u32(u32::from(c)).is_some_and(char::is_alphabetic)
}
fn syllables(word: &[u16], manual: bool, out: &mut Vec<u32>) {
    let n = word.len();
    let Some(first) = word.iter().position(|&v| vowel(v)) else {
        return;
    };
    let Some(last) = word.iter().rposition(|&v| vowel(v)) else {
        return;
    };
    let mut i = 0;
    while i < n {
        if !consonant(word, i) {
            i += 1;
            continue;
        }
        let mut onset = 0u32;
        let start = i;
        while i < n && consonant(word, i) {
            onset = ((onset << 8) | u32::from(word[i].min(255))) & 0x00ff_ffff;
            i += 1;
        }
        if start == 0 || i == n {
            continue;
        }
        let bytes = onset.to_be_bytes();
        let k = if matches!(&bytes[1..], b"chl" | b"chr" | b"phl" | b"phr" | b"thr") {
            3
        } else if matches!(
            &bytes[2..],
            b"bl"
                | b"br"
                | b"ch"
                | b"cl"
                | b"cr"
                | b"dr"
                | b"fl"
                | b"fr"
                | b"gl"
                | b"gn"
                | b"gr"
                | b"kl"
                | b"kr"
                | b"ph"
                | b"pl"
                | b"pr"
                | b"rh"
                | b"th"
                | b"tr"
                | b"vr"
        ) {
            2
        } else {
            1
        };
        let at = i - k;
        if at < 2
            || at + 2 > n
            || first >= at
            || last < at
            || word[at] == 120 && vowel(word[at + 1])
            || k == 1 && word[at] == 104
            || !manual && matches!(&word[i..], [101] | [101, 115])
        {
            continue;
        }
        out.push(at as u32);
    }
}

#[derive(Default)]
struct State {
    bytes: Vec<u8>,
    source: Vec<u16>,
    output: Vec<u32>,
    dict: Option<Dictionary>,
}
thread_local! {static ACTIVE:RefCell<State>=RefCell::default();}
#[unsafe(no_mangle)]
pub extern "C" fn language_bytes(size: usize) -> *mut u8 {
    if !(6..=1024 * 1024).contains(&size) {
        return std::ptr::null_mut();
    }
    ACTIVE.with_borrow_mut(|s| {
        s.bytes.resize(size, 0);
        s.bytes.as_mut_ptr()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn language_ready() -> u32 {
    ACTIVE.with_borrow_mut(|s| {
        s.dict = Dictionary::read(&s.bytes);
        s.bytes = Vec::new();
        u32::from(s.dict.is_some())
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn word_input(size: usize) -> *mut u16 {
    if size > 1_048_576 {
        return std::ptr::null_mut();
    }
    ACTIVE.with_borrow_mut(|s| {
        s.source.resize(size, 0);
        s.source.as_mut_ptr()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn word_cuts(mode: u32) -> *const u32 {
    ACTIVE.with_borrow_mut(|s| {
        s.output.clear();
        s.output.push(0);
        if mode == 0 {
            if let Some(dict) = &s.dict {
                dict.patterns(&s.source, &mut s.output);
            }
        } else {
            syllables(&s.source, mode == 2, &mut s.output);
        }
        s.output[0] = (s.output.len() - 1) as u32;
        s.output.as_ptr()
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn french_onsets_and_mute_e() {
        let points = |s: &str, manual| {
            let mut cuts = Vec::new();
            syllables(&s.encode_utf16().collect::<Vec<_>>(), manual, &mut cuts);
            cuts
        };
        assert_eq!(points("incroyable", true), [2, 5, 7]);
        assert_eq!(points("incroyable", false), [2, 5]);
        assert_eq!(points("taxi", true), []);
        assert_eq!(points("voyage", true), [2, 4]);
    }
    #[test]
    fn reject_invalid_children_and_missing_patterns() {
        for n in 0..=255 {
            let mut data = vec![0u8; 16];
            data[0] = 1;
            data[10] = n;
            data[12] = 1;
            assert!(Dictionary::read(&data).is_none());
        }
    }
}
