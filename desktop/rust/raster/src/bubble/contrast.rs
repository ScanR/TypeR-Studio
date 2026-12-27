//! Smart Paste samples four rows of four points in each of twelve by
//! twelve cells. Scan one horizontal line against the polygon once and
//! keep its boundary inclusive, including a horizontal or repeated edge.
use std::cell::RefCell;
use std::sync::LazyLock;
const CELLS: usize = 12;
const STEP: usize = 4;
const GRID: usize = CELLS * STEP;
const MAX_VERTICES: usize = 262144;
const MISSING: u32 = u32::MAX;

#[cfg(target_arch = "wasm32")]
#[link(wasm_import_module = "math")]
unsafe extern "C" {
    safe fn pow(x: f64, y: f64) -> f64;
}
#[cfg(not(target_arch = "wasm32"))]
fn pow(x: f64, y: f64) -> f64 {
    x.powf(y)
}
static LINEAR: LazyLock<[f64; 256]> = LazyLock::new(|| {
    std::array::from_fn(|i| {
        let v = i as f64 / 255.;
        if v <= 0.04045 {
            v / 12.92
        } else {
            pow((v + 0.055) / 1.055, 2.4)
        }
    })
});

type Point = [f64; 2];
#[derive(Default)]
struct Workspace {
    polygon: Vec<Point>,
    pixels: Vec<u32>,
    rows: Vec<[u32; 3]>,
}
thread_local! {static ROOM:RefCell<Workspace>=RefCell::default();}

fn coordinates(start: f64, end: f64) -> [f64; GRID] {
    let span = (end - start) / CELLS as f64;
    std::array::from_fn(|i| {
        let origin = start + span * (i / STEP) as f64;
        origin + span * ((i % STEP) as f64 + 0.5) / STEP as f64
    })
}
fn scan(points: &[Point], x: &[f64; GRID], y: f64) -> u64 {
    let Some(&[mut xj, mut yj]) = points.last() else {
        return u64::MAX;
    };
    let mut parity = 0u64;
    let mut boundary = 0u64;
    for &[xi, yi] in points {
        let dx = xj - xi;
        let dy = yj - yi;
        // Allow for the final rounded addition in the projection. It
        // changes which samples require the exact test, never the test.
        let error = 4. * f64::EPSILON * (xi.abs() + xj.abs() + yi.abs() + yj.abs() + 1.);
        if y >= yi.min(yj) - error && y <= yi.max(yj) + error {
            if (yi > y) != (yj > y) {
                let cross = (dx * (y - yi)) / dy + xi;
                let end = x.partition_point(|v| *v < cross);
                parity ^= (1u64 << end) - 1;
            }
            let mut k = x.partition_point(|v| *v < xi.min(xj) - error);
            let d2 = dx * dx + dy * dy;
            let denom = if d2 == 0. { 1. } else { d2 };
            while k < GRID && x[k] <= xi.max(xj) + error {
                let t = (((x[k] - xi) * dx + (y - yi) * dy) / denom).clamp(0., 1.);
                if xi + dx * t == x[k] && yi + dy * t == y {
                    boundary |= 1u64 << k;
                }
                k += 1;
            }
        }
        xj = xi;
        yj = yi;
    }
    parity | boundary
}
impl Workspace {
    fn gather(&mut self, w: usize, h: usize, b: [f64; 4]) -> Option<*mut u32> {
        if w == 0
            || h == 0
            || w.checked_mul(h)? > u32::MAX as usize
            || !b.iter().all(|v| v.is_finite() && v.abs() <= 1e9)
            || b[0] >= b[2]
            || b[1] >= b[3]
            || !self
                .polygon
                .iter()
                .flatten()
                .all(|v| v.is_finite() && v.abs() <= 1e9)
        {
            return None;
        }
        let x = coordinates(b[0], b[2]);
        let y = coordinates(b[1], b[3]);
        self.pixels.clear();
        self.pixels.resize(GRID * GRID, MISSING);
        for (row, &py) in y.iter().enumerate() {
            if py < 0. || py >= h as f64 {
                continue;
            }
            let mut included = scan(&self.polygon, &x, py) & ((1u64 << GRID) - 1);
            while included != 0 {
                let col = included.trailing_zeros() as usize;
                included &= included - 1;
                let px = x[col];
                if px >= 0. && px < w as f64 {
                    self.pixels[row * GRID + col] = (py as usize * w + px as usize) as u32;
                }
            }
        }
        Some(self.pixels.as_mut_ptr())
    }
    fn luminance(&self, samples: &[[u8; 4]]) -> Option<f64> {
        if self.pixels.len() != GRID * GRID || samples.len() != GRID * GRID {
            return None;
        }
        let mut totals = [0_f64; CELLS * CELLS];
        let mut used = [0u8; CELLS * CELLS];
        let linear = &*LINEAR;
        for (i, &[r, g, b, _]) in samples.iter().enumerate() {
            if self.pixels[i] == MISSING {
                continue;
            }
            let cell = i / (STEP * GRID) * CELLS + i % GRID / STEP;
            totals[cell] += 0.2126 * linear[r as usize]
                + 0.7152 * linear[g as usize]
                + 0.0722 * linear[b as usize];
            used[cell] += 1;
        }
        let mut n = 0;
        for i in 0..totals.len() {
            if usize::from(used[i]) >= STEP * STEP / 2 {
                totals[n] = totals[i] / f64::from(used[i]);
                n += 1;
            }
        }
        if n < 8 {
            return None;
        }
        totals[..n].sort_unstable_by(f64::total_cmp);
        (totals[n * 9 / 10] < 0.179).then_some(totals[n / 2])
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn room_polygon(n: usize) -> *mut f64 {
    if n > MAX_VERTICES || n > 0 && n < 3 {
        return std::ptr::null_mut();
    }
    ROOM.with_borrow_mut(|s| {
        s.polygon.resize(n, [0.; 2]);
        s.polygon.as_mut_ptr().cast()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn room_sample(
    w: usize,
    h: usize,
    x: f64,
    y: f64,
    right: f64,
    bottom: f64,
) -> *mut u32 {
    ROOM.with_borrow_mut(|s| {
        s.gather(w, h, [x, y, right, bottom])
            .unwrap_or(std::ptr::null_mut())
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn room_darkness() -> f64 {
    ROOM.with_borrow(|s| crate::pixels::with(|p| s.luminance(&p.src).unwrap_or(-1.)))
}

// Transfer the sampled mask rows only. A 15 MP selection typically
// needs less than 100 KiB for the text panel's shape measurements.
#[unsafe(no_mangle)]
pub extern "C" fn room_shape(w: usize, h: usize, n: usize) -> *const u32 {
    if w == 0
        || h == 0
        || n == 0
        || n > 8192
        || w > 300000
        || h > 300000
        || w * n > 4 * 1024 * 1024
        || w.checked_mul(h).is_none_or(|v| v > u32::MAX as usize)
    {
        return std::ptr::null();
    }
    ROOM.with_borrow_mut(|s| {
        s.rows.resize(n, [0; 3]);
        for (i, row) in s.rows.iter_mut().enumerate() {
            let y = if n == 1 {
                0.5
            } else {
                i as f64 / (n - 1) as f64
            };
            row[0] = ((y * (h - 1) as f64).round() as usize * w) as u32;
        }
        s.rows.as_ptr().cast()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn room_sides(w: usize) -> bool {
    ROOM.with_borrow_mut(|s| {
        crate::pixels::with(|p| {
            if w == 0 || s.rows.len().checked_mul(w) != Some(p.mask.len()) {
                return false;
            }
            for (row, mask) in s.rows.iter_mut().zip(p.mask.chunks_exact(w)) {
                if let Some(first) = mask.iter().position(|v| *v != 0) {
                    row[1] = first as u32;
                    row[2] = mask
                        .iter()
                        .rposition(|v| *v != 0)
                        .map_or(0, |i| i as u32 + 1);
                } else {
                    row[1] = 0;
                    row[2] = 0;
                }
            }
            true
        })
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn edges_vertices_and_outside_rows() {
        let x = std::array::from_fn(|i| i as f64);
        let polygon = [
            [2., 2.],
            [7., 2.],
            [7., 7.],
            [6., 6.],
            [6., 6.],
            [5., 7.],
            [2., 7.],
            [2., 2.],
        ];
        assert_eq!(scan(&polygon, &x, 1.), 0);
        assert_eq!(scan(&polygon, &x, 2.), 0xfc);
        assert_eq!(scan(&polygon, &x, 4.), 0xfc);
        assert_eq!(scan(&polygon, &x, 7.), 0xbc);
        assert_eq!(scan(&polygon, &x, 8.), 0);
    }
    #[test]
    fn readable_tenth_and_cropped_page() {
        let mut s = Workspace::default();
        s.gather(48, 48, [0., 0., 48., 48.]).unwrap();
        let mut data = vec![[0, 0, 0, 255]; GRID * GRID];
        assert_eq!(s.luminance(&data), Some(0.));
        data[..4 * GRID].fill([255; 4]);
        assert_eq!(s.luminance(&data), Some(0.));
        data[..8 * GRID].fill([255; 4]);
        assert_eq!(s.luminance(&data), None);
        s.gather(48, 48, [-47., -47., 1., 1.]).unwrap();
        assert_eq!(s.luminance(&data), None);
    }
}
