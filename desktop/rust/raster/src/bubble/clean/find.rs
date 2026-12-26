//! Pick the paper by a click, a vote around a letter, a rectangle or a
//! lasso. The click's sixteen rays have the same ordering as the editor.
use super::{Area, Error, Region};
use crate::{pixels::Pixel, wand};

// This is the cleaner's 1.4142 chamfer, with a binary outside border.
// Comparing it against thresholds must include the rounding to f32 on
// every write, including the diagonal term.
pub(super) fn depth(w: usize, h: usize, on: impl Fn(usize, usize) -> bool) -> Vec<f32> {
    let mut field = vec![0f32; w * h];
    const D: f64 = 14142. / 10000.;
    for y in 0..h {
        for x in 0..w {
            let i = y * w + x;
            if !on(x, y) {
                continue;
            }
            if x == 0 || x + 1 == w || y == 0 || y + 1 == h {
                field[i] = 1.;
                continue;
            }
            let orth = field[i - 1].min(field[i - w]);
            let cross = field[i - w - 1].min(field[i - w + 1]);
            field[i] = (f64::from(orth) + 1.).min(f64::from(cross) + D) as f32;
        }
    }
    if w < 3 || h < 3 {
        return field;
    }
    for y in (1..h - 1).rev() {
        for x in (1..w - 1).rev() {
            let i = y * w + x;
            if field[i] <= 1. {
                continue;
            }
            let orth = field[i + 1].min(field[i + w]);
            let cross = field[i + w - 1].min(field[i + w + 1]);
            field[i] = field[i].min((f64::from(orth) + 1.).min(f64::from(cross) + D) as f32);
        }
    }
    field
}

fn thick(labels: &[u8], w: usize, id: u8, b: Area) -> bool {
    let (a, h) = (b.w, b.h);
    if a < 11 || h < 11 {
        return false;
    }
    // An unbroken square is a cheap sufficient test for the common case.
    let x = b.x + a / 2 - 5;
    let y = b.y + h / 2 - 5;
    if (y..y + 11).all(|row| {
        labels[row * w + x..row * w + x + 11]
            .iter()
            .all(|&v| v == id)
    }) {
        return true;
    }
    depth(a, h, |x, y| labels[(y + b.y) * w + b.x + x] == id)
        .iter()
        .any(|&v| v >= 6.)
}

fn leaks(b: Area, w: usize, h: usize) -> bool {
    let edges = u8::from(b.x == 0)
        + u8::from(b.y == 0)
        + u8::from(b.x + b.w == w)
        + u8::from(b.y + b.h == h);
    edges >= 3 || (b.w * b.h) as f64 > (w * h) as f64 * 0.6
}

pub(super) fn click(
    page: &[Pixel],
    w: usize,
    xy: [usize; 2],
    tolerance: u8,
    labels: &mut [u8],
    directions: &[[f64; 2]; 16],
) -> Result<Region, Error> {
    let h = page.len() / w;
    let [x, y] = xy;
    labels.fill(0);
    let flood = |labels: &mut [u8], at: usize, id: u8| {
        let ([x, y, r, b], area) = wand::region(page, w, labels, at, tolerance, id);
        let [red, g, blue, _] = page[at];
        Region {
            bounds: Area {
                x,
                y,
                w: r - x + 1,
                h: b - y + 1,
            },
            area,
            seed: [red, g, blue],
            id,
        }
    };
    let first = flood(labels, y * w + x, 1);
    if thick(labels, w, 1, first.bounds) {
        return if leaks(first.bounds, w, h) {
            Err(Error::Open)
        } else {
            Ok(first)
        };
    }
    let mut tried = vec![(first, false), (first, false)];
    let mut votes = [0u8; 256];
    let mut order = Vec::new();
    for &[dx, dy] in directions {
        let mut past = None;
        for step in 1..400 {
            let a = (x as f64 + step as f64 * dx + 0.5).floor();
            let b = (y as f64 + step as f64 * dy + 0.5).floor();
            if !(a >= 0. && b >= 0. && a < w as f64 && b < h as f64) {
                break;
            }
            let at = b as usize * w + a as usize;
            let mut id = labels[at] as usize;
            if past.is_none() && id == 1 {
                continue;
            }
            if step - *past.get_or_insert(step) > 6 {
                break;
            }
            if id == 0 {
                id = tried.len();
                if id > 255 {
                    break;
                }
                let r = flood(labels, at, id as u8);
                let broad = !leaks(r.bounds, w, h) && thick(labels, w, r.id, r.bounds);
                tried.push((r, broad));
            }
            if !tried[id].1 {
                continue;
            }
            if votes[id] == 0 {
                order.push(id);
            }
            votes[id] += 1;
            break;
        }
    }
    let id = order
        .into_iter()
        .rev()
        .max_by_key(|&id| votes[id])
        .ok_or(Error::Background)?;
    Ok(tried[id].0)
}

pub(super) fn window(
    page: &[Pixel],
    w: usize,
    tolerance: u8,
    labels: &mut [u8],
) -> Result<Region, Error> {
    // 5 bits per channel; keep order of first appearance when counts tie.
    let mut bins = vec![0u32; 32768];
    let mut order = Vec::new();
    let mut inside = 0;
    for (&[r, g, b, _], &mark) in page.iter().zip(&*labels) {
        if mark != 0 {
            continue;
        }
        let key = ((r as usize >> 3) << 10) | ((g as usize >> 3) << 5) | (b as usize >> 3);
        if bins[key] == 0 {
            order.push(key);
        }
        inside += 1;
        bins[key] += 1;
    }
    if inside < 16 {
        return Err(Error::Nothing);
    }
    let best = order.into_iter().rev().max_by_key(|&k| bins[k]).unwrap();
    let seed = [10, 5, 0].map(|shift| (((best >> shift) & 31usize) * 8 + 4) as u8);
    let mut area = 0;
    for (p, v) in page.iter().zip(labels) {
        if *v == 0
            && p[..3]
                .iter()
                .zip(seed)
                .all(|(a, b)| a.abs_diff(b) <= tolerance)
        {
            area += 1;
            *v = 1;
        }
    }
    if (area as f64) < f64::from(inside) * 0.3 {
        return Err(Error::Plain);
    }
    Ok(Region {
        bounds: Area {
            x: 0,
            y: 0,
            w,
            h: page.len() / w,
        },
        area,
        seed,
        id: 1,
    })
}
