//! Clip Studio vector objects, balloon outlines and pressure-sensitive
//! strokes. Each imported layer owns one bounded Wasm workspace.
use std::cell::RefCell;
use std::collections::BTreeMap;
mod ink;
mod outline;
mod pack;
mod pen;
mod read;

#[cfg(target_arch = "wasm32")]
#[link(wasm_import_module = "math")]
unsafe extern "C" {
    safe fn hypot(x: f64, y: f64) -> f64;
}
#[cfg(not(target_arch = "wasm32"))]
fn hypot(x: f64, y: f64) -> f64 {
    x.hypot(y)
}

const INPUT_LIMIT: usize = 48 * 1024 * 1024;
const MAX_VERTICES: usize = 2_000_000;
const MAX_OBJECTS: usize = 65536;
const MAX_PIXELS: usize = 32 * 1024 * 1024;
const MAX_SIDE: usize = 12000;
const MAX_WORK: u64 = 500_000_000;

type Point = [f64; 2];
struct Budget(u64);
impl Budget {
    fn take(&mut self, cost: usize) -> Option<()> {
        self.0 = self.0.checked_sub(cost as u64)?;
        Some(())
    }
}
#[derive(Clone, Copy, PartialEq, Eq)]
enum Kind {
    Fill,
    Balloon,
    Stroke,
}
#[derive(Clone, Copy, Debug, Default)]
struct Pen {
    ink: u8,
    radius: f64,
    style: u32,
}
struct Knob {
    p: Point,
    corner: bool,
    pressure: f64,
    taper: f64,
    c1: Option<Point>,
    c2: Option<Point>,
}
#[derive(Clone, Copy)]
struct Vertex {
    p: Point,
    pressure: f64,
    taper: f64,
}
struct Drawing {
    line: Vec<Vertex>,
    kind: Kind,
    pen: Pen,
    fill: u8,
    opacity: f64,
}
impl Drawing {
    fn filled(&self) -> bool {
        self.kind != Kind::Stroke
    }
    fn outlined(&self) -> bool {
        self.kind != Kind::Fill && self.pen.radius > 0.
    }
}
#[derive(Default)]
struct Workspace {
    packet: Vec<u8>,
    metadata: [u32; 5],
    alpha: Vec<u8>,
    gray: Vec<u8>,
}
thread_local! {static READER:RefCell<Workspace>=RefCell::default();}

#[unsafe(no_mangle)]
pub extern "C" fn clip_vectors_input(size: usize) -> *mut u8 {
    if !(20..=INPUT_LIMIT).contains(&size) {
        return std::ptr::null_mut();
    }
    READER.with_borrow_mut(|s| {
        s.metadata = [0; 5];
        let extra = size.saturating_sub(s.packet.len());
        if s.packet.try_reserve_exact(extra).is_err() {
            return std::ptr::null_mut();
        }
        s.packet.resize(size, 0);
        s.packet.as_mut_ptr()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn clip_vectors_render() -> *const u32 {
    READER.with_borrow_mut(|s| {
        s.metadata = [0; 5];
        let Some((w, h, bits)) = render(&s.packet, &mut s.alpha, &mut s.gray) else {
            return std::ptr::null();
        };
        s.metadata = [
            w as u32,
            h as u32,
            bits as u32,
            s.alpha.as_ptr() as usize as u32,
            s.gray.as_ptr() as usize as u32,
        ];
        s.metadata.as_ptr()
    })
}

fn render(data: &[u8], alpha: &mut Vec<u8>, gray: &mut Vec<u8>) -> Option<(usize, usize, bool)> {
    let mut budget = Budget(MAX_WORK);
    let read::Page { paths, styles } = read::page(data)?;
    let mut bounds = [
        f64::INFINITY,
        f64::INFINITY,
        f64::NEG_INFINITY,
        f64::NEG_INFINITY,
    ];
    let mut bits = true;
    for item in &paths {
        let r = item.pen.radius + 2.;
        for &Vertex { p: [x, y], .. } in &item.line {
            bounds[0] = bounds[0].min(x - r);
            bounds[1] = bounds[1].min(y - r);
            bounds[2] = bounds[2].max(x + r);
            bounds[3] = bounds[3].max(y + r);
        }
        let soft = styles.get(&item.pen.style).is_some_and(|p| p.soft);
        bits &= (!item.outlined() || !soft)
            && matches!(item.fill, 0 | 255)
            && matches!(item.pen.ink, 0 | 255)
            && item.opacity >= 1.;
    }
    let left = bounds[0].floor();
    let top = bounds[1].floor();
    let w = (bounds[2].ceil() - left) as usize;
    let h = (bounds[3].ceil() - top) as usize;
    if w == 0 || h == 0 || w > MAX_SIDE || h > MAX_SIDE || w * h > MAX_PIXELS {
        return None;
    }
    alpha.clear();
    gray.clear();
    alpha.try_reserve_exact(w * h).ok()?;
    gray.try_reserve_exact(w * h).ok()?;
    alpha.resize(w * h, 0);
    gray.resize(w * h, 0);
    let mut canvas = ink::Canvas::new(w, h, left, top, alpha, gray);
    for draw in paths.iter().filter(|v| v.filled()) {
        canvas.fill(draw, &mut budget)?;
    }
    let default = pen::Style::default();
    for draw in paths.iter().filter(|v| v.outlined()) {
        canvas.trace(
            draw,
            styles.get(&draw.pen.style).unwrap_or(&default),
            &mut budget,
        )?;
    }
    Some((w, h, bits))
}
#[cfg(test)]
mod tests {
    use super::*;
    fn packet(vertices: &[Point], flags: u32) -> Vec<u8> {
        let mut fill = vec![0u8; 96 + vertices.len() * 88];
        fill[..4].copy_from_slice(&96u32.to_be_bytes());
        fill[8..12].copy_from_slice(&88u32.to_be_bytes());
        fill[16..20].copy_from_slice(&(vertices.len() as u32).to_be_bytes());
        fill[20..24].copy_from_slice(&flags.to_be_bytes());
        fill[64..72].copy_from_slice(&1f64.to_be_bytes());
        for (i, p) in vertices.iter().enumerate() {
            let at = 96 + 88 * i;
            fill[at..at + 8].copy_from_slice(&p[0].to_be_bytes());
            fill[at + 8..at + 16].copy_from_slice(&p[1].to_be_bytes());
        }
        let mut input = ((fill.len()) as u32).to_le_bytes().to_vec();
        input.extend(fill);
        input.extend([0; 16]);
        input
    }
    #[test]
    fn exact_square_and_degenerate_paths() {
        let mut alpha = Vec::new();
        let mut gray = Vec::new();
        let data = packet(&[[-20., 10.], [-10., 10.], [-10., 23.], [-20., 23.]], 0);
        assert_eq!(render(&data, &mut alpha, &mut gray), Some((14, 17, true)));
        assert_eq!(alpha.iter().filter(|v| **v == 255).count(), 10 * 13);
        assert!(gray.iter().all(|v| *v == 0));
        for n in 0..data.len() {
            assert!(render(&data[..n], &mut alpha, &mut gray).is_none());
        }
        assert!(render(&packet(&[[1., 2.]], 0), &mut alpha, &mut gray).is_none());
        for value in [f64::NAN, f64::INFINITY, 1e16, 13854.] {
            let bad = packet(&[[value, 1.], [2., 3.], [4., 5.]], 0);
            assert!(render(&bad, &mut alpha, &mut gray).is_none());
        }
        for index in [0, 4, 12, 20, data.len() - 4] {
            let mut bad = data.clone();
            bad[index..index + 4].fill(255);
            assert!(render(&bad, &mut alpha, &mut gray).is_none());
        }
    }
}
