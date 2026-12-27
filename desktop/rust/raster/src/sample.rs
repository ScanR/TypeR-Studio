//! Pre-multiplied tip levels. Interpolation includes coverage beyond the outer edge.
type Ink = [f64; 4];
pub struct Level {
    pub w: usize,
    pub h: usize,
    pub channels: usize,
    pub data: Vec<u8>,
}
impl Level {
    pub fn new(w: usize, h: usize, channels: usize) -> Option<Self> {
        if !matches!(channels, 0 | 1 | 3) {
            return None;
        }
        let n = crate::area(w, h)?;
        Some(Self {
            w,
            h,
            channels,
            data: vec![0; n * (1 + channels)],
        })
    }
    pub fn pyramid(mut self) -> Vec<Self> {
        // Premultiply once before downsampling. Ignoring the last row or
        // column of an odd plane is intentional, including the alpha plane.
        let (a, ink) = self.data.split_at_mut(self.w * self.h);
        if self.channels != 0 {
            for (pixel, &opacity) in ink.chunks_exact_mut(self.channels).zip(a.iter()) {
                for v in pixel {
                    *v = ((u16::from(*v) * u16::from(opacity) + 127) / 255) as u8;
                }
            }
        }
        let mut levels = vec![self];
        while let Some(prev) = levels.last().filter(|p| p.w > 2 && p.h > 2) {
            let mut small = Self::new(prev.w / 2, prev.h / 2, prev.channels).unwrap();
            let (src, colors) = prev.data.split_at(prev.w * prev.h);
            let (dst, out) = small.data.split_at_mut(small.w * small.h);
            let halve = |src: &[u8], dst: &mut [u8], n: usize| {
                let stride = prev.w * n;
                for y in 0..small.h {
                    for x in 0..small.w {
                        for c in 0..n {
                            let i = (2 * y * prev.w + 2 * x) * n + c;
                            let sum = u16::from(src[i])
                                + u16::from(src[i + n])
                                + u16::from(src[i + stride])
                                + u16::from(src[i + stride + n]);
                            dst[(y * small.w + x) * n + c] = ((sum + 2) >> 2) as u8;
                        }
                    }
                }
            };
            halve(src, dst, 1);
            if small.channels != 0 {
                halve(colors, out, small.channels);
            }
            levels.push(small);
        }
        levels
    }
    pub fn luminance(
        &self,
        brightness: f64,
        contrast: f64,
        emphasize: bool,
        invert: bool,
    ) -> Vec<f32> {
        let (a, ink) = self.data.split_at(self.w * self.h);
        a.iter()
            .enumerate()
            .map(|(i, &opacity)| {
                let lum = match self.channels {
                    1 => f64::from(ink[i]) / 255.,
                    3 => {
                        (0.299 * f64::from(ink[i * 3])
                            + 0.587 * f64::from(ink[i * 3 + 1])
                            + 0.114 * f64::from(ink[i * 3 + 2]))
                            / 255.
                    }
                    _ => 0.,
                };
                let lum = (lum + brightness).clamp(0., 1.);
                let lum = (0.5 + (lum - 0.5) * (1. + contrast)).clamp(0., 1.);
                let mut value = (1. - lum) * (f64::from(opacity) / 255.);
                if emphasize {
                    value = (0.5 + (value - 0.5) * 2.).clamp(0., 1.);
                }
                if invert {
                    value = 1. - value;
                }
                value as f32
            })
            .collect()
    }
    fn pixel(&self, x: i32, y: i32) -> Ink {
        if x < 0 || y < 0 || x as usize >= self.w || y as usize >= self.h {
            return [0.; 4];
        }
        let at = y as usize * self.w + x as usize;
        let mut out = [f64::from(self.data[at]), 0., 0., 0.];
        let offset = self.w * self.h + at * self.channels;
        for (c, dst) in out[1..1 + self.channels].iter_mut().enumerate() {
            *dst = f64::from(self.data[offset + c]);
        }
        out
    }
    pub fn sample(&self, x: f64, y: f64, hard: bool) -> Ink {
        let mut out = if hard {
            self.pixel((x + 0.5).floor() as i32, (y + 0.5).floor() as i32)
        } else {
            if x <= -1. || y <= -1. || x >= self.w as f64 || y >= self.h as f64 {
                return [0.; 4];
            }
            let (ix, iy) = (x.floor() as i32, y.floor() as i32);
            let (fx, fy) = (x - f64::from(ix), y - f64::from(iy));
            let (p, q, r, t) = (
                self.pixel(ix, iy),
                self.pixel(ix + 1, iy),
                self.pixel(ix, iy + 1),
                self.pixel(ix + 1, iy + 1),
            );
            let (a, b, c, d) = (
                (1. - fx) * (1. - fy),
                fx * (1. - fy),
                (1. - fx) * fy,
                fx * fy,
            );
            std::array::from_fn(|i| p[i] * a + q[i] * b + r[i] * c + t[i] * d)
        };
        let alpha = out[0];
        if alpha > 0. {
            out[0] = alpha / 255.;
            let scale = if self.channels == 3 { 255. } else { 1. };
            for color in &mut out[1..1 + self.channels] {
                *color = *color / alpha * scale;
            }
        }
        out
    }
}
pub struct Paper {
    pub width: usize,
    pub height: usize,
    pub scale: f64,
    pub cos: f64,
    pub sin: f64,
    pub density: f64,
    pub mode: u32,
    pub per_dab: bool,
    pub light: Vec<f32>,
}
impl Paper {
    pub fn tint(&self, a: f64, x: f64, y: f64, density: f64) -> f64 {
        let u = ((x * self.cos + y * self.sin) / self.scale).floor() as i64;
        let v = ((-x * self.sin + y * self.cos) / self.scale).floor() as i64;
        let i = u.rem_euclid(self.width as i64) as usize
            + v.rem_euclid(self.height as i64) as usize * self.width;
        let pass = 1. - density * (1. - f64::from(self.light[i]));
        match self.mode {
            1 => (a - (1. - pass)).max(0.),
            2 => a.min(pass),
            _ => a * pass,
        }
    }
}
