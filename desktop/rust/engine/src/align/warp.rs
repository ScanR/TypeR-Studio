//! Bicubic inverse resampling in premultiplied RGBA. A mask uses a single
//! channel and its declared Photoshop default outside its own rectangle.
use super::{Point, math::*};
use crate::byte;
use rayon::prelude::*;
use std::array;

fn cubic(t: f64) -> f64 {
    let a = t.abs();
    if a < 1. {
        (1.5 * a - 2.5) * a * a + 1.
    } else if a < 2. {
        ((-0.5 * a + 2.5) * a - 4.) * a + 2.
    } else {
        0.
    }
}

pub struct Warped {
    pub left: i32,
    pub top: i32,
    pub width: usize,
    pub height: usize,
    pub data: Vec<u8>,
}
pub fn warp(
    src: &[u8],
    w: usize,
    h: usize,
    x: f64,
    y: f64,
    matrix: [f64; 9],
    fill: Option<u8>,
) -> Option<Warped> {
    if w == 0
        || h == 0
        || w.checked_mul(h)?.checked_mul(4)? != src.len()
        || !matrix.iter().all(|v| v.is_finite())
    {
        return None;
    }
    let origin = Point(x, y);
    let mut lo = [f64::INFINITY; 2];
    let mut hi = [f64::NEG_INFINITY; 2];
    for corner in corners([w, h]) {
        let p = corner + origin;
        if matrix[6] * p.0 + matrix[7] * p.1 + matrix[8] <= 0. {
            return None;
        }
        let Point(px, py) = project(&matrix, p);
        for (c, v) in [px, py].into_iter().enumerate() {
            if !v.is_finite() || v.abs() > 1e9 {
                return None;
            }
            lo[c] = lo[c].min((v + 0.5).floor());
            hi[c] = hi[c].max((v + 0.5).ceil());
        }
    }
    let [left, top] = lo.map(|v| v as i32);
    let ow = (hi[0] - lo[0]) as usize;
    let oh = (hi[1] - lo[1]) as usize;
    if ow == 0
        || oh == 0
        || ow > 60_000
        || oh > 60_000
        || ow * oh > (w * h * 4).max(16_000_000)
        || ow * oh > 48 * 1024 * 1024
    {
        return None;
    }
    let back = inverse(matrix)?;
    let mut data = vec![0; 4 * ow * oh];
    data.par_chunks_exact_mut(ow * 4)
        .enumerate()
        .for_each(|(oy, line)| {
            for (ox, pixel) in line.as_chunks_mut::<4>().0.iter_mut().enumerate() {
                let Point(u, v) =
                    project(&back, Point(ox as f64 + lo[0], oy as f64 + lo[1])) - origin;
                if !(u > -1.5 && v > -1.5 && u < w as f64 + 0.5 && v < h as f64 + 0.5) {
                    if let Some(value) = fill {
                        pixel.copy_from_slice(&[value, value, value, 255]);
                    }
                    continue;
                }
                let (ix, iy) = (u.floor() as i32, v.floor() as i32);
                let weights =
                    |f: f64| -> [f64; 4] { array::from_fn(|k| cubic(f - (k as f64 - 1.))) };
                let wx = weights(u - u.floor());
                let wy = weights(v - v.floor());
                let mut rgb = [0f64; 3];
                let mut a = 0.;
                for (j, ky) in wy.into_iter().enumerate() {
                    if ky == 0. {
                        continue;
                    }
                    let yy = (iy + j as i32 - 1) as usize;
                    for (i, kx) in wx.into_iter().enumerate() {
                        let k = kx * ky;
                        if k == 0. {
                            continue;
                        }
                        let xx = (ix + i as i32 - 1) as usize;
                        if xx >= w || yy >= h {
                            if let Some(value) = fill {
                                rgb[0] += f64::from(value) * k;
                            }
                            continue;
                        }
                        let p = &src[(yy * w + xx) * 4..];
                        if fill.is_some() {
                            rgb[0] += f64::from(p[0]) * k;
                            continue;
                        }
                        let alpha = f64::from(p[3]);
                        if alpha == 0. {
                            continue;
                        }
                        for (dst, &v) in rgb.iter_mut().zip(p) {
                            *dst += f64::from(v) * alpha * k;
                        }
                        a += alpha * k;
                    }
                }
                if fill.is_some() {
                    pixel[..3].fill(byte(rgb[0]));
                    pixel[3] = 255;
                } else if a > 0.5 {
                    let alpha = a.min(255.);
                    pixel[..3].copy_from_slice(
                        &rgb.map(|c| byte((c / 255.).clamp(0., alpha) * (255. / alpha))),
                    );
                    pixel[3] = byte(alpha);
                }
            }
        });
    Some(Warped {
        left,
        top,
        width: ow,
        height: oh,
        data,
    })
}
