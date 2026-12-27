//! Photoshop stores distances as tagged floating point numbers. A step
//! resolves them against the page as it is when the step starts. Preserve
//! the distinction between an omitted side and an explicit value of zero.
use std::cell::Cell;

const ABSENT: u32 = 0;
const PIXEL: u32 = 2;
const PERCENT: u32 = 3;
const POINT: u32 = 4;
const MM: u32 = 5;
const IMAGE: u32 = 0;
const FIT: u32 = 1;
const CANVAS: u32 = 2;

#[derive(Clone, Copy)]
struct Length(u32, f64);
impl Length {
    fn pixels(self, side: f64, dpi: f64) -> f64 {
        let Self(tag, n) = self;
        match tag {
            PERCENT => n / 100. * side,
            POINT => n * dpi / 72.,
            MM => n * dpi / 25.4,
            _ => n,
        }
    }
    fn points(self, dpi: f64) -> f64 {
        let Self(tag, n) = self;
        match tag {
            PIXEL => n * 72. / dpi,
            MM => n * 72. / 25.4,
            _ => n,
        }
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn action_length(tag: u32, n: f64, side: f64, dpi: f64, points: bool) -> f64 {
    if points {
        Length(tag, n).points(dpi)
    } else {
        Length(tag, n).pixels(side, dpi)
    }
}

// The next call replaces the numbers. No borrowing across a host callback.
thread_local! {static OUTPUT:Cell<[f64;7]>=const{Cell::new([0.;7])};}
fn packet<const N: usize>(numbers: [f64; N]) -> *const f64 {
    let mut result = [0.; 7];
    result[..N].copy_from_slice(&numbers);
    OUTPUT.with(|buf| {
        buf.set(result);
        buf.as_ptr().cast()
    })
}
struct Page {
    width: f64,
    height: f64,
    dpi: f64,
}
impl Page {
    fn size(&self, kind: u32, x: Length, y: Length, dpi: f64, flags: u32) -> Option<[f64; 3]> {
        let w = self.width;
        let h = self.height;
        let a = x.pixels(w, self.dpi);
        let b = y.pixels(h, self.dpi);
        let first = flags & 1 != 0;
        let second = flags & 2 != 0;
        let (width, height, resolution) = match kind {
            IMAGE => {
                let (u, v) = match (x.0 != ABSENT, y.0 != ABSENT) {
                    (true, true) => (a, b),
                    (true, false) => (a, if first { a * h / w } else { h }),
                    (false, true) => (if first { b * w / h } else { w }, b),
                    // A change in resolution is physical only unless
                    // the action explicitly specifies a resampler.
                    (false, false) => {
                        let scale = if second { dpi / self.dpi } else { 1. };
                        (w * scale, h * scale)
                    }
                };
                (u, v, dpi)
            }
            FIT => {
                let scale = (a / w).min(b / h);
                if scale <= 0. || first && scale > 1. {
                    return None;
                }
                (w * scale, h * scale, self.dpi)
            }
            CANVAS => {
                let side = |n: f64, unit: u32, previous: f64| {
                    if unit == ABSENT {
                        previous
                    } else if first {
                        n + previous
                    } else {
                        n
                    }
                };
                (side(a, x.0, w), side(b, y.0, h), self.dpi)
            }
            _ => return None,
        };
        // At least one pixel remains when cropping by a relative amount.
        Some([width.round().max(1.), height.round().max(1.), resolution])
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn action_size(
    kind: u32,
    w: f64,
    h: f64,
    dpi: f64,
    x: u32,
    a: f64,
    y: u32,
    b: f64,
    resolution: f64,
    flags: u32,
) -> *const f64 {
    let page = Page {
        width: w,
        height: h,
        dpi,
    };
    page.size(kind, Length(x, a), Length(y, b), resolution, flags)
        .map_or(std::ptr::null(), packet)
}
#[unsafe(no_mangle)]
pub extern "C" fn action_frame(
    w: f64,
    h: f64,
    dpi: f64,
    x: u32,
    a: f64,
    y: u32,
    b: f64,
    r: u32,
    c: f64,
    s: u32,
    d: f64,
    round: bool,
) -> *const f64 {
    let edges = [
        Length(x, a).pixels(w, dpi),
        Length(y, b).pixels(h, dpi),
        Length(r, c).pixels(w, dpi),
        Length(s, d).pixels(h, dpi),
    ];
    packet(if round { edges.map(js_round) } else { edges })
}
fn js_round(n: f64) -> f64 {
    let from = n.floor();
    if n - from >= 0.5 { from + 1. } else { from }
}
// Keep skew on the same trigonometric implementation as Free Transform.
// This matters for bounding pixels at angles near a quarter turn.
#[unsafe(no_mangle)]
pub extern "C" fn action_transform(
    w: f64,
    h: f64,
    dpi: f64,
    sx: f64,
    sy: f64,
    angle: f64,
    kh: f64,
    kv: f64,
    x: u32,
    a: f64,
    y: u32,
    b: f64,
) -> *const f64 {
    let slope = |degrees| crate::host::tan(degrees * std::f64::consts::PI / 180.);
    packet([
        sx / 100.,
        sy / 100.,
        angle,
        slope(kh),
        slope(kv),
        Length(x, a).pixels(w, dpi),
        Length(y, b).pixels(h, dpi),
    ])
}
fn colour(space: u32, u: f64, v: f64, w: f64, k: f64) -> Option<[f64; 3]> {
    Some(match space {
        0 => [u, v, w],
        1 => [u, v, w].map(|c| (c * 255.).clamp(0., 255.)),
        2 => [255. - u / 100. * 255.; 3],
        3 => {
            let b = w / 100. * 255.;
            let s = v / 100.;
            [5., 3., 1.].map(|x| {
                let z = (x + u / 60.) % 6.;
                b - b * s * z.min(4. - z).clamp(0., 1.)
            })
        }
        4 => [u, v, w].map(|c| 255. * (1. - c / 100.) * (1. - k / 100.)),
        _ => return None,
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn action_colour(space: u32, u: f64, v: f64, w: f64, k: f64) -> *const f64 {
    colour(space, u, v, w, k).map_or(std::ptr::null(), packet)
}
#[unsafe(no_mangle)]
pub extern "C" fn action_filter(
    kind: u32,
    radius: f64,
    strength: f64,
    threshold: f64,
    uniform: bool,
) -> bool {
    (0.0..=255.).contains(&threshold)
        && match kind {
            0 | 1 => (1.0..=32.).contains(&radius) && radius.trunc() == radius,
            2 => uniform && (1.0..=100.).contains(&strength),
            3 => (0.1..=100.).contains(&radius) && (1.0..=500.).contains(&strength),
            _ => false,
        }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn fits_relative_dimensions_and_resampling() {
        let page = Page {
            width: 72.,
            height: 120.,
            dpi: 150.,
        };
        let none = Length(ABSENT, 0.);
        let half = Length(PERCENT, 50.);
        assert_eq!(
            page.size(IMAGE, none, half, 200., 1),
            Some([36., 60., 200.])
        );
        assert_eq!(
            page.size(IMAGE, none, half, 200., 0),
            Some([72., 60., 200.])
        );
        assert_eq!(
            page.size(IMAGE, none, none, 300., 2),
            Some([144., 240., 300.])
        );
        assert_eq!(
            page.size(FIT, half, Length(POINT, 72.), 300., 1),
            Some([36., 60., 150.])
        );
        assert_eq!(
            page.size(FIT, Length(MM, 25.4), Length(POINT, 72.), 300., 1),
            None
        );
        assert_eq!(
            page.size(CANVAS, none, Length(PIXEL, -130.), 300., 1),
            Some([72., 1., 150.])
        );
        assert_eq!(
            page.size(CANVAS, Length(PIXEL, 0.), none, 300., 0),
            Some([1., 120., 150.])
        );
        assert_eq!(Length(PIXEL, 150.).points(150.), 72.);
        assert_eq!(Length(MM, 25.4).points(300.), 72.);
        assert_eq!([-1.5, -1.4, -1.6, 4.5].map(js_round), [-1., -1., -2., 5.]);
    }
    #[test]
    fn colour_spaces_and_filter_limits() {
        assert_eq!(colour(1, -0.1, 0.5, 1.2, 0.), Some([0., 127.5, 255.]));
        assert_eq!(colour(3, 120., 100., 100., 0.), Some([0., 255., 0.]));
        assert_eq!(colour(4, 0., 0., 0., 100.), Some([0.; 3]));
        assert!(action_filter(0, 32., 0., 255., false));
        assert!(!action_filter(1, 32.1, 0., 0., false));
        assert!(action_filter(2, 0., 100., 0., true));
        assert!(!action_filter(2, 0., 1., 0., false));
        assert!(action_filter(3, 0.1, 500., 255., false));
        assert!(!action_filter(3, 0.1, 500., f64::NAN, false));
    }
}
