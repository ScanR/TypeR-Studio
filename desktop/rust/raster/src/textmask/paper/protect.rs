use super::{INSIDE, Pixel, Sample, TOLERANCE, Window, fit::Paper};

impl Window {
    fn boundary(&self, i: usize) -> bool {
        i < self.w
            || i >= self.w * (self.h - 1)
            || i.is_multiple_of(self.w)
            || i % self.w == self.w - 1
    }
    fn depths(&self, dist: &[u8], points: &mut Vec<usize>) -> Vec<u16> {
        let mut depth = vec![0u16; dist.len()];
        points.retain(|&i| {
            if self.boundary(i)
                || dist[i - 1] != INSIDE
                || dist[i + 1] != INSIDE
                || dist[i - self.w] != INSIDE
                || dist[i + self.w] != INSIDE
            {
                depth[i] = 1;
                true
            } else {
                false
            }
        });
        let mut k = 0;
        while k < points.len() {
            let i = points[k];
            k += 1;
            self.around(i, |n| {
                if dist[n] == INSIDE && depth[n] == 0 {
                    depth[n] = depth[i] + 1;
                    points.push(n);
                }
            });
        }
        depth
    }
    fn find_rules(
        &self,
        dist: &[u8],
        off: &impl Fn(usize) -> bool,
        queue: &mut Vec<usize>,
    ) -> Vec<u8> {
        let mut lines = vec![0u8; dist.len()];
        let marked: Vec<_> = (0..dist.len()).map(off).collect();
        let long = 24.max(4 * self.band);
        let thick = 3.max(self.band.div_ceil(2));
        for (n, m, row, col) in [(self.h, self.w, self.w, 1), (self.w, self.h, 1, self.w)] {
            if m < long {
                continue;
            }
            let mut wide = vec![false; dist.len()];
            for y in 0..n {
                let mut start = 0;
                for x in 0..=m {
                    if x < m && marked[y * row + x * col] {
                        continue;
                    }
                    if x - start >= long {
                        for j in start..x {
                            wide[y * row + j * col] = true;
                        }
                    }
                    start = x + 1;
                }
            }
            for x in 0..m {
                let mut start = 0;
                for y in 0..=n {
                    if y < n && wide[y * row + x * col] {
                        continue;
                    }
                    if y - start <= thick {
                        for j in start..y {
                            lines[j * row + x * col] = 1;
                        }
                    }
                    start = y + 1;
                }
            }
        }
        // A ruled edge or panel border must be connected to the outside.
        let mut rules = vec![0; dist.len()];
        for start in 0..dist.len() {
            if lines[start] == 0 {
                continue;
            }
            let mut outside = false;
            queue.clear();
            queue.push(start);
            lines[start] = 0;
            let mut k = 0;
            while k < queue.len() {
                let i = queue[k];
                k += 1;
                let d = dist[i];
                outside |= d != INSIDE && (d == 0 || d as usize >= self.band || self.boundary(i));
                self.around(i, |j| {
                    if lines[j] != 0 {
                        lines[j] = 0;
                        queue.push(j);
                    }
                });
            }
            if outside {
                for &j in queue.iter() {
                    rules[j] = 3;
                }
            }
        }
        rules
    }
    pub(super) fn preserve(
        &self,
        dist: &[u8],
        queue: &mut Vec<usize>,
        samples: &[Sample],
        pixels: &[Pixel],
        bg: &Paper,
    ) -> Option<Vec<u8>> {
        let mut kept = vec![0u8; dist.len()];
        if !samples.iter().any(|s| s.d == 1 && !s.keep) {
            return Some(kept);
        }
        let depth = self.depths(dist, queue);
        let limit = (self.margin + 1) as u16;
        let off = |i| {
            let [u, v] = self.uv(i);
            (0..3).any(|c| (f64::from(pixels[i][c]) - bg.at(u, v, c)).abs() > TOLERANCE)
        };
        let mut deepest = 0u16;
        for retry in [false, true] {
            if retry {
                kept = self.find_rules(dist, &off, queue);
            }
            queue.clear();
            if retry {
                queue.extend(
                    kept.iter()
                        .enumerate()
                        .filter_map(|(i, &v)| (v == 3).then_some(i)),
                );
            }
            for p in samples {
                if p.d != 1 || p.keep || kept[p.index] != 0 {
                    continue;
                }
                kept[p.index] = 2;
                queue.push(p.index);
            }
            let mut k = 0;
            deepest = 0;
            while k < queue.len() {
                let i = queue[k];
                k += 1;
                self.around(i, |j| {
                    if dist[j] == INSIDE && kept[j] == 0 && off(j) {
                        kept[j] = 1;
                        deepest = deepest.max(depth[j]);
                        queue.push(j);
                    }
                });
            }
            if deepest <= limit {
                return Some(kept);
            }
        }
        // Border ink intruding past the margin may still be a balloon
        // outline. Demand three clear pixels before the first letter.
        queue.clear();
        let mut near = vec![0u16; dist.len()];
        for i in 0..dist.len() {
            if kept[i] == 1 && depth[i] > limit {
                near[i] = 1;
                queue.push(i);
            }
        }
        let mut k = 0;
        let mut closest = u16::MAX;
        while k < queue.len() {
            let i = queue[k];
            k += 1;
            if dist[i] == INSIDE && kept[i] == 0 && off(i) {
                if near[i] < 4 {
                    return None;
                }
                if depth[i] > limit {
                    closest = closest.min(depth[i]);
                }
            }
            if near[i] as usize > self.band * 2 {
                continue;
            }
            self.around(i, |j| {
                if near[j] == 0 {
                    near[j] = near[i] + 1;
                    queue.push(j);
                }
            });
        }
        (closest != u16::MAX && deepest < closest).then_some(kept)
    }
}
