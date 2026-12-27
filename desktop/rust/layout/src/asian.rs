//! Japanese and Chinese punctuation rules in UTF-16 offsets. The small
//! sets of punctuation come from the same Studio preferences as the web
//! editor. The Unicode category of combining marks comes from the host.
use std::cell::RefCell;
const LIMIT: usize = 1048576;
const NO_START: u8 = 1;
const NO_END: u8 = 2;
const DOUBLED: u8 = 4;
const CLOSE: u8 = 8;
const OPEN: u8 = 16;
const SHARED: u8 = 32;

#[inline]
fn ideograph(ch: u32) -> bool {
    matches!(ch,0x2e80..=0x2fdf|0x3005..=0x3007|0x3021..=0x3029|0x3038..=0x303b|
        0x3041..=0x3096|0x309d..=0x309f|0x30a1..=0x30fa|0x30fd..=0x30ff|
        0x3105..=0x312f|0x31a0..=0x31bf|0x31f0..=0x31ff|0x3400..=0x4dbf|0x4e00..=0x9fff|
        0xf900..=0xfaff|0xff66..=0xff9d|0x1b000..=0x1b16f|0x20000..=0x3ffff)
}
#[inline]
fn full(ch: u32) -> bool {
    matches!(ch,0x2e80..=0x2fdf|0x3000..=0x312f|0x3190..=0x4dbf|
        0x4e00..=0x9fff|0xf900..=0xfaff|0xfe30..=0xfe6f|0xff01..=0xff9f|
        0xffe0..=0xffe6|0x1b000..=0x1b16f|0x20000..=0x3ffff)
}
#[derive(Clone, Copy, Debug, Default)]
struct Member {
    code: u32,
    at: u32,
    flags: u8,
    wide: bool,
    letter: bool,
    mark: bool,
    space: bool,
    carried: bool,
    opens: bool,
}
impl Member {
    fn with(code: u32, at: usize, flags: u8, carried: bool) -> Self {
        let wide = full(code);
        let letter = ideograph(code);
        let word = matches!(code,0xff10..=0xff19|0xff21..=0xff3a|0xff41..=0xff5a);
        let space = matches!(code, 9 | 10 | 13 | 32);
        Self {
            code,
            at: at as u32,
            flags,
            wide,
            letter,
            mark: (wide && !letter && !word) || flags & SHARED != 0,
            space,
            carried,
            opens: false,
        }
    }
    fn break_after(self, b: Self, closed: bool) -> bool {
        if self.space || b.space || b.carried || self.flags & NO_END != 0 || b.flags & NO_START != 0
        {
            return false;
        }
        if (self.letter || b.letter || self.mark && b.mark && (self.wide || b.wide))
            && (self.code != b.code || b.flags & DOUBLED == 0)
        {
            return true;
        }
        (self.flags & CLOSE != 0 && (self.wide || closed))
            || (b.flags & OPEN != 0 && (b.wide || b.opens))
    }
}
#[derive(Default)]
struct Text {
    input: Vec<u16>,
    carried: Vec<u8>,
    map: Vec<u8>,
    chars: Vec<Member>,
    result: Vec<u32>,
}
impl Text {
    fn cuts(&mut self) {
        self.chars.clear();
        self.result.clear();
        let mut i = 0;
        let mut has = false;
        while i < self.input.len() {
            let at = i;
            let unit = self.input[i];
            i += 1;
            let code = if (0xd800..=0xdbff).contains(&unit)
                && i < self.input.len()
                && (0xdc00..=0xdfff).contains(&self.input[i])
            {
                let lo = self.input[i];
                i += 1;
                0x10000 + ((u32::from(unit) - 0xd800) << 10) + (u32::from(lo) - 0xdc00)
            } else {
                u32::from(unit)
            };
            let flags = self.map.get(code as usize).copied().unwrap_or(0);
            let current = Member::with(code, at, flags, self.carried[at] != 0);
            has |= current.letter;
            self.chars.push(current);
        }
        if !has {
            return;
        }
        let mut opens = false;
        for current in self.chars.iter_mut().rev() {
            if !current.mark {
                opens = current.letter;
            }
            current.opens = opens;
        }
        let mut closed = false;
        for adjacent in self.chars.windows(2) {
            let a = adjacent[0];
            let b = adjacent[1];
            if !a.mark {
                closed = a.letter;
            }
            if a.break_after(b, closed) {
                self.result.push(b.at);
            }
        }
    }
    fn pairs(&mut self) {
        fn category(unit: u16) -> u8 {
            match unit {
                48..=57 => 1,
                33 | 63 => 2,
                _ => 0,
            }
        }
        fn in_word(unit: u16) -> bool {
            matches!(unit,0x41..=0x5a|0x61..=0x7a|37|45|47)
        }
        fn decimal(unit: u16) -> bool {
            matches!(unit, 44 | 46 | 58)
        }
        self.result.clear();
        let s = &self.input;
        let mut j = 0;
        while j < s.len() {
            let start = j;
            let k = category(s[start]);
            j += 1;
            if k == 0 {
                continue;
            }
            while j < s.len() && category(s[j]) == k {
                j += 1;
            }
            if j - start != 2 {
                continue;
            }
            if k == 1 {
                if start > 0 && (in_word(s[start - 1]) || decimal(s[start - 1])) {
                    continue;
                }
                if j < s.len()
                    && (in_word(s[j])
                        || decimal(s[j]) && j + 1 < s.len() && category(s[j + 1]) == 1)
                {
                    continue;
                }
            }
            self.result.push(start as u32);
        }
    }
}
thread_local! {static ASIAN:RefCell<Text>=RefCell::default();}
#[unsafe(no_mangle)]
pub extern "C" fn asian_rules() -> *mut u8 {
    ASIAN.with_borrow_mut(|s| {
        s.map.resize(65536, 0);
        s.map.as_mut_ptr()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn asian_text(n: usize) -> *mut u16 {
    if !(1..=LIMIT).contains(&n) {
        return std::ptr::null_mut();
    }
    ASIAN.with_borrow_mut(|s| {
        s.input.resize(n, 0);
        s.carried.resize(n, 0);
        s.carried.fill(0);
        s.input.as_mut_ptr()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn asian_marks() -> *mut u8 {
    ASIAN.with_borrow_mut(|s| s.carried.as_mut_ptr())
}
#[unsafe(no_mangle)]
pub extern "C" fn asian_work(pairs: u32) -> usize {
    ASIAN.with_borrow_mut(|s| {
        if pairs == 0 {
            s.cuts();
        } else {
            s.pairs();
        }
        s.result.len()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn asian_output() -> *const u32 {
    ASIAN.with_borrow(|s| s.result.as_ptr())
}
#[cfg(test)]
mod tests {
    use super::*;
    fn row(t: &str) -> Text {
        let input: Vec<_> = t.encode_utf16().collect();
        Text {
            carried: vec![0; input.len()],
            input,
            ..Default::default()
        }
    }
    #[test]
    fn supplementary_and_carried() {
        let mut text = row("一𠀀字か\u{3099}き");
        text.carried[5] = 1;
        text.cuts();
        assert_eq!(text.result, [1, 3, 4, 6]);
    }
    #[test]
    fn pairs_preserve_times_and_numbers() {
        let mut text = row("第12話!? 2026年 9.99 48% 12:45 OK16 34");
        text.pairs();
        let at = text.input.len() as u32;
        assert_eq!(text.result, [1, 4, at - 2]);
    }
    #[test]
    fn punctuation_context() {
        let mut text = row("字”Latin「一");
        text.map.resize(65536, 0);
        text.map['”' as usize] = CLOSE | SHARED | NO_START;
        text.map['「' as usize] = OPEN | NO_END;
        text.cuts();
        assert_eq!(text.result, [2, 7]);
    }
}
