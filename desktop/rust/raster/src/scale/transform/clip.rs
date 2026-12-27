//! Clip a transformed rectangle one output row at a time. Both
//! inverse coordinates are affine on a scanline. Use the same
//! comparisons and evaluation order as the sampler, even for turns
//! close to 90 degrees and for values exactly on an edge.
use super::Plane;
use std::ops::Range;

fn restrict(r: Range<usize>, slope: f64, bias: f64, low: f64, high: f64) -> Range<usize> {
    if low >= high || r.is_empty() {
        return r.start..r.start;
    }
    let at = |i: usize| slope * (i as f64 + 0.5) + bias;
    let (a, b) = (at(r.start), at(r.end - 1));
    if a.min(b) >= low && a.max(b) < high {
        return r;
    }
    if a.max(b) < low || a.min(b) >= high {
        return r.start..r.start;
    }
    let boundary = |limit| {
        let mut i = r.start;
        let mut j = r.end;
        while i < j {
            let k = (j + i) / 2;
            if (at(k) < limit) == (slope >= 0.) {
                i = k + 1;
            } else {
                j = k;
            }
        }
        i
    };
    if slope >= 0. {
        (if a >= low { r.start } else { boundary(low) })..(if b < high {
            r.end
        } else {
            boundary(high)
        })
    } else {
        (if a < high { r.start } else { boundary(high) })..(if b >= low {
            r.end
        } else {
            boundary(low)
        })
    }
}
impl Plane {
    pub(super) fn clip(
        &self,
        range: Range<usize>,
        bias: [f64; 2],
        size: [f64; 2],
        pad: [f64; 2],
    ) -> Range<usize> {
        let r = restrict(range, self.a, bias[0], pad[0], size[0] - pad[0]);
        restrict(r, self.b, bias[1], pad[1], size[1] - pad[1])
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cut_at_half_pixels_matches_a_full_scan_in_both_directions() {
        for n in [1, 2, 3, 7, 17, 93, 371] {
            for m in [-1e19, -3., -0.8, -1e-14, -0., 1e-14, 0.3, 1., 2., 1e19] {
                for b in [-19., -0.5, 0., 0.5, 1.5, 32.5, 350., 1e19] {
                    for (left, right) in [
                        (-1., 1.),
                        (-10., 35.),
                        (0., 2.),
                        (7., 64.),
                        (1., 1.),
                        (1., -1.),
                    ] {
                        let r = n / 7..n;
                        let got = restrict(r.clone(), m, b, left, right);
                        let expected = r.filter(|&i| {
                            let x = m * (i as f64 + 0.5) + b;
                            x >= left && x < right
                        });
                        assert!(got.eq(expected), "{n} {m} {b} {left} {right}");
                    }
                }
            }
        }
    }
}
