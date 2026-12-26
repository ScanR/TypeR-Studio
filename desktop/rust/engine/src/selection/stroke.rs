use super::Rect;
pub(super) struct Stroke {
    pts: Vec<[f64; 2]>,
    pub radius: f64,
}
impl Stroke {
    pub fn from_points(points: &[[f32; 2]], size: f64, base: usize) -> Self {
        let half = size.max(1.) / 2.;
        let apart = 0.5f64.max(half / 16.);
        let mut pts: Vec<[f64; 2]> = Vec::with_capacity(points.len());
        for (i, &[x, y]) in points.iter().enumerate() {
            let (x, y) = (x as f64, y as f64);
            if i + 1 == points.len()
                || pts
                    .last()
                    .is_none_or(|&[a, b]| (x - a).hypot(y - b) >= apart)
            {
                pts.push([x, y]);
            }
        }
        let base = base as f64;
        let radius = half.max(base / 2.) + (1.69371 + 0.103003 * half / base) * base;
        Self { pts, radius }
    }
    pub fn scaled(&self, scale: usize) -> Self {
        // Keep exactly the precision of the original Float32 stroke cache.
        let pts = self
            .pts
            .iter()
            .map(|p| p.map(|v| (v / scale as f64) as f32 as f64))
            .collect();
        Self {
            pts,
            radius: self.radius / scale as f64,
        }
    }
    pub fn bounds(&self, w: usize, h: usize) -> Option<Rect> {
        let mut x0 = w;
        let mut y0 = h;
        let mut x1 = 0;
        let mut y1 = 0;
        for &[x, y] in &self.pts {
            x0 = x0.min((x - self.radius).floor() as usize);
            y0 = y0.min((y - self.radius).floor() as usize);
            x1 = x1.max(((x + self.radius).ceil() + 1.) as usize);
            y1 = y1.max(((y + self.radius).ceil() + 1.) as usize);
        }
        (x1 > x0 && y1 > y0 && x0 < w && y0 < h)
            .then(|| Rect::corners(x0, y0, x1.min(w), y1.min(h)))
    }

    pub fn stamp(&self, rect: Rect) -> Vec<u8> {
        let Rect { x, y, w, h } = rect;
        let mut mask = vec![0; w * h];
        let r = self.radius;
        for (i, &[ax, ay]) in self.pts.iter().enumerate() {
            let &[bx, by] = self.pts.get(i + 1).unwrap_or(&self.pts[i]);
            let (ax, ay, bx, by) = (ax - x as f64, ay - y as f64, bx - x as f64, by - y as f64);
            let x0 = (ax.min(bx) - r).floor() as usize;
            let y0 = (ay.min(by) - r).floor() as usize;
            let x1 = w.min((ax.max(bx) + r).ceil() as usize);
            let y1 = h.min((ay.max(by) + r).ceil() as usize);
            let (dx, dy) = (bx - ax, by - ay);
            let len = dx * dx + dy * dy;
            for ty in y0..y1 {
                let py = ty as f64 + 0.5 - ay;
                for tx in x0..x1 {
                    let px = tx as f64 + 0.5 - ax;
                    let t = if len > 0. {
                        ((px * dx + py * dy) / len).clamp(0., 1.)
                    } else {
                        0.
                    };
                    let (qx, qy) = (px - dx * t, py - dy * t);
                    if qx * qx + qy * qy <= r * r {
                        mask[ty * w + tx] = 1;
                    }
                }
            }
            if ax >= 0. && ay >= 0. && ax < w as f64 && ay < h as f64 {
                mask[ay as usize * w + ax as usize] = 1;
            }
        }
        mask
    }
}
