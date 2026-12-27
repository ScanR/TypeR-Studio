//! Layer compositing with the same rounding as ImageData (Uint8ClampedArray).
#[derive(Default)]
pub struct Surface {
    pub under: Vec<[u8; 4]>,
    pub selection: Vec<u8>,
}
fn byte(x: f64) -> u8 {
    x.round_ties_even() as u8
}
fn mix(mode: u32, b: f64, s: f64) -> f64 {
    match mode {
        4 => b * s,
        5 => b + s - b * s,
        6 => {
            if b <= 0.5 {
                2. * b * s
            } else {
                1. - 2. * (1. - b) * (1. - s)
            }
        }
        7 => b.min(s),
        8 => b.max(s),
        9 => {
            if b <= 0. {
                0.
            } else if s >= 1. {
                1.
            } else {
                (b / (1. - s)).min(1.)
            }
        }
        10 => {
            if b >= 1. {
                1.
            } else if s <= 0. {
                0.
            } else {
                1. - ((1. - b) / s).min(1.)
            }
        }
        11 => (b + s).min(1.),
        12 => (b + s - 1.).max(0.),
        13 => (b - s).max(0.),
        14 => {
            if s <= 0.5 {
                2. * b * s
            } else {
                1. - 2. * (1. - b) * (1. - s)
            }
        }
        15 => (b - s).abs(),
        16 => b + s - 2. * b * s,
        _ => s,
    }
}
fn luminance(rgb: [f64; 3]) -> f64 {
    rgb[0] * 0.299 + rgb[1] * 0.587 + rgb[2] * 0.114
}
impl Surface {
    #[allow(clippy::too_many_arguments)]
    pub fn apply(
        &mut self,
        paint: &[[f32; 4]],
        mode: u32,
        lock: bool,
        masked: bool,
        gray: f64,
        opacity: f64,
        selected: bool,
        tone: Option<bool>,
    ) -> *const u8 {
        if paint.len() != self.under.len() || (selected && paint.len() != self.selection.len()) {
            return std::ptr::null();
        }
        for (i, (dest, &p)) in self.under.iter_mut().zip(paint).enumerate() {
            let [r, g, b, mut a] = p.map(f64::from);
            if a <= 0. || selected && self.selection[i] == 0 {
                continue;
            }
            let [br, bg, bb, alpha] = dest.map(f64::from);
            if masked {
                let target = if tone == Some(true) {
                    luminance([r, g, b]).round().clamp(0., 255.)
                } else if mode == 1 {
                    255. - gray
                } else {
                    gray
                };
                let t = if mode == 2 { a * opacity } else { a };
                *dest = [0, 0, 0, byte(alpha + (target - alpha) * t)];
                continue;
            }
            if mode == 1 {
                if !lock {
                    dest[3] = byte(alpha * (1. - a));
                }
                continue;
            }
            let mut rgb = [r, g, b];
            let base = [br, bg, bb];
            if lock {
                for j in 0..3 {
                    dest[j] = byte(base[j] + (rgb[j] - base[j]) * a);
                }
                continue;
            }
            if tone == Some(false) && base == rgb {
                dest[3] = byte(alpha.max(a * 255.));
                continue;
            }
            let da = alpha / 255.;
            if mode == 3
                && a <= da
                && a * (1. - luminance(rgb) / 255.) <= da * (1. - luminance(base) / 255.)
            {
                continue;
            }
            if mode == 2 && da <= opacity * 1.001 {
                let sa = opacity * a;
                let keep = da * (1. - a);
                let total = sa + keep;
                for j in 0..3 {
                    dest[j] = byte((rgb[j] * sa + base[j] * keep) / total);
                }
                dest[3] = byte(total * 255.);
                continue;
            }
            if mode == 2 {
                a *= opacity;
            }
            if mode >= 4 && da > 0. {
                for j in 0..3 {
                    rgb[j] =
                        (1. - da) * rgb[j] + da * 255. * mix(mode, base[j] / 255., rgb[j] / 255.);
                }
            }
            let keep = da * (1. - a);
            let total = a + keep;
            for j in 0..3 {
                dest[j] = byte((rgb[j] * a + base[j] * keep) / total);
            }
            dest[3] = byte(total * 255.);
        }
        self.under.as_ptr().cast()
    }
}
