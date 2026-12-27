use super::{Image, Point, Workspace, cos, hypot, sin};

pub struct Tail {
    pub start: usize,
    pub len: usize,
    pub anchor: Point,
    pub tip: usize,
}
impl Image {
    pub fn tail(
        &self,
        s: &mut Workspace,
        inside: &[u8],
        deepest: f64,
        pts: &[Point],
        angles: &[f64],
    ) -> (Vec<f32>, Option<Tail>) {
        let (w, h) = (self.w, self.h);
        let disc = (deepest * 0.4).max(5.);
        let mut extra = inside.to_vec();
        s.expand_contract(&mut extra, w, h, disc, true);
        let from_body = s.distance.run(w, h, |i| extra[i] != 0).to_vec();
        for (i, d) in from_body.iter().enumerate() {
            extra[i] = u8::from(inside[i] != 0 && *d > 2.);
        }
        s.components(&extra, w);
        let mut reach = vec![0f32; s.sizes.len()];
        for (&k, &d) in s.labels.iter().zip(&from_body) {
            let v = &mut reach[k as usize];
            *v = v.max(d);
        }
        // Two largest eligible regions, retaining the first on equal size.
        let mut a = 0;
        let mut b = 0;
        for (id, &d) in reach.iter().enumerate().skip(1) {
            if f64::from(d) <= (disc * 1.1).max(12.) {
                continue;
            }
            if s.sizes[id] > s.sizes[a] {
                b = a;
                a = id;
            } else if s.sizes[id] > s.sizes[b] {
                b = id;
            }
        }
        let n = pts.len();
        let mut weight = vec![0f32; n];
        if a == 0 || f64::from(s.sizes[a]) <= f64::from(s.sizes[b]) * 2.5 {
            return (weight, None);
        }
        let near = s.distance.run(w, h, |i| s.labels[i] as usize == a);
        for i in 0..n {
            let x = ((pts[i][0] - sin(angles[i]) - self.x).floor() as usize).min(w - 1);
            let y = ((pts[i][1] + cos(angles[i]) - self.y).floor() as usize).min(h - 1);
            let j = y * w + x;
            if near[j] <= 2.5 {
                let u = ((f64::from(from_body[j]) - 1.) / (disc * 0.6).max(4.)).clamp(0., 1.);
                weight[i] = (u * u * (3. - 2. * u)) as f32;
            }
        }
        let mut start = 0;
        let mut len = 0;
        for i in 0..n {
            if weight[i] == 0. || weight[(i + n - 1) % n] != 0. {
                continue;
            }
            let mut k = 0;
            while k < n && weight[(i + k) % n] != 0. {
                k += 1;
            }
            if k > len {
                start = i;
                len = k;
            }
        }
        if len > 6 && 2 * len < n {
            for (i, w) in weight.iter_mut().enumerate() {
                if (i + n - start) % n >= len {
                    *w = 0.;
                }
            }
            let a = pts[(start + n - 1) % n];
            let b = pts[(start + len) % n];
            let anchor = [(a[0] + b[0]) / 2., (a[1] + b[1]) / 2.];
            let mut tip = start;
            let mut far = -1.;
            for k in 0..len {
                let i = (start + k) % n;
                let d = hypot(pts[i][0] - anchor[0], pts[i][1] - anchor[1]);
                if d > far {
                    far = d;
                    tip = i;
                }
            }
            if far > 8. {
                return (
                    weight,
                    Some(Tail {
                        start,
                        len,
                        anchor,
                        tip,
                    }),
                );
            }
        }
        weight.fill(0.);
        (weight, None)
    }
}
