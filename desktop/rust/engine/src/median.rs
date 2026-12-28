// A sliding, two-level histogram per scanline. Each column enters once and
// leaves once. Count visible samples in the halo, sharing one histogram
// for the three equal channels of grayscale artwork.
use crate::Image;
use rayon::prelude::*;

#[derive(Clone)]
struct Histogram {
    bins: [u16; 256],
    groups: [u16; 16],
}
impl Histogram {
    #[inline]
    fn update<const ADD: bool>(&mut self, b: u8) {
        if ADD {
            self.bins[b as usize] += 1;
            self.groups[(b >> 4) as usize] += 1;
        } else {
            self.bins[b as usize] -= 1;
            self.groups[(b >> 4) as usize] -= 1;
        }
    }
    #[inline]
    fn middle(&self, mut rank: u16) -> u8 {
        for (i, &n) in self.groups.iter().enumerate() {
            if rank < n {
                let base = i * 16;
                for (j, &k) in self.bins[base..base + 16].iter().enumerate() {
                    if rank < k {
                        return (base + j) as u8;
                    }
                    rank -= k;
                }
            }
            rank -= n;
        }
        unreachable!("rank inside visible samples")
    }
}
struct Row<'a, const C: usize> {
    pixels: &'a [[u8; 4]],
    stride: usize,
    buckets: [Histogram; C],
    count: u16,
}
impl<const C: usize> Row<'_, C> {
    // In the interior, process both edges of a row while it is in cache.
    // Two visible samples exchange places without changing the rank.
    // Blank expanses in a scan usually need no bucket updates at all.
    #[inline]
    fn slide<const ALL_VISIBLE: bool>(&mut self, enter: usize, leave: usize) {
        for line in self.pixels.chunks_exact(self.stride) {
            let next = line[enter];
            let prev = line[leave];
            if C == 1 && next == prev {
                continue;
            }
            if ALL_VISIBLE || next[3] != 0 {
                for (hist, value) in self.buckets.iter_mut().zip(next) {
                    hist.update::<true>(value);
                }
                if !ALL_VISIBLE {
                    self.count += 1;
                }
            }
            if ALL_VISIBLE || prev[3] != 0 {
                for (hist, value) in self.buckets.iter_mut().zip(prev) {
                    hist.update::<false>(value);
                }
                if !ALL_VISIBLE {
                    self.count -= 1;
                }
            }
        }
    }
    #[inline]
    fn column<const ADD: bool>(&mut self, x: usize) {
        for p in self.pixels[x..].iter().step_by(self.stride) {
            if p[3] != 0 {
                for (bin, &channel) in self.buckets.iter_mut().zip(p) {
                    bin.update::<ADD>(channel);
                }
                if ADD {
                    self.count += 1;
                } else {
                    self.count -= 1;
                }
            }
        }
    }
}

pub fn filter(image: Image<'_>, out: &mut [u8], radius: usize, threshold: u8) {
    if crate::grayscale(image.pixels) {
        channels::<1>(image, out, radius, threshold);
    } else {
        channels::<3>(image, out, radius, threshold);
    }
}

fn channels<const C: usize>(image: Image<'_>, out: &mut [u8], radius: usize, threshold: u8) {
    let Image {
        width: w,
        height: h,
        pixels,
        ..
    } = image;
    let all_visible = pixels.as_chunks::<4>().0.iter().all(|p| p[3] != 0);
    let stride = w * 4;
    out.par_chunks_exact_mut(stride)
        .enumerate()
        .for_each(|(y, dst)| {
            let first = y.saturating_sub(radius);
            let last = h.min(y + radius + 1);
            let mut row = Row::<C> {
                pixels: pixels[first * stride..last * stride].as_chunks::<4>().0,
                stride: w,
                count: 0,
                buckets: std::array::from_fn(|_| Histogram {
                    bins: [0; 256],
                    groups: [0; 16],
                }),
            };
            for x in 0..radius.min(w) {
                row.column::<true>(x);
            }
            for (x, p) in dst.as_chunks_mut::<4>().0.iter_mut().enumerate() {
                if x > radius && x + radius < w {
                    if all_visible {
                        row.slide::<true>(x + radius, x - radius - 1);
                    } else {
                        row.slide::<false>(x + radius, x - radius - 1);
                    }
                } else if x + radius < w {
                    row.column::<true>(x + radius);
                } else if x > radius {
                    row.column::<false>(x - radius - 1);
                }
                if p[3] == 0 {
                    continue;
                }
                for (bucket, value) in row.buckets.iter().zip(p.iter_mut()) {
                    let mid = bucket.middle(row.count / 2);
                    if value.abs_diff(mid) > threshold {
                        *value = mid;
                    }
                }
                if C == 1 {
                    p[1] = p[0];
                    p[2] = p[0];
                }
            }
        });
}

#[cfg(test)]
mod tests {
    use crate::{Filter, Image};

    #[test]
    fn sliding_histograms_match_sorted_visible_samples() {
        let mut seed = 0xD130_E73E_u32;
        let mut random = || {
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            (seed >> 24) as u8
        };
        for (w, h) in [(1, 23), (89, 1), (6, 8), (89, 15)] {
            for kind in 0..4 {
                let mut src = vec![0; 4 * w * h];
                for (i, p) in src.as_chunks_mut::<4>().0.iter_mut().enumerate() {
                    let a = if kind & 1 != 0 && (i % 7 == 3 || i % 11 == 0) {
                        0
                    } else {
                        random().max(1)
                    };
                    let v = random();
                    *p = if kind < 2 && a != 0 {
                        [v, v, v, a]
                    } else {
                        [v, random(), random(), a]
                    };
                }
                let image = Image::new(w, h, &src, None).unwrap();
                for (radius, threshold) in [(1, 0), (3, 37), (7, 0), (32, 127)] {
                    let out = image.apply(Filter::Median { radius, threshold }).unwrap();
                    for (i, dst) in out.as_chunks::<4>().0.iter().enumerate() {
                        let (x, y) = (i % w, i / w);
                        let original = &src[i * 4..i * 4 + 4];
                        assert_eq!(dst[3], original[3]);
                        if original[3] == 0 {
                            assert_eq!(dst, original);
                            continue;
                        }
                        for k in 0..3 {
                            let mut values = Vec::new();
                            for row in y.saturating_sub(radius)..(y + radius + 1).min(h) {
                                for column in x.saturating_sub(radius)..(x + radius + 1).min(w) {
                                    let pos = 4 * (row * w + column);
                                    if src[pos + 3] != 0 {
                                        values.push(src[pos + k]);
                                    }
                                }
                            }
                            values.sort_unstable();
                            let mid = values[values.len() / 2];
                            let want = if mid.abs_diff(original[k]) > threshold {
                                mid
                            } else {
                                original[k]
                            };
                            assert_eq!(
                                dst[k], want,
                                "({x},{y}) in {w}x{h}, radius {radius}, kind {kind}"
                            );
                        }
                    }
                }
            }
        }
    }
}
