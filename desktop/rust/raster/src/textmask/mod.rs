//! Postprocess detections on the original page. Binary masks and bounding
//! boxes stay in page coordinates. No model or account data crosses the ABI.
mod blocks;
mod dots;
mod groups;
mod paper;
use crate::{
    area,
    pixels::{self, Pixel},
};
use std::{cell::RefCell, ptr};
pub(super) fn luminance(p: &Pixel) -> f64 {
    f64::from(p[0]) * 0.299 + f64::from(p[1]) * 0.587 + f64::from(p[2]) * 0.114
}
pub(super) fn grow(mask: &[u8], w: usize, h: usize, r: usize) -> Vec<u8> {
    if r == 0 {
        return mask.to_vec();
    }
    let r = r.min(w.max(h));
    let mut out = vec![0; mask.len()];
    let mut last = vec![0u32; w];
    let mut ready = 0;
    for (y, row) in mask.chunks_exact(w).enumerate() {
        let mut next = 0;
        for (x, &on) in row.iter().enumerate() {
            if on == 0 {
                continue;
            }
            let end = (x + r + 1).min(w);
            let start = next.max(x.saturating_sub(r));
            last[start..end].fill((y + r + 1) as u32);
            next = end;
            if end == w {
                break;
            }
        }
        let end = if y + 1 == h {
            h
        } else {
            (y + 1).saturating_sub(r)
        };
        while ready < end {
            for (dst, &until) in out[ready * w..][..w].iter_mut().zip(&last) {
                *dst = u8::from(until > ready as u32);
            }
            ready += 1;
        }
    }
    out
}

#[derive(Default, Clone, Copy)]
struct Bounds {
    left: usize,
    top: usize,
    right: usize,
    bottom: usize,
    count: usize,
}
// Flood full runs at a time. Mark them before stacking their neighbours.
// Labels follow row-major discovery order even with diagonal connectivity.
fn flood<const DIAGONAL: bool>(
    labels: &mut [u32],
    w: usize,
    start: usize,
    id: u32,
    foreground: Option<&[u8]>,
    stack: &mut Vec<usize>,
) -> Bounds {
    let h = labels.len() / w;
    let mut bounds = Bounds {
        left: w,
        top: h,
        ..Default::default()
    };
    stack.push(start);
    while let Some(p) = stack.pop() {
        if labels[p] != u32::MAX {
            continue;
        }
        let y = p / w;
        let base = y * w;
        let mut left = p;
        let mut right = p + 1;
        while left > base && labels[left - 1] == u32::MAX {
            left -= 1;
        }
        while right < base + w && labels[right] == u32::MAX {
            right += 1;
        }
        labels[left..right].fill(id);
        if let Some(mask) = foreground {
            for (dx, &on) in mask[left..right].iter().enumerate() {
                if on == 0 {
                    continue;
                }
                let x = left + dx - base;
                bounds.left = bounds.left.min(x);
                bounds.right = bounds.right.max(x);
                bounds.top = bounds.top.min(y);
                bounds.bottom = bounds.bottom.max(y);
                bounds.count += 1;
            }
        } else {
            bounds.left = bounds.left.min(left - base);
            bounds.right = bounds.right.max(right - 1 - base);
            bounds.top = bounds.top.min(y);
            bounds.bottom = bounds.bottom.max(y);
            bounds.count += right - left;
        }
        let pad = usize::from(DIAGONAL);
        let x0 = (left - base).saturating_sub(pad);
        let x1 = (right - base + pad).min(w);
        for row in [y.wrapping_sub(1), y + 1] {
            if row >= h {
                continue;
            }
            let start = row * w + x0;
            let mut inside = false;
            for (dx, &label) in labels[start..row * w + x1].iter().enumerate() {
                if !inside && label == u32::MAX {
                    stack.push(start + dx);
                }
                inside = label == u32::MAX;
            }
        }
    }
    bounds
}
fn light(data: &[Pixel], cores: &[u8], w: usize) -> Vec<u32> {
    let mut map: Vec<_> = data
        .iter()
        .zip(cores)
        .map(|(p, &c)| {
            if c == 0 && luminance(p) >= 200. {
                u32::MAX
            } else {
                0
            }
        })
        .collect();
    let mut stack = Vec::new();
    let mut id = 0;
    for start in 0..map.len() {
        if map[start] != u32::MAX {
            continue;
        }
        id += 1;
        flood::<false>(&mut map, w, start, id, None, &mut stack);
    }
    map
}

#[derive(Default)]
struct Workspace {
    labels: Vec<u32>,
    out: Vec<u8>,
    areas: Vec<[u32; 6]>,
    scope: Vec<u8>,
}
impl Workspace {
    fn split(&mut self, mask: &[u8], w: usize, h: usize, r: usize, least: usize) -> bool {
        let group = if r > 0 {
            grow(mask, w, h, r)
        } else {
            Vec::new()
        };
        let seeds = if r > 0 { &group[..] } else { mask };
        self.labels.clear();
        self.labels
            .extend(seeds.iter().map(|&v| if v == 0 { 0 } else { u32::MAX }));
        self.areas.clear();
        self.out.clear();
        let mut stack = Vec::new();
        let mut id = 0;
        for start in 0..seeds.len() {
            if self.labels[start] != u32::MAX {
                continue;
            }
            id += 1;
            let b = flood::<false>(&mut self.labels, w, start, id, Some(mask), &mut stack);
            if b.count < least || b.count == 0 {
                continue;
            }
            let bw = b.right - b.left + 1;
            let bh = b.bottom - b.top + 1;
            let offset = self.out.len();
            if offset + bw * bh > 128 * 1024 * 1024 || self.areas.len() > 262144 {
                return false;
            }
            self.areas
                .push([b.left, b.top, bw, bh, b.count, offset].map(|x| x as u32));
            self.out.resize(offset + bw * bh, 0);
            for (dy, line) in self.out[offset..].chunks_exact_mut(bw).enumerate() {
                let at = (dy + b.top) * w + b.left;
                for (x, v) in line.iter_mut().enumerate() {
                    *v = u8::from(mask[at + x] != 0 && self.labels[at + x] == id);
                }
            }
        }
        true
    }
}
thread_local! {static WORK:RefCell<Workspace>=RefCell::default();}
#[unsafe(no_mangle)]
pub extern "C" fn text_mask(op: u32, w: usize, h: usize, r: usize, least: usize) -> *const u8 {
    pixels::with(|p| {
        WORK.with_borrow_mut(|s| {
            if area(w, h) != Some(p.mask.len()) || w > 500_000 || h > 500_000 {
                return ptr::null();
            }
            match op {
                0 => {
                    s.out = grow(&p.mask, w, h, r);
                    s.out.as_ptr()
                }
                1 if s.split(&p.mask, w, h, r, least) => s.areas.as_ptr().cast(),
                4 if s.groups(&p.mask, &p.src, w, h, r).is_some() => s.areas.as_ptr().cast(),
                2 if p.src.len() == p.mask.len() => {
                    s.labels = light(&p.src, &p.mask, w);
                    s.labels.as_ptr().cast()
                }
                3 if p.src.len() == p.mask.len() => {
                    dots::recover(&mut p.mask, &p.src, w, h);
                    p.mask.as_ptr()
                }
                _ => ptr::null(),
            }
        })
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn text_areas() -> usize {
    WORK.with_borrow(|s| s.areas.len())
}
#[unsafe(no_mangle)]
pub extern "C" fn text_data() -> *const u8 {
    WORK.with_borrow(|s| s.out.as_ptr())
}
#[cfg(test)]
mod tests {
    #[test]
    fn growth_is_a_clipped_square() {
        for (w, h) in [(1usize, 19usize), (51, 1), (24, 49), (137, 11)] {
            let mask: Vec<_> = (0..w * h)
                .map(|i| u8::from((i * 71 + i / 3) % 31 == 10))
                .collect();
            for r in [1usize, 3, 7, 51, 200] {
                let out = super::grow(&mask, w, h, r);
                for (i, &v) in out.iter().enumerate() {
                    let expected = (0..mask.len()).any(|j| {
                        mask[j] > 0 && (i % w).abs_diff(j % w) <= r && (i / w).abs_diff(j / w) <= r
                    });
                    assert_eq!(v != 0, expected, "{w} {h} {i} {r}");
                }
            }
        }
    }
}
