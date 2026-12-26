use super::{Grid, extend};
use crate::{pixels, textmask::grow};

impl Grid {
    // At this stage the silhouette is still coarse. A long piece of ink
    // enclosed by it belongs to a drawing rather than a letter.
    pub(super) fn drawing(&mut self) -> bool {
        let (w, h) = (self.w, self.h);
        self.seen.fill(0);
        self.queue.clear();
        let mut push = |i: usize| {
            if self.grown[i] == 0 && self.seen[i] == 0 {
                self.seen[i] = 1;
                self.queue.push(i);
            }
        };
        for x in 0..w {
            push(x);
            push((h - 1) * w + x);
        }
        for y in 0..h {
            push(y * w);
            push((y + 1) * w - 1);
        }
        extend(&mut self.queue, &mut self.seen, w, |i| self.grown[i] == 0);
        for i in 0..w * h {
            if self.seen[i] == 0 {
                if self.grown[i] == 0 && self.ink[i] != 0 {
                    return true;
                }
                self.grown[i] = 1;
            }
        }
        false
    }

    pub(super) fn crop(&mut self, mask: &[u8]) -> Option<[usize; 4]> {
        let (w, h, s) = (self.w, self.h, self.step);
        let [mw, mh] = self.page;
        let [left, top, sw, sh] = self.mask;
        let mut l = w;
        let mut r = 0usize;
        let mut t = h;
        let mut b = 0usize;
        for (i, &v) in self.grown.iter().enumerate() {
            if v == 0 {
                continue;
            }
            let x = i % w;
            let y = i / w;
            l = l.min(x);
            t = t.min(y);
            r = r.max(x + 1);
            b = b.max(y + 1);
        }
        // Exclude the part outside of the actual selection up front.
        let x0 = (l.saturating_sub(1) * s).max(left.max(0) as usize);
        let y0 = (t.saturating_sub(1) * s).max(top.max(0) as usize);
        let x1 = ((r + 1) * s).min(mw).min((left + sw).max(0) as usize);
        let y1 = ((b + 1) * s).min(mh).min((top + sh).max(0) as usize);
        if x1 <= x0 || y1 <= y0 {
            return None;
        }
        let (bw, bh) = (x1 - x0, y1 - y0);
        let near = grow(&self.grown, w, h, 1);
        self.cut.resize(bw * bh, 0);
        for y in y0..y1 {
            let src = (y as i32 - top) as usize * sw as usize;
            let row = (y - y0) * bw;
            let cells = y / s * w;
            for x in x0..x1 {
                self.cut[row + x - x0] = u8::from(
                    near[cells + x / s] != 0 && mask[src + (x as i32 - left) as usize] != 0,
                );
            }
        }
        // Chebyshev distance, then row-major order break ties.
        let [px, py] = self.point;
        let mut start = None;
        let mut best = 3 * s + 1;
        let reach = (3 * s) as i32;
        for y in (py - reach).max(y0 as i32)..=(py + reach).min(y1 as i32 - 1) {
            for x in (px - reach).max(x0 as i32)..=(px + reach).min(x1 as i32 - 1) {
                let dist = px.abs_diff(x).max(py.abs_diff(y)) as usize;
                let i = (y as usize - y0) * bw + x as usize - x0;
                if dist < best && self.cut[i] != 0 {
                    best = dist;
                    start = Some(i);
                }
            }
        }
        let start = start?;
        // Mark full runs as visited. Pending work stays proportional to
        // the frontier even when the selected white area spans most of a page.
        self.queue.clear();
        self.queue.push(start);
        while let Some(at) = self.queue.pop() {
            if self.cut[at] != 1 {
                continue;
            }
            let row = at / bw * bw;
            let mut a = at;
            let mut z = at + 1;
            while a > row && self.cut[a - 1] == 1 {
                a -= 1;
            }
            while z < row + bw && self.cut[z] == 1 {
                z += 1;
            }
            self.cut[a..z].fill(2);
            for dest in [
                row.checked_sub(bw),
                (row + bw < self.cut.len()).then_some(row + bw),
            ]
            .into_iter()
            .flatten()
            {
                let mut run = false;
                for i in dest + (a - row)..dest + (z - row) {
                    if self.cut[i] == 1 {
                        if !run {
                            self.queue.push(i);
                        }
                        run = true;
                    } else {
                        run = false;
                    }
                }
            }
        }
        for v in &mut self.cut {
            *v = u8::from(*v == 2);
        }
        Some([x0, y0, bw, bh])
    }
}

// Reject a panel when its selection surrounds a large island, or wraps
// another white patch, such as a complete speech balloon inside a gutter.
fn enclosed(field: &mut [u8], w: usize, limit: f64, queue: &mut Vec<usize>) -> bool {
    let n = field.len();
    for start in 0..n {
        if field[start] != 0 {
            continue;
        }
        queue.clear();
        queue.push(start);
        field[start] = 1;
        let mut count = 0;
        let mut open = false;
        while let Some(i) = queue.pop() {
            count += 1;
            let x = i % w;
            if i < w || i >= n - w || x == 0 || x + 1 == w {
                open = true;
            }
            super::visit(i, w, n, |j| {
                if field[j] == 0 {
                    field[j] = 1;
                    queue.push(j);
                }
            });
        }
        if !open && f64::from(count) > limit {
            return true;
        }
    }
    false
}

#[unsafe(no_mangle)]
pub extern "C" fn bubble_island(w: usize, h: usize, page: f64) -> i32 {
    pixels::with(|p| {
        super::super::with(|s| {
            if crate::area(w, h) != Some(p.mask.len())
                || p.src.len() != p.mask.len()
                || !page.is_finite()
                || page <= 0.
            {
                return -1;
            }
            s.compact.clear();
            s.compact.extend(
                p.mask
                    .iter()
                    .zip(&p.src)
                    .map(|(&mark, p)| u8::from(mark != 0 || crate::textmask::luminance(p) < 200.)),
            );
            i32::from(
                !enclosed(&mut p.mask, w, page * 0.004, &mut s.stack)
                    && !enclosed(&mut s.compact, w, page * 0.0015, &mut s.stack),
            )
        })
    })
}
