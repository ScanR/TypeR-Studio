//! Fill a newly exposed or shaded area from known paper samples. Start the
//! pyramid at half resolution: the finest level already lives in the caller.
type Rgb = [f32; 3];
type Sum = [f32; 4];
fn parent(w: usize, h: usize) -> (usize, usize) {
    (w.div_ceil(2), h.div_ceil(2))
}
fn interpolate(coarse: &[Rgb], cw: usize, ch: usize, x: usize, y: usize) -> Rgb {
    let axis = |p: usize, len: usize| {
        let d = ((p as f64 + 0.5) * 0.5 - 0.5).clamp(0., (len - 1) as f64);
        let i = d as usize;
        (i, (i + 1).min(len - 1), d - i as f64)
    };
    let (x0, x1, u) = axis(x, cw);
    let (y0, y1, v) = axis(y, ch);
    let a = coarse[y0 * cw + x0];
    let b = coarse[y0 * cw + x1];
    let c = coarse[y1 * cw + x0];
    let d = coarse[y1 * cw + x1];
    std::array::from_fn(|i| {
        ((a[i] as f64 * (1. - u) + b[i] as f64 * u) * (1. - v)
            + (c[i] as f64 * (1. - u) + d[i] as f64 * u) * v) as f32
    })
}
fn level(w: usize, h: usize, child: &dyn Fn(usize) -> Sum) -> Vec<Rgb> {
    let (cw, ch) = parent(w, h);
    let mut blocks = vec![[0.; 4]; cw * ch];
    for y in 0..h {
        for x in 0..w {
            let p = child(y * w + x);
            if p[3] == 0. {
                continue;
            }
            let dst = &mut blocks[y / 2 * cw + x / 2];
            for i in 0..4 {
                dst[i] += p[i];
            }
        }
    }
    let next = if cw * ch > 1 {
        level(cw, ch, &|i| blocks[i])
    } else {
        Vec::new()
    };
    let (nw, nh) = parent(cw, ch);
    blocks
        .iter()
        .enumerate()
        .map(|(i, p)| {
            if p[3] != 0. {
                [p[0] / p[3], p[1] / p[3], p[2] / p[3]]
            } else if next.is_empty() {
                [0.; 3]
            } else {
                interpolate(&next, nw, nh, i % cw, i / cw)
            }
        })
        .collect()
}
pub(crate) fn fill(w: usize, h: usize, known: &[u8], rgb: &mut [Rgb]) {
    let coarse = level(w, h, &|i| {
        if known[i] != 0 {
            let [r, g, b] = rgb[i];
            [r, g, b, 1.]
        } else {
            [0.; 4]
        }
    });
    let (cw, ch) = parent(w, h);
    for (i, p) in rgb.iter_mut().enumerate() {
        if known[i] == 0 {
            *p = interpolate(&coarse, cw, ch, i % w, i / w);
        }
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn bubble_paper(n: usize) -> *mut f32 {
    if !(1..=8 * 1024 * 1024).contains(&n) {
        return std::ptr::null_mut();
    }
    super::with(|s| {
        s.paper.resize(n, [0.; 3]);
        s.paper.as_mut_ptr().cast()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn bubble_complete(w: usize, h: usize) -> u32 {
    crate::pixels::with(|p| {
        super::with(|s| {
            if crate::area(w, h) != Some(p.mask.len()) || p.mask.len() != s.paper.len() {
                return 0;
            }
            fill(w, h, &p.mask, &mut s.paper);
            1
        })
    })
}
