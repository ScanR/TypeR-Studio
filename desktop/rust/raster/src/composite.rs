//! PSD adjustments and layer blends. Opacity and the final source-over pass
//! belong to the canvas. These kernels operate on straight sRGB samples.
use crate::pixels::{Pixel, byte, with};

fn gray([r, g, b, _]: Pixel) -> u8 {
    ((4915 * r as u32 + 9667 * g as u32 + 1802 * b as u32 + 8192) >> 14) as u8
}

// 256-entry tables per channel, already incorporating the common RGB curve.
// A gradient map or threshold indexes all three tables with the same luma.
#[unsafe(no_mangle)]
pub extern "C" fn adjust_map(luma: u32) {
    with(|s| {
        let [red, green, blue] = &s.maps;
        for p in &mut s.src {
            let [r, g, b, _] = if luma == 0 { *p } else { [gray(*p); 4] };
            p[0] = red[r as usize];
            p[1] = green[g as usize];
            p[2] = blue[b as usize];
        }
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn adjust_hue(hue: f64, saturation: f64, lightness: f64, colorize: u32) {
    let shift = hue / 60. + 6.;
    let saturation = saturation / 100.;
    let light = lightness / 100.;
    let (gain, bias) = (1. - light.abs(), 255. * light.max(0.));
    with(|s| {
        for p in &mut s.src {
            let [r, g, b, _] = p.map(f64::from);
            let hi = r.max(g).max(b);
            let lo = r.min(g).min(b);
            let span = hi - lo;
            let mid = if colorize != 0 {
                f64::from(gray(*p))
            } else {
                (hi + lo) / 2.
            };
            let max = mid.min(255. - mid);
            let amp = if colorize != 0 {
                max * saturation
            } else if span == 0. {
                0.
            } else if saturation <= 0. {
                span * (1. + saturation) * 0.5
            } else {
                max.min(span / (2. * (1. - saturation)))
            };
            let h = shift
                + if colorize != 0 || span == 0. {
                    0.
                } else if hi == r {
                    (g - b) / span
                } else if hi == g {
                    2. + (b - r) / span
                } else {
                    4. + (r - g) / span
                };
            for (k, v) in p[..3].iter_mut().enumerate() {
                let phase = h + 6. - (k * 2) as f64;
                let wave =
                    ((phase - 6. * (phase / 6.).trunc() - 3.).abs() * 2. - 3.).clamp(-1., 1.);
                *v = byte((mid + amp * wave) * gain + bias);
            }
        }
    })
}

fn vivid(b: f64, s: f64) -> f64 {
    if s == 0. {
        0.
    } else if s == 255. {
        255.
    } else if s < 128. {
        (255. - (255. - b) * 255. / (2. * s)).max(0.)
    } else {
        (b * 255. / (510. - 2. * s)).min(255.)
    }
}
fn channel(mode: u32, b: f64, s: f64) -> f64 {
    match mode {
        1 => (b + s - 255.).max(0.),
        2 => (b + 2. * s - 255.).clamp(0., 255.),
        3 => vivid(b, s),
        4 => {
            if s < 128. {
                b.min(2. * s)
            } else {
                b.max(2. * s - 255.)
            }
        }
        5 => {
            if vivid(b, s) >= 127.5 {
                255.
            } else {
                0.
            }
        }
        6 => (b - s).max(0.),
        7 => {
            if b == 0. {
                0.
            } else {
                (b * 255. / s).min(255.)
            }
        }
        _ => b,
    }
}

fn weight(sample: u8, [a, b, c, d]: [f64; 4]) -> f64 {
    let x = f64::from(sample);
    if x < a || x > d {
        0.
    } else if x < b {
        (x - a) / (b - a)
    } else if x > c {
        (d - x) / (d - c)
    } else {
        1.
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn mix(mode: u32, count: usize, opacity: f64, x: i32, y: i32, width: usize) -> u32 {
    with(|s| {
        if count > s.limits.len() || width == 0 || s.src.len() != s.dst.len() {
            return 0;
        }
        let limits = &s.limits[..count];
        for (i, (p, q)) in s.src.iter_mut().zip(&s.dst).enumerate() {
            if p[3] == 0 {
                continue;
            }
            if count != 0 {
                let mut factor = 1.;
                for &[index, source, a, b, c, d] in limits {
                    let sample = if source != 0. { *p } else { *q };
                    factor *= weight(
                        if index < 0. {
                            gray(sample)
                        } else {
                            sample[(index as usize).min(2)]
                        },
                        [a, b, c, d],
                    );
                }
                p[3] = byte(f64::from(p[3]) * factor);
            }
            if mode == 10 {
                // Same document-coordinate noise for adjacent strips, also when
                // the layer origin precedes the canvas.
                let a = (x as u32).wrapping_add((i % width) as u32);
                let b = (y as u32).wrapping_add((i / width) as u32);
                let h = a
                    .wrapping_mul(374761393)
                    .wrapping_add(b.wrapping_mul(668265263));
                let h = (h ^ (h >> 13)).wrapping_mul(1274126177);
                let fraction = f64::from(h ^ (h >> 16)) / 4294967296.;
                p[3] = if fraction < opacity * f64::from(p[3]) / 255. {
                    255
                } else {
                    0
                };
                continue;
            }
            if mode == 0
                || q[3] == 0
                || mode == 8 && gray(*p) > gray(*q)
                || mode == 9 && gray(*p) < gray(*q)
            {
                continue;
            }
            let alpha = f64::from(q[3]) / 255.;
            for k in 0..3 {
                let c = f64::from(p[k]);
                p[k] = byte(c + alpha * (channel(mode, f64::from(q[k]), c) - c));
            }
        }
        1
    })
}
