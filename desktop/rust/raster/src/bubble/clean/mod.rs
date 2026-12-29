//! Bubble Cleaner, from sample selection to a transparent patch for the
//! clean layer. Work on the smallest enclosing box once the paper is known.
mod find;
mod paper;
use super::{Workspace, with};
use crate::{
    pixels::{self, Pixel},
    textmask::grow,
};

#[derive(Clone, Copy)]
struct Area {
    x: usize,
    y: usize,
    w: usize,
    h: usize,
}
impl Area {
    fn pad(self, w: usize, h: usize, r: usize) -> Self {
        let x = self.x.saturating_sub(r);
        let y = self.y.saturating_sub(r);
        Self {
            x,
            y,
            w: (self.x + self.w + r).min(w) - x,
            h: (self.y + self.h + r).min(h) - y,
        }
    }
    fn at(self, w: usize, x: usize, y: usize) -> usize {
        (self.y + y) * w + self.x + x
    }
}

#[derive(Clone, Copy)]
struct Region {
    bounds: Area,
    area: usize,
    id: u8,
    seed: [u8; 3],
}
#[derive(Debug, Clone, Copy)]
#[repr(i32)]
enum Error {
    Nothing = 1,
    Plain,
    Open,
    Background,
    Unsupported,
}

struct Page<'a> {
    pixels: &'a [Pixel],
    w: usize,
    h: usize,
    marks: &'a mut [u8],
    margin: usize,
    tolerance: u8,
}

struct Paper<'a> {
    pixels: &'a [Pixel],
    page_width: usize,
    bounds: Area,
    // Cleanable paper, clear of the outer border or an enclosed drawing.
    safe: Vec<u8>,
    unknown: Vec<u8>,
    near: Vec<u8>,
}

struct Paint {
    bounds: Area,
    painted: usize,
    flat: bool,
    color: [u8; 3],
}

impl Page<'_> {
    fn plan(
        &mut self,
        workspace: &mut Workspace,
        click: Option<[usize; 2]>,
        out: &mut Vec<Pixel>,
    ) -> Result<Paint, Error> {
        let (w, h) = (self.w, self.h);
        let region = match click {
            Some(pt) => find::click(
                self.pixels,
                w,
                pt,
                self.tolerance,
                self.marks,
                &workspace.rays,
            )?,
            None => find::window(self.pixels, w, self.tolerance, self.marks)?,
        };
        let bounds = region.bounds.pad(w, h, 1);
        let (bw, bh) = (bounds.w, bounds.h);
        let n = bw * bh;
        if n > 4 * 1024 * 1024 {
            return Err(Error::Unsupported);
        }
        let mut holes: Vec<u8> = Vec::with_capacity(n);
        for y in 0..bh {
            let i = bounds.at(w, 0, y);
            holes.extend(
                self.marks[i..i + bw]
                    .iter()
                    .map(|&v| u8::from(v != region.id)),
            );
        }
        workspace.components(&holes, bw);
        let (label, sizes) = (&workspace.labels, &workspace.sizes);
        let mut interior = vec![true; sizes.len()];
        interior[0] = false;
        for x in 0..bw {
            interior[label[x] as usize] = false;
            interior[label[n - bw + x] as usize] = false;
        }
        for y in 0..bh {
            interior[label[y * bw] as usize] = false;
            interior[label[(y + 1) * bw - 1] as usize] = false;
        }
        if click.is_none() {
            for (&mark, &k) in self.marks.iter().zip(label) {
                if mark == 2 {
                    interior[k as usize] = false;
                }
            }
        }
        let filled = region.area
            + sizes
                .iter()
                .zip(&interior)
                .map(|(&size, &keep)| if keep { size as usize } else { 0 })
                .sum::<usize>();
        if click.is_some() {
            if (filled as f64) > (w * h) as f64 * 0.2 {
                return Err(Error::Open);
            }
            let limit = filled as f64 * 0.18;
            for (keep, &size) in interior.iter_mut().zip(sizes) {
                *keep &= f64::from(size) <= limit;
            }
            let d = find::depth(bw, bh, |x, y| interior[label[y * bw + x] as usize]);
            let thick = 12f64.max(w.min(h) as f64 * 0.04);
            for (&v, &k) in d.iter().zip(label) {
                if f64::from(v) > thick {
                    interior[k as usize] = false;
                }
            }
        }
        if !interior.iter().any(|&v| v) {
            return Err(Error::Nothing);
        }
        let mut unknown: Vec<_> = label
            .iter()
            .map(|&k| u8::from(interior[k as usize]))
            .collect();
        for (u, p) in unknown.iter().zip(&mut holes) {
            *p &= 1 - *u;
        }
        let mut safe = grow(&holes, bw, bh, 1);
        let grown = grow(&unknown, bw, bh, self.margin);
        let near = grow(&unknown, bw, bh, self.margin + 3);
        for i in 0..n {
            safe[i] = u8::from(label[i] == 0 && safe[i] == 0);
            unknown[i] |= safe[i] & grown[i];
        }
        let target = Paper {
            pixels: self.pixels,
            page_width: w,
            bounds,
            safe,
            unknown,
            near,
        };
        target.paint(region, self.margin, click.is_some(), out)
    }
}

// p.mask initially holds the lasso fence (value 1). Use a separate label
// for it, so holes against the lasso or the box are never painted.
#[unsafe(no_mangle)]
pub extern "C" fn clean_bubble(
    w: usize,
    h: usize,
    click: u32,
    x: usize,
    y: usize,
    tolerance: u32,
    margin: usize,
) -> i32 {
    pixels::with(|p| {
        with(|s| {
            if crate::area(w, h) != Some(p.src.len())
                || p.src.len() != p.mask.len()
                || margin > 20
                || tolerance > 255
                || (click != 0 && (x >= w || y >= h))
            {
                return -5;
            }
            if click == 0 {
                for v in &mut p.mask {
                    *v = if *v == 0 { 0 } else { 2 };
                }
            }
            let mut page = Page {
                pixels: &p.src,
                w,
                h,
                marks: &mut p.mask,
                margin,
                tolerance: tolerance as u8,
            };
            match page.plan(s, (click != 0).then_some([x, y]), &mut p.dst) {
                Err(e) => -(e as i32),
                Ok(result) => {
                    let Area { x, y, w, h } = result.bounds;
                    let [r, g, b] = result.color.map(usize::from);
                    p.bounds = [x, y, w, h];
                    s.picked = [result.painted, usize::from(result.flat), r, g, b];
                    1
                }
            }
        })
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn clean_patch() -> *const u8 {
    pixels::with(|p| p.dst.as_ptr().cast())
}
#[unsafe(no_mangle)]
pub extern "C" fn clean_info() -> *const usize {
    with(|s| s.picked.as_ptr())
}
