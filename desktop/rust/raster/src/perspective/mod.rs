//! Perspective detection for lettering. Estimate two vanishing points from
//! coherent edges, writing baselines and upright strokes of the letters.
mod edges;
mod points;
mod rows;

use std::cell::RefCell;
use std::f64::consts::PI;
const DEG: f64 = PI / 180.;
fn apart(a: f64, b: f64) -> f64 {
    let d = (a - b).abs() % PI;
    d.min(PI - d)
}
#[derive(Clone, Copy)]
struct Edge {
    x: f64,
    y: f64,
    angle: f64,
}
struct Line {
    x: f64,
    y: f64,
    dx: f64,
    dy: f64,
    length: f64,
    clear: f64,
}
struct Scene {
    w: usize,
    h: usize,
    scale: f64,
    least: f64,
    ink: Vec<f32>,
    half: Vec<f32>,
    drawn: Vec<Line>,
    strokes: Vec<Edge>,
}

fn half<T: Copy + Into<f64>>(src: &[T], w: usize, h: usize) -> Vec<f32> {
    let mut dst = Vec::with_capacity((w / 2) * (h / 2));
    for y in 0..h / 2 {
        for x in 0..w / 2 {
            let i = y * 2 * w + x * 2;
            let v = src[i].into() + src[i + 1].into() + src[i + w].into() + src[i + w + 1].into();
            dst.push((v * 0.25) as f32);
        }
    }
    dst
}
fn blank(ink: &mut [f32], w: usize, h: usize, edge: &Edge, scale: f64, r: usize) {
    let cx = (edge.x / scale).round() as usize;
    let cy = (edge.y / scale).round() as usize;
    for y in cy.saturating_sub(r)..=(cy + r).min(h - 1) {
        ink[y * w + cx.saturating_sub(r)..y * w + (cx + r + 1).min(w)].fill(0.);
    }
}
impl Scene {
    fn new(input: &[u8], mut w: usize, mut h: usize) -> Option<Self> {
        let mut scale = 1.;
        let mut gray = if w.max(h) > 720 {
            let sub = half(input, w, h);
            w /= 2;
            h /= 2;
            scale *= 2.;
            sub
        } else {
            input.iter().map(|&v| v as f32).collect()
        };
        while w.max(h) > 720 {
            gray = half(&gray, w, h);
            w /= 2;
            h /= 2;
            scale *= 2.;
        }
        if w < 24 || h < 24 {
            return None;
        }
        let least = 24f64.max(0.1 * (w as f64).hypot(h as f64));
        let (edges, mut ink) = edges::analyze(&gray, w, h, true);
        let (drawn, used) = edges::detect(&edges, w, h, least);
        let mut low = if w.min(h) >= 48 {
            edges::analyze(&half(&gray, w, h), w / 2, h / 2, false).1
        } else {
            Vec::new()
        };
        for (e, &is_line) in edges.iter().zip(&used) {
            if !is_line {
                continue;
            }
            blank(&mut ink, w, h, e, 1., 7);
            if !low.is_empty() {
                blank(&mut low, w / 2, h / 2, e, 2., 4);
            }
        }
        let mut strokes: Vec<_> = edges
            .into_iter()
            .zip(used)
            .filter_map(|(e, used)| {
                (!used && ink[e.y.round() as usize * w + e.x.round() as usize] > 0.).then_some(e)
            })
            .collect();
        let stride = strokes.len().div_ceil(3000);
        if stride > 1 {
            strokes = strokes.into_iter().step_by(stride).collect();
        }
        Some(Self {
            w,
            h,
            scale,
            least,
            ink,
            half: low,
            drawn,
            strokes,
        })
    }
    fn detect(&self, lean: f64) -> Option<[f64; 8]> {
        let mut lines = Vec::new();
        let size = self.w.max(self.h) as f64;
        let wanted = |v: f64, minimum: usize| minimum.max((v * size).round() as usize);
        rows::find(
            &self.ink,
            self.w,
            self.h,
            wanted(0.11, 32),
            lean,
            &mut lines,
        );
        if !self.half.is_empty() {
            let start = lines.len();
            for r in [wanted(0.055, 24), wanted(0.095, 32)] {
                rows::find(&self.half, self.w / 2, self.h / 2, r, lean, &mut lines);
            }
            for line in &mut lines[start..] {
                line.x = line.x * 2. + 0.5;
                line.y = line.y * 2. + 0.5;
                line.length *= 2.;
            }
        }
        self.solve(&lines, lean)
    }
}

/// A second pass may ask for upright manga writing in the exact same
/// rectangle. Cache only the last two pictures and compare all their bytes
/// to reject stale data, including after a brush stroke or an undo.
struct Cached {
    width: usize,
    bytes: Vec<u8>,
    scene: Option<Scene>,
}
#[derive(Default)]
struct State {
    input: Vec<u8>,
    cache: Vec<Cached>,
    answer: [f64; 8],
}
thread_local! {static ACTIVE:RefCell<State>=RefCell::default();}

#[unsafe(no_mangle)]
pub extern "C" fn perspective_input(n: usize) -> *mut u8 {
    if n == 0 || n > 32 * 1024 * 1024 {
        return std::ptr::null_mut();
    }
    ACTIVE.with_borrow_mut(|s| {
        s.input.resize(n, 0);
        s.input.as_mut_ptr()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn perspective_detect(w: usize, h: usize, lean: f64) -> *const f64 {
    ACTIVE.with_borrow_mut(|s| {
        if !lean.is_finite() || w < 24 || h < 24 || w.checked_mul(h) != Some(s.input.len()) {
            return std::ptr::null();
        }
        let result = if s.input.len() <= 4 * 1024 * 1024 {
            if let Some(at) = s
                .cache
                .iter()
                .position(|c| c.width == w && c.bytes == s.input)
            {
                let recent = s.cache.remove(at);
                s.cache.push(recent);
            } else {
                let scene = Scene::new(&s.input, w, h);
                if s.cache.len() >= 2 {
                    s.cache.remove(0);
                }
                s.cache.push(Cached {
                    width: w,
                    bytes: s.input.clone(),
                    scene,
                });
            }
            s.cache
                .last()
                .and_then(|c| c.scene.as_ref())
                .and_then(|scene| scene.detect(lean))
        } else {
            Scene::new(&s.input, w, h).and_then(|scene| scene.detect(lean))
        };
        if let Some(value) = result {
            s.answer = value;
            s.answer.as_ptr()
        } else {
            std::ptr::null()
        }
    })
}
