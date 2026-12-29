//! Separate nearby lettering on opposite sides of a balloon outline.
//! Distances are measured from all cores simultaneously. Initial queue
//! order follows the original components, then rows within each one.
use super::{Bounds, Pixel, Workspace, flood, grow, light};
use std::cell::OnceCell;

#[derive(Default)]
struct Contact {
    lit: usize,
    total: usize,
    regions: Vec<(u32, usize)>,
}
impl Contact {
    fn add(&mut self, region: u32) {
        self.total += 1;
        if region == 0 {
            return;
        }
        self.lit += 1;
        if let Some((_, n)) = self.regions.iter_mut().find(|p| p.0 == region) {
            *n += 1;
        } else {
            self.regions.push((region, 1));
        }
    }
    fn placed(&self) -> bool {
        self.total > 0 && self.lit as f64 >= 0.3 * self.total as f64
    }
    fn together(&self, rhs: &Self) -> bool {
        if !self.placed() || !rhs.placed() {
            return true;
        }
        let mut common = 0.;
        for &(id, n) in &self.regions {
            let Some((_, m)) = rhs.regions.iter().find(|p| p.0 == id) else {
                continue;
            };
            common += (n as f64 / self.lit as f64).min(*m as f64 / rhs.lit as f64);
            if common >= 0.4 {
                return true;
            }
        }
        false
    }
}
fn root(parent: &mut [usize], mut i: usize) -> usize {
    while parent[i] != i {
        parent[i] = parent[parent[i]];
        i = parent[i];
    }
    i
}

struct Window<'a> {
    x: usize,
    y: usize,
    w: usize,
    h: usize,
    stride: usize,
    link: usize,
    mine: Vec<u8>,
    owner: Vec<u32>,
    region: &'a OnceCell<Vec<u32>>,
    cores: &'a [u8],
    photo: &'a [Pixel],
}
impl Window<'_> {
    fn neighbours(&self, i: usize) -> [usize; 4] {
        let x = i % self.w;
        [
            if x > 0 { i - 1 } else { i },
            if x + 1 < self.w { i + 1 } else { i },
            if i >= self.w { i - self.w } else { i },
            if i + self.w < self.mine.len() {
                i + self.w
            } else {
                i
            },
        ]
    }
    fn around(&self) -> Option<Vec<usize>> {
        let owners = *self.owner.iter().max()? as usize;
        let mut homes: Vec<_> = (0..=owners).map(|_| Contact::default()).collect();
        let mut contacts = Vec::new();
        // Inspect both sides of each owned edge in one pass. Counting
        // samples follows the same left, right, up, down order as growth.
        for (i, &id) in self.owner.iter().enumerate() {
            if id == 0 {
                continue;
            }
            for j in self.neighbours(i) {
                let other = self.owner[j];
                if other != 0 && other != id && i < j {
                    let pair = (other.min(id), other.max(id));
                    if contacts.last() != Some(&pair) {
                        contacts.push(pair);
                    }
                }
                if self.mine[i] == 0 || self.mine[j] != 0 {
                    continue;
                }
                let regions = self
                    .region
                    .get_or_init(|| light(self.photo, self.cores, self.stride));
                let at = (self.y + j / self.w) * self.stride + self.x + j % self.w;
                let home = &mut homes[id as usize];
                home.add(regions[at]);
                if home.regions.len() > 2048 {
                    return None;
                }
            }
        }
        contacts.sort_unstable();
        contacts.dedup();
        let mut parent: Vec<usize> = (0..=owners).collect();
        for (a, b) in contacts {
            let (a, b) = (a as usize, b as usize);
            let u = root(&mut parent, a);
            let v = root(&mut parent, b);
            if u != v && homes[a].together(&homes[b]) {
                parent[u] = v;
            }
        }
        let mut seen = vec![0; owners + 1];
        let mut next = 0;
        let mut groups = vec![0; owners + 1];
        for (i, group) in groups.iter_mut().enumerate().skip(1) {
            let r = root(&mut parent, i);
            if seen[r] == 0 {
                next += 1;
                seen[r] = next;
            }
            *group = seen[r];
        }
        Some(groups)
    }
    fn separate(&mut self, out: &mut Workspace) -> Option<bool> {
        let mut offsets = vec![0usize];
        let mut stack = Vec::new();
        let mut tail = 0;
        for i in 0..self.owner.len() {
            if self.owner[i] != u32::MAX {
                continue;
            }
            let id = offsets.len();
            if id > 262144 {
                return None;
            }
            let b = flood::<false>(&mut self.owner, self.w, i, id as u32, None, &mut stack);
            offsets.push(tail);
            tail += b.count;
        }
        if offsets.len() < 3 {
            return Some(false);
        }
        let mut queue = vec![0usize; tail];
        for (i, &id) in self.owner.iter().enumerate() {
            if id == 0 {
                continue;
            }
            let at = &mut offsets[id as usize];
            queue[*at] = i;
            *at += 1;
        }
        let reach = if self.link == 0 {
            None
        } else {
            Some(grow(&self.mine, self.w, self.h, self.link))
        };
        let reach = reach.as_deref().unwrap_or(&self.mine);
        let mut head = 0;
        while head < queue.len() {
            let i = queue[head];
            head += 1;
            for j in self.neighbours(i) {
                if self.owner[j] == 0 && reach[j] != 0 {
                    self.owner[j] = self.owner[i];
                    queue.push(j);
                }
            }
        }
        if self
            .mine
            .iter()
            .zip(&self.owner)
            .any(|(&m, &o)| m != 0 && o == 0)
        {
            return Some(false);
        }
        let groups = self.around()?;
        let n = *groups.iter().max()?;
        if n < 2 {
            return Some(false);
        }
        let mut bounds: Vec<_> = (0..=n)
            .map(|_| Bounds {
                left: self.w,
                top: self.h,
                ..Default::default()
            })
            .collect();
        for (i, o) in self.owner.iter_mut().enumerate() {
            if self.mine[i] == 0 {
                *o = 0;
                continue;
            }
            let g = groups[*o as usize];
            *o = g as u32;
            let b = &mut bounds[g];
            let (x, y) = (i % self.w, i / self.w);
            b.left = b.left.min(x);
            b.top = b.top.min(y);
            b.right = b.right.max(x);
            b.bottom = b.bottom.max(y);
            b.count += 1;
        }
        for (g, b) in bounds.into_iter().enumerate().skip(1) {
            if b.count == 0 {
                return None;
            }
            let (w, h) = (b.right - b.left + 1, b.bottom - b.top + 1);
            let start = out.out.len();
            if start + w * h > 128 * 1024 * 1024 || out.areas.len() > 262144 {
                return None;
            }
            out.areas
                .push([self.x + b.left, self.y + b.top, w, h, b.count, start].map(|x| x as u32));
            for y in b.top..=b.bottom {
                let base = y * self.w + b.left;
                out.out.extend(
                    self.owner[base..base + w]
                        .iter()
                        .map(|&v| u8::from(v == g as u32)),
                );
            }
        }
        Some(true)
    }
}

impl Workspace {
    pub(super) fn groups(
        &mut self,
        full: &[u8],
        photo: &[Pixel],
        w: usize,
        h: usize,
        link: usize,
    ) -> Option<()> {
        if full.len() > 16 * 1024 * 1024
            || photo.len() != full.len()
            || self.scope.len() != full.len()
            || link > 512
            || !self.split(full, w, h, link, 12)
        {
            return None;
        }
        let pad = link + 1;
        let region = OnceCell::new();
        let mut result = Workspace::default();
        for &[x, y, bw, bh, n, offset] in &self.areas {
            let [ax, ay, aw, ah, offset] = [x, y, bw, bh, offset].map(|v| v as usize);
            let left = ax.saturating_sub(pad);
            let top = ay.saturating_sub(pad);
            let width = (ax + aw + pad).min(w) - left;
            let height = (ay + ah + pad).min(h) - top;
            let size = width * height;
            if size > 4 * 1024 * 1024 {
                return None;
            }
            let mut item = Window {
                x: left,
                y: top,
                w: width,
                h: height,
                stride: w,
                link,
                mine: vec![0; size],
                owner: vec![0; size],
                region: &region,
                cores: &self.scope,
                photo,
            };
            let local = &self.out[offset..offset + aw * ah];
            for (j, line) in local.chunks_exact(aw).enumerate() {
                let at = (j + ay - top) * width + ax - left;
                let src = (j + ay) * w + ax;
                item.mine[at..at + aw].copy_from_slice(line);
                for (i, &v) in line.iter().enumerate() {
                    if v != 0 && self.scope[src + i] != 0 {
                        item.owner[at + i] = u32::MAX;
                    }
                }
            }
            if !item.separate(&mut result)? {
                if result.out.len() + local.len() > 128 * 1024 * 1024 || result.areas.len() > 262144
                {
                    return None;
                }
                result
                    .areas
                    .push([x, y, bw, bh, n, result.out.len() as u32]);
                result.out.extend_from_slice(local);
            }
        }
        self.out = result.out;
        self.areas = result.areas;
        Some(())
    }
}
