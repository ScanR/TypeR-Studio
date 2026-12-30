use super::{Balloon, Color, Path, Point, Render, byte, wrap};

struct Projection {
    k: usize,
    t: f64,
    d: f64,
    origin: Point,
}
impl Path<'_> {
    fn project(&self, k: usize, x: f64, y: f64) -> Projection {
        let mut nearest = Projection {
            k,
            t: 0.,
            d: 1e20,
            origin: [0.; 2],
        };
        for a in [self.previous(k), k] {
            let b = self.next(a);
            let u = self.x[b] - self.x[a];
            let v = self.y[b] - self.y[a];
            let norm = u * u + v * v;
            let len = if norm == 0. { 1e-9 } else { norm };
            let t = (((x - self.x[a]) * u + (y - self.y[a]) * v) / len).clamp(0., 1.);
            let px = self.x[a] + u * t;
            let py = self.y[a] + v * t;
            let d = (x - px) * (x - px) + (y - py) * (y - py);
            if d < nearest.d {
                nearest = Projection {
                    k: a,
                    t,
                    d,
                    origin: [px, py],
                };
            }
        }
        nearest
    }

    fn source_index(&self, p: &Projection) -> f64 {
        let a = p.k;
        let b = self.next(a);
        let n = self.old_angle.len() as f64;
        let sa = self.src[a];
        let sb = self.src[b];
        let mut ds = sb - sa;
        if ds > n * 0.5 {
            ds -= n;
        }
        if ds < -n * 0.5 {
            ds += n;
        }
        if ds.abs() <= 4. {
            ((sa + ds * p.t) % n + n) % n
        } else if p.t < 0.5 {
            sa
        } else {
            sb
        }
    }
    fn trace(&self, p: &Projection, x: f64, y: f64) -> (Point, Point, f64) {
        let a = p.k;
        let b = self.next(a);
        let angle = self.angle[a] + wrap(self.angle[b] - self.angle[a]) * p.t + self.flip();
        let s = self.source_index(p);
        let (point, old) = self.old_at(s);
        let (sin, cos) = (old - angle).sin_cos();
        let dx = x - p.origin[0];
        let dy = y - p.origin[1];
        (
            [
                point[0] + dx * cos - dy * sin,
                point[1] + dx * sin + dy * cos,
            ],
            point,
            old,
        )
    }
}
impl Balloon<'_> {
    fn background(&self, point: Point, angle: f64) -> Color {
        if self.plain {
            return self.outside;
        }
        let (dx, cos) = angle.sin_cos();
        let dy = -cos;
        let mut sum = [0.; 3];
        let mut d = self.line + 2.;
        for _ in 0..3 {
            for t in [-1.5, 0., 1.5] {
                let c = self.sample([point[0] + dx * d - dy * t, point[1] + dy * d + dx * t]);
                for i in 0..3 {
                    sum[i] += c[i];
                }
            }
            d += 1.5;
        }
        sum.map(|v| v / 9.)
    }
    fn unmatte(&self, c: &mut Color, dist: f64, point: Point, angle: f64, corner: bool) -> f64 {
        if dist <= self.line - 0.5 {
            return 1.;
        }
        if self.halo || self.stroke <= 0.8 {
            return (self.edge + 0.5 - dist).clamp(0., 1.);
        }
        let bg = self.background(point, angle);
        let [dr, dg, db] = [
            self.ink[0] - bg[0],
            self.ink[1] - bg[1],
            self.ink[2] - bg[2],
        ];
        let span = dr * dr + dg * dg + db * db;
        if span <= 900. {
            return (self.edge + 0.5 - dist).clamp(0., 1.);
        }
        let ink = ((c[0] - bg[0]) * dr + (c[1] - bg[1]) * dg + (c[2] - bg[2]) * db) / span;
        let mut alpha = ink.clamp(0., 1.) * (self.band - dist).clamp(0., 1.);
        if corner {
            alpha = alpha.min((self.line + 0.5 - dist).clamp(0., 1.));
        }
        if alpha > 0.004 {
            for i in 0..3 {
                c[i] = ((c[i] - (1. - alpha) * bg[i]) / alpha).clamp(0., 255.);
            }
        }
        alpha
    }
}
struct Corner {
    d: f64,
    sample: Point,
    origin: Point,
    angle: f64,
    other: Option<(Color, f64)>,
}
impl Render<'_> {
    // At a sharp point, continue both sides to their intersection. Near
    // the bisector average the two profiles so there is no visible seam.
    fn corner(&self, k: usize, x: f64, y: f64, d: f64) -> Option<Corner> {
        let p = &self.shape;
        let b = &self.model;
        if !b.spike.is_empty() {
            let gap = (p.src[k] - b.anchor as f64).abs();
            if gap.min(p.old_angle.len() as f64 - gap) <= 16. {
                return None;
            }
        }
        let u = (k + p.count - 7) % p.count;
        let v = (k + 8) % p.count;
        let height = |i: usize| {
            let (sin, cos) = (p.angle[i] + p.flip()).sin_cos();
            (x - p.x[i]) * sin - (y - p.y[i]) * cos
        };
        let (hu, hv) = (height(u), height(v));
        let h = hu.max(hv);
        if h >= d - 0.3 {
            return None;
        }
        let (i, j) = if hu >= hv { (u, v) } else { (v, u) };
        let normal = |i: usize, t: f64| {
            let (o, a) = p.old_at(p.src[i]);
            let (sin, cos) = a.sin_cos();
            ([o[0] + sin * t, o[1] - cos * t], o, a)
        };
        let (sample, origin, angle) = normal(i, h);
        let diff = (hu - hv).abs();
        let other =
            (diff < 2.).then(|| (self.model.sample(normal(j, hu.min(hv)).0), 0.5 - diff / 4.));
        Some(Corner {
            d: h,
            sample,
            origin,
            angle,
            other,
        })
    }
    pub(super) fn outline(&mut self) {
        let f = &self.area;
        let p = &self.shape;
        let b = &self.model;
        for yy in 0..f.h {
            let y = yy as f64 + f.top + 0.5;
            for xx in 0..f.w {
                let i = yy * f.w + xx;
                let k = self.scratch.owner[i];
                let inside = self.scratch.inside[i] != 0;
                if k < 0 {
                    if inside {
                        self.canvas.interior.push(i as u32);
                    }
                    continue;
                }
                let x = xx as f64 + f.left + 0.5;
                let near = p.project(k as usize, x, y);
                let mut d = if inside {
                    -near.d.sqrt()
                } else {
                    near.d.sqrt()
                };
                if d < -b.inner {
                    self.canvas.interior.push(i as u32);
                    continue;
                }
                if d > b.band * 4.6 {
                    continue;
                }
                let known = (d as f32) <= -1.5;
                // The two sides converge at the centre of the ink. Interpolate
                // the offset from each root to keep the stroke continuous there.
                if let Some([start, length, mid, local]) = b.tail {
                    let n = p.old_angle.len() as f64;
                    let k = (p.source_index(&near) - start + 1. + n) % n;
                    if k <= length + 6. || k >= n - 5. {
                        let t = (k / mid)
                            .min((length + 1. - k) / (length + 1. - mid))
                            .max(0.);
                        let width = b.stroke + (local - b.stroke) * (t * 5.).min(1.);
                        let offset = d + width * 0.5 * t;
                        let mut mix = (offset + 0.5).clamp(0., 1.);
                        if b.double {
                            mix *= (b.stroke + 0.5 - offset)
                                .max(offset - (b.line - b.stroke) + 0.5)
                                .clamp(0., 1.);
                        }
                        if b.halo {
                            mix *= (b.line + width - b.stroke + 0.5 - offset).clamp(0., 1.);
                        }
                        for c in 0..3 {
                            self.dst[i][c] = byte(b.fill[c] + (b.ink[c] - b.fill[c]) * mix);
                        }
                        self.canvas.alpha[i] =
                            (b.edge + width - b.stroke + 0.5 - offset).clamp(0., 1.) as f32;
                        if !b.flat && inside && known && self.canvas.alpha[i] >= 1. {
                            self.canvas.known[i] = 1;
                        }
                        continue;
                    }
                }
                let miter = if d > 0. && (self.scratch.turn[near.k] as f64) > 0.45 {
                    self.corner(near.k, x, y, d)
                } else {
                    None
                };
                let sharp = miter.is_some();
                let (sample, origin, angle, blend) = if let Some(c) = miter {
                    d = c.d;
                    (c.sample, c.origin, c.angle, c.other)
                } else {
                    if d > b.band {
                        continue;
                    }
                    let (at, point, a) = p.trace(&near, x, y);
                    (at, point, a, None)
                };
                if d > b.band {
                    continue;
                }
                if d < -b.inner {
                    self.canvas.interior.push(i as u32);
                    continue;
                }
                if !b.spike.is_empty()
                    && d > 0.
                    && self.canvas.sprite[i] as f64 > 0.7
                    && b.spike_at(sample) >= 1.
                {
                    continue;
                }
                let mut color = b.sample(sample);
                if let Some((other, t)) = blend {
                    for i in 0..3 {
                        color[i] += (other[i] - color[i]) * t;
                    }
                }
                let alpha = b.unmatte(&mut color, d, origin, angle, sharp);
                if alpha <= 0. {
                    continue;
                }
                self.dst[i][..3].copy_from_slice(&color.map(byte));
                self.canvas.alpha[i] = alpha as f32;
                if !b.flat && inside && known && self.canvas.alpha[i] >= 1. {
                    self.canvas.known[i] = 1;
                }
            }
        }
    }

    pub(super) fn finish(&mut self, paper: &mut Vec<[f32; 3]>) -> i32 {
        let f = &self.area;
        let b = &self.model;
        let s = &mut self.canvas;
        let flat = b.fill.map(byte);
        if !b.flat && !s.interior.is_empty() {
            paper.resize(f.w * f.h, [0.; 3]);
            for (i, &known) in s.known.iter().enumerate() {
                if known != 0 {
                    paper[i] = std::array::from_fn(|c| self.dst[i][c] as f32);
                }
            }
            super::super::pyramid::fill(f.w, f.h, &s.known, paper);
        }
        for &idx in &s.interior {
            let i = idx as usize;
            let color = if b.flat {
                flat
            } else {
                paper[i].map(|v| byte(v as f64))
            };
            self.dst[i][..3].copy_from_slice(&color);
            s.alpha[i] = 1.;
        }
        if !b.spike.is_empty() {
            for (i, &tail) in s.sprite.iter().enumerate() {
                let tail = tail as f64;
                if tail <= 0.004 {
                    continue;
                }
                let prev = s.alpha[i] as f64;
                let alpha = tail + prev * (1. - tail);
                for k in 0..3 {
                    self.dst[i][k] = byte(
                        (b.ink[k] * tail + self.dst[i][k] as f64 * prev * (1. - tail)) / alpha,
                    );
                }
                s.alpha[i] = alpha as f32;
            }
        }
        let (x0, y0) = (
            (f.left - b.source.left) as isize,
            (f.top - b.source.top) as isize,
        );
        let mut gaps = 0;
        s.gap.fill(0);
        for y in 0..f.h {
            let sy = (y as isize + y0) as usize;
            for x in 0..f.w {
                let sx = (x as isize + x0) as usize;
                let i = y * f.w + x;
                let a = s.alpha[i] as f64;
                s.covered[i] = u8::from(a > 0.);
                self.dst[i][3] = (a * 255.).round() as u8;
                if a >= 0.999 || b.cleared || sx >= b.source.w || sy >= b.source.h {
                    continue;
                }
                let from = sy * b.source.w + sx;
                if b.footprint[from] == 0 {
                    continue;
                }
                if b.paint {
                    let bg = if b.under.is_empty() {
                        b.outside
                    } else {
                        b.under[from].map(f64::from)
                    };
                    for (dst, base) in self.dst[i][..3].iter_mut().zip(bg) {
                        *dst = byte(*dst as f64 * a + base * (1. - a));
                    }
                    self.dst[i][3] = 255;
                } else if a < 0.5 {
                    s.gap[i] = 1;
                    gaps += 1;
                }
            }
        }
        gaps
    }
}
