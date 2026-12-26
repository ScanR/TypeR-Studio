// A sliding, two-level histogram per scanline. Each column enters once and
// leaves once. Count all three channels in the same pass through the halo.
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
struct Row<'a> {
    pixels: &'a [u8],
    stride: usize,
    buckets: [Histogram; 3],
    count: u16,
}
impl Row<'_> {
    #[inline]
    fn column<const ADD: bool>(&mut self, x: usize) {
        for i in (4 * x..self.pixels.len()).step_by(self.stride) {
            let p = &self.pixels[i..i + 4];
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
    let Image {
        width: w,
        height: h,
        pixels,
        ..
    } = image;
    let stride = w * 4;
    out.par_chunks_exact_mut(stride)
        .enumerate()
        .for_each(|(y, dst)| {
            let first = y.saturating_sub(radius);
            let last = h.min(y + radius + 1);
            let mut row = Row {
                pixels: &pixels[first * stride..last * stride],
                stride,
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
                if x + radius < w {
                    row.column::<true>(x + radius);
                }
                if x > radius {
                    row.column::<false>(x - radius - 1);
                }
                if p[3] == 0 {
                    continue;
                }
                for (bucket, value) in row.buckets.iter().zip(p) {
                    let mid = bucket.middle(row.count / 2);
                    if value.abs_diff(mid) > threshold {
                        *value = mid;
                    }
                }
            }
        });
}
