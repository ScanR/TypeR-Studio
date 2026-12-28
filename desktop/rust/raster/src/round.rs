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
    dx: f64,
    dy: f64,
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
            dx,
            dy,
            length,
            nx: dx * scale,
            ny: dy * scale,
        }
    }
    fn span(&self, y: f64, r: f64, w: usize) -> (usize, usize) {
        let mut lo = f64::INFINITY;
        let mut hi = f64::NEG_INFINITY;
        for (x0, y0) in [(self.ax, self.ay), (self.bx, self.by)] {
            let d = y - y0;
            if d.abs() <= r {
                let u = (r * r - d * d).sqrt();
                lo = lo.min(x0 - u);
                hi = hi.max(x0 + u);
            }
        }
        // The hull is the union of the end discs and their common
        // tangents. For horizontal segments both extremes lie on discs.
        if self.dy > 0. {
            for side in [-r, r] {
                let at = y - self.ay + side * self.nx;
                if at >= 0. && at <= self.dy {
                    let x = self.ax + side * self.ny + at / self.dy * self.dx;
                    lo = lo.min(x);
                    hi = hi.max(x);
                }
            }
        }
        (
            ((lo - 0.5).ceil() as usize).min(w),
            ((hi + 0.5).floor() as usize).min(w),
        )
    }
    fn alpha(&self, x: f64, y: f64, r: f64) -> u8 {
        let (u, v) = (x - self.ax, y - self.ay);
        let project = u * self.nx + v * self.ny;
        let coverage = if project > 0. && project < self.length {
            0.5 + r - (u * self.ny - v * self.nx).abs()
        } else {
            let (qx, qy) = if project <= 0. {
                (u, v)
            } else {
                (x - self.bx, y - self.by)
            };
            let d = (qx * qx + qy * qy).sqrt();
            let gap = r - d;
            // Inside a circular cap, the first-order distance at the
            // pixel centre underestimates coverage by a second-order term.
            0.5 + gap
                + if gap > 0. && d > 0. && r >= 1. {
                    gap * gap / (2. * d)
                } else {
                    0.
                }
        };
        (coverage * 255. + 0.5) as u8
    }
    fn paint(&self, out: &mut [Pixel], w: usize, r: f64, rgb: Pixel) {
        let first = ((self.ay - r).floor() as usize).min(out.len() / w);
        let last = ((self.by + r).ceil() as usize).min(out.len() / w);
        if first >= last {
            return;
        }
        for (y, line) in out[first * w..last * w].chunks_exact_mut(w).enumerate() {
            let y = first + y;
            let y = y as f64 + 0.5;
            let (l, h) = self.span(y, r + 0.5, w);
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
        let mut surface = Surface::new(w, radius, out, &mut p.src, clipped.then_some(&p.mask));
        let color = [(rgb >> 16) as u8, (rgb >> 8) as u8, rgb as u8, 255];
        let start = p.grid[0];
        let mut a = (start[0] - left, start[1] - top);
        if first {
            let b = (a.0 + 0.01, a.1);
            Segment::new(a, b).paint(surface.ink(), w, radius, color);
            surface.clip(a, b);
        }
        let max_x = w as f64 + radius;
        let max_y = h as f64 + radius;
        for &[x, y] in p.grid.iter().skip(1) {
            let b = (x - left, y - top);
            if !(a.0.max(b.0) < -radius
                || a.0.min(b.0) > max_x
                || a.1.max(b.1) < -radius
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
    fn interior_spans_and_endpoints_match_independent_distance() {
        for (a, b) in [
            ((15., 11.), (15., 11.)),
            ((1., 1.), (1., 17.)),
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
                    if (t == 0. || t == 1.) && d < r && r >= 1. && d > 0. {
                        expected += (r - d).powi(2) / (2. * d);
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
