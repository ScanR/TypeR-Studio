use super::{Color, Point, Render, reset, wrap};
fn luma(c: Color) -> f64 {
    c[0] * 0.299 + c[1] * 0.587 + c[2] * 0.114
}
fn ease(t: f64) -> f64 {
    let u = (t / 0.7).clamp(0., 1.);
    u * u * (3. - 2. * u)
}
impl Render<'_> {
    // Bend the pointed tail progressively between the two anchors. The
    // transform and its inverse must agree even after the body rotates.
    pub(super) fn sprite(&mut self) {
        let s = &self.model;
        let src = &s.source;
        let m = s.placement;
        let (anchor, target, tip, end, turn) =
            ([m[0], m[1]], [m[2], m[3]], [m[4], m[5]], [m[6], m[7]], m[8]);
        let length = |p: Point, q: Point| {
            let v = (p[0] - q[0]).hypot(p[1] - q[1]);
            if v == 0. { 1. } else { v }
        };
        let old = length(tip, anchor);
        let new = length(end, target);
        let u = [(tip[0] - anchor[0]) / old, (tip[1] - anchor[1]) / old];
        let angle = wrap((end[1] - target[1]).atan2(end[0] - target[0]) - u[1].atan2(u[0]));
        let bend = wrap(angle - turn);
        let stretch = new / old;
        let forward = |x: f64, y: f64| {
            let dx = x - anchor[0];
            let dy = y - anchor[1];
            let along = dx * u[0] + dy * u[1];
            let across = -dx * u[1] + dy * u[0];
            let t = ease(along / old);
            let a = along * (1. + (stretch - 1.) * t);
            let vx = a * u[0] - across * u[1];
            let vy = a * u[1] + across * u[0];
            let (sin, cos) = (turn + bend * t).sin_cos();
            [
                target[0] + vx * cos - vy * sin,
                target[1] + vx * sin + vy * cos,
            ]
        };
        let back = |x: f64, y: f64| {
            let dx = x - target[0];
            let dy = y - target[1];
            let mut t = ease(dx.hypot(dy) / new);
            let (mut along, mut across) = (0., 0.);
            for _ in 0..4 {
                let (sin, cos) = (turn + bend * t).sin_cos();
                let wx = dx * cos + dy * sin;
                let wy = -dx * sin + dy * cos;
                along = (wx * u[0] + wy * u[1]) / (1. + (stretch - 1.) * t);
                across = -wx * u[1] + wy * u[0];
                t = ease(along / old);
            }
            [
                anchor[0] + along * u[0] - across * u[1],
                anchor[1] + along * u[1] + across * u[0],
            ]
        };
        let (mut l, mut r, mut t, mut b) = (
            f64::INFINITY,
            f64::NEG_INFINITY,
            f64::INFINITY,
            f64::NEG_INFINITY,
        );
        for (i, &m) in s.spike.iter().enumerate() {
            if m == 0. {
                continue;
            }
            let [x, y] = forward(
                (i % src.w) as f64 + src.left + 0.5,
                (i / src.w) as f64 + src.top + 0.5,
            );
            l = l.min(x);
            r = r.max(x);
            t = t.min(y);
            b = b.max(y);
        }
        let f = &self.area;
        reset(&mut self.canvas.sprite, f.w * f.h, 0.);
        let span = (s.luma - luma(s.ink)).abs().max(30.);
        let x0 = (l - 2. - f.left).floor() as usize;
        let x1 = ((r + 2. - f.left).ceil() as usize).min(f.w - 1);
        let y0 = (t - 2. - f.top).floor() as usize;
        let y1 = ((b + 2. - f.top).ceil() as usize).min(f.h - 1);
        for y in y0..=y1 {
            for x in x0..=x1 {
                let p = back(x as f64 + f.left + 0.5, y as f64 + f.top + 0.5);
                let m = s.spike_at(p);
                if m <= 0. {
                    continue;
                }
                let a = ((s.luma - luma(s.sample(p))).abs() / span).min(1.) * m;
                if a > 0.004 {
                    self.canvas.sprite[y * f.w + x] = a as f32;
                }
            }
        }
    }
}
