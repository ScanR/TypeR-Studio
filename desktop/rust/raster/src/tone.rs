//! A sampled screentone in page coordinates. Uniform fills and brush dabs
//! use the measured radial profile. A gradient samples nine subpixels at
//! the boundary of each dot to preserve ink on a fine grid.
const HEADER: usize = 14;
const N: usize = HEADER + 72;
pub struct Tone {
    values: [f64; N],
    pub background: bool,
    offsets: [[f64; 2]; 9],
}
fn radius(a: f64, b: f64) -> f64 {
    // Either nearest integer gives the same squared distance at a tie.
    let x = a - a.round_ties_even();
    let y = b - b.round_ties_even();
    (x * x + y * y).sqrt()
}
impl Tone {
    pub fn from(args: &[f64; N], background: bool) -> Option<Self> {
        if args.iter().any(|v| !v.is_finite()) || args[6] <= 0. {
            return None;
        }
        let offsets = std::array::from_fn(|k| {
            let x = (k % 3) as f64 - 1.;
            let y = (k / 3) as f64 - 1.;
            [
                (args[0] * x + args[1] * y) / 3.,
                (args[3] * x + args[4] * y) / 3.,
            ]
        });
        Some(Self {
            values: *args,
            background,
            offsets,
        })
    }
    #[inline]
    fn ab(&self, x: f64, y: f64) -> (f64, f64) {
        let s = &self.values;
        (s[0] * x + s[1] * y + s[2], s[3] * x + s[4] * y + s[5])
    }
    #[inline]
    pub fn ink(&self, x: f64, y: f64) -> f64 {
        let (a, b) = self.ab(x, y);
        let t = 100. * radius(a, b);
        let i = (t as usize).min(70);
        let data = &self.values[HEADER..];
        data[i] + (data[i + 1] - data[i]) * (t - i as f64)
    }
    fn gradient(&self, x: f64, y: f64) -> f64 {
        let s = &self.values;
        let density = (x - s[7]) * s[9] + (y - s[8]) * s[10];
        if density <= 0. {
            return 0.;
        }
        if density >= 1. {
            return 1.;
        }
        let (a, b) = self.ab(x, y);
        let r = radius(a, b);
        let pitch = s[6];
        let soft = 1. / (3. * pitch);
        let rad = density * (std::f64::consts::FRAC_1_SQRT_2 + soft) - soft / 2.;
        if r > rad + 0.9 / pitch {
            return 0.;
        }
        if r < rad - 0.9 / pitch {
            return 1.;
        }
        // Use the rounded distance four times on each pair of offsets.
        // The middle sample is already available. Accumulate in the exact
        // spatial order of the scalar renderer, including halfway pixels.
        let center = (0.5 + (rad - r) / soft).clamp(0., 1.);
        #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
        {
            use core::arch::wasm32::*;
            let pair = |left: usize, right: usize| {
                let [ax, bx] = self.offsets[left];
                let [ay, by] = self.offsets[right];
                let u = f64x2_add(f64x2_splat(a), f64x2(ax, ay));
                let v = f64x2_add(f64x2_splat(b), f64x2(bx, by));
                let u = f64x2_sub(u, f64x2_nearest(u));
                let v = f64x2_sub(v, f64x2_nearest(v));
                let d = f64x2_sqrt(f64x2_add(f64x2_mul(u, u), f64x2_mul(v, v)));
                let x = f64x2_add(
                    f64x2_splat(0.5),
                    f64x2_div(f64x2_sub(f64x2_splat(rad), d), f64x2_splat(soft)),
                );
                f64x2_pmax(f64x2_splat(0.), f64x2_pmin(f64x2_splat(1.), x))
            };
            let add = |total: f64, p: v128| {
                total + f64x2_extract_lane::<0>(p) + f64x2_extract_lane::<1>(p)
            };
            let first = add(add(0., pair(0, 1)), pair(2, 3));
            add(add(first + center, pair(5, 6)), pair(7, 8)) / 9.
        }
        #[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
        {
            let mut sum = 0.;
            for (i, [da, db]) in self.offsets.iter().enumerate() {
                sum += if i == 4 {
                    center
                } else {
                    let d = radius(a + da, b + db);
                    (0.5 + (rad - d) / soft).clamp(0., 1.)
                };
            }
            sum / 9.
        }
    }
}
thread_local! {static SETTINGS:std::cell::RefCell<[f64;N]>=const{std::cell::RefCell::new([0.;N])};}
#[unsafe(no_mangle)]
pub extern "C" fn tone_input() -> *mut f64 {
    SETTINGS.with_borrow_mut(|s| s.as_mut_ptr())
}
#[unsafe(no_mangle)]
pub extern "C" fn tone_brush(background: u32) -> u32 {
    crate::with(|s| {
        s.brush.tone = SETTINGS.with_borrow(|params| Tone::from(params, background != 0));
        u32::from(s.brush.tone.is_some())
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn tone_strip(w: usize, h: usize, left: f64, top: f64, gradient: u32) -> *const u8 {
    let Some(n) = crate::area(w, h) else {
        return std::ptr::null();
    };
    if n > 4 * 1024 * 1024 || !left.is_finite() || !top.is_finite() {
        return std::ptr::null();
    }
    let Some(tone) = SETTINGS.with_borrow(|params| Tone::from(params, false)) else {
        return std::ptr::null();
    };
    let [r, g, b] = std::array::from_fn(|c| tone.values[c + 11].round_ties_even() as u8);
    crate::pixels::with(|p| {
        p.dst.resize(n, [0; 4]);
        for (dy, row) in p.dst.chunks_exact_mut(w).enumerate() {
            let y = top + dy as f64;
            for (dx, pixel) in row.iter_mut().enumerate() {
                let x = left + dx as f64;
                let ink = if gradient == 0 {
                    tone.ink(x, y)
                } else {
                    tone.gradient(x, y)
                };
                *pixel = [r, g, b, (ink * 255.).round_ties_even() as u8];
            }
        }
        p.dst.as_ptr().cast()
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_subpixel_coverage_even_across_negative_tiles() {
        for pitch in [1.73, 2., 4.35, 8.2, 15., 51.25] {
            let angle = 0.712_3_f64;
            let (c, s) = (angle.cos() / pitch, angle.sin() / pitch);
            let mut params = [0.; N];
            params[..11]
                .copy_from_slice(&[c, -s, 0.5, s, c, -2.5, pitch, -100., -200., 0.002, 0.001]);
            let ink = Tone::from(&params, false).unwrap();
            for y in (-168..187).step_by(7) {
                for x in (-137..206).step_by(3) {
                    let (x, y) = (f64::from(x), f64::from(y));
                    let density = (x + 100.) * 0.002 + (y + 200.) * 0.001;
                    let soft = 1. / (3. * pitch);
                    let rad = density * (std::f64::consts::FRAC_1_SQRT_2 + soft) - soft / 2.;
                    let mut sum = 0.;
                    let (a, b) = ink.ab(x, y);
                    for j in -1..=1 {
                        for i in -1..=1 {
                            let u = a + (c * f64::from(i) - s * f64::from(j)) / 3.;
                            let v = b + (s * f64::from(i) + c * f64::from(j)) / 3.;
                            let d = ((u - u.round()).powi(2) + (v - v.round()).powi(2)).sqrt();
                            sum += (0.5 + (rad - d) / soft).clamp(0., 1.);
                        }
                    }
                    let expected = if density <= 0. {
                        0.
                    } else if density >= 1. {
                        1.
                    } else {
                        sum / 9.
                    };
                    assert_eq!(ink.gradient(x, y), expected);
                }
            }
        }
    }
}
