//! Determine whether Remove Text can repaint the surrounding paper
//! without reconstructing the art. Operate on a bounded neighbourhood
//! of the caption, including the screen detection band.
mod fit;
mod pattern;
mod protect;

use crate::pixels::{self, Pixel};
use std::cell::RefCell;
const LIMIT: usize = 2 * 1024 * 1024;
const INSIDE: u8 = 255;
const NEAR: u8 = 2;
const TOLERANCE: f64 = 20.;

#[derive(Clone, Copy)]
struct Window {
    w: usize,
    h: usize,
    ax: usize,
    ay: usize,
    aw: usize,
    ah: usize,
    band: usize,
    margin: usize,
}

#[derive(Clone, Copy)]
struct Sample {
    index: usize,
    d: u8,
    colour: [u8; 3],
    u: f32,
    v: f32,
    keep: bool,
    line: bool,
}

impl Window {
    #[inline]
    fn around(&self, i: usize, mut visit: impl FnMut(usize)) {
        let x = i % self.w;
        let y = i / self.w;
        for row in y.saturating_sub(1)..=(y + 1).min(self.h - 1) {
            let j = row * self.w;
            for k in j + x.saturating_sub(1)..=j + (x + 1).min(self.w - 1) {
                visit(k);
            }
        }
    }
    fn uv(&self, i: usize) -> [f64; 2] {
        let scale = self.aw.max(self.ah) as f64 * 0.5 + self.band as f64;
        [
            ((i % self.w) as f64 - self.ax as f64 - self.aw as f64 * 0.5) / scale,
            ((i / self.w) as f64 - self.ay as f64 - self.ah as f64 * 0.5) / scale,
        ]
    }
    fn page(&self, j: usize) -> usize {
        (self.ay + j / self.aw) * self.w + self.ax + j % self.aw
    }
    fn inside(&self, area: &[u8]) -> impl Iterator<Item = usize> {
        area.iter()
            .enumerate()
            .filter_map(|(j, &v)| if v == 0 { None } else { Some(self.page(j)) })
    }
    fn inspect(
        &self,
        input: &mut [u8],
        pixels: &[Pixel],
        skip: &[u8],
        paint: &mut Vec<Pixel>,
    ) -> Option<([u8; 3], bool)> {
        let mut distances = vec![0u8; self.w * self.h];
        let mut points = Vec::with_capacity((input.len() + self.w * 20).min(distances.len()));
        for i in self.inside(input) {
            distances[i] = INSIDE;
            points.push(i);
        }
        let count = points.len();
        if count == 0 {
            return None;
        }
        let tone_band = self.band.max(12);
        let mut k = 0;
        while k < points.len() {
            let i = points[k];
            k += 1;
            let d = if distances[i] == INSIDE {
                0
            } else {
                distances[i]
            };
            if d as usize >= tone_band {
                continue;
            }
            self.around(i, |j| {
                if distances[j] == 0 {
                    distances[j] = d + 1;
                    points.push(j);
                }
            });
        }
        let mut samples = Vec::with_capacity(points.len() - count);
        for &i in &points[count..] {
            if skip[i] != 0 {
                continue;
            }
            let [r, g, b, _] = pixels[i];
            let [u, v] = self.uv(i);
            let d = distances[i];
            samples.push(Sample {
                index: i,
                d,
                colour: [r, g, b],
                u: u as f32,
                v: v as f32,
                keep: d <= NEAR,
                line: false,
            });
        }
        let band = samples.partition_point(|p| p.d as usize <= self.band);
        let near = samples[..band].partition_point(|p| p.d <= NEAR);
        if near < 12 {
            return None;
        }
        let median = fit::median(&samples[..near]);
        self.lines(&mut samples[..near], median);
        let bg = self.paper(input, &mut samples[..band], median)?;
        bg.judge(&mut samples, 12.);
        if self.has_tone(&samples[..band], self.band)
            || band < samples.len() && self.has_tone(&samples, tone_band)
        {
            return None;
        }
        let samples = &mut samples[..band];
        bg.judge(samples, TOLERANCE);
        points.truncate(count);
        let kept = self.preserve(&distances, &mut points, samples, pixels, &bg)?;
        let errors = if bg.shaded() {
            paint.clear();
            paint.resize(input.len(), [0; 4]);
            Some(self.residuals(samples, &bg))
        } else {
            None
        };
        let mut changed = false;
        for (j, v) in input.iter_mut().enumerate() {
            if *v == 0 {
                continue;
            }
            let i = self.page(j);
            if matches!(kept[i], 1 | 3) {
                *v = 0;
                continue;
            }
            *v = 1;
            changed = true;
            if let Some(raw) = &errors {
                let [u, v] = self.uv(i);
                for c in 0..3 {
                    paint[j][c] = (bg.at(u, v, c) + f64::from(raw[i][c])).round() as u8;
                }
                paint[j][3] = 255;
            }
        }
        changed.then_some((median, bg.shaded()))
    }
}

thread_local! {static AREA:RefCell<Vec<u8>>=const{RefCell::new(Vec::new())};}
#[unsafe(no_mangle)]
pub extern "C" fn paper_area(n: usize) -> *mut u8 {
    if !(1..=LIMIT).contains(&n) {
        return std::ptr::null_mut();
    }
    AREA.with_borrow_mut(|area| {
        area.resize(n, 0);
        area.as_mut_ptr()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn paper_check(
    w: usize,
    h: usize,
    ax: usize,
    ay: usize,
    aw: usize,
    ah: usize,
    band: usize,
    margin: usize,
) -> u32 {
    pixels::with(|p| {
        AREA.with_borrow_mut(|input| {
            if crate::area(w, h) != Some(p.src.len())
                || p.src.len() > LIMIT
                || p.mask.len() != p.src.len()
                || crate::area(aw, ah) != Some(input.len())
                || aw > w
                || ah > h
                || ax > w - aw
                || ay > h - ah
                || !(2..=128).contains(&band)
                || margin > 1024
            {
                return 0;
            }
            let window = Window {
                w,
                h,
                ax,
                ay,
                aw,
                ah,
                band,
                margin,
            };
            match window.inspect(input, &p.src, &p.mask, &mut p.dst) {
                None => 1,
                Some(([r, g, b], shaded)) => u32::from_le_bytes([2 + u8::from(shaded), r, g, b]),
            }
        })
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn paper_paint() -> *const u8 {
    pixels::with(|p| p.dst.as_ptr().cast())
}
