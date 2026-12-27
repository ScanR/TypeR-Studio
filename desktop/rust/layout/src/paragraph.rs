//! Paragraph wrapping in UTF-16 offsets. The editor resolves language,
//! OpenType features, handwritten kerning and dictionary opportunities.
//! Rust owns boundary decisions, flow margins and soft-hyphen selection.
pub const SPACE: u8 = 1;
pub const BOUNDARY: u8 = 2;
pub const SPECIAL: u8 = 4;
pub const COUNTED: u8 = 8;
pub const PLAIN: u32 = 0;
pub const HYPHEN: u32 = 1;
pub const INSIDE: u32 = 2;
pub const BARE: u32 = 2;
pub trait Metrics {
    fn width(&self, from: usize, to: usize, mode: u32) -> f64;
    fn inset(&self, row: usize) -> f64;
    fn candidates(&self, from: usize, to: usize) -> usize;
    fn cut(&self, index: usize) -> usize;
}
pub struct Rules {
    pub width: f64,
    pub indent: f64,
    pub flow: bool,
    pub hyphen: bool,
    pub zone: f64,
    pub pre: usize,
    pub post: usize,
}
struct Paragraph<'a, T: Metrics> {
    units: &'a [u8],
    metrics: &'a T,
    rules: Rules,
    lines: Vec<[u32; 3]>,
}
impl<T: Metrics> Paragraph<'_, T> {
    fn is_gap(&self, i: usize) -> bool {
        i < self.units.len() && self.units[i] & SPACE != 0
    }
    fn trim(&self, start: usize, mut i: usize) -> usize {
        while i > start && self.is_gap(i - 1) {
            i -= 1;
        }
        i
    }
    fn letter_end(&self, i: usize) -> usize {
        let mut j = i + 1;
        while j < self.units.len() && self.units[j] & BOUNDARY == 0 {
            j += 1;
        }
        j
    }
    fn count(&self, from: usize, to: usize) -> usize {
        self.units[from..to]
            .iter()
            .filter(|v| **v & COUNTED != 0)
            .count()
    }
    fn hyphen(&self, from: usize, at: usize, end: usize, room: f64) -> Option<usize> {
        if !self.rules.hyphen {
            return None;
        }
        if at > from {
            let last = self.trim(from, at);
            if room - self.metrics.width(from, last, PLAIN) < self.rules.zone {
                return None;
            }
        }
        let mut start = at;
        while start > 0 && !self.is_gap(start - 1) {
            start -= 1;
        }
        let n = self.metrics.candidates(start, end);
        for id in 0..n {
            let cut = self.metrics.cut(id);
            if cut <= at
                || cut >= end
                || self.count(start, cut) < self.rules.pre
                || self.count(cut, end) < self.rules.post
            {
                continue;
            }
            if self.metrics.width(from, cut, HYPHEN) <= room {
                return Some(cut);
            }
        }
        None
    }
    fn emit(&mut self, from: usize, to: usize) {
        let end = self.trim(from, to);
        self.lines.push([
            from as u32,
            end as u32,
            if end == to && to < self.units.len() {
                BARE
            } else {
                PLAIN
            },
        ]);
    }
    fn run(mut self) -> Vec<[u32; 3]> {
        let mut from = 0;
        let mut i = 0;
        let mut room = 0.;
        let mut new_line = true;
        while i < self.units.len() {
            let mut end = i;
            while end < self.units.len()
                && !self.is_gap(end)
                && (i == end || self.units[end] & SPECIAL == 0)
            {
                end += 1;
            }
            if new_line {
                room = (self.rules.width
                    - if from == 0 { self.rules.indent } else { 0. }
                    - if self.rules.flow {
                        self.metrics.inset(self.lines.len())
                    } else {
                        0.
                    })
                .max(1.);
                new_line = false;
            }
            if end > from
                && self.metrics.width(from, end, PLAIN) > room
                && (i > from || self.letter_end(from) < end)
            {
                let next = if let Some(cut) = self.hyphen(from, i, end, room) {
                    self.lines.push([from as u32, cut as u32, HYPHEN]);
                    cut
                } else if i > from {
                    self.emit(from, i);
                    i
                } else {
                    // A long word must advance at least one grapheme. Test
                    // the following letter too, to retain pair kerning.
                    let mut cut = self.letter_end(from);
                    loop {
                        let end_of_next = self.letter_end(cut);
                        if end_of_next >= end
                            || self.metrics.width(from, end_of_next, INSIDE) > room
                        {
                            break;
                        }
                        cut = end_of_next;
                    }
                    self.emit(from, cut);
                    cut
                };
                from = next;
                i = next;
                new_line = true;
            } else {
                i = end;
                while self.is_gap(i) {
                    i += 1;
                }
            }
        }
        self.emit(from, self.units.len());
        self.lines
    }
}
pub fn lines<T: Metrics>(units: &[u8], rules: Rules, metrics: &T) -> Vec<[u32; 3]> {
    Paragraph {
        units,
        metrics,
        rules,
        lines: Vec::new(),
    }
    .run()
}
#[cfg(test)]
mod tests {
    use super::*;
    struct Mono;
    impl Metrics for Mono {
        fn width(&self, a: usize, b: usize, mode: u32) -> f64 {
            (b - a + usize::from(mode == HYPHEN)) as f64
        }
        fn inset(&self, row: usize) -> f64 {
            [2., 1., 0.][row.min(2)]
        }
        fn candidates(&self, _: usize, _: usize) -> usize {
            3
        }
        fn cut(&self, i: usize) -> usize {
            [7, 4, 2][i]
        }
    }
    fn rules() -> Rules {
        Rules {
            width: 5.,
            indent: 0.,
            flow: false,
            hyphen: false,
            zone: 0.,
            pre: 2,
            post: 2,
        }
    }
    #[test]
    fn indent_and_changing_bubble_width() {
        let data = b"ab cd ef   ".map(|v| BOUNDARY | if v == b' ' { SPACE } else { COUNTED });
        let r = Rules {
            flow: true,
            ..rules()
        };
        assert_eq!(
            lines(&data, r, &Mono),
            vec![[0, 2, 0], [3, 5, 0], [6, 8, 0]]
        );
        assert_eq!(lines(&[], rules(), &Mono), vec![[0, 0, 0]]);
    }
    #[test]
    fn do_not_break_inside_a_letter() {
        let flags = [BOUNDARY, 0, 0, 0, BOUNDARY, 0, BOUNDARY, BOUNDARY];
        assert_eq!(lines(&flags, rules(), &Mono), vec![[0, 4, 2], [4, 8, 0]]);
    }
    #[test]
    fn hyphen_counts_real_letters() {
        let flags = [BOUNDARY | COUNTED; 9];
        let r = Rules {
            hyphen: true,
            ..rules()
        };
        assert_eq!(lines(&flags, r, &Mono), vec![[0, 4, 1], [4, 9, 0]]);
    }
}
