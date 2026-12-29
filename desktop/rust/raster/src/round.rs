//! Round brush segments. At pixel centres the coverage ramp spans one
//! pixel, measured normal to the segment rather than along a scan line.
//! Fill the solid interior with a span and only shade its two fringes.
mod paint;
mod preview;
mod soft;
use crate::pixels;
type Pixel = [u8; 4];

#[derive(Clone, Copy)]
struct Segment {
    ax: f64,
    ay: f64,
    bx: f64,
    by: f64,
    y_scale: f64,
    length: f64,
    nx: f64,
    ny: f64,
}

impl Segment {
    fn new((ax, ay): (f64, f64), (bx, by): (f64, f64)) -> Self {
        if ay > by {
            return Self::new((bx, by), (ax, ay));
        }
        let (dx, dy) = (bx - ax, by - ay);
        let length = (dx * dx + dy * dy).sqrt();
        let scale = if length > 0. { 1. / length } else { 0. };
        Self {
            ax,
            ay,
            bx,
            by,
            y_scale: if dy > 0. { length / dy } else { 0. },
            length,
            nx: dx * scale,
            ny: dy * scale,
        }
    }
    fn span(&self, y: f64, r: f64, w: usize) -> (usize, usize) {
        let start = y - self.ay;
        let end = y - self.by;
        if start < -r || end > r {
            return (0, 0);
        }
        // Each end of a horizontal span lies on exactly one of
        // the two caps or on their common tangent. The signed normal
        // determines both junctions without a search along the row.
        let split = r * self.nx;
        let chord = |v: f64| ((r - v) * (r + v)).sqrt();
        let lo = if start <= split {
            self.ax - chord(start)
        } else if end >= split {
            self.bx - chord(end)
        } else {
            self.ax + (start * self.nx - r) * self.y_scale
        };
        let hi = if start <= -split {
            self.ax + chord(start)
        } else if end >= -split {
            self.bx + chord(end)
        } else {
            self.ax + (start * self.nx + r) * self.y_scale
        };
        (
            ((lo - 0.5).ceil() as usize).min(w),
            ((hi + 0.5).floor() as usize).min(w),
        )
    }
    // In the frame of the stroke, the two axis tangents and the
    // diagonal tangent bound one quadrant of a round cap. Outside that
    // octagon measure the outset along the face normal first. The two
    // normals interpolate linearly over the small wedge at a vertex.
    #[inline]
    fn cap(long: f64, short: f64, r: f64) -> f64 {
        use std::f64::consts::{FRAC_1_SQRT_2, SQRT_2};
        const K: f64 = SQRT_2 - 1.;
        let (a, b) = if long > short {
            (long, short)
        } else {
            (short, long)
        };
        let face = a - r;
        let corner = b - K * r;
        let (tangent, outset) = if face > 0. && face >= corner {
            if corner > 0. {
                (K * r, face + K * corner)
            } else {
                (b, face)
            }
        } else if face + corner > 0. {
            ((a - b) * FRAC_1_SQRT_2, (a + b) * FRAC_1_SQRT_2 - r)
        } else {
            // The circle's implicit equation divided by its gradient
            // length, clipped against the nearer straight edge.
            let d2 = a * a + b * b;
            return if a == 0. {
                0.5 + r
            } else {
                0.5 + (r - a).min((r * r - d2) / (2. * d2.sqrt()))
            };
        };
        let q = tangent * tangent;
        0.5 - outset - q / (2. * (r * r + q).sqrt())
    }

    fn alpha(&self, x: f64, y: f64, r: f64) -> u8 {
        let (u, v) = (x - self.ax, y - self.ay);
        let project = u * self.nx + v * self.ny;
        let transverse = (u * self.ny - v * self.nx).abs();
        let coverage = if project > 0. && project < self.length {
            0.5 + r - transverse
        } else if self.length > 0. {
            Self::cap(
                if project <= 0. {
                    -project
                } else {
                    project - self.length
                },
                transverse,
                r,
            )
        } else {
            Self::cap(u.abs(), v.abs(), r)
        };
        (coverage * 255. + 0.5) as u8
    }
    fn paint(&self, out: &mut [Pixel], w: usize, r: f64, rgb: Pixel) {
        // For zero coverage the implicit circle reaches d²-d=r².
        // Leave the same half-pixel halo on both axes at every tile.
        let reach = (r * r + 0.25).sqrt();
        let first = ((self.ay - reach).floor() as usize).min(out.len() / w);
        let last = ((self.by + reach).ceil() as usize).min(out.len() / w);
        if first >= last {
            return;
        }
        for (y, line) in out[first * w..last * w].chunks_exact_mut(w).enumerate() {
            let y = first + y;
            let y = y as f64 + 0.5;
            let (l, h) = self.span(y, reach + 0.5, w);
            if l >= h {
                continue;
            }
            let (a, b) = if r > 0.5 {
                self.span(y, r - 0.5, w)
            } else {
                (l, l)
            };
            let (a, b) = if a < b {
                (a.clamp(l, h), b.clamp(l, h))
            } else {
                (l, l)
            };
            line[a..b].fill(rgb);
            for x in (l..a).chain(b..h) {
                let old = line[x][3];
                if old == 255 {
                    continue;
                }
                let alpha = self.alpha(x as f64 + 0.5, y, r);
                let combined =
                    u32::from(alpha) + ((255 - u32::from(alpha)) * u32::from(old) + 127) / 255;
                line[x] = [rgb[0], rgb[1], rgb[2], combined as u8];
            }
        }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn round_ink(
    w: usize,
    h: usize,
    ax: f64,
    ay: f64,
    bx: f64,
    by: f64,
    radius: f64,
    rgb: u32,
) -> *const u8 {
    if w == 0
        || h == 0
        || w > 1024
        || h > 1024
        || !(radius > 0. && radius <= 65536.)
        || ![ax, ay, bx, by].into_iter().all(|v| v.abs() <= 1e9)
    {
        return std::ptr::null();
    }
    pixels::with(|p| {
        if p.dst.len() < w * h {
            p.dst.resize(w * h, [0; 4]);
        }
        p.dst[..w * h].fill([0; 4]);
        let seg = Segment::new((ax, ay), (bx, by));
        seg.paint(
            &mut p.dst[..w * h],
            w,
            radius,
            [(rgb >> 16) as u8, (rgb >> 8) as u8, rgb as u8, 255],
        );
        p.dst.as_ptr().cast()
    })
}

// A feathered selection multiplies the coverage of each input segment,
// after combining that segment's dabs and before compositing it with the
// preceding segments. Applying the mask only once changes intersections.
struct Surface<'a> {
    width: usize,
    reach: f64,
    out: &'a mut [Pixel],
    coverage: Option<(&'a mut [Pixel], &'a [u8])>,
}
impl<'a> Surface<'a> {
    fn new(
        width: usize,
        reach: f64,
        out: &'a mut [Pixel],
        scratch: &'a mut Vec<Pixel>,
        mask: Option<&'a [u8]>,
    ) -> Self {
        let coverage = mask.map(|alpha| {
            scratch.resize(out.len(), [0; 4]);
            scratch.fill([0; 4]);
            (scratch.as_mut_slice(), alpha)
        });
        Self {
            width,
            reach,
            out,
            coverage,
        }
    }
    fn ink(&mut self) -> &mut [Pixel] {
        match &mut self.coverage {
            Some((scratch, _)) => scratch,
            None => self.out,
        }
    }
    fn clip(&mut self, a: (f64, f64), b: (f64, f64)) {
        let Some((scratch, mask)) = &mut self.coverage else {
            return;
        };
        let w = self.width;
        let h = self.out.len() / w;
        let left = ((a.0.min(b.0) - self.reach).floor() as usize).min(w);
        let right = ((a.0.max(b.0) + self.reach).ceil() as usize).min(w);
        if left >= right {
            return;
        }
        let first = ((a.1.min(b.1) - self.reach).floor() as usize).min(h);
        let last = ((a.1.max(b.1) + self.reach).ceil() as usize).min(h);
        for y in first..last {
            let range = y * w + left..y * w + right;
            let source = &mut scratch[range.clone()];
            let dest = &mut self.out[range.clone()];
            for ((p, q), &amount) in dest.iter_mut().zip(source).zip(&mask[range]) {
                let [r, g, b, a] = *q;
                *q = [0; 4];
                if amount == 0 || a == 0 || p[3] == 255 {
                    continue;
                }
                let alpha = (u32::from(a) * u32::from(amount) + 127) / 255;
                *p = [
                    r,
                    g,
                    b,
                    (alpha + (u32::from(p[3]) * (255 - alpha) + 127) / 255) as u8,
                ];
            }
        }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn round_points(n: usize) -> *mut f64 {
    if n == 0 || n > 65536 {
        return std::ptr::null_mut();
    }
    pixels::with(|p| {
        p.grid.resize(n, [0.; 2]);
        p.grid.as_mut_ptr().cast()
    })
}

// Start a tile with the first dab and continue long paths in chunks.
// Keep the original f64 coordinates while translating to the tile.
#[unsafe(no_mangle)]
pub extern "C" fn round_layer(
    w: usize,
    h: usize,
    left: f64,
    top: f64,
    radius: f64,
    rgb: u32,
    first: bool,
    clipped: bool,
) -> *const u8 {
    if w == 0 || h == 0 || w > 512 || h > 512 || !(radius > 0. && radius <= 65536.) {
        return std::ptr::null();
    }
    pixels::with(|p| {
        if p.grid.is_empty() || (clipped && p.mask.len() < w * h) {
            return std::ptr::null();
        }
        if p.dst.len() < w * h {
            p.dst.resize(w * h, [0; 4]);
        }
        let out = &mut p.dst[..w * h];
        if first {
            out.fill([0; 4]);
        }
        let reach = (radius * radius + 0.25).sqrt();
        let mut surface = Surface::new(w, reach, out, &mut p.src, clipped.then_some(&p.mask));
        let color = [(rgb >> 16) as u8, (rgb >> 8) as u8, rgb as u8, 255];
        let start = p.grid[0];
        let mut a = (start[0] - left, start[1] - top);
        if first {
            let b = (a.0 + 0.01, a.1);
            Segment::new(a, b).paint(surface.ink(), w, radius, color);
            surface.clip(a, b);
        }
        let max_x = w as f64 + reach;
        let max_y = h as f64 + reach;
        for &[x, y] in p.grid.iter().skip(1) {
            let b = (x - left, y - top);
            if !(a.0.max(b.0) < -reach
                || a.0.min(b.0) > max_x
                || a.1.max(b.1) < -reach
                || a.1.min(b.1) > max_y)
            {
                Segment::new(a, b).paint(surface.ink(), w, radius, color);
                surface.clip(a, b);
            }
            a = b;
        }
        out.as_ptr().cast()
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn round_caps_match_the_editor_across_diameters_and_orientations() {
        // Alpha at edge samples rendered on a clean transparent layer.
        for (start, end, r, at, expected) in [
            (
                (2.4360675, 2.3604472),
                (126.2276595, 70.6110776),
                0.5,
                (126.5, 70.5),
                197,
            ),
            (
                (211.3442434, 2.0618081),
                (2.713467, 44.1693827),
                0.75,
                (2.5, 44.5),
                247,
            ),
            (
                (4.0472501, 2.4960506),
                (2.4870987, 13.8873061),
                1.,
                (2.5, 14.5),
                228,
            ),
            (
                (2.1314218, 2.6970947),
                (170.0257666, 70.3846615),
                1.05,
                (1.5, 2.5),
                227,
            ),
            (
                (3.0937075, 12.6769922),
                (38.2257734, 2.6975253),
                1.25,
                (38.5, 3.5),
                230,
            ),
            (
                (4.2181749, 3.778167),
                (89.1994216, 94.7388103),
                2.25,
                (5.5, 2.5),
                240,
            ),
            (
                (4.319814, 4.1735522),
                (12.304917, 65.958827),
                3.,
                (12.5, 68.5),
                243,
            ),
            (
                (11.4817862, 25.4539212),
                (80.8816348, 11.2296718),
                9.5,
                (86.5, 19.5),
                4,
            ),
        ] {
            for line in [Segment::new(start, end), Segment::new(end, start)] {
                let mut out = [[0; 4]; 256 * 128];
                line.paint(&mut out, 256, r, [2, 23, 89, 255]);
                let alpha = out[(at.1 as usize) * 256 + at.0 as usize][3];
                assert!(
                    alpha.abs_diff(expected) <= 1,
                    "{start:?}->{end:?} at {at:?} r={r} alpha={alpha}"
                );
            }
        }
    }

    #[test]
    fn interior_spans_and_endpoints_match_independent_distance() {
        for (a, b) in [
            ((15., 11.), (15., 11.)),
            ((1., 1.), (1., 17.)),
            ((11., 1.), (52., 1.)),
            ((52., 1.), (11., 1.)),
            ((13., 5.), (2., 4.99999999999997)),
            ((-63., 5.), (50., 5.)),
            ((0.05, 0.55), (0., 17.)),
            ((33., 12.), (-51., -0.93)),
            ((54., 17.), (11., -2.)),
            ((11., 1.), (32., 1.00001)),
            ((18., -554.), (18.001, 350.)),
            ((-10., -50.), (-22., -18.)),
        ] {
            let line = Segment::new(a, b);
            for r in [0.25, 0.5, 1., 1.25, 2., 4., 5.9375, 14., 64.] {
                let mut out = vec![[0; 4]; 64 * 32];
                line.paint(&mut out, 64, r, [1, 7, 251, 255]);
                for (i, p) in out.iter().enumerate() {
                    let (x, y) = ((i % 64) as f64 + 0.5, (i / 64) as f64 + 0.5);
                    let (dx, dy) = (b.0 - a.0, b.1 - a.1);
                    let t = if a == b {
                        0.
                    } else {
                        (((x - a.0) * dx + (y - a.1) * dy) / (dx * dx + dy * dy)).clamp(0., 1.)
                    };
                    let d = (x - a.0 - t * dx).hypot(y - a.1 - t * dy);
                    let mut expected = 0.5 + r - d;
                    if (t == 0. || t == 1.) && d > 0. {
                        // Project the cap onto the first octant. Evaluate the
                        // result independently of the scan-line traversal.
                        let (ox, oy) = (x - a.0 - t * dx, y - a.1 - t * dy);
                        let (u, v) = if a == b {
                            (ox.abs(), oy.abs())
                        } else {
                            let len = dx.hypot(dy);
                            (
                                (ox * dx + oy * dy).abs() / len,
                                (oy * dx - ox * dy).abs() / len,
                            )
                        };
                        let (far, near) = (u.max(v), u.min(v));
                        let k = 2_f64.sqrt() - 1.;
                        let ex = (far - r).max(0.);
                        let ey = (near - k * r).max(0.);
                        let diagonal = ((far + near - 2_f64.sqrt() * r) / 2.).max(0.);
                        let tx = far - ex.max(diagonal);
                        let ty = near - ey.min(diagonal);
                        let from_center = tx.hypot(ty);
                        let along = if ex > ey {
                            ex + k * ey
                        } else {
                            2_f64.sqrt() * diagonal
                        };
                        let gap = r - from_center;
                        expected = 0.5 + (r - tx).min(gap + gap * gap / (2. * from_center)) - along;
                    }
                    assert!(
                        p[3].abs_diff((expected * 255.).round() as u8) <= 1,
                        "{a:?}->{b:?} at {x},{y}, r={r}"
                    );
                    if p[3] > 0 {
                        assert_eq!(&p[..3], &[1, 7, 251]);
                    }
                }
            }
        }
    }
}
