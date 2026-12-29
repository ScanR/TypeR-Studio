//! Recover dotted ellipses which small detection boxes tend to miss.
//! Keep isolated runs of 3-12 equally spaced dots on a light background.
use super::{Bounds, Pixel, flood, luminance};

#[derive(Clone, Copy)]
struct Dot {
    id: u32,
    b: Bounds,
    center: [f64; 2],
    d: f64,
}
impl Dot {
    fn clear(&self, axis: usize, labels: &[u32], mask: &[u8], w: usize, h: usize) -> bool {
        let r = (self.d * 1.5).ceil() as usize;
        let (rx, ry) = if axis == 0 { (0, r) } else { (r, 0) };
        for y in self.b.top.saturating_sub(ry)..=(self.b.bottom + ry).min(h - 1) {
            for x in self.b.left.saturating_sub(rx)..=(self.b.right + rx).min(w - 1) {
                let i = y * w + x;
                if labels[i] != 0 && labels[i] != self.id && mask[i] == 0 {
                    return false;
                }
            }
        }
        true
    }
}
fn paper(
    chain: &[Dot],
    axis: usize,
    labels: &[u32],
    mask: &[u8],
    rgb: &[Pixel],
    w: usize,
    h: usize,
) -> bool {
    let [mut x0, mut y0, mut x1, mut y1] = [w, h, 0, 0];
    let mut d = 0f64;
    for dot in chain {
        x0 = x0.min(dot.b.left);
        x1 = x1.max(dot.b.right);
        y0 = y0.min(dot.b.top);
        y1 = y1.max(dot.b.bottom);
        d = d.max(dot.d);
    }
    let near = d.ceil() as usize;
    let far = (d * 1.5).ceil() as usize;
    let (rx, ry) = if axis == 0 { (near, far) } else { (far, near) };
    let (mut around, mut light) = (0, 0);
    for y in y0.saturating_sub(ry)..=(y1 + ry).min(h - 1) {
        for x in x0.saturating_sub(rx)..=(x1 + rx).min(w - 1) {
            let i = y * w + x;
            if mask[i] != 0 {
                continue;
            }
            if labels[i] != 0 {
                if chain.iter().any(|d| d.id == labels[i]) {
                    continue;
                }
                return false;
            }
            around += 1;
            if luminance(&rgb[i]) >= 200. {
                light += 1;
            }
        }
    }
    around != 0 && f64::from(light) >= f64::from(around) * 0.9
}
pub(super) fn recover(mask: &mut [u8], rgb: &[Pixel], w: usize, h: usize) {
    let side = (w.max(h) as f64).min(w.min(h) as f64 * 1.5);
    let least = (side * 0.0012).round().max(2.) as usize;
    let most = (side * 0.012).round().max(8.) as usize;
    let mut labels: Vec<_> = rgb
        .iter()
        .map(|p| if luminance(p) < 128. { u32::MAX } else { 0 })
        .collect();
    let mut dots = Vec::new();
    let mut stack = Vec::new();
    let mut id = 0;
    for start in 0..labels.len() {
        if labels[start] != u32::MAX {
            continue;
        }
        id += 1;
        let b = flood::<true>(&mut labels, w, start, id, None, &mut stack);
        let x = b.right + 1 - b.left;
        let y = b.bottom + 1 - b.top;
        if x < least
            || y < least
            || x > most
            || y > most
            || x as f64 > y as f64 * 1.7
            || y as f64 > x as f64 * 1.7
            || (b.count as f64) < (x * y) as f64 * 0.55
        {
            continue;
        }
        dots.push(Dot {
            id,
            b,
            center: [
                (b.left + b.right) as f64 / 2.,
                (b.top + b.bottom) as f64 / 2.,
            ],
            d: (x + y) as f64 / 2.,
        });
    }
    if dots.len() < 3 {
        return;
    }
    let mut used = vec![false; id as usize + 1];
    let mut chain = Vec::with_capacity(13);
    for axis in 0..=1 {
        let v = 1 - axis;
        let mut sorted: Vec<_> = dots
            .iter()
            .filter(|d| !used[d.id as usize] && d.clear(axis, &labels, mask, w, h))
            .copied()
            .collect();
        sorted.sort_by(|a, b| a.center[axis].total_cmp(&b.center[axis]));
        for (i, &first) in sorted.iter().enumerate() {
            if used[first.id as usize] {
                continue;
            }
            chain.clear();
            chain.push(first);
            let mut last = first;
            let mut step = 0.;
            for &dot in &sorted[i + 1..] {
                let gap = dot.center[axis] - last.center[axis];
                if gap > last.d * 3.5 || step != 0. && gap > step * 1.3 {
                    break;
                }
                if used[dot.id as usize]
                    || (dot.center[v] - last.center[v]).abs() > last.d * 0.35
                    || (dot.d - last.d).abs() > last.d * 0.35
                    || gap < last.d * 1.15
                    || step != 0. && gap < step * 0.7
                {
                    continue;
                }
                if step == 0. {
                    step = gap;
                }
                chain.push(dot);
                last = dot;
                if chain.len() > 12 {
                    break;
                }
            }
            if (3..=12).contains(&chain.len()) && paper(&chain, axis, &labels, mask, rgb, w, h) {
                for dot in &chain {
                    used[dot.id as usize] = true;
                }
            }
        }
    }
    for dot in dots {
        if !used[dot.id as usize] {
            continue;
        }
        for y in dot.b.top..=dot.b.bottom {
            for x in dot.b.left..=dot.b.right {
                let i = y * w + x;
                if labels[i] == dot.id {
                    mask[i] = 1;
                }
            }
        }
    }
}
