//! Strip duplicates between overview tiles, detail tiles and borders.
//! Different labels in one pass may legitimately share the same balloon.
use super::Region;
#[derive(Clone, Copy)]
struct Item {
    region: Region,
    tile: u32,
    detail: bool,
    index: usize,
}
impl Item {
    fn priority(&self) -> u8 {
        2 * u8::from(self.region.clipped) + u8::from(self.detail)
    }
    fn w(&self) -> usize {
        self.region.right - self.region.left
    }
    fn area(&self) -> usize {
        self.w() * (self.region.bottom - self.region.top)
    }
    fn row<'a>(&self, data: &'a [u8], x: usize, y: usize, w: usize) -> &'a [u8] {
        let at = self.region.offset + (y - self.region.top) * self.w() + x - self.region.left;
        &data[at..at + w]
    }
    fn ink(&self, data: &[u8], counts: &mut [Option<usize>]) -> usize {
        *counts[self.index].get_or_insert_with(|| {
            data[self.region.offset..self.region.offset + self.area()]
                .iter()
                .map(|&v| v as usize)
                .sum()
        })
    }
    fn duplicate_of(&self, other: &Self, data: &[u8], counts: &mut [Option<usize>]) -> bool {
        let a = &other.region;
        let b = &self.region;
        let x = a.left.max(b.left);
        let y = a.top.max(b.top);
        let w = a.right.min(b.right).saturating_sub(x);
        let h = a.bottom.min(b.bottom).saturating_sub(y);
        if w == 0 || h == 0 {
            return false;
        }
        let overlap = w * h;
        let aa = other.area();
        let bb = self.area();
        let same = other.tile == self.tile && !self.detail;
        let union = aa + bb - overlap;
        // Test the inexpensive geometric alternatives first. Only a
        // close call needs a scan of the actual letter masks.
        if same {
            if a.class != b.class && overlap as f64 > 0.55 * union as f64 {
                return true;
            }
        } else if (self.detail && !a.clipped && overlap as f64 > 0.6 * aa.min(bb) as f64)
            || overlap as f64 > 0.5 * union as f64
            || (b.clipped && overlap as f64 > 0.75 * bb as f64)
        {
            return true;
        }
        let na = other.ink(data, counts);
        let nb = self.ink(data, counts);
        if na.min(nb).min(overlap) as f64 <= 0.8 * na.max(nb) as f64 {
            return false;
        }
        let mut common = 0;
        for row in y..y + h {
            let l = other.row(data, x, row, w);
            let r = self.row(data, x, row, w);
            common += l
                .iter()
                .zip(r)
                .map(|(&p, &q)| (p & q) as usize)
                .sum::<usize>();
        }
        common as f64 > 0.8 * (na + nb - common) as f64
    }
}
pub(super) fn kept(meta: &[f64], data: &[u8]) -> Option<Vec<u32>> {
    if !meta.len().is_multiple_of(9) || meta.len() / 9 > 8192 {
        return None;
    }
    let mut at = 0usize;
    let mut items = Vec::with_capacity(meta.len() / 9);
    for (index, &[l, t, r, b, class, score, clipped, tile, detail]) in
        meta.as_chunks::<9>().0.iter().enumerate()
    {
        if ![l, t, r, b]
            .iter()
            .all(|q| q.fract() == 0. && *q >= 0. && *q <= 1e7)
            || r <= l
            || b <= t
            || !score.is_finite()
        {
            return None;
        }
        let region = Region {
            left: l as usize,
            top: t as usize,
            right: r as usize,
            bottom: b as usize,
            class: class as usize,
            score,
            clipped: clipped != 0.,
            offset: at,
        };
        let item = Item {
            region,
            tile: tile as u32,
            detail: detail != 0.,
            index,
        };
        at = at.checked_add(item.w().checked_mul(region.bottom - region.top)?)?;
        if at > data.len() {
            return None;
        }
        items.push(item);
    }
    if at != data.len() {
        return None;
    }
    items.sort_by(|a, b| {
        a.priority().cmp(&b.priority()).then_with(|| {
            b.region
                .score
                .partial_cmp(&a.region.score)
                .unwrap_or(std::cmp::Ordering::Equal)
        })
    });
    let mut chosen = Vec::new();
    let mut ink = vec![None; items.len()];
    for item in items {
        if !chosen
            .iter()
            .any(|prev| item.duplicate_of(prev, data, &mut ink))
        {
            chosen.push(item);
        }
    }
    Some(chosen.iter().map(|v| v.index as u32).collect())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn detail_and_clipped_are_second_choices() {
        let meta = [
            0., 0., 3., 1., 0., 1., 1., 1., 0., 1., 0., 4., 1., 3., 1., 0., 1., 1., 0., 0., 4., 1.,
            2., 0.4, 0., 0., 0.,
        ];
        assert_eq!(kept(&meta, &[1; 10]), Some(vec![2]));
        assert!(kept(&meta, &[1; 9]).is_none());
    }
}
