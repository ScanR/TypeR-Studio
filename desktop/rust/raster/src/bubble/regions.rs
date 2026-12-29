use super::Workspace;
use crate::{pixels::Pixel, wand};
#[derive(Clone, Copy, Default)]
struct Region {
    bounds: [usize; 4],
    area: usize,
    thick: bool,
}
impl Workspace {
    pub fn pick(
        &mut self,
        src: &[Pixel],
        mask: &mut [u8],
        w: usize,
        x: usize,
        y: usize,
        tolerance: u8,
    ) {
        let h = src.len() / w;
        let mut regions = [Region::default(); 256];
        let mut votes = [0u8; 256];
        let mut order = Vec::with_capacity(16);
        let mut next = 1;
        let mut discover = |start: usize, labels: &mut [u8], regions: &mut [Region; 256]| {
            let id = next;
            if id > 255 {
                return 0;
            }
            next += 1;
            let (bounds, area) = wand::region(src, w, labels, start, tolerance, id as u8);
            let [l, t, r, b] = bounds;
            let (width, height) = (r - l + 1, b - t + 1);
            let touches = (l == 0) as u8 + (t == 0) as u8 + (r + 1 == w) as u8 + (b + 1 == h) as u8;
            let leaks = touches >= 3
                || area as f64 > src.len() as f64 * 0.3
                || (width * height) as f64 > src.len() as f64 * 0.6;
            // A radius of eight must fit inside the region, including
            // the one-pixel exterior border of the bounding rectangle.
            let thick = !leaks && width >= 15 && height >= 15 && {
                let stride = width + 2;
                let depth = self.distance.run(stride, height + 2, |p| {
                    let x = p % stride;
                    let y = p / stride;
                    x == 0
                        || x > width
                        || y == 0
                        || y > height
                        || labels[(y + t - 1) * w + l + x - 1] != id as u8
                });
                depth.iter().any(|&v| v >= 8.)
            };
            regions[id] = Region {
                bounds: [l, t, r + 1, b + 1],
                area,
                thick,
            };
            id
        };
        let mut best = discover(y * w + x, mask, &mut regions);
        if !regions[best].thick {
            for [dx, dy] in self.rays {
                let mut past = None;
                for step in 1..300 {
                    let px = (x as f64 + dx * step as f64 + 0.5).floor();
                    let py = (y as f64 + dy * step as f64 + 0.5).floor();
                    if !(px >= 0. && px < w as f64 && py >= 0. && py < h as f64) {
                        break;
                    }
                    let i = py as usize * w + px as usize;
                    let mut id = mask[i] as usize;
                    if id == 1 && past.is_none() {
                        continue;
                    }
                    if step - *past.get_or_insert(step) > 8 {
                        break;
                    }
                    if id == 0 {
                        id = discover(i, mask, &mut regions);
                        if id == 0 {
                            break;
                        }
                    }
                    if id == 1 || !regions[id].thick {
                        continue;
                    }
                    if votes[id] == 0 {
                        order.push(id);
                    }
                    votes[id] += 1;
                    break;
                }
            }
            best = 0;
            for id in order {
                if votes[id] > votes[best] {
                    best = id;
                }
            }
        }
        let Region {
            bounds: [l, t, r, b],
            area,
            ..
        } = regions[best];
        if best > 0 && area < 300 {
            best = 256;
        }
        self.picked = [best, l, t, r, b];
    }

    pub fn fill_holes(&mut self, mask: &mut [u8], w: usize) {
        let stack = &mut self.stack;
        stack.clear();
        let n = mask.len();
        let bottom = n - w;
        // A mask may have 255 rather than 1 for a marked pixel.
        for value in mask.iter_mut() {
            *value = u8::from(*value != 0);
        }
        let mut push = |i: usize| {
            if mask[i] == 0 {
                mask[i] = 2;
                stack.push(i);
            }
        };
        for x in 0..w {
            push(x);
            push(bottom + x);
        }
        for i in (0..n).step_by(w) {
            push(i);
            push(i + w - 1);
        }
        while let Some(i) = stack.pop() {
            neighbors(i, w, mask.len(), |j| {
                if mask[j] == 0 {
                    mask[j] = 2;
                    stack.push(j);
                }
            });
        }
        for value in mask {
            *value = u8::from(*value != 2);
        }
    }
    pub fn components(&mut self, mask: &[u8], w: usize) {
        let (n, labels, sizes, stack) = (
            mask.len(),
            &mut self.labels,
            &mut self.sizes,
            &mut self.stack,
        );
        labels.resize(n, 0);
        labels.fill(0);
        sizes.clear();
        sizes.push(0);
        stack.clear();
        for start in 0..n {
            if labels[start] != 0 || mask[start] == 0 {
                continue;
            }
            let id = sizes.len() as u32;
            labels[start] = id;
            stack.push(start);
            let mut size = 0;
            while let Some(i) = stack.pop() {
                size += 1;
                neighbors(i, w, n, |j| {
                    if labels[j] == 0 && mask[j] != 0 {
                        labels[j] = id;
                        stack.push(j);
                    }
                });
            }
            sizes.push(size);
        }
    }
}
#[inline]
fn neighbors(i: usize, w: usize, n: usize, mut visit: impl FnMut(usize)) {
    let x = i % w;
    if x > 0 {
        visit(i - 1);
    }
    if x + 1 < w {
        visit(i + 1);
    }
    if i >= w {
        visit(i - w);
    }
    if i + w < n {
        visit(i + w);
    }
}
