//! Bound the ink inside the expected baseline band of each editable
//! Photoshop line. Do not mix punctuation on the next row into the width.
use crate::pixels;
use std::cell::RefCell;
#[derive(Default)]
struct Rows {
    edges: Vec<[u32; 2]>,
}

impl Rows {
    #[allow(clippy::too_many_arguments)]
    fn scan(
        &mut self,
        data: &[pixels::Pixel],
        width: usize,
        first: f64,
        lead: f64,
        size: f64,
        scale: f64,
        dy: f64,
    ) -> i32 {
        let h = data.len() / width;
        self.edges.clear();
        let top = size * scale * 0.7;
        let bottom = size * scale * 0.05;
        // A corrupt leading value should never result in an unbounded
        // scan of a large image or thousands of empty rows off the page.
        if !(lead.is_finite()
            && lead > 0.
            && scale.is_finite()
            && scale > 0.
            && dy.is_finite()
            && first.is_finite()
            && size.is_finite()
            && size > 0.)
        {
            return -1;
        }
        if (h as f64 - first + top + dy) / lead > 65536. || top + bottom > lead * 16. {
            return -1;
        }
        for k in 0..=65536 {
            let baseline = first + k as f64 * lead;
            let lo = (baseline - top - dy).ceil() as usize;
            if lo >= h {
                break;
            }
            let hi = (baseline + bottom - dy).floor().min((h - 1) as f64) as i64;
            let (mut l, mut r) = (width, 0usize);
            if hi >= lo as i64 {
                for row in data[lo * width..(hi as usize + 1) * width].chunks_exact(width) {
                    if let Some(i) = row[..l].iter().position(|q| q[3] > 24) {
                        l = i;
                    }
                    if let Some(i) = row[r..].iter().rposition(|q| q[3] > 24) {
                        r += i + 1;
                    }
                    if l == 0 && r == width {
                        break;
                    }
                }
            }
            self.edges
                .push(if l < r { [l as u32, r as u32] } else { [0, 0] });
        }
        while self.edges.last() == Some(&[0, 0]) {
            self.edges.pop();
        }
        self.edges.len() as i32
    }
}
thread_local! {static ROWS:RefCell<Rows>=RefCell::default();}
#[unsafe(no_mangle)]
pub extern "C" fn ink_rows(
    width: usize,
    first: f64,
    lead: f64,
    size: f64,
    scale: f64,
    dy: f64,
) -> i32 {
    pixels::with(|p| {
        if width == 0 || !p.src.len().is_multiple_of(width) {
            return -1;
        }
        ROWS.with_borrow_mut(|s| s.scan(&p.src, width, first, lead, size, scale, dy))
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn ink_edges() -> *const u32 {
    ROWS.with_borrow(|s| s.edges.as_ptr().cast())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn skips_weak_ink_and_trims_trailing_whitespace() {
        let mut pixels = vec![[0, 0, 0, 24]; 256];
        pixels[2 * 16 + 3][3] = 25;
        pixels[10 * 16 + 7][3] = 255;
        let mut s = Rows::default();
        assert_eq!(s.scan(&pixels, 16, 2., 4., 4., 1., 0.), 3);
        assert_eq!(s.edges, [[3, 4], [0, 0], [7, 8]]);
        assert_eq!(s.scan(&pixels, 16, 1., 1e-12, 4., 1., 0.), -1);
    }
}
