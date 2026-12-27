//! Recover the editable outline, stroke, background, speech tail and
//! repeating shape from the connected area under the pointer. The page
//! is already in memory from the region search, so copy just the cutout.
mod background;
mod ink;
mod path;
mod pattern;
mod shape;
mod spike;
mod tail;
use super::Workspace;
use crate::pixels::{self, Pixel};
use std::cell::RefCell;
use std::f64::consts::{PI, TAU};
type Point = [f64; 2];
fn wrap(mut angle: f64) -> f64 {
    while angle > PI {
        angle -= TAU;
    }
    while angle < -PI {
        angle += TAU;
    }
    angle
}
#[cfg(target_arch = "wasm32")]
#[link(wasm_import_module = "math")]
unsafe extern "C" {
    safe fn sin(v: f64) -> f64;
    safe fn cos(v: f64) -> f64;
    safe fn hypot(x: f64, y: f64) -> f64;
    safe fn atan2(y: f64, x: f64) -> f64;
    safe fn exp(v: f64) -> f64;
}
#[cfg(not(target_arch = "wasm32"))]
mod native {
    pub fn sin(v: f64) -> f64 {
        v.sin()
    }
    pub fn cos(v: f64) -> f64 {
        v.cos()
    }
    pub fn hypot(x: f64, y: f64) -> f64 {
        x.hypot(y)
    }
    pub fn atan2(y: f64, x: f64) -> f64 {
        y.atan2(x)
    }
    pub fn exp(v: f64) -> f64 {
        v.exp()
    }
}
#[cfg(not(target_arch = "wasm32"))]
use native::*;

struct Image {
    w: usize,
    h: usize,
    x: f64,
    y: f64,
    longest: f64,
    rgba: Vec<Pixel>,
}
impl Workspace {
    fn expand_contract(
        &mut self,
        mask: &mut [u8],
        w: usize,
        h: usize,
        radius: f64,
        shrink_first: bool,
    ) {
        for shrink in [shrink_first, !shrink_first] {
            let d = self.distance.run(w, h, |i| (mask[i] != 0) ^ shrink);
            for (p, &x) in mask.iter_mut().zip(d) {
                *p = if shrink {
                    u8::from(*p != 0 && f64::from(x) > radius)
                } else {
                    u8::from(f64::from(x) <= radius)
                };
            }
        }
    }
    fn editable_body(&mut self, plain: &[u8], w: usize, h: usize) -> Vec<u8> {
        let mut inside = plain.to_vec();
        self.fill_holes(&mut inside, w);
        self.expand_contract(&mut inside, w, h, 2., false);
        self.expand_contract(&mut inside, w, h, 1., true);
        let mut narrow = inside.clone();
        self.expand_contract(&mut narrow, w, h, 3., true);
        for (v, &p) in narrow.iter_mut().zip(&inside) {
            *v = u8::from(p != 0 && *v == 0);
        }
        self.components(&narrow, w);
        let n = self.sizes.iter().filter(|&&v| v >= 12).take(3).count();
        if (1..=2).contains(&n) {
            for (p, &id) in inside.iter_mut().zip(&self.labels) {
                if self.sizes[id as usize] >= 12 {
                    *p = 0;
                }
            }
        }
        self.components(&inside, w);
        let mut best = 0;
        for i in 1..self.sizes.len() {
            if self.sizes[i] > self.sizes[best] {
                best = i;
            }
        }
        for (p, &id) in inside.iter_mut().zip(&self.labels) {
            *p = u8::from(id as usize == best);
        }
        inside
    }
}
// The offsets in header refer to owned vectors below. Copying these slices
// to the document is synchronous and releases all of them at the end.
#[derive(Default)]
struct Model {
    header: Vec<f64>,
    rgba: Vec<Pixel>,
    cover: Vec<u8>,
    under: Vec<[u8; 3]>,
    path: Vec<Point>,
    angles: Vec<f64>,
    weight: Vec<f32>,
    ends: Vec<f32>,
    base: Vec<Point>,
    direction: Vec<f64>,
    valleys: Vec<u32>,
    spike: Vec<f32>,
}
fn offset<T>(bytes: &[T]) -> f64 {
    if bytes.is_empty() {
        0.
    } else {
        bytes.as_ptr() as usize as f64
    }
}
impl Model {
    fn inspect(
        &mut self,
        s: &mut Workspace,
        p: &pixels::Planes,
        width: usize,
        height: usize,
    ) -> Option<usize> {
        let [id, l, t, r, b] = s.picked;
        if !(1..=255).contains(&id) || l >= r || t >= b || r > width || b > height {
            return None;
        }
        let (x, y) = (l.saturating_sub(80), t.saturating_sub(80));
        let (w, h) = (width.min(r + 80) - x, height.min(b + 80) - y);
        if w < 2 || h < 2 || w * h > 4 * 1024 * 1024 {
            return None;
        }
        let mut plain = Vec::with_capacity(w * h);
        let mut rgba = Vec::with_capacity(w * h);
        for j in y..y + h {
            let start = j * width + x;
            rgba.extend_from_slice(&p.src[start..start + w]);
            plain.extend(
                p.mask[start..start + w]
                    .iter()
                    .map(|&v| u8::from(v as usize == id)),
            );
        }
        let image = Image {
            w,
            h,
            x: x as f64,
            y: y as f64,
            longest: (r - l).max(b - t) as f64,
            rgba,
        };
        let inside = s.editable_body(&plain, w, h);
        let area: usize = inside.iter().map(|&v| v as usize).sum();
        if area < 300 {
            return Some(1);
        }
        let (points, angles) = path::contour(&inside, w, image.x, image.y)?;
        if points.is_empty() {
            return Some(1);
        }
        let depth = s.distance.run(w, h, |i| inside[i] == 0);
        let deepest = depth.iter().copied().fold(0., f32::max);
        let Some((fill, flat)) = image.paper(
            (0..w * h).filter(|&i| plain[i] != 0 && depth[i] >= 4.),
            false,
        ) else {
            return Some(1);
        };
        drop(plain);
        let light = ink::luma(fill);
        let line = ink::Line::find(&image, &points, &angles, fill);
        let out = s.distance.run(w, h, |i| inside[i] != 0).to_vec();
        let edge = line.edge;
        let (outside, uniform) = image.paper(
            (0..w * h)
                .step_by(2)
                .filter(|&i| (edge + 3.0..=edge + 9.).contains(&f64::from(out[i]))),
            true,
        )?;
        let mut cover: Vec<_> = out
            .iter()
            .map(|&d| u8::from(f64::from(d) <= edge + 4.))
            .collect();
        let mut spike = image.spike(s, &out, &line, light, &mut cover, &points);
        if !uniform && let Some(filled) = image.background(&out, edge, &cover) {
            self.under = filled;
        }
        drop(out);
        let (weight, tail) = image.tail(s, &inside, f64::from(deepest), &points, &angles);
        let (bounds, corner) = pattern::corners(&points, &weight, line.stroke);
        let u = bounds[2] - bounds[0];
        let v = bounds[3] - bounds[1];
        let pattern = pattern::Pattern::new(&points, &angles, u.min(v));
        let ratio =
            (area as f64 - tail.as_ref().map_or(0., |t| t.len as f64 * 6.)) / (u * v).max(1.);
        let kind = if pattern.strong {
            2.
        } else if ratio > 0.9 {
            1.
        } else {
            0.
        };
        if let Some(q) = spike.as_ref()
            && (pattern.strong
                || tail.as_ref().is_some_and(|t| {
                    let p = points[t.tip];
                    hypot(q.tip[0] - p[0], q.tip[1] - p[1]) < 60.
                }))
        {
            spike = None;
        }
        let out = &mut self.header;
        out.extend([
            image.x,
            image.y,
            w as f64,
            h as f64,
            offset(&image.rgba),
            offset(&cover),
            offset(&self.under),
            points.len() as f64,
            offset(&points),
            offset(&angles),
            offset(&weight),
            offset(&line.ends),
        ]);
        out.extend(fill);
        out.extend(line.ink);
        out.extend([
            line.stroke,
            line.outer,
            f64::from(line.double),
            line.halo,
            line.edge,
        ]);
        out.extend(outside);
        out.extend([f64::from(uniform), light]);
        out.extend(bounds);
        out.extend([
            corner,
            offset(&pattern.base),
            offset(&pattern.angles),
            offset(&pattern.valleys),
            pattern.valleys.len() as f64,
            pattern.amplitude,
            pattern.hollow as f64,
            f64::from(pattern.strong),
            kind,
        ]);
        if let Some(t) = tail {
            out.extend([
                t.start as f64,
                t.len as f64,
                t.anchor[0],
                t.anchor[1],
                t.tip as f64,
            ]);
        } else {
            out.extend([0.; 5]);
        }
        if let Some(q) = spike {
            out.extend([
                offset(&q.mask),
                q.root[0],
                q.root[1],
                q.anchor as f64,
                q.tip[0],
                q.tip[1],
            ]);
            self.spike = q.mask;
        } else {
            out.extend([0.; 6]);
        }
        out.push(f64::from(flat));
        debug_assert_eq!(out.len(), 53);
        self.rgba = image.rgba;
        self.cover = cover;
        self.path = points;
        self.angles = angles;
        self.weight = weight;
        self.ends = line.ends;
        self.base = pattern.base;
        self.direction = pattern.angles;
        self.valleys = pattern.valleys;
        Some(out.as_ptr() as usize)
    }
}
thread_local! {static MODEL:RefCell<Model>=RefCell::default();}
#[unsafe(no_mangle)]
pub extern "C" fn bubble_inspect(w: usize, h: usize) -> usize {
    pixels::with(|p| {
        super::with(|s| {
            MODEL.with_borrow_mut(|m| {
                *m = Model::default();
                if crate::area(w, h) != Some(p.src.len()) || p.src.len() != p.mask.len() {
                    return 0;
                }
                m.inspect(s, p, w, h).unwrap_or_default()
            })
        })
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn bubble_release() {
    MODEL.with_borrow_mut(|m| *m = Model::default());
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn outline_is_clockwise_with_no_gap_at_start() {
        let (w, h) = (160, 123);
        let mut mask = vec![0; w * h];
        for y in 18..111 {
            mask[y * w + 31..y * w + 129].fill(1);
        }
        let (p, a) = path::contour(&mask, w, 245., 351.).unwrap();
        assert_eq!(p.len(), a.len());
        assert!((360..395).contains(&p.len()));
        let mut area = 0.;
        for (i, &here) in p.iter().enumerate() {
            let next = p[(i + 1) % p.len()];
            let d = hypot(here[0] - next[0], here[1] - next[1]);
            assert!(d < 1.6);
            area += here[0] * next[1] - here[1] * next[0];
        }
        assert!((area / 2. - 98. * 93.).abs() < 10.);
    }
    #[test]
    fn model_after_a_second_click() {
        let (w, h) = (480usize, 352usize);
        let mut s = Workspace::default();
        for (i, ray) in s.rays.iter_mut().enumerate() {
            let v = i as f64 * PI / 8.;
            *ray = [cos(v), sin(v)];
        }
        let mut result = Model::default();
        pixels::with(|p| {
            p.src.resize(w * h, [136, 136, 136, 255]);
            p.mask.resize(w * h, 0);
            for y in 0..h {
                for x in 0..w {
                    let radius = hypot(x as f64 - 205., y as f64 - 172.);
                    if radius < 71. {
                        p.src[y * w + x] = if radius < 67. {
                            [245, 232, 218, 255]
                        } else {
                            [0, 0, 0, 255]
                        };
                    }
                }
            }
            s.pick(&p.src, &mut p.mask, w, 205, 172, 32);
            assert!(result.inspect(&mut s, p, w, h).unwrap() > 1);
            assert_eq!(result.header.len(), 53);
            assert_eq!(&result.header[12..15], &[245., 232., 218.]);
            assert_eq!(&result.header[15..18], &[0., 0., 0.]);
            // The dark grey page beyond the line delays its half-contrast
            // crossing. Use the measured contour of the editor's renderer.
            assert_eq!(result.path.len(), 418);
            assert!((result.header[18] - 4.722930318902402).abs() < 1e-6);
            assert!(result.header[47..52].iter().all(|v| *v == 0.));
            // No reachable bubble on the next page, even along a search ray.
            p.src.fill([255; 4]);
            p.mask.fill(0);
            s.pick(&p.src, &mut p.mask, w, 0, 1, 32);
            assert!(Model::default().inspect(&mut s, p, w, h).is_none());
        });
    }
}
