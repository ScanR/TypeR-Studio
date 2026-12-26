//! Photoshop's Lab (D50) selection grid. Source components are linearised
//! once at single precision, then the conversion and thresholds use f64.
pub(super) type Lab = [f64; 3];
pub(super) struct ColorSpace {
    linear: [f64; 256],
    root: Vec<f64>,
}
const RES: usize = 8192;
const KNEE: f64 = 0.008856;

impl Default for ColorSpace {
    fn default() -> Self {
        Self {
            linear: std::array::from_fn(|i| {
                let v = i as f64 / 255.;
                let c = if v <= 0.04045 {
                    v / 12.92
                } else {
                    ((v + 0.055) / 1.055).powf(2.4)
                };
                f64::from(c as f32)
            }),
            root: (0..=RES + 1)
                .map(|i| (i as f64 / RES as f64).cbrt())
                .collect(),
        }
    }
}

#[inline]
fn exact(t: f64) -> f64 {
    if t > KNEE {
        t.cbrt()
    } else {
        7.787 * t + 16. / 116.
    }
}

#[inline]
fn encoded(x: f64, y: f64, z: f64) -> Lab {
    [(116. * y - 16.) * 2.55, 500. * (x - y), 200. * (y - z)]
}

#[inline]
fn grid(p: Lab) -> Lab {
    let v = p.map(|x| (x + 0.5).floor());
    [v[0] / 2.55, v[1], v[2]]
}

impl ColorSpace {
    // At t >= 0.008856, linear interpolation errs by at most 1.2e-6.
    // One Newton step leaves < 7.1e-12 per component. Recompute ties
    // directly rather than letting an approximation change a grid cell.
    #[inline]
    fn fast_root(&self, t: f64) -> f64 {
        if t <= KNEE {
            return 7.787 * t + 16. / 116.;
        }
        let u = t * RES as f64;
        let i = u as usize;
        let v = self.root[i] + (self.root[i + 1] - self.root[i]) * (u - i as f64);
        (2. * v + t / (v * v)) * (1. / 3.)
    }
    #[inline]
    fn xyz(&self, r: u8, g: u8, b: u8) -> Lab {
        let r = self.linear[r as usize];
        let g = self.linear[g as usize];
        let b = self.linear[b as usize];
        [
            (0.4360747 * r + 0.3850649 * g + 0.1430804 * b) / 0.96422,
            0.2225045 * r + 0.7168786 * g + 0.0606169 * b,
            (0.0139322 * r + 0.0971045 * g + 0.7141733 * b) / 0.82521,
        ]
    }
    #[inline]
    pub(super) fn lab(&self, r: u8, g: u8, b: u8) -> Lab {
        let [x, y, z] = self.xyz(r, g, b);
        let mut v = encoded(self.fast_root(x), self.fast_root(y), self.fast_root(z));
        if v.iter().any(|a| (a - a.floor() - 0.5).abs() < 2e-8) {
            v = encoded(exact(x), exact(y), exact(z));
        }
        grid(v)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn lab_matches_direct_conversion() {
        let space = ColorSpace::default();
        for r in 0..=255u8 {
            for g in 0..=255u8 {
                for b in (0..=255u8).step_by(if cfg!(debug_assertions) { 47 } else { 1 }) {
                    let [x, y, z] = space.xyz(r, g, b);
                    assert_eq!(
                        space.lab(r, g, b),
                        grid(encoded(exact(x), exact(y), exact(z)))
                    );
                }
            }
        }
    }
    #[test]
    fn near_neutral_and_end_points() {
        let cs = ColorSpace::default();
        for v in 0..=255 {
            let [l, a, b] = cs.lab(v, v, v);
            assert!((0.0..=100.00001).contains(&l));
            assert_eq!(a, 0.);
            assert_eq!(b, 0.);
        }
    }
}
