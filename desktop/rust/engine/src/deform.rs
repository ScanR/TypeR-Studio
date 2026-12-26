use crate::{Image, byte};
use rayon::prelude::*;

pub enum Transform<'a> {
    Perspective([f64; 8]),
    Displacement {
        cols: usize,
        rows: usize,
        dx: &'a [f32],
        dy: &'a [f32],
    },
}

pub fn render(
    image: Image<'_>,
    out: &mut [u8],
    transform: Transform<'_>,
) -> Result<(), &'static str> {
    let Image { width, height, .. } = image;
    let (w, h) = (width as f64, height as f64);
    match transform {
        Transform::Perspective([a, b, c, d, e, f, g, hp]) => {
            let (m00, m01, m02) = (e - f * hp, c * hp - b, b * f - c * e);
            let (m10, m11, m12) = (f * g - d, a - c * g, c * d - a * f);
            let (m20, m21, m22) = (d * hp - e * g, b * g - a * hp, a * e - b * d);
            sample(image, out, false, |_, _, u, v| {
                let z = m20 * u + m21 * v + m22;
                (
                    (m00 * u + m01 * v + m02) * w / z - 0.5,
                    (m10 * u + m11 * v + m12) * h / z - 0.5,
                )
            });
        }
        Transform::Displacement { cols, rows, dx, dy } => {
            if !(1..=512).contains(&cols)
                || !(1..=512).contains(&rows)
                || dx.len() != (cols + 1) * (rows + 1)
                || dy.len() != dx.len()
            {
                return Err("Invalid displacement map");
            }
            let stride = cols + 1;
            sample(image, out, true, |x, y, u, v| {
                let (fx, fy) = (u * cols as f64, v * rows as f64);
                let (i, j) = (fx as usize, fy as usize);
                let (a, b) = (fx - i as f64, fy - j as f64);
                let k = j * stride + i;
                let bilinear = |field: &[f32]| {
                    (field[k] as f64 * (1. - a) + field[k + 1] as f64 * a) * (1. - b)
                        + (field[k + stride] as f64 * (1. - a) + field[k + stride + 1] as f64 * a)
                            * b
                };
                (x + w * bilinear(dx), y + h * bilinear(dy))
            });
        }
    }
    Ok(())
}

// Interpolate in premultiplied space, including the contribution from the
// unmodified part of a feathered selection. Ignore out-of-frame samples.
fn sample(
    image: Image<'_>,
    out: &mut [u8],
    clamp: bool,
    at: impl Fn(f64, f64, f64, f64) -> (f64, f64) + Sync,
) {
    let Image {
        width: w,
        height: h,
        pixels,
        mask,
    } = image;
    out.par_chunks_mut(w * 4).enumerate().for_each(|(y, row)| {
        let v = (y as f64 + 0.5) / h as f64;
        for (x, p) in row.as_chunks_mut::<4>().0.iter_mut().enumerate() {
            let a = mask.map_or(1., |m| m[(y * w + x) * 4 + 3] as f64 / 255.);
            if a == 0. {
                continue;
            }
            let (sx, sy) = at(x as f64, y as f64, (x as f64 + 0.5) / w as f64, v);
            if sx == x as f64 && sy == y as f64 {
                continue;
            }
            let (sx, sy) = if clamp {
                (sx.clamp(0., w as f64 - 1.), sy.clamp(0., h as f64 - 1.))
            } else {
                (sx, sy)
            };
            let mut alpha = p[3] as f64 * (1. - a);
            let mut rgb = [0, 1, 2].map(|c| p[c] as f64 * alpha);
            if (-1.0..=w as f64).contains(&sx) && (-1.0..=h as f64).contains(&sy) {
                let (left, top) = (sx.floor() as isize, sy.floor() as isize);
                for j in top..=top + 1 {
                    if j as usize >= h {
                        continue;
                    }
                    for i in left..=left + 1 {
                        if i as usize >= w {
                            continue;
                        }
                        let k = (j as usize * w + i as usize) * 4;
                        let weight = pixels[k + 3] as f64
                            * (1. - (i as f64 - sx).abs())
                            * (1. - (j as f64 - sy).abs())
                            * a;
                        alpha += weight;
                        for c in 0..3 {
                            rgb[c] += weight * pixels[k + c] as f64;
                        }
                    }
                }
            }
            if alpha > 0. {
                for c in 0..3 {
                    p[c] = byte(rgb[c] / alpha);
                }
                p[3] = byte(alpha);
            } else {
                p.fill(0);
            }
        }
    });
}
