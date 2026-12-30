//! Separate a narrow spike drawn in ink from a filled speech tail.
//! Reject structures that reach the window border or widen at the tip.
use super::{Image, Point, Workspace, hypot, ink::Line};
#[derive(Default, Clone)]
struct Item {
    border: bool,
    ring: bool,
    reach: f64,
    tip: usize,
}
pub struct Spike {
    pub mask: Vec<f32>,
    pub root: Point,
    pub tip: Point,
    pub anchor: usize,
}
impl Image {
    pub fn spike(
        &self,
        s: &mut Workspace,
        out: &[f32],
        line: &Line,
        base: f64,
        outside: f64,
        footprint: &mut [u8],
        points: &[Point],
        tip: Option<(Point, Point)>,
    ) -> Option<Spike> {
        if line.peak < 40. {
            return None;
        }
        let (w, h) = (self.w, self.h);
        let edge = line.outer;
        let dark =
            |i: usize| (self.lum(i) - base).abs() >= (line.peak + (outside - base).abs()) / 2.;
        let mut ink = vec![0u8; w * h];
        let mut any = false;
        for (i, &d) in out.iter().enumerate() {
            if f64::from(d) > edge + 1.5 && d <= 400. && dark(i) {
                ink[i] = 1;
                any = true;
            }
        }
        if !any {
            return None;
        }
        let mut joined = ink.clone();
        s.expand_contract(&mut joined, w, h, 1.5, false);
        s.components(&joined, w);
        drop(joined);
        let mut items = vec![Item::default(); s.sizes.len()];
        for (i, &label) in s.labels.iter().enumerate() {
            if label == 0 {
                continue;
            }
            let item = &mut items[label as usize];
            let (x, y) = (i % w, i / w);
            if x == 0 || x + 1 == w || y == 0 || y + 1 == h {
                item.border = true;
            }
            let distance = f64::from(out[i]);
            if distance <= edge + 3.5
                && tip.is_none_or(|([tx, ty], _)| {
                    hypot(x as f64 + self.x + 0.5 - tx, y as f64 + self.y + 0.5 - ty) <= edge + 6.
                })
            {
                item.ring = true;
            }
            if distance > item.reach {
                item.tip = i;
                item.reach = distance;
            }
        }
        let mut best = 0;
        for (k, item) in items.iter().enumerate().skip(1) {
            let reach = item.reach - edge;
            if item.border
                || !item.ring
                || reach < if tip.is_some() { 3. } else { 10. }
                || reach > self.longest * 0.9
                || f64::from(s.sizes[k]) > reach * 16.
            {
                continue;
            }
            // Reject a branch that follows the artwork away from the tail.
            if let Some(([tx, ty], [ax, ay])) = tip {
                let (dx, dy) = (tx - ax, ty - ay);
                let ux = (item.tip % w) as f64 + self.x + 0.5 - tx;
                let uy = (item.tip / w) as f64 + self.y + 0.5 - ty;
                let (length, extra) = (hypot(dx, dy), hypot(ux, uy));
                if extra > length && dx * ux + dy * uy < 0.82 * length * extra {
                    continue;
                }
            }
            if best == 0 || item.reach > items[best].reach {
                best = k;
            }
        }
        if best == 0 {
            return None;
        }
        let label = best as u32;
        let reach = items[best].reach - edge;
        let depth = s
            .distance
            .run(w, h, |i| s.labels[i] != label || ink[i] == 0);
        let mut thickest = 0f64;
        let mut counts = vec![0.; reach.ceil() as usize + 2];
        for (i, &k) in s.labels.iter().enumerate() {
            if k != label {
                continue;
            }
            if ink[i] != 0 {
                thickest = thickest.max(f64::from(depth[i]));
            }
            let d = (f64::from(out[i]) - edge).floor();
            if d >= 0. && d < counts.len() as f64 {
                counts[d as usize] += 1.;
            }
        }
        let width = |from: f64, to: f64| {
            let lo = (from.floor() as usize).max(1);
            let hi = (to.ceil() as usize + 1).min(counts.len());
            if lo >= hi {
                0.
            } else {
                counts[lo..hi].iter().sum::<f64>() / (hi - lo) as f64
            }
        };
        let near = width(1., (reach * 0.3).max(2.));
        let far = width(reach * 0.6, reach * 0.9);
        let tapered = far < near * 0.82 && near >= (line.stroke * 1.2).max(3.);
        let wedge =
            tapered && thickest <= (near * 0.55).max(line.stroke + 1.) && reach <= near * 12.;
        let narrow = thickest <= (line.stroke * 0.65 + 1.5).max(3.)
            && near >= (line.stroke * 1.5).max(4.)
            && reach <= near * 5.5
            && far <= near * 1.25;
        if !(wedge || narrow || (tip.is_some() && reach < 10. && far <= near + 1.)) {
            return None;
        }
        let mut piece = ink;
        let close = s.distance.run(w, h, |i| s.labels[i] == label);
        for (i, v) in piece.iter_mut().enumerate() {
            let d = f64::from(out[i]);
            *v = u8::from(
                s.labels[i] == label
                    || (close[i] <= 3. && d > edge * 0.4 && d <= edge + 2. && dark(i)),
            );
        }
        let mut mask = vec![0f32; w * h];
        let mut origin = [0., 0.];
        let mut count = 0.;
        let near = s.distance.run(w, h, |i| piece[i] != 0);
        for (i, &distance) in near.iter().enumerate() {
            if distance <= 2.5 {
                mask[i] = (2.5 - distance).clamp(0., 1.);
            }
            if distance <= 3.5 + line.halo as f32 {
                footprint[i] = 1;
            }
            if piece[i] != 0 && f64::from(out[i]) <= edge + 4. {
                origin[0] += (i % w) as f64;
                origin[1] += (i / w) as f64;
                count += 1.;
            }
        }
        if count == 0. {
            return None;
        }
        let root = [
            origin[0] / count + self.x + 0.5,
            origin[1] / count + self.y + 0.5,
        ];
        let mut anchor = 0;
        let mut closest = f64::INFINITY;
        for (i, p) in points.iter().enumerate() {
            let d = (p[0] - root[0]).powi(2) + (p[1] - root[1]).powi(2);
            if d < closest {
                closest = d;
                anchor = i;
            }
        }
        let t = items[best].tip;
        let tip = [(t % w) as f64 + self.x + 0.5, (t / w) as f64 + self.y + 0.5];
        Some(Spike {
            mask,
            root,
            anchor,
            tip,
        })
    }
}
