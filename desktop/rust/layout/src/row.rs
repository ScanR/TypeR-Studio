//! Position one text line, horizontal or vertical, and accumulate the
//! typographic and optical bounds separately. Coordinates are expressed
//! along a baseline, so a column can use the same paragraph frame solver.
//! Steps are incremental to avoid copying a 15-number record per letter.
use std::cell::RefCell;
#[repr(C)]
struct Metrics {
    advance: f64,
    ascent: f64,
    descent: f64,
    left: f64,
    right: f64,
    above: f64,
    below: f64,
}
struct Row {
    metrics: Metrics,
    column: bool,
    started: bool,
    tab: f64,
    kern: f64,
    track: f64,
    size: f64,
    x: f64,
    y: f64,
    shift: f64,
    // Last placed run. Its x, size, scale and baseline shift are
    // consumed synchronously by the display-list builder.
    placement: [f64; 5],
}
impl Row {
    fn new(column: bool, tab: f64) -> Self {
        let outside = if column { f64::NEG_INFINITY } else { 0. };
        Self {
            metrics: Metrics {
                advance: 0.,
                ascent: outside,
                descent: outside,
                left: f64::INFINITY,
                right: f64::NEG_INFINITY,
                above: 0.,
                below: 0.,
            },
            column,
            started: false,
            tab,
            kern: 0.,
            track: 0.,
            size: 1.,
            x: 1.,
            y: 1.,
            shift: 0.,
            placement: [0.; 5],
        }
    }
    fn adjust(&mut self) {
        if self.kern != 0. && (self.started || self.metrics.advance != 0.) {
            self.metrics.advance += self.kern;
        }
    }
    fn style(&mut self, size: f64, geometry: [f64; 3], kerning: [f64; 3]) {
        let [scale_x, scale_y, shift] = geometry;
        let [kern, spacing, pair] = kerning;
        self.size = size;
        self.x = if scale_x == 0. { 1. } else { scale_x / 100. };
        self.y = if scale_y == 0. { 1. } else { scale_y / 100. };
        self.shift = shift;
        self.track = spacing * size;
        self.kern = kern / 1000. * size;
        if self.column {
            self.adjust();
        } else {
            self.metrics.advance += pair * self.x;
        }
    }
    fn tabulate(&mut self) -> f64 {
        if !self.column {
            self.adjust();
        }
        let advance = &mut self.metrics.advance;
        *advance = ((*advance / self.tab + 1e-6).floor() + 1.) * self.tab;
        *advance
    }
    fn start(&mut self, shift: f64) {
        if !self.column {
            self.adjust();
        }
        self.started = true;
        self.placement = [self.metrics.advance, self.size, self.x, self.y, shift];
    }
    fn text(&mut self, width: f64, ink: [f64; 4], vertical: [f64; 2], lift: f64, base: f64) {
        let [left, right, rise, fall] = ink;
        let shift = self.shift + lift * self.size;
        self.start(shift);
        let m = &mut self.metrics;
        m.left = m.left.min(m.advance - left * self.x);
        m.right = m.right.max(m.advance + right * self.x);
        m.advance += width * self.x;
        m.ascent = m.ascent.max(rise * self.y + shift);
        m.descent = m.descent.max(fall * self.y - shift);
        let (above, below) = if self.column {
            let axis = (base - 0.5) * self.size;
            (axis + self.size * 0.5, self.size * 0.5 - axis)
        } else {
            (vertical[0] * self.y, vertical[1] * self.y)
        };
        m.above = m.above.max(above);
        m.below = m.below.max(below);
    }
    fn upright(&mut self, width: f64, ink: [f64; 4], base: f64, offset: [f64; 2]) {
        let [left, right, rise, fall] = ink;
        let [dx, dy] = offset;
        self.start(self.shift);
        let axis = (base - 0.5) * self.size;
        let m = &mut self.metrics;
        m.left = m
            .left
            .min(m.advance + (base + dy - rise) * self.size * self.y);
        m.right = m
            .right
            .max(m.advance + (base + dy + fall) * self.size * self.y);
        m.ascent = m
            .ascent
            .max(self.shift + axis + (dx + right - width / 2.) * self.size * self.x);
        m.descent = m
            .descent
            .max((width / 2. + left - dx) * self.size * self.x - self.shift - axis);
        m.above = m.above.max(axis + self.size * self.x * 0.5);
        m.below = m.below.max(self.size * self.x * 0.5 - axis);
        m.advance += self.size * self.y + self.track;
    }
    fn finish(&mut self, empty: bool) -> *const f64 {
        if !self.started && (self.column || empty) {
            self.metrics.left = 0.;
            self.metrics.right = 0.;
            self.metrics.ascent = 0.;
            self.metrics.descent = 0.;
        }
        &self.metrics.advance
    }
}
thread_local! {static ROW:RefCell<Row>=RefCell::new(Row::new(false,36.));}

#[unsafe(no_mangle)]
pub extern "C" fn row_start(column: u32, tab: f64) -> *const f64 {
    ROW.with_borrow_mut(|r| {
        *r = Row::new(column != 0, tab);
        r.placement.as_ptr()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn row_style(
    size: f64,
    x: f64,
    y: f64,
    shift: f64,
    kern: f64,
    spacing: f64,
    pair: f64,
) {
    ROW.with_borrow_mut(|r| r.style(size, [x, y, shift], [kern, spacing, pair]));
}
#[unsafe(no_mangle)]
pub extern "C" fn row_tab() -> f64 {
    ROW.with_borrow_mut(Row::tabulate)
}
#[unsafe(no_mangle)]
pub extern "C" fn row_text(
    width: f64,
    left: f64,
    right: f64,
    rise: f64,
    fall: f64,
    above: f64,
    below: f64,
    lift: f64,
    base: f64,
) {
    ROW.with_borrow_mut(|r| r.text(width, [left, right, rise, fall], [above, below], lift, base));
}
#[unsafe(no_mangle)]
pub extern "C" fn row_glyph(
    width: f64,
    left: f64,
    right: f64,
    rise: f64,
    fall: f64,
    base: f64,
    dx: f64,
    dy: f64,
) -> f64 {
    ROW.with_borrow_mut(|r| {
        r.upright(width, [left, right, rise, fall], base, [dx, dy]);
        r.placement[0] + r.size * r.y + r.track
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn row_finish(empty: u32) -> *const f64 {
    ROW.with_borrow_mut(|r| r.finish(empty != 0))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn upright_ink_and_cursor_include_distinct_offsets() {
        let mut r = Row::new(true, 36.);
        r.style(16., [75., 150., 3.], [125., 0.125, 0.]);
        r.upright(0.75, [0., 0.75, 0.5, 0.125], 0.75, [0.125, 0.]);
        assert_eq!(r.metrics.left, 6.);
        assert_eq!(r.metrics.right, 21.);
        assert_eq!(r.metrics.advance, 26.);
        assert_eq!(r.metrics.ascent, 13.);
        assert_eq!(r.metrics.descent, -4.);
        assert_eq!(r.tabulate(), 36.);
        r.style(8., [100., 100., 1.], [125., 0., 0.]);
        r.text(30., [0., 30., 5., 1.], [7., 1.], 0.25, 0.75);
        assert_eq!(r.placement, [37., 8., 1., 1., 3.]);
        assert_eq!(r.metrics.advance, 67.);
        assert_eq!(r.metrics.descent, -2.);
    }
    #[test]
    fn horizontal_pairs_and_manual_kerns() {
        let mut r = Row::new(false, 36.);
        r.style(20., [150., 80., -2.], [50., 0., 0.]);
        r.text(10., [1., 10., 10., 0.], [15., 5.], 0., 0.);
        r.text(10., [1., 10., 10., 0.], [15., 5.], 0., 0.);
        assert_eq!(r.metrics.advance, 31.);
        r.style(20., [100., 100., 0.], [0., 0., -2.]);
        r.text(4., [0., 5., 1., 1.], [4., 1.], 0., 0.);
        assert_eq!(r.metrics.right, 34.);
        assert_eq!(r.metrics.advance, 33.);
        assert_eq!(r.metrics.above, 12.);
    }
}
