//! Bicubic envelopes for Photoshop's fifteen Warp Text styles.
//! The lattice is in units of the type bounds. Distort rows first,
//! then columns. A ruled surface keeps its interior on straight lines.
use super::{Point, cos, sin, tan};
use std::f64::consts::PI;
type Net = [Point; 16];
#[derive(Clone, Copy, PartialEq)]
enum Style {
    Arc,
    ArcLower,
    ArcUpper,
    Arch,
    Bulge,
    ShellLower,
    ShellUpper,
    Flag,
    Wave,
    Fish,
    Rise,
    Fisheye,
    Inflate,
    Squeeze,
    Twist,
}
use Style::*;
const STYLES: [Style; 15] = [
    Arc, ArcLower, ArcUpper, Arch, Bulge, ShellLower, ShellUpper, Flag, Wave, Fish, Rise, Fisheye,
    Inflate, Squeeze, Twist,
];
const CENTER: [(usize, f64, f64); 4] = [(5, -1., -1.), (6, 1., -1.), (9, -1., 1.), (10, 1., 1.)];

fn rest() -> Net {
    std::array::from_fn(|i| [(i % 4) as f64 / 3., (i / 4) as f64 / 3.])
}
fn transpose(points: Net) -> Net {
    std::array::from_fn(|i| {
        let [x, y] = points[(i % 4) * 4 + i / 4];
        [y, x]
    })
}
fn lerp([x, y]: Point, [u, v]: Point, t: f64) -> Point {
    [x + (u - x) * t, y + (v - y) * t]
}

#[derive(Clone, Copy)]
struct ArcShape {
    inset: f64,
    depth: f64,
    s: f64,
    c: f64,
}
impl ArcShape {
    fn new(bend: f64) -> Self {
        let angle = bend.abs() * PI;
        if angle < 1e-9 {
            return Self {
                inset: 1. / 3.,
                depth: 0.,
                s: 0.,
                c: 1.,
            };
        }
        let depth = (2. / 3.) * tan(angle / 4.);
        Self {
            inset: depth / tan(angle / 2.),
            depth,
            s: sin(angle / 2.),
            c: cos(angle / 2.),
        }
    }
    fn fan(self, k: f64, reverse: bool) -> Net {
        if self.s == 0. {
            return rest();
        }
        let radius = 1. / (2. * self.s);
        let center = 1. + radius * self.c * k;
        let y = 1. - self.depth * k;
        let rim = [[0., 1.], [self.inset, y], [1. - self.inset, y], [1., 1.]];
        std::array::from_fn(|i| {
            let row = if reverse { 3 - i / 4 } else { i / 4 };
            let scale = (radius + (1. - row as f64 / 3.) / k) / radius;
            let [x, y] = lerp([0.5, center], rim[i % 4], scale);
            [x, if reverse { 1. - y } else { y }]
        })
    }
}
fn bent(style: Style, v: f64, k: f64) -> Net {
    let mut p = rest();
    match style {
        Arc => return ArcShape::new(v).fan(k, v < 0.),
        ArcLower | ArcUpper | Arch | Bulge => {
            let arc = ArcShape::new(v);
            let lift = if v < 0. {
                -arc.depth * k
            } else {
                arc.depth * k
            };
            for (row, line) in p.as_chunks_mut::<4>().0.iter_mut().enumerate() {
                let j = row as f64;
                let (amount, down) = match style {
                    ArcLower => (j / 3., lift * j / 3.),
                    ArcUpper => (1. - j / 3., -lift * (1. - j / 3.)),
                    Arch => (1., -lift),
                    _ => (1., -lift * (1. - 2. * j / 3.)),
                };
                let delta = (arc.inset - 1. / 3.) * amount;
                line[1][0] += delta;
                line[2][0] -= delta;
                line[1][1] += down;
                line[2][1] += down;
            }
        }
        ShellLower | ShellUpper => {
            let low = style == ShellLower;
            let a = ArcShape::new(v).fan(k, if low { v > 0. } else { v < 0. });
            let (edge, next) = if low { (12, 8) } else { (0, 4) };
            p[edge..edge + 4].copy_from_slice(&a[edge..edge + 4]);
            p[next] = a[next];
            p[next + 3] = a[next + 3];
        }
        Flag | Wave | Fish | Rise => {
            for (j, row) in p.as_chunks_mut::<4>().0.iter_mut().enumerate() {
                if style == Rise {
                    row[0][1] += 2. * v;
                    row[1][1] += 2. * v;
                    continue;
                }
                let shift = match style {
                    Fish => 2. * v * (1. - 2. * j as f64 / 3.),
                    Wave if j == 1 || j == 2 => -(4. / 3.) * v,
                    Wave => 0.,
                    _ => 2. * v,
                };
                row[1][1] -= shift;
                row[2][1] += shift;
            }
        }
        Fisheye => {
            for (i, x, y) in CENTER {
                p[i][0] += x * (2. / 3.) * v;
                p[i][1] += y * (2. / 3.) * v;
            }
        }
        Inflate | Squeeze => {
            let side = if style == Inflate { 1. } else { -1. };
            for i in [1, 2] {
                p[i][1] -= v / 3.;
                p[12 + i][1] += v / 3.;
                p[i * 4][0] -= side * v / 3.;
                p[i * 4 + 3][0] += side * v / 3.;
            }
            for (i, x, y) in CENTER {
                p[i][0] += side * x * v / 9.;
                p[i][1] += y * v / 9.;
            }
        }
        Twist if v >= 0. => {
            p[5][0] += v;
            p[6][1] += v;
            p[9][1] -= v;
            p[10][0] -= v;
        }
        Twist => {
            p[5][1] -= v;
            p[6][0] += v;
            p[9][0] -= v;
            p[10][1] += v;
        }
    }
    p
}
fn amount(v: f64, i: usize) -> f64 {
    1. + v * (2. * i as f64 / 3. - 1.)
}
fn near(v: f64, i: usize) -> f64 {
    1. + if i < 2 { -v } else { v }
}
fn grow(mut net: Net, v: f64, ruled: bool) -> Net {
    for (j, row) in net.as_chunks_mut::<4>().0.iter_mut().enumerate() {
        if ruled && (j == 1 || j == 2) {
            continue;
        }
        let middle = lerp(row[0], row[3], 0.5);
        let factor = amount(v, j);
        for p in row {
            *p = lerp(middle, *p, factor);
        }
    }
    if ruled {
        for i in 0..4 {
            net[i + 4] = lerp(net[i], net[i + 12], 1. / 3.);
            net[i + 8] = lerp(net[i], net[i + 12], 2. / 3.);
        }
    }
    net
}

pub(super) fn points(id: usize, bend: f64, h: f64, v: f64, vertical: bool, k: f64) -> Option<Net> {
    let &style = STYLES.get(id)?;
    if !k.is_finite() || k == 0. || [bend, h, v].iter().any(|a| !(-1. ..=1.).contains(a)) {
        return None;
    }
    let shape = if vertical {
        transpose(bent(
            style,
            if style == Twist { -bend } else { bend },
            1. / k,
        ))
    } else {
        bent(style, bend, k)
    };
    if matches!(style, Inflate | Squeeze | Wave) {
        let mut out = rest();
        for (n, p) in out.iter_mut().enumerate() {
            let (i, j) = (n % 4, n / 4);
            let [x, y] = *p;
            let (column, line) = (amount(h, i), amount(v, j));
            let (a, b) = (near(h, i), near(v, j));
            let down = 0.5 + column * (y - 0.5);
            let [u, z] = shape[n];
            *p = if style != Wave {
                [
                    x + a * ((line - 1.) * (x - 0.5) + u - x),
                    down + (z - y) * b,
                ]
            } else if vertical {
                [x + a * (line - 1.) * (x - 0.5) + (u - x) * line, down]
            } else {
                [
                    x + column * (line - 1.) * (x - 0.5),
                    down + (z - y) * column,
                ]
            };
        }
        return Some(out);
    }
    let ruled = matches!(
        style,
        Arc | ArcLower | ArcUpper | Arch | Bulge | Flag | Fish | Rise
    );
    let stretched = grow(shape, v, ruled && !vertical);
    Some(transpose(grow(transpose(stretched), h, ruled && vertical)))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn zero_bend_and_distortion_leave_the_lattice_flat() {
        for id in 0..STYLES.len() {
            for vertical in [true, false] {
                let p = points(id, 0., 0., 0., vertical, 2.1).unwrap();
                for (a, b) in p.into_iter().zip(rest()) {
                    assert!((a[0] - b[0]).abs() < 1e-15 && (a[1] - b[1]).abs() < 1e-15);
                }
            }
        }
    }
    #[test]
    fn extreme_parameters_are_finite() {
        for id in 0..STYLES.len() {
            for b in [-1., 1.] {
                for k in [0.002, 1., 500.] {
                    assert!(
                        points(id, b, 1., -1., true, k)
                            .unwrap()
                            .iter()
                            .flatten()
                            .all(|v| v.is_finite())
                    );
                }
            }
        }
        assert!(points(15, 0., 0., 0., true, 1.).is_none());
    }
}
