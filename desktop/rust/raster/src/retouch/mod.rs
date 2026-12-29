//! Live Smudge, Blur, Sharpen, Dodge and Burn strokes. A tile is imported
//! once, on first contact. The working values remain premultiplied floats
//! between dabs. The original, unassociated pixels are needed only when
//! sampling the entire stack while painting on one layer.
mod focus;
mod tiles;

use std::cell::RefCell;
use tiles::{Rect, Tiles};
type Pixel = [f32; 4];
type Rgba = [u8; 4];

#[derive(Default, Copy, Clone, PartialEq, Eq)]
enum Tool {
    #[default]
    Smudge,
    Blur,
    Sharpen,
    Dodge,
    Burn,
}
#[derive(Default)]
struct Settings {
    tool: Tool,
    radius: usize,
    range: i32,
    keep: f64,
    finger: Option<Pixel>,
    side: usize,
    lock: bool,
    gray: bool,
    all: bool,
}
impl Settings {
    fn halo(&self) -> usize {
        match self.tool {
            Tool::Sharpen | Tool::Blur => self.radius * 2 + 1,
            _ => 0,
        }
    }
}
#[derive(Default)]
struct Mask {
    data: Vec<u8>,
    width: usize,
    height: usize,
    bounds: Option<[f64; 4]>,
}
impl Mask {
    fn contains(&self, x: usize, y: usize) -> bool {
        let Some([l, t, r, b]) = self.bounds else {
            return true;
        };
        if self.data.is_empty() {
            let (px, py) = (x as f64 + 0.5, y as f64 + 0.5);
            return px > l && px < r && py > t && py < b;
        }
        let (dx, dy) = (
            (x as i64 - l as i64) as usize,
            (y as i64 - t as i64) as usize,
        );
        dy < self.height && dx < self.width && self.data[dy * self.width + dx] != 0
    }
}
#[derive(Default)]
struct Surface {
    settings: Settings,
    tiles: Tiles,
    mask: Mask,
    bytes: Vec<Rgba>,
    tip: Vec<f32>,
    weights: Vec<f32>,
    carry: Vec<Pixel>,
    scratch: focus::Scratch,
}
thread_local! {static ACTIVE:RefCell<Surface>=RefCell::default();}
fn with<T>(f: impl FnOnce(&mut Surface) -> T) -> T {
    ACTIVE.with_borrow_mut(f)
}

#[unsafe(no_mangle)]
pub extern "C" fn retouch_init(
    w: usize,
    h: usize,
    tool: usize,
    side: usize,
    mode: usize,
    range: i32,
    keep: f64,
    radius: usize,
    finger: i32,
) -> *mut f32 {
    let Some(&tool) = [
        Tool::Smudge,
        Tool::Blur,
        Tool::Sharpen,
        Tool::Dodge,
        Tool::Burn,
    ]
    .get(tool) else {
        return std::ptr::null_mut();
    };
    if !(1..=16).contains(&radius)
        || !(2..=2052).contains(&side)
        || !keep.is_finite()
        || !(0.0..=1.0).contains(&keep)
    {
        return std::ptr::null_mut();
    }
    let Some(tiles) = Tiles::new(w, h) else {
        return std::ptr::null_mut();
    };
    with(|s| {
        *s = Surface {
            tiles,
            settings: Settings {
                tool,
                radius,
                range,
                keep,
                finger: (finger >= 0).then_some({
                    [
                        ((finger >> 16) & 255) as f32,
                        ((finger >> 8) & 255) as f32,
                        (finger & 255) as f32,
                        255.,
                    ]
                }),
                side,
                lock: mode & 1 != 0,
                gray: mode & 2 != 0,
                all: mode & 4 != 0,
            },
            tip: vec![0.; side * side],
            ..Default::default()
        };
        s.tip.as_mut_ptr()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn retouch_selection(l: f64, t: f64, r: f64, b: f64, w: usize, h: usize) -> *mut u8 {
    if ![l, t, r, b].iter().all(|v| v.is_finite() && v.abs() < 1e9) {
        return std::ptr::null_mut();
    }
    let Some(n) = w.checked_mul(h).filter(|n| *n <= 64 * 1024 * 1024) else {
        return std::ptr::null_mut();
    };
    with(|s| {
        s.mask = Mask {
            bounds: Some([l, t, r, b]),
            data: vec![0; n],
            width: w,
            height: h,
        };
        s.mask.data.as_mut_ptr()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn retouch_input(w: usize, h: usize) -> *mut u8 {
    let Some(n) = crate::area(w, h) else {
        return std::ptr::null_mut();
    };
    with(|s| {
        s.bytes
            .resize(if s.settings.all { 2 * n } else { n }, [0; 4]);
        s.bytes.as_mut_ptr().cast()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn retouch_load(left: usize, top: usize, w: usize, h: usize) -> u32 {
    with(|s| {
        let Some(rect) = s.tiles.rect(left, top, w, h) else {
            return 0;
        };
        u32::from(s.tiles.load(rect, &s.bytes, s.settings.all))
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn retouch_image(left: usize, top: usize, w: usize, h: usize) -> *const u8 {
    with(|s| {
        let Some(rect) = s.tiles.rect(left, top, w, h) else {
            return std::ptr::null();
        };
        s.bytes.resize(w * h, [0; 4]);
        s.tiles.paint(rect, &mut s.bytes, &s.settings);
        s.bytes.as_ptr().cast()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn retouch_dab(
    left: usize,
    top: usize,
    w: usize,
    h: usize,
    x: usize,
    y: usize,
) -> u32 {
    with(|s| {
        let Some(rect) = s.tiles.rect(left, top, w, h) else {
            return 0;
        };
        if x.saturating_add(w) > s.settings.side || y.saturating_add(h) > s.settings.side {
            return 0;
        }
        u32::from(s.dab(rect, x, y))
    })
}

fn mix(px: Pixel, other: Pixel, k: f64, lock: bool) -> [f64; 4] {
    let mut p = px.map(f64::from);
    for c in 0..4 {
        p[c] += (other[c] as f64 - p[c]) * k;
    }
    if lock {
        let f = if p[3] > 0. { px[3] as f64 / p[3] } else { 0. };
        for value in &mut p[..3] {
            *value *= f;
        }
        p[3] = px[3] as f64;
    }
    p
}

impl Surface {
    fn dab(&mut self, rect: Rect, x: usize, y: usize) -> bool {
        let side = self.settings.side;
        self.weights.resize(rect.w * rect.h, 0.);
        let mut any = false;
        for dy in 0..rect.h {
            let at = (y + dy) * side + x;
            let source = &self.tip[at..at + rect.w];
            let line = &mut self.weights[dy * rect.w..(dy + 1) * rect.w];
            if self.mask.bounds.is_none() {
                line.copy_from_slice(source);
                any |= line.iter().any(|&v| v > 0.);
            } else {
                for (dx, k) in line.iter_mut().enumerate() {
                    *k = if self.mask.contains(rect.left + dx, rect.top + dy) {
                        source[dx]
                    } else {
                        0.
                    };
                    any |= *k > 0.;
                }
            }
        }
        let tool = self.settings.tool;
        if !any && tool != Tool::Smudge {
            return false;
        }
        if matches!(tool, Tool::Blur | Tool::Sharpen) {
            self.scratch
                .filter(&mut self.tiles, rect, &self.weights, &self.settings);
            return true;
        }
        if tool == Tool::Smudge && self.carry.is_empty() {
            if let Some(color) = self.settings.finger {
                self.carry.resize(side * side, color);
            } else {
                // The first dab also seeds portions of the brush outside
                // the page, by extending the colour of the closest edge.
                let mut seed = vec![[0.; 4]; rect.w * rect.h];
                self.tiles.read(rect, &mut seed);
                for cy in 0..side {
                    let start = cy.saturating_sub(y).min(rect.h - 1) * rect.w;
                    for cx in 0..side {
                        self.carry
                            .push(seed[start + cx.saturating_sub(x).min(rect.w - 1)]);
                    }
                }
            }
        }
        let keep = self.settings.keep;
        let lock = self.settings.lock;
        let range = self.settings.range;
        self.tiles.modify(rect, &self.weights, |i, p, k| {
            if tool == Tool::Smudge {
                let q = (i / rect.w + y) * side + i % rect.w + x;
                let held = &mut self.carry[q];
                let out = if k > 0. {
                    mix(*p, *held, k, lock)
                } else {
                    p.map(f64::from)
                };
                if k > 0. {
                    *p = out.map(|v| v as f32);
                }
                for c in 0..4 {
                    held[c] = (held[c] as f64 * keep + out[c] * (1. - keep)) as f32;
                }
            } else if k > 0. && p[3] > 0. {
                let [r, g, b, a] = p.map(f64::from);
                let l = (r * 0.2126 + g * 0.7152 + b * 0.0722) / a;
                let gain = match range {
                    -1 => (1. - l) * (1. - l),
                    1 => l * l,
                    _ => 4. * l * (1. - l),
                };
                let amount = k * gain * if tool == Tool::Dodge { 1. } else { -1. };
                for v in &mut p[..3] {
                    let x = *v as f64;
                    *v = (x + amount * x * (1. - x / a)) as f32;
                }
            }
        });
        any
    }
}
