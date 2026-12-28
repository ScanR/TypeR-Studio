//! Layer styles. Each stack owns an expanded mask, one reusable workspace
//! and the current effect plane. The renderer keeps the blend-mode order.
pub(crate) mod blend;
mod layers;
mod mask;
mod overlays;
#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
pub(crate) mod packed;
use std::cell::RefCell;
type Pixel = [u8; 4];
type Color = [f64; 3];
#[derive(Default)]
struct Style {
    w: usize,
    h: usize,
    sw: usize,
    sh: usize,
    ox: usize,
    oy: usize,
    stack: Vec<Pixel>,
    source: Vec<Pixel>,
    output: Vec<Pixel>,
    shape: Vec<f32>,
    map: Vec<f32>,
    scratch: Vec<f32>,
    colors: Vec<[f32; 4]>,
}
thread_local! {static ACTIVE:RefCell<Style>=RefCell::default();}
fn with<T>(f: impl FnOnce(&mut Style) -> T) -> T {
    ACTIVE.with_borrow_mut(f)
}

#[unsafe(no_mangle)]
pub extern "C" fn fx_begin(
    w: usize,
    h: usize,
    sw: usize,
    sh: usize,
    ox: usize,
    oy: usize,
) -> *mut u8 {
    let Some(n) = crate::area(w, h) else {
        return std::ptr::null_mut();
    };
    if n > 16 * 1024 * 1024
        || sw == 0
        || sh == 0
        || w > 500_000
        || h > 500_000
        || ox.saturating_add(sw) > w
        || oy.saturating_add(sh) > h
    {
        return std::ptr::null_mut();
    }
    with(|s| {
        *s = Style {
            w,
            h,
            sw,
            sh,
            ox,
            oy,
            source: vec![[0; 4]; sw * sh],
            output: vec![[0; 4]; n],
            shape: vec![0.; n],
            map: vec![0.; n],
            ..Default::default()
        };
        s.source.as_mut_ptr().cast()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn fx_shape() -> *mut u8 {
    with(|s| {
        for y in 0..s.sh {
            let base = (y + s.oy) * s.w + s.ox;
            for x in 0..s.sw {
                s.shape[base + x] = s.source[y * s.sw + x][3] as f32 / 255.;
            }
        }
        s.output.as_mut_ptr().cast()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn fx_overlay_bytes() -> *mut u8 {
    with(|s| {
        s.stack.resize(s.source.len(), [0; 4]);
        s.stack.as_mut_ptr().cast()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn fx_coverage() -> *const f32 {
    with(|s| s.shape.as_ptr())
}
#[unsafe(no_mangle)]
pub extern "C" fn fx_palette(w: usize, h: usize) -> *mut f32 {
    let Some(n) = crate::area(w, h).filter(|n| *n <= 4 * 1024 * 1024) else {
        return std::ptr::null_mut();
    };
    with(|s| {
        s.colors.resize(n, [0.; 4]);
        s.colors.as_mut_ptr().cast()
    })
}
fn byte(x: f64) -> u8 {
    x.round_ties_even() as u8
}
fn over(dst: &mut Pixel, c: Color, a: f64) {
    if a <= 0.0005 {
        return;
    }
    let a = a.min(1.);
    if dst[3] == 0 {
        dst[..3].copy_from_slice(&c.map(byte));
        dst[3] = byte(a * 255.);
        return;
    }
    let keep = (dst[3] as f64 / 255.) * (1. - a);
    let alpha = a + keep;
    for i in 0..3 {
        dst[i] = byte((c[i] * a + dst[i] as f64 * keep) / alpha);
    }
    dst[3] = byte(alpha * 255.);
}

#[unsafe(no_mangle)]
pub extern "C" fn fx_paint(
    kind: u32,
    option: u32,
    r: f64,
    g: f64,
    b: f64,
    opacity: f64,
    dx: f64,
    dy: f64,
) {
    with(|s| {
        let color = [r, g, b];
        let ranged = |v: f64| if option != 0 { (v * 2.).min(1.) } else { v };
        if kind == 0 {
            for ((dst, &v), &coverage) in s.output.iter_mut().zip(&s.map).zip(&s.shape) {
                // Shadow knockout depends on the layer fill and blend mode.
                let a = (ranged(v as f64) * (1. - coverage as f64 * dx)) as f32;
                over(dst, color, a as f64 * opacity);
            }
            return;
        }
        let sample = |x: usize, y: usize| {
            if x < s.w && y < s.h {
                s.map[y * s.w + x] as f64
            } else {
                0.
            }
        };
        for y in 0..s.sh {
            let py = y + s.oy;
            for x in 0..s.sw {
                let px = x + s.ox;
                let i = py * s.w + px;
                if s.shape[i] <= 0. {
                    continue;
                }
                let alpha = match kind {
                    1 => ranged(s.map[i] as f64), // inner glow or shadow
                    2 => 1.,                      // solid colour
                    3 => {
                        // satin
                        let dx = dx.clamp(-65536., 65536.) as isize;
                        let dy = dy.clamp(-65536., 65536.) as isize;
                        let a = sample(px.wrapping_add_signed(dx), py.wrapping_add_signed(dy));
                        let b = sample(px.wrapping_add_signed(-dx), py.wrapping_add_signed(-dy));
                        let d = (a - b).abs();
                        (if option == 0 { d } else { 1. - d }) as f32 as f64
                    }
                    4 => {
                        // inner bevel, shadow and highlight are separate passes
                        if px == 0 || py == 0 || px + 1 == s.w || py + 1 == s.h {
                            continue;
                        }
                        let x = s.map[i - 1] as f64 - s.map[i + 1] as f64;
                        let y = s.map[i + s.w] as f64 - s.map[i - s.w] as f64;
                        (x * dx + y * dy).max(0.) as f32 as f64
                    }
                    _ => return,
                };
                over(&mut s.output[y * s.sw + x], color, alpha * opacity);
            }
        }
    })
}

// Composite the inner stack once. Cutting every effect independently
// would build up extra opacity on antialiased letter edges.
#[unsafe(no_mangle)]
pub extern "C" fn fx_finish(fill: f64) {
    with(|s| {
        for ((px, src), done) in s.output.iter_mut().zip(&s.source).zip(&s.stack) {
            if src[3] == 0 {
                continue;
            }

            let a = src[3] as f64 / 255.;
            let letter = a * fill;
            let shown = px[3] as f64 / 255.;
            let scale = if letter < 0.999 {
                1. / (1. - letter)
            } else {
                0.
            };
            let under = ((shown - letter) * scale).max(0.);
            let t = done[3] as f64 / 255. * a;
            let out = t + under * (1. - t);
            if out <= 0. {
                px[3] = 0;
                continue;
            }
            for c in 0..3 {
                let lower = ((px[c] as f64 * shown - src[c] as f64 * letter) * scale).max(0.);
                px[c] = byte((done[c] as f64 * t + lower * (1. - t)) / out);
            }
            px[3] = byte(out * 255.);
        }
    })
}
