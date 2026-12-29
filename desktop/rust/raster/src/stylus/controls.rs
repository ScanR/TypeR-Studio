//! Clip Studio input curves, delay and reproducible fluctuations in each dab.
#[derive(Clone, Copy, Default)]
pub struct Sample {
    pub x: f64,
    pub y: f64,
    pub pressure: f64,
    pub time: f64,
    pub tilt: Option<f64>,
}
impl Sample {
    fn step(&mut self, point: Sample, t: f64) {
        self.x += (point.x - self.x) * t;
        self.y += (point.y - self.y) * t;
        self.pressure += (point.pressure - self.pressure) * t;
        self.tilt = point.tilt;
        self.time = point.time;
    }
}
#[derive(Default)]
pub struct Path {
    pointer: Option<Sample>,
    first: Sample,
    pen: Sample,
}
impl Path {
    fn advance(&mut self, to: Sample, ms: f64, delay: f64) {
        let t = ms / (ms + delay);
        self.first.step(to, t);
        self.pen.step(self.first, t);
    }
    pub fn feed(&mut self, to: Sample, delay: f64) -> Sample {
        if let Some(old) = self.pointer.filter(|_| delay > 0.) {
            let ms = if to.time > old.time {
                to.time - old.time
            } else {
                8.
            };
            if ms > 50. {
                self.advance(old, ms - 16., delay);
                self.advance(to, 16., delay);
            } else {
                self.advance(to, ms, delay);
            }
        } else {
            self.first = to;
            self.pen = to;
        }
        self.pointer = Some(to);
        self.pen
    }
    pub fn finish(&mut self) -> Option<Sample> {
        let target = self.pointer?;
        if self.pen.x == target.x && self.pen.y == target.y {
            return None;
        }
        self.pen = target;
        Some(target)
    }
}
#[derive(Default)]
pub struct Noise(pub u32);
impl Noise {
    pub fn next(&mut self) -> f64 {
        self.0 = self.0.wrapping_add(0x6d2b79f5);
        let mut v = (self.0 ^ (self.0 >> 15)).wrapping_mul(self.0 | 1);
        v ^= v.wrapping_add((v ^ (v >> 7)).wrapping_mul(v | 61));
        f64::from(v ^ (v >> 14)) / 4294967296.
    }
}
#[derive(Default)]
pub struct Pen {
    pub pressure: f64,
    pub tilt: Option<f64>,
    pub speed: f64,
    pub at: f64,
}
impl Pen {
    pub fn interpolate(&mut self, start: Sample, end: Sample, speed: f64, at: f64, t: f64) {
        self.pressure = start.pressure + (end.pressure - start.pressure) * t;
        self.tilt = start.tilt.zip(end.tilt).map(|(a, b)| a + (b - a) * t);
        self.speed += (speed - self.speed) * 0.2;
        self.at = at;
    }
}

fn table(points: &[f64]) -> Box<[f32; 257]> {
    let mut knots: Vec<_> = points
        .as_chunks::<2>()
        .0
        .iter()
        .map(|p| [p[0], p[1]])
        .collect();
    knots.sort_by(|a, b| a[0].total_cmp(&b[0]));
    let samples = if knots.len() == 2 {
        knots
    } else {
        let mut list = Vec::with_capacity((knots.len() - 2) * 25);
        let mid = |a: [f64; 2], b: [f64; 2]| [(a[0] + b[0]) / 2., (a[1] + b[1]) / 2.];
        for i in 1..knots.len() - 1 {
            let p = knots[i];
            let a = if i == 1 {
                knots[0]
            } else {
                mid(knots[i - 1], p)
            };
            let b = if i + 2 == knots.len() {
                knots[i + 1]
            } else {
                mid(p, knots[i + 1])
            };
            for j in 0..=24 {
                let t = j as f64 / 24.;
                let u = 1. - t;
                list.push(std::array::from_fn(|k| {
                    u * u * a[k] + 2. * u * t * p[k] + t * t * b[k]
                }));
            }
        }
        list
    };
    let mut out = Box::new([0f32; 257]);
    let mut k = 0;
    for (i, v) in out.iter_mut().enumerate() {
        let x = i as f64 / 256.;
        while k + 2 < samples.len() && samples[k + 1][0] < x {
            k += 1;
        }
        let (a, b) = (samples[k], samples[k + 1]);
        let t = if b[0] > a[0] {
            ((x - a[0]) / (b[0] - a[0])).clamp(0., 1.)
        } else if x >= b[0] {
            1.
        } else {
            0.
        };
        *v = (a[1] + (b[1] - a[1]) * t).clamp(0., 1.) as f32;
    }
    out
}
struct Input {
    min: f64,
    curve: Option<Box<[f32; 257]>>,
}
impl Input {
    #[inline]
    fn adjust(&self, x: f64, fall: bool) -> f64 {
        let i = (x.clamp(0., 1.) * 256. + 0.5).floor() as usize;
        let y = match self.curve.as_ref() {
            Some(t) => f64::from(t[i]),
            None if fall => 1. - i as f64 / 256.,
            None => i as f64 / 256.,
        };
        self.min + (1. - self.min) * y
    }
}
#[derive(Default)]
pub struct Motion {
    parts: [Option<Input>; 3],
    random: Option<f64>,
    target: Option<f64>,
}
impl Motion {
    pub fn decode(&mut self, src: &mut &[f64]) -> Option<()> {
        let (header, tail) = src.split_at_checked(3)?;
        *src = tail;
        let flags = header[0] as u32;
        self.target = (flags & 16 != 0).then_some(header[1]);
        self.random = (flags & 8 != 0).then_some(header[2]);
        for (i, part) in self.parts.iter_mut().enumerate() {
            if flags & (1 << i) == 0 {
                continue;
            }
            let (params, more) = src.split_at_checked(2)?;
            let n = params[1] as usize;
            if n > 8192 || n == 1 {
                return None;
            }
            let (points, tail) = more.split_at_checked(2 * n)?;
            *src = tail;
            *part = Some(Input {
                min: params[0],
                curve: (n > 0).then(|| table(points)),
            });
        }
        Some(())
    }
    #[inline]
    pub fn amount(&self, pen: &Pen, random: &mut Noise) -> f64 {
        let mut k = 1.;
        if let Some(pressure) = &self.parts[0] {
            k *= pressure.adjust(pen.pressure, false);
        }
        if let (Some(tilt), Some(t)) = (&self.parts[1], pen.tilt) {
            k *= tilt.adjust(t, false);
        }
        if let Some(velocity) = &self.parts[2] {
            k *= velocity.adjust(pen.speed, true);
        }
        if let Some(min) = self.random {
            k *= 1. - (1. - min) * random.next();
        }
        k
    }
    #[inline]
    pub fn value(
        &self,
        base: f64,
        pen: &Pen,
        random: &mut Noise,
        taper: &Taper,
        total: f64,
    ) -> f64 {
        let v = base * self.amount(pen, random);
        if let Some(min) = self.target {
            v * (min + (1. - min) * taper.weight(pen.at, total))
        } else {
            v
        }
    }
}
pub struct Taper {
    pub kind: u8,
    pub start: f64,
    pub end: f64,
}
impl Taper {
    #[inline]
    pub fn redraw(&self) -> bool {
        self.end > 0. || self.kind == 1
    }
    #[inline]
    fn weight(&self, at: f64, total: f64) -> f64 {
        if self.kind == 2 {
            return if self.end > 0. {
                1. - (at / self.end).clamp(0., 1.)
            } else {
                1.
            };
        }
        let (start, end) = if self.kind == 1 {
            (self.start * total, self.end * total)
        } else {
            (self.start, self.end)
        };
        let mut k = if start > 0. && at < start {
            at / start
        } else {
            1.
        };
        if end > 0. && total > 0. && total - at < end {
            k = k.min((total - at).max(0.) / end);
        }
        k
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn pause_and_release() {
        let mut path = Path::default();
        for (x, time, expected) in [(0., 1., 0.), (4., 11., 1.), (12., 77., 0.)] {
            let p = path.feed(
                Sample {
                    x,
                    time,
                    ..Sample::default()
                },
                10.,
            );
            if time <= 11. {
                assert_eq!(p.x, expected);
            } else {
                assert!(p.x < 8. && p.x > 6.);
            }
        }
        assert_eq!(path.finish().unwrap().x, 12.);
        assert!(path.finish().is_none());
    }
    #[test]
    fn piecewise_and_fade() {
        let simple = table(&[1., 0., 0., 1.]);
        assert_eq!(simple[0], 1.);
        assert_eq!(simple[256], 0.);
        let mid = table(&[0., 0., 0.5, 1., 1., 0.]);
        assert_eq!(mid[128], 0.5);
        let mut taper = Taper {
            kind: 1,
            start: 0.6,
            end: 0.8,
        };
        assert_eq!(taper.weight(20., 100.), 1. / 3.);
        assert_eq!(taper.weight(80., 100.), 0.25);
        taper.kind = 2;
        assert_eq!(taper.weight(2., 100.), 0.);
    }
}
