//! The coefficients are shared with the web renderer. Preserve the order
//! of the double precision sums, including the two ends of each scanline.
//! A plane rounds to f32 between the horizontal and vertical passes.
#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
mod vector;
use crate::pixels::{self, byte};
use std::cell::RefCell;

const MAX_COEFFICIENTS: usize = 43;
thread_local! {
    static TABLE:RefCell<[f64;MAX_COEFFICIENTS]>=const{RefCell::new([0.;MAX_COEFFICIENTS])};
    static CHANNEL:RefCell<Vec<f32>>=const{RefCell::new(Vec::new())};
}
#[unsafe(no_mangle)]
pub extern "C" fn blur_table() -> *mut f64 {
    TABLE.with_borrow_mut(|v| v.as_mut_ptr())
}
#[unsafe(no_mangle)]
pub extern "C" fn blur_channel(n: usize) -> *mut f32 {
    if n > 32 * 1024 * 1024 {
        return std::ptr::null_mut();
    }
    CHANNEL.with_borrow_mut(|v| {
        v.resize(n, 0.);
        v.as_mut_ptr()
    })
}

struct Gaussian<'a> {
    taps: &'a [f64],
    clamp: bool,
    scratch: Vec<f64>,
}

impl Gaussian<'_> {
    fn line(&mut self, values: &mut [f32]) {
        if values.iter().all(|&v| v == 0.) {
            return;
        }
        let n = values.len();
        if self.taps.len() == 14 {
            let &[a, b, c, d, e, f, g, h, q, r, s, t, left, right] = self.taps else {
                unreachable!()
            };
            let first = if self.clamp { values[0] as f64 } else { 0. };
            let last = if self.clamp { values[n - 1] as f64 } else { 0. };
            let [mut x1, mut x2, mut x3] = [first; 3];
            let [mut y1, mut y2, mut y3, mut y4] = [first * left; 4];
            let tmp = &mut self.scratch[..n];
            for (dest, &input) in tmp.iter_mut().zip(values.iter()) {
                let x = input as f64;
                let y = a * x + b * x1 + c * x2 + d * x3 - q * y1 - r * y2 - s * y3 - t * y4;
                *dest = y;
                (x1, x2, x3) = (x, x1, x2);
                (y1, y2, y3, y4) = (y, y1, y2, y3);
            }
            (x1, x2, x3) = (last, last, last);
            let mut x4 = last;
            (y1, y2, y3, y4) = (last * right, last * right, last * right, last * right);
            for (v, &causal) in values.iter_mut().zip(tmp.iter()).rev() {
                let y = e * x1 + f * x2 + g * x3 + h * x4 - q * y1 - r * y2 - s * y3 - t * y4;
                (x1, x2, x3, x4) = (*v as f64, x1, x2, x3);
                (y1, y2, y3, y4) = (y, y1, y2, y3);
                *v = (causal + y) as f32;
            }
        } else {
            // The halo removes all boundary branches from the inner loop.
            let k = self.taps;
            let radius = k.len() / 2;
            let padded = &mut self.scratch[..n + 2 * radius];
            padded[..radius].fill(if self.clamp { values[0] as f64 } else { 0. });
            padded[n + radius..].fill(if self.clamp { values[n - 1] as f64 } else { 0. });
            for (a, &v) in padded[radius..].iter_mut().zip(values.iter()) {
                *a = v as f64;
            }
            for (dest, window) in values.iter_mut().zip(padded.windows(k.len())) {
                *dest = k.iter().zip(window).map(|(a, b)| a * b).sum::<f64>() as f32;
            }
        }
    }
    fn filter(&mut self, data: &mut [f32], w: usize, h: usize) {
        #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
        if w >= 4 && h >= 4 && w.max(h) <= 65536 {
            vector::filter(self, data, w, h);
            return;
        }
        for row in data.chunks_exact_mut(w) {
            self.line(row);
        }
        // Work on adjacent columns in strips to reuse the same cache lines.
        const LANES: usize = 8;
        let mut block = vec![0f32; h * w.min(LANES)];
        for base in (0..w).step_by(LANES) {
            let count = (w - base).min(LANES);
            for (y, row) in data.chunks_exact(w).enumerate() {
                for (lane, &v) in row[base..base + count].iter().enumerate() {
                    block[lane * h + y] = v;
                }
            }
            for column in block[..count * h].chunks_exact_mut(h) {
                self.line(column);
            }
            for (y, row) in data.chunks_exact_mut(w).enumerate() {
                for (lane, v) in row[base..base + count].iter_mut().enumerate() {
                    *v = block[lane * h + y];
                }
            }
        }
    }
}

// Lines never overlap. The prefix sums let us write each one directly
// back into the plane, with constant work even for a 2000-pixel motion.
fn motion(data: &mut [f32], w: usize, h: usize, c: f64, s: f64, length: f64) {
    if length < 1. {
        return;
    }
    let across = c.abs() >= s.abs();
    let (n, other, along, step) = if across {
        (w, h, c.abs(), s / c)
    } else {
        (h, w, s.abs(), c / s)
    };
    let distance = length.round() as usize;
    let half = (distance + 1) as f64 * 0.5 * along;
    let shift = if distance % 2 == 1 { along / 2. } else { 0. };
    if half < 0.5 {
        return;
    }
    let offsets: Vec<_> = (0..n)
        .map(|i| {
            let v = i as f64 * step;
            let floor = v.floor();
            floor as isize + (v - floor >= 0.5) as isize
        })
        .collect();
    let lo = offsets[n - 1].min(0);
    let hi = offsets[n - 1].max(0);
    let edge = (half + shift).ceil() as usize + 1;
    let mut totals = vec![0.; n + 2 * edge + 1];
    let mut samples = vec![0.; n + 2 * edge];
    for r in -hi..(other as isize - lo) {
        let range = if step >= 0. {
            offsets.partition_point(|&v| r + v < 0)
                ..offsets.partition_point(|&v| r + v < other as isize)
        } else {
            offsets.partition_point(|&v| r + v >= other as isize)
                ..offsets.partition_point(|&v| r + v >= 0)
        };
        if range.is_empty() {
            continue;
        }
        let len = range.len();
        let at = |i: usize| {
            let p = i + range.start;
            let o = (r + offsets[p]) as usize;
            if across { o * w + p } else { p * w + o }
        };
        for j in 0..len + 2 * edge {
            let value = data[at(j.saturating_sub(edge).min(len - 1))] as f64;
            samples[j] = value;
            totals[j + 1] = totals[j] + value;
        }
        let integral = |t: f64| {
            let v = t + edge as f64 + 0.5;
            let i = v as usize;
            totals[i] + (v - i as f64) * samples[i]
        };
        for j in 0..len {
            let x = j as f64 + shift;
            data[at(j)] = ((integral(x + half) - integral(x - half)) / (2. * half)) as f32;
        }
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn blur(
    w: usize,
    h: usize,
    count: usize,
    flags: u32,
    left: usize,
    top: usize,
    right: usize,
    bottom: usize,
) -> bool {
    let Some(n) = crate::area(w, h) else {
        return false;
    };
    if n > 32 * 1024 * 1024
        || w.max(h) > 500_000
        || count > MAX_COEFFICIENTS
        || (count != 0 && count != 14 && count.is_multiple_of(2))
    {
        return false;
    }
    let table = TABLE.with_borrow(|v| *v);
    if table.iter().any(|v| !v.is_finite()) {
        return false;
    }
    if count == 0 && (table[0].abs().max(table[1].abs()) > 1. || !(0.0..=2000.).contains(&table[2]))
    {
        return false;
    }
    let mut filter = Gaussian {
        taps: &table[..count],
        clamp: flags & 1 != 0,
        scratch: vec![0.; w.max(h) + MAX_COEFFICIENTS],
    };
    let mut run = |data: &mut [f32]| {
        if count == 0 {
            motion(data, w, h, table[0], table[1], table[2]);
        } else {
            filter.filter(data, w, h);
        }
    };
    CHANNEL.with_borrow_mut(|plane| {
        if flags & 2 == 0 {
            if plane.len() != n {
                return false;
            }
            run(plane);
            return true;
        }
        let opaque = flags & 4 != 0;
        let locked = flags & 8 != 0;
        let masked = flags & 16 != 0;
        pixels::with(|p| {
            if p.src.len() != n
                || right > w
                || bottom > h
                || left >= right
                || top >= bottom
                || (masked && p.mask.len() != (right - left) * (bottom - top))
            {
                return false;
            }
            plane.resize(n, 0.);
            let mut alpha = Vec::new();
            if !opaque {
                alpha.extend(p.src.iter().map(|px| px[3] as f32));
                run(&mut alpha);
            }
            for channel in 0..3 {
                for (v, px) in plane.iter_mut().zip(p.src.iter()) {
                    *v = if opaque {
                        px[channel] as f32
                    } else {
                        (px[channel] as f64 * px[3] as f64 / 255.) as f32
                    };
                }
                run(plane);
                let mut k = 0;
                for y in top..bottom {
                    for i in y * w + left..y * w + right {
                        let amount = if masked { p.mask[k] as f64 / 255. } else { 1. };
                        k += 1;
                        if amount == 0. {
                            continue;
                        }
                        let px = &mut p.src[i];
                        let previous = px[channel] as f64;
                        let color = plane[i] as f64;
                        if opaque {
                            px[channel] = byte(previous + (color - previous) * amount);
                            continue;
                        }
                        let weight = alpha[i] as f64;
                        if locked {
                            let straight = if weight > 1e-3 {
                                color * 255. / weight
                            } else {
                                previous
                            };
                            px[channel] = byte(previous + (straight - previous) * amount);
                            continue;
                        }
                        let a = px[3] as f64;
                        let value = a + (weight - a) * amount;
                        let was = previous * a / 255.;
                        let premul = was + (color - was) * amount;
                        px[channel] = if value > 1e-3 {
                            byte(premul * 255. / value)
                        } else {
                            0
                        };
                        // The three colors all need the original alpha.
                        if channel == 2 {
                            px[3] = byte(value);
                        }
                    }
                }
            }
            true
        })
    })
}
