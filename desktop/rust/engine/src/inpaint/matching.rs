use super::{Level, Match, Rng, STRUCTURE, Votes};

impl Level {
    // Use fixed-size inner loops for the common 7x7 patch. Each partial
    // distance is a lower bound, so reject bad candidates as soon as possible.
    #[inline]
    fn distance<const SIDE: usize>(&self, t: usize, q: usize, mirror: bool, limit: f64) -> f64 {
        let side = if SIDE == 0 { self.half * 2 + 1 } else { SIDE };
        let start = (side / 2) * (self.w + 1);
        let mut d = 0.;
        let sign = if mirror { -1. } else { 1. };
        for y in 0..side {
            let i = t - start + y * self.w;
            let j = q - start + y * self.w;
            let a = &self.rgb[i..i + side];
            let b = &self.rgb[j..j + side];
            let u = &self.grad[i..i + side];
            let v = &self.grad[j..j + side];
            let confidence = &self.conf[i..i + side];
            for x in 0..side {
                let sx = if mirror { side - 1 - x } else { x };
                let r = f64::from(a[x][0]) - f64::from(b[sx][0]);
                let g = f64::from(a[x][1]) - f64::from(b[sx][1]);
                let b = f64::from(a[x][2]) - f64::from(b[sx][2]);
                let dx = f64::from(u[x][0]) - sign * f64::from(v[sx][0]);
                let dy = f64::from(u[x][1]) - f64::from(v[sx][1]);
                let p = r * r + g * g + b * b + STRUCTURE * dx * dx + STRUCTURE * dy * dy;
                d += p * f64::from(confidence[x]);
            }
            if d >= limit {
                break;
            }
        }
        d
    }
    #[inline]
    fn try_patch(&self, t: usize, best: &mut Match, x: i32, y: i32, mirror: bool, loose: bool) {
        if x as usize >= self.w || y as usize >= self.h {
            return;
        }
        let q = y as usize * self.w + x as usize;
        if self.valid[q] == 0 || (best.x == x && best.y == y && best.mirror == mirror) {
            return;
        }
        let limit = f64::from(best.d) * if loose { 1. } else { 0.97 };
        let d = if self.half == 3 {
            self.distance::<7>(t, q, mirror, limit)
        } else {
            self.distance::<0>(t, q, mirror, limit)
        };
        if d < limit || (loose && d == limit && d.is_finite()) {
            *best = Match {
                x,
                y,
                mirror,
                d: d as f32,
            };
        }
    }

    fn random_patch(&self, t: usize, best: &mut Match, mirror: bool, rng: &mut Rng) {
        let q = self.sources[rng.index(self.sources.len())] as usize;
        self.try_patch(
            t,
            best,
            (q % self.w) as i32,
            (q / self.w) as i32,
            mirror && rng.draw() < 0.5,
            false,
        );
    }

    pub(super) fn initialize(&mut self, rng: &mut Rng, mirror: bool) {
        for &idx in &self.band {
            let t = idx as usize;
            let mut item = self.nearest[t];
            if item.x >= 0 {
                let q = item.y as usize * self.w + item.x as usize;
                item.d = self.distance::<0>(t, q, item.mirror, f64::INFINITY) as f32;
            } else {
                for _ in 0..3 {
                    self.random_patch(t, &mut item, mirror, rng);
                    if item.x >= 0 {
                        break;
                    }
                }
            }
            self.nearest[t] = item;
        }
    }
    pub(super) fn search(&mut self, forward: bool, radius: i32, mirror: bool, rng: &mut Rng) {
        let step = if forward { 1 } else { -1 };
        for n in 0..self.band.len() {
            let t = self.band[if forward { n } else { self.band.len() - 1 - n }] as usize;
            let mut item = self.nearest[t];
            let a = self.nearest[if forward { t - 1 } else { t + 1 }];
            let b = self.nearest[if forward { t - self.w } else { t + self.w }];
            if a.x >= 0 {
                self.try_patch(
                    t,
                    &mut item,
                    a.x + if a.mirror { -step } else { step },
                    a.y,
                    a.mirror,
                    true,
                );
            }
            if b.x >= 0 {
                self.try_patch(t, &mut item, b.x, b.y + step, b.mirror, true);
            }
            if item.x < 0 {
                self.random_patch(t, &mut item, mirror, rng);
                if item.x < 0 {
                    continue;
                }
            }
            let center = item;
            let mut r = radius;
            while r > 0 {
                let qx = center.x + rng.offset(r);
                let qy = center.y + rng.offset(r);
                self.try_patch(
                    t,
                    &mut item,
                    qx,
                    qy,
                    center.mirror ^ (mirror && rng.draw() < 0.5),
                    false,
                );
                r /= 2;
            }
            self.nearest[t] = item;
        }
    }

    pub(super) fn vote(&mut self, sharpness: f64) -> Option<Votes> {
        let r = self.half;
        let edge = 2 * r + 1;
        let mut trust = vec![0f32; self.band.len()];
        let mut mean = 0.;
        let mut count = 0;
        for (&idx, item) in self.band.iter().zip(&mut trust) {
            let t = idx as usize;
            let matched = self.nearest[t];
            if matched.x < 0 {
                continue;
            }
            let mut sum = 0.;
            for y in 0..edge {
                let start = t - r * (self.w + 1) + y * self.w;
                for &v in &self.conf[start..start + edge] {
                    sum += f64::from(v);
                }
            }
            *item = (sum / (edge * edge) as f64) as f32;
            mean += f64::from(matched.d) / f64::from(*item);
            count += 1;
        }
        if count == 0 {
            return None;
        }
        let sigma = (mean / f64::from(count) * sharpness).max(1.);
        let n = self.w * self.h;
        let mut acc = vec![[0f32; 3]; n];
        let mut weight = vec![0f32; n];
        let mut sure = vec![0f32; n];
        for (&idx, confidence) in self.band.iter().zip(trust) {
            let t = idx as usize;
            let m = self.nearest[t];
            if m.x < 0 {
                continue;
            }
            let freq = f64::from(confidence);
            let scale = 1e-6f64.max((-f64::from(m.d) / freq / sigma).exp()) * freq;
            let q = m.y as usize * self.w + m.x as usize;
            for y in 0..edge {
                let dest = t - r * (self.w + 1) + y * self.w;
                let src = q - r * (self.w + 1) + y * self.w;
                for x in 0..edge {
                    let i = dest + x;
                    let j = src + if m.mirror { edge - x - 1 } else { x };
                    for (dst, s) in acc[i].iter_mut().zip(self.rgb[j]) {
                        *dst = (f64::from(*dst) + scale * f64::from(s)) as f32;
                    }
                    weight[i] = (f64::from(weight[i]) + scale) as f32;
                    sure[i] = (f64::from(sure[i]) + scale * freq) as f32;
                }
            }
        }
        for i in 0..n {
            if self.hole[i] != 0 && weight[i] != 0. {
                self.rgb[i] = acc[i].map(|v| v / weight[i]);
                self.conf[i] = 1f32.min(sure[i] / weight[i]);
            }
        }
        Some(Votes { acc, weight })
    }
}
