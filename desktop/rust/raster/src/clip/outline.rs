use super::*;

fn distance(a: Point, b: Point) -> f64 {
    hypot(a[0] - b[0], a[1] - b[1])
}

pub(super) fn line(
    p: &[Knob],
    closed: bool,
    curved: bool,
    flags: u32,
    left: &mut usize,
) -> Option<Vec<Vertex>> {
    let n = p.len();
    let last = if closed { n } else { n - 1 };
    if last >= *left {
        return None;
    }
    let mut out = Vec::with_capacity(n);
    let tangent = |i: usize| {
        let point = &p[i % n];
        if point.corner {
            return [0., 0.];
        }
        let open = !closed && (i == 0 || i == n - 1);
        let a = if open && i == 0 {
            point.p
        } else {
            p[(i + n - 1) % n].p
        };
        let b = if open && i == n - 1 {
            point.p
        } else {
            p[(i + 1) % n].p
        };
        let k = if open { 0.55 } else { 0.7 };
        [(b[0] - a[0]) * k, (b[1] - a[1]) * k]
    };
    for i in 0..last {
        let a = &p[i];
        let b = &p[(i + 1) % n];
        let control = if let (Some(first), Some(second), true) = (a.c1, a.c2, flags & 0x40 != 0) {
            Some((first, second))
        } else if let (Some(mid), true) = (a.c1, flags & 0x20 != 0) {
            let quad = |q: Point| std::array::from_fn(|k| q[k] + ((mid[k] - q[k]) * 2.) / 3.);
            Some((quad(a.p), quad(b.p)))
        } else if curved {
            let start = tangent(i);
            let end = tangent(i + 1);
            Some((
                std::array::from_fn(|k| a.p[k] + start[k] / 3.),
                std::array::from_fn(|k| b.p[k] - end[k] / 3.),
            ))
        } else {
            None
        };
        let steps = control.map_or(1, |(c, d)| {
            ((distance(c, a.p) + distance(d, c) + distance(b.p, d)) / 4.)
                .ceil()
                .clamp(2., 64.) as usize
        });
        *left = left.checked_sub(steps)?;
        for k in 0..steps {
            let t = k as f64 / steps as f64;
            let u = 1. - t;
            let q = if let Some((c, d)) = control {
                std::array::from_fn(|s| {
                    u * u * u * a.p[s]
                        + 3. * u * u * t * c[s]
                        + 3. * u * t * t * d[s]
                        + t * t * t * b.p[s]
                })
            } else {
                a.p
            };
            out.push(Vertex {
                p: q,
                pressure: a.pressure + (b.pressure - a.pressure) * t,
                taper: a.taper + (b.taper - a.taper) * t,
            });
        }
    }
    let end = &p[last % n];
    out.push(Vertex {
        p: end.p,
        pressure: end.pressure,
        taper: end.taper,
    });
    *left = left.checked_sub(1)?;
    Some(out)
}
