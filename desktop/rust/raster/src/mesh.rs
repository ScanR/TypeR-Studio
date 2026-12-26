//! Lay text over a perspective surface or an editing mesh. The forward
//! grid provides the same pair of triangles per cell as the editor.
use crate::pixels::{self, Pixel, byte};

#[derive(Clone, Copy)]
struct Vertex {
    x: f64,
    y: f64,
    u: f64,
    v: f64,
}
struct Picture<'a> {
    src: &'a [Pixel],
    sw: usize,
    sh: usize,
    dest: &'a mut [Pixel],
    w: usize,
    h: usize,
}

impl Picture<'_> {
    #[inline]
    fn sample(&self, u: f64, v: f64) -> Option<Pixel> {
        if !(u >= 0. && v >= 0. && u < (self.sw - 1) as f64 && v < (self.sh - 1) as f64) {
            return None;
        }
        let (x, y) = (u as usize, v as usize);
        let at = y * self.sw + x;
        let (p, q, r, s) = (
            self.src[at],
            self.src[at + 1],
            self.src[at + self.sw],
            self.src[at + self.sw + 1],
        );
        if p[3] | q[3] | r[3] | s[3] == 0 {
            return None;
        }
        let (fx, fy) = (u - x as f64, v - y as f64);
        let a = (1. - fx) * (1. - fy) * p[3] as f64;
        let b = fx * (1. - fy) * q[3] as f64;
        let c = (1. - fx) * fy * r[3] as f64;
        let d = fx * fy * s[3] as f64;
        let total = a + b + c + d;
        if total <= 0. {
            return None;
        }
        let channel = |i: usize| {
            byte((a * p[i] as f64 + b * q[i] as f64 + c * r[i] as f64 + d * s[i] as f64) / total)
        };
        Some([channel(0), channel(1), channel(2), byte(total)])
    }

    fn triangle(&mut self, a: Vertex, b: Vertex, c: Vertex) {
        let area = (b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y);
        if area.abs() < 1e-6 || !area.is_finite() {
            return;
        }
        let inv = 1. / area;
        let min_y = a.y.min(b.y).min(c.y).floor() as usize;
        let max_y = (a.y.max(b.y).max(c.y).ceil() as usize).min(self.h - 1);
        let min_x = a.x.min(b.x).min(c.x).floor() as usize;
        let max_x = (a.x.max(b.x).max(c.x).ceil() as usize).min(self.w - 1);
        let step_a = (b.y - c.y) * inv;
        let step_b = (c.y - a.y) * inv;
        let px = min_x as f64 + 0.5;
        for y in min_y..=max_y {
            let py = y as f64 + 0.5;
            let mut wa = ((b.x - px) * (c.y - py) - (c.x - px) * (b.y - py)) * inv;
            let mut wb = ((c.x - px) * (a.y - py) - (a.x - px) * (c.y - py)) * inv;
            for x in min_x..=max_x {
                let wc = 1. - wa - wb;
                if wa >= -1e-4 && wb >= -1e-4 && wc >= -1e-4 {
                    let u = wa * a.u + wb * b.u + wc * c.u - 0.5;
                    let v = wa * a.v + wb * b.v + wc * c.v - 0.5;
                    if let Some(pixel) = self.sample(u, v) {
                        self.dest[y * self.w + x] = pixel;
                    }
                }
                wa += step_a;
                wb += step_b;
            }
        }
    }

    fn render(&mut self, grid: &[[f64; 2]], cols: usize, rows: usize) {
        let sw = self.sw as f64;
        let sh = self.sh as f64;
        let point = |i: usize, u, v| Vertex {
            x: grid[i][0],
            y: grid[i][1],
            u,
            v,
        };
        for r in 0..rows {
            let v0 = (r as f64 / rows as f64) * sh;
            let v1 = ((r + 1) as f64 / rows as f64) * sh;
            for c in 0..cols {
                let u0 = (c as f64 / cols as f64) * sw;
                let u1 = ((c + 1) as f64 / cols as f64) * sw;
                // Text pixels are sparse. A cell cannot contribute if
                // none of the four neighbours of any sample has alpha.
                // Two barycentric weights may be just below zero at a seam.
                let pad_u = 0.501 + (u1 - u0) * 0.0002;
                let pad_v = 0.501 + (v1 - v0) * 0.0002;
                let lo = (u0 - pad_u).floor() as usize;
                let hi = ((u1 + 1. + pad_u).ceil() as usize).min(self.sw);
                let top = (v0 - pad_v).floor() as usize;
                let end = ((v1 + 1. + pad_v).ceil() as usize).min(self.sh);
                if !(top..end).any(|y| {
                    self.src[y * self.sw + lo..y * self.sw + hi]
                        .iter()
                        .any(|p| p[3] != 0)
                }) {
                    continue;
                }
                let i = r * (cols + 1) + c;
                let j = i + cols + 1;
                let a = point(i, u0, v0);
                let b = point(i + 1, u1, v0);
                let c = point(j + 1, u1, v1);
                let d = point(j, u0, v1);
                self.triangle(a, b, c);
                self.triangle(a, c, d);
            }
        }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn mesh_grid(count: usize) -> *mut f64 {
    if !(4..=65536).contains(&count) {
        return std::ptr::null_mut();
    }
    pixels::with(|p| {
        p.grid.resize(count, [0.; 2]);
        p.grid.as_mut_ptr().cast()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn mesh_render(
    sw: usize,
    sh: usize,
    w: usize,
    h: usize,
    cols: usize,
    rows: usize,
) -> u32 {
    pixels::with(|p| {
        if cols == 0
            || rows == 0
            || cols > 16384
            || rows > 16384
            || (cols + 1) * (rows + 1) != p.grid.len()
            || crate::area(w, h) != Some(p.dst.len())
            || crate::area(sw, sh) != Some(p.src.len())
        {
            return 0;
        }
        let mut picture = Picture {
            src: &p.src,
            sw,
            sh,
            dest: &mut p.dst,
            w,
            h,
        };
        picture.render(&p.grid, cols, rows);
        1
    })
}
