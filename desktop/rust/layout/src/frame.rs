//! Placement in Photoshop's text coordinates, before turning vertical
//! columns. Font and script measurements stay in the shared font cache.
use std::cell::RefCell;
const MAX_PIECES: usize = 1048576;
const BOX: u32 = 1;
const AUTO: u32 = 2;
const VERTICAL: u32 = 4;
const RTL: u32 = 8;
const LAST_RIGHT: u32 = 16;
const LAST_LEFT: u32 = 32;
const CENTRE: u32 = 64;

struct Frame {
    flags: u32,
    width: f64,
    height: f64,
    offset: f64,
    capitals: f64,
    baseline: f64,
    fallback: f64,
    spacing: f64,
    paragraph_gap: f64,
    leading: f64,
    line: usize,
    content: f64,
    overflow: bool,
    cuts: bool,
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
    // Interleaved position, UTF-16 length, sign set on a space.
    advances: Vec<[f64; 2]>,
    current: [f64; 7],
    bounds: [f64; 9],
}
impl Default for Frame {
    fn default() -> Self {
        Self {
            flags: 0,
            width: 0.,
            height: 0.,
            offset: 0.,
            capitals: 0.,
            baseline: 0.,
            fallback: 0.,
            spacing: 0.,
            paragraph_gap: 0.,
            leading: 0.,
            line: 0,
            content: 0.,
            overflow: false,
            cuts: false,
            left: f64::INFINITY,
            top: f64::INFINITY,
            right: f64::NEG_INFINITY,
            bottom: f64::NEG_INFINITY,
            advances: Vec::new(),
            current: [0.; 7],
            bounds: [0.; 9],
        }
    }
}
#[derive(Clone, Copy, Debug)]
struct Style {
    size: f64,
    custom: f64,
    resolution: f64,
}
impl Frame {
    fn has(&self, flag: u32) -> bool {
        self.flags & flag != 0
    }
    fn style(&mut self, style: Style) {
        self.leading = self.leading.max(if style.custom > 0. {
            style.custom * style.resolution / 72.
        } else {
            style.size * self.spacing
        });
    }
    fn next(&mut self, first: bool, blank: bool, descent: f64, words: bool) -> bool {
        let lead = if blank { self.fallback } else { self.leading };
        self.leading = 0.;
        if self.line != 0 {
            self.baseline += lead
                + if first && self.has(BOX) {
                    self.paragraph_gap
                } else {
                    0.
                };
        }
        self.content = self.baseline + descent.max(lead * 0.2);
        let clipped = self.has(BOX)
            && !self.has(AUTO)
            && self.line > 0
            && self.baseline - self.offset + self.capitals > self.height;
        self.line += 1;
        if clipped {
            self.overflow = true;
            self.cuts |= words;
            return false;
        }
        self.fallback = lead;
        self.current[0] = self.baseline;
        self.current[1] = lead;
        true
    }
    #[allow(clippy::too_many_arguments)]
    fn place(
        &mut self,
        advance: f64,
        tracking: f64,
        hang_left: f64,
        hang_right: f64,
        start: f64,
        end: f64,
        justify: bool,
        first_gap: usize,
        last_gap: usize,
        gaps: usize,
        tab: f64,
    ) {
        let mut set = advance - tracking - hang_left - hang_right;
        let available = if self.has(BOX) {
            self.width - start - end
        } else {
            0.
        };
        let distribute = justify && available > set;
        let mut extra = 0.;
        let mut shift = 0.;
        if distribute && gaps > 0 {
            extra = (available - set) / gaps as f64;
            let mut at = 0;
            for part in &mut self.advances {
                part[0] += shift;
                let n = part[1].abs() as usize;
                if at >= first_gap && at < last_gap && part[1] < 0. {
                    shift += extra * n as f64;
                }
                at += n;
            }
            set += shift;
        }
        let align = |unused: f64| {
            if self.has(LAST_LEFT) {
                0.
            } else if self.has(LAST_RIGHT) {
                unused
            } else {
                unused / 2.
            }
        };
        let x = if self.has(BOX) {
            (if self.has(RTL) { end } else { start }) + align(available - set)
        } else {
            align(-set)
        } - hang_left;
        if tab.is_finite() {
            for p in &mut self.advances {
                if p[0] >= tab - 1e-6 {
                    p[0] += x;
                }
            }
        }
        self.current[2] = x;
        self.current[3] = extra;
        self.current[4] = if distribute { first_gap as f64 } else { 0. };
        self.current[5] = shift;
        self.current[6] = if tab.is_finite() { 0. } else { x };
    }
    fn ink(&mut self, l: f64, r: f64, ascent: f64, descent: f64, bold_right: f64, bold_down: f64) {
        let vertical = self.has(VERTICAL);
        let x = self.current[6];
        self.left = self.left.min(x + l);
        self.right = self
            .right
            .max(x + r + if vertical { bold_down } else { bold_right });
        self.top = self
            .top
            .min(self.baseline - ascent - if vertical { bold_right } else { 0. });
        self.bottom = self
            .bottom
            .max(self.baseline + descent + if vertical { 0. } else { bold_down });
    }
    fn finish(&mut self) {
        let ink = self.left.is_finite();
        if !ink {
            self.left = 0.;
            self.right = 0.;
            self.top = 0.;
            self.bottom = 0.;
        }
        let mut shift = 0.;
        if self.has(BOX) && self.has(CENTRE) && !self.has(AUTO) && !self.overflow {
            let height = if ink {
                self.bottom - self.top
            } else {
                self.content
            };
            shift = ((self.height - height) / 2. - self.top).max(0.);
            self.top += shift;
            self.bottom += shift;
        }
        self.bounds = [
            self.left,
            self.top,
            self.right,
            self.bottom,
            shift,
            self.content,
            if self.has(AUTO) {
                self.content
            } else {
                self.height
            },
            f64::from(self.overflow),
            f64::from(self.cuts),
        ];
    }
}

thread_local! {static FRAME:RefCell<Frame>=RefCell::default();}
#[unsafe(no_mangle)]
pub extern "C" fn type_frame(
    flags: u32,
    width: f64,
    height: f64,
    offset: f64,
    capitals: f64,
    first: f64,
    default_size: f64,
    spacing: f64,
    paragraph_gap: f64,
) {
    FRAME.with_borrow_mut(|s| {
        let mut saved = std::mem::take(&mut s.advances);
        saved.clear();
        *s = Frame {
            flags,
            width,
            height,
            offset,
            capitals,
            baseline: if flags & BOX != 0 { offset } else { first },
            fallback: default_size * spacing,
            spacing,
            paragraph_gap,
            advances: saved,
            ..Default::default()
        };
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn type_leading(size: f64, custom: f64, resolution: f64) {
    FRAME.with_borrow_mut(|s| {
        s.style(Style {
            size,
            custom,
            resolution,
        })
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn type_next(first: u32, blank: u32, descent: f64, words: u32) -> u32 {
    FRAME.with_borrow_mut(|s| s.next(first != 0, blank != 0, descent, words != 0) as u32)
}
#[unsafe(no_mangle)]
pub extern "C" fn type_pieces(n: usize) -> *mut f64 {
    if n > MAX_PIECES {
        return std::ptr::null_mut();
    }
    FRAME.with_borrow_mut(|s| {
        s.advances.resize(n, [0.; 2]);
        s.advances.as_mut_ptr().cast()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn type_line(
    advance: f64,
    tracking: f64,
    left: f64,
    right: f64,
    start: f64,
    end: f64,
    justify: u32,
    first_gap: usize,
    last_gap: usize,
    gaps: usize,
    tab: f64,
) -> *const f64 {
    FRAME.with_borrow_mut(|s| {
        s.place(
            advance,
            tracking,
            left,
            right,
            start,
            end,
            justify != 0,
            first_gap,
            last_gap,
            gaps,
            tab,
        );
        s.current.as_ptr()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn type_ink(l: f64, r: f64, ascent: f64, descent: f64, right: f64, down: f64) {
    FRAME.with_borrow_mut(|s| s.ink(l, r, ascent, descent, right, down))
}
#[unsafe(no_mangle)]
pub extern "C" fn type_finish() -> *const f64 {
    FRAME.with_borrow_mut(|s| {
        s.finish();
        s.bounds.as_ptr()
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn centred_ink_is_not_centred_after_clipping() {
        let mut f = Frame {
            flags: BOX | CENTRE,
            height: 40.,
            width: 70.,
            baseline: 8.,
            offset: 8.,
            spacing: 1.2,
            capitals: 8.,
            ..Default::default()
        };
        f.style(Style {
            size: 12.,
            custom: 0.,
            resolution: 72.,
        });
        assert!(f.next(false, false, 1., true));
        f.place(34., 0., 0., 0., 0., 0., false, 0, 0, 0, f64::INFINITY);
        f.ink(-1., 35., 8., 1., 0., 1.);
        f.finish();
        assert_eq!(f.bounds[4], 15.);
        f.style(Style {
            size: 50.,
            custom: 0.,
            resolution: 72.,
        });
        assert!(!f.next(true, false, 7., true));
        f.finish();
        assert_eq!(f.bounds[4], 0.);
        assert!(f.overflow && f.cuts);
    }
    #[test]
    fn spaces_on_the_edges_never_expand() {
        let mut f = Frame {
            flags: BOX,
            width: 83.,
            advances: vec![[0., -1.], [2., 2.], [20., -2.], [24., 1.], [32., -2.]],
            ..Default::default()
        };
        f.place(32., 0., 0., 0., 1., 2., true, 1, 6, 2, f64::NAN);
        assert_eq!(f.current[2], 1.);
        assert_eq!(f.current[3], 24.);
        assert_eq!(f.advances[3][0], 72.);
    }
}
