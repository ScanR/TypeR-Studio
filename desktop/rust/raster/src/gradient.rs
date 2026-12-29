//! Page-coordinate gradients, including the independent coverage of a mask.
//! The editor supplies its interpolated ramp (sRGB, linear light or Oklab).
use crate::pixels::{byte, with};
use std::f64::consts::TAU;

// The radius only selects a colour stop. Ordinary page coordinates fit
// comfortably in a double. Use the same hypot as the renderer for ties
// between adjacent samples, including ties in the reversed ramp.
#[cfg(target_arch = "wasm32")]
#[link(wasm_import_module = "math")]
unsafe extern "C" {
    safe fn hypot(x: f64, y: f64) -> f64;
}
#[cfg(not(target_arch = "wasm32"))]
fn hypot(x: f64, y: f64) -> f64 {
    x.hypot(y)
}
#[inline]
fn radial(x: f64, y: f64, length: f64) -> f64 {
    let distance2 = x * x + y * y;
    let radius = distance2.sqrt() / length;
    if radius >= 1. {
        return 1.;
    }
    let pos = radius * 1024.;
    if (pos - pos.floor() - 0.5).abs() < 1e-9 || distance2 < f64::MIN_POSITIVE {
        hypot(x, y) / length
    } else {
        radius
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn gradient(
    width: usize,
    height: usize,
    left: f64,
    top: f64,
    scale: f64,
    sx: f64,
    sy: f64,
    dx: f64,
    dy: f64,
    style: u32,
    opacity: f64,
    flags: u32,
) -> u32 {
    with(|s| {
        let gray = flags & 1 != 0;
        if s.ramp.len() != 1025
            || !scale.is_finite()
            || scale <= 0.
            || crate::area(width, height) != Some(s.src.len())
            || gray && s.dst.len() != s.src.len()
        {
            return 0;
        }
        let mut length2 = dx * dx + dy * dy;
        if length2 == 0. {
            length2 = 1.;
        }
        let length = length2.sqrt();
        let angle = dy.atan2(dx);
        let mut grays = [0_f32; 1025];
        if gray {
            for (dest, [r, g, b, _]) in grays.iter_mut().zip(&s.ramp) {
                *dest =
                    (0.299 * f64::from(*r) + 0.587 * f64::from(*g) + 0.114 * f64::from(*b)) as f32;
            }
        }
        for (y, row) in s.src.chunks_mut(width).enumerate() {
            let py = top + (y as f64 + 0.5) / scale - sy;
            let phase = 0.00583715 * y as f64;
            for (x, p) in row.iter_mut().enumerate() {
                let px = left + (x as f64 + 0.5) / scale - sx;
                let t = match style {
                    1 => radial(px, py, length),
                    2 => (px * dx + py * dy).abs() / length2,
                    3 => ((px * dx + py * dy).abs() + (py * dx - px * dy).abs()) / length2,
                    4 => {
                        let turn = (angle - py.atan2(px)) / TAU;
                        turn - turn.floor()
                    }
                    _ => (px * dx + py * dy) / length2,
                }
                .clamp(0., 1.);
                let t = if flags & 2 != 0 { 1. - t } else { t };
                let index = (t * 1024.).round() as usize;
                let noise = if flags & 4 != 0 {
                    (52.9829189 * (0.06711056 * x as f64 + phase).fract()).fract() - 0.5
                } else {
                    0.
                };
                let [r, g, b, alpha] = s.ramp[index].map(f64::from);
                let a = alpha * opacity;
                let coverage = byte(a * 255. + noise);
                if gray {
                    *p = [0, 0, 0, byte(f64::from(grays[index]) * a + noise)];
                    s.dst[y * width + x] = [0, 0, 0, coverage];
                } else {
                    *p = [byte(r + noise), byte(g + noise), byte(b + noise), coverage];
                }
            }
        }
        1
    })
}
