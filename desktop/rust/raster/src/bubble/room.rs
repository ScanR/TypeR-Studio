//! Geometry for aligning text in speech balloons. Keep the page in a
//! dedicated instance while probing several letters or positions, and
//! return a tightly boxed copy of each component, not a document-sized mask.
use super::{Workspace, with};
use crate::{pixels, wand};

#[unsafe(no_mangle)]
pub extern "C" fn room_probe(w: usize, h: usize, x: usize, y: usize, tolerance: u32) -> *const u8 {
    pixels::with(|p| {
        with(|s| {
            if crate::area(w, h) != Some(p.src.len())
                || p.src.len() != p.mask.len()
                || x >= w
                || y >= h
                || tolerance > 255
            {
                return std::ptr::null();
            }
            if let Some([l, t, r, b]) = s.last_box {
                if r > w || b > h {
                    return std::ptr::null();
                }
                for row in p.mask[t * w..b * w].chunks_exact_mut(w) {
                    row[l..r].fill(0);
                }
            } else {
                p.mask.fill(0);
            }
            let ([l, t, r, b], _) =
                wand::region(&p.src, w, &mut p.mask, y * w + x, tolerance as u8, 1);
            p.bounds = [l, t, r + 1, b + 1];
            s.last_box = Some(p.bounds);
            s.compact.clear();
            s.compact.reserve((r + 1 - l) * (b + 1 - t));
            for row in p.mask[t * w..(b + 1) * w].chunks_exact(w) {
                s.compact.extend_from_slice(&row[l..=r]);
            }
            s.compact.as_ptr()
        })
    })
}

impl Workspace {
    fn interior(&mut self, mask: &[u8], w: usize, h: usize) -> usize {
        let stride = w + 2;
        let mut own = 0;
        self.compact.resize((h + 2) * stride, 0);
        self.compact.fill(0);
        for (src, dst) in mask
            .chunks_exact(w)
            .zip(self.compact[stride..].chunks_exact_mut(stride))
        {
            for (&p, v) in src.iter().zip(&mut dst[1..]) {
                *v = u8::from(p != 0);
                own += *v as usize;
            }
        }
        own
    }
}

// Select the largest disc radius that leaves a useful centre. The
// eroded mask for every smaller radius uses the same distance grid.
#[unsafe(no_mangle)]
pub extern "C" fn room_open(w: usize, h: usize, mut radius: usize, min_pixels: usize) -> u32 {
    pixels::with(|p| {
        with(|s| {
            if crate::area(w, h) != Some(p.mask.len()) || w.max(h) > 500000 || radius > w.min(h) / 2
            {
                return 0;
            }
            s.interior(&p.mask, w, h);
            let stride = w + 2;
            let d = s.distance.squared(stride, h + 2, |i| s.compact[i] == 0);
            p.bounds = [0, 0, w, h];
            while radius > 0 {
                let threshold = (radius * radius) as f32;
                let (mut l, mut t, mut r, mut b) = (w, h, 0, 0);
                for y in radius..h - radius {
                    let base = (y + 1) * stride + 1;
                    let row = &d[base + radius..base + w - radius];
                    if let Some(x) = row.iter().position(|&v| v > threshold) {
                        l = l.min(radius + x);
                        let end = row.iter().rposition(|&v| v > threshold).unwrap();
                        r = r.max(radius + end + 1);
                        t = t.min(y);
                        b = y + 1;
                    }
                }
                if r > l + 1
                    && b > t + 1
                    && (r - l + 2 * radius) * (b - t + 2 * radius) >= min_pixels
                {
                    p.bounds = [l - radius, t - radius, r + radius, b + radius];
                    break;
                }
                radius /= 2;
            }
            1
        })
    })
}

// The drag tool needs both the exact depth field and the opened body.
// 0 rejects a drawing that surrounds more empty space than paper.
// A negative return lets the shared implementation handle unsupported sizes.
#[unsafe(no_mangle)]
pub extern "C" fn room_body(w: usize, h: usize, mut radius: usize) -> i32 {
    pixels::with(|p| {
        with(|s| {
            if crate::area(w, h) != Some(p.mask.len()) || w.max(h) > 500000 || radius > w.min(h) / 2
            {
                return -1;
            }
            let own = s.interior(&p.mask, w, h);
            let (w, h) = (w + 2, h + 2);
            let mut interior = std::mem::take(&mut s.compact);
            s.fill_holes(&mut interior, w);
            s.compact = interior;
            let area = s.compact.iter().map(|&v| v as usize).sum::<usize>();
            if own * 2 < area {
                return 0;
            }
            let d = s.distance.squared(w, h, |i| s.compact[i] == 0);
            s.depth.clear();
            s.depth.extend_from_slice(d);
            let highest = s.depth.iter().copied().fold(0., f32::max);
            while radius > 0 && highest <= (radius * radius) as f32 {
                radius /= 2;
            }
            let body = &mut s.body;
            body.clear();
            if radius == 0 {
                body.extend_from_slice(&s.compact);
            } else {
                let r2 = (radius * radius) as f32;
                let dist = s.distance.squared(w, h, |i| s.depth[i] > r2);
                body.extend(
                    s.compact
                        .iter()
                        .zip(dist)
                        .map(|(&m, &v)| m & u8::from(v <= r2)),
                );
            }
            (radius + 1) as i32
        })
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn room_field(id: usize) -> *const u8 {
    with(|s| match id {
        0 => s.compact.as_ptr(),
        1 => s.body.as_ptr(),
        2 => s.depth.as_ptr().cast(),
        _ => std::ptr::null(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn opened_body_has_a_padded_outside_and_fills_text() {
        let (w, h) = (13, 23);
        pixels::with(|p| {
            p.mask = vec![1; w * h];
            p.mask[56] = 0;
        });
        assert_eq!(room_body(w, h, 4), 5);
        with(|s| {
            assert_eq!(s.depth[12 * (w + 2) + 7], 49.);
            assert_eq!(s.depth[12 * (w + 2)], 0.);
            assert_eq!(s.body[5 * (w + 2) + 5], 1);
            assert_eq!(s.body[w + 3], 0);
        });
    }
}
