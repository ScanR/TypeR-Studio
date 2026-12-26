use super::{Area, Error, Paint, Paper, Pixel, Region};
use crate::{bubble::pyramid, pixels::byte};

impl Paper<'_> {
    fn samples(&self, mut visit: impl FnMut([u8; 3])) {
        let b = self.bounds;
        for y in 0..b.h {
            for x in 0..b.w {
                if self.safe[y * b.w + x] == 0 || self.near[y * b.w + x] != 0 {
                    continue;
                }
                let [r, g, blue, _] = self.pixels[b.at(self.page_width, x, y)];
                visit([r, g, blue]);
            }
        }
    }
    fn solid(&self) -> Option<[u8; 3]> {
        let mut hist = [[0u32; 256]; 3];
        let mut count = 0;
        self.samples(|color| {
            for c in 0..3 {
                hist[c][color[c] as usize] += 1;
            }
            count += 1;
        });
        if count < 200 {
            return None;
        }
        let median = std::array::from_fn(|c| {
            let mut seen = 0;
            hist[c]
                .iter()
                .position(|&n| {
                    seen += n;
                    seen * 2 >= count
                })
                .unwrap() as u8
        });
        // At least 90% staying within 12 levels is exactly the same
        // decision as building, then looking up, the 90th percentile.
        let mut close = 0;
        self.samples(|color| {
            if color
                .into_iter()
                .zip(median)
                .all(|(a, b)| a.abs_diff(b) <= 12)
            {
                close += 1;
            }
        });
        (close * 10 >= count * 9).then_some(median)
    }
    pub(super) fn paint(
        mut self,
        region: Region,
        margin: usize,
        clicked: bool,
        out: &mut Vec<Pixel>,
    ) -> Result<Paint, Error> {
        let (w, h) = (self.bounds.w, self.bounds.h);
        let fill = self.solid();
        let full = clicked && fill.is_some();
        let (mut l, mut t, mut r, mut b) = (w, h, 0, 0);
        let mut painted = 0;
        for (i, p) in self.unknown.iter_mut().enumerate() {
            if full {
                *p |= self.safe[i];
            }
            if *p == 0 {
                continue;
            }
            let x = i % w;
            let y = i / w;
            l = l.min(x);
            t = t.min(y);
            r = r.max(x + 1);
            b = b.max(y + 1);
            painted += 1;
        }
        if painted == 0 {
            return Err(Error::Nothing);
        }
        let pad = if fill.is_some() { 0 } else { 12 + margin * 2 };
        let crop = Area {
            x: l,
            y: t,
            w: r - l,
            h: b - t,
        }
        .pad(w, h, pad);
        let total = crop.w * crop.h;
        let mut shade = Vec::new();
        if fill.is_none() {
            shade.resize(total, [0f32; 3]);
            let mut known = vec![0; total];
            let mut any = false;
            for y in 0..crop.h {
                for x in 0..crop.w {
                    let i = crop.at(w, x, y);
                    if self.safe[i] == 0 || self.near[i] != 0 {
                        continue;
                    }
                    let at = self.bounds.at(self.page_width, x + crop.x, y + crop.y);
                    let [r, g, b, _] = self.pixels[at];
                    shade[y * crop.w + x] = [r as f32, g as f32, b as f32];
                    known[y * crop.w + x] = 1;
                    any = true;
                }
            }
            if !any {
                return Err(Error::Nothing);
            }
            pyramid::fill(crop.w, crop.h, &known, &mut shade);
        }
        out.clear();
        out.reserve(total);
        for y in 0..crop.h {
            for x in 0..crop.w {
                let pixel = if self.unknown[crop.at(w, x, y)] == 0 {
                    [0; 4]
                } else {
                    let [r, g, b] =
                        fill.unwrap_or_else(|| shade[y * crop.w + x].map(|v| byte(f64::from(v))));
                    [r, g, b, 255]
                };
                out.push(pixel);
            }
        }
        let bounds = Area {
            x: self.bounds.x + crop.x,
            y: self.bounds.y + crop.y,
            ..crop
        };
        Ok(Paint {
            bounds,
            painted,
            flat: fill.is_some(),
            color: fill.unwrap_or(region.seed),
        })
    }
}
