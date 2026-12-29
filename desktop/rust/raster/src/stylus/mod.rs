//! Pen samples to dabs and continuous ribbons. No JS round trip at each
//! spacing interval, even for textured strokes, sprays and tapered replay.
mod controls;
mod paint;
mod recipe;

use crate::{Box2, State};
use controls::{Path, Sample};
use paint::{Painter, Trail, grow};
use recipe::Recipe;
use std::cell::RefCell;

#[cfg(target_arch = "wasm32")]
#[link(wasm_import_module = "math")]
unsafe extern "C" {
    safe fn sin(v: f64) -> f64;
    safe fn cos(v: f64) -> f64;
    safe fn hypot(x: f64, y: f64) -> f64;
    safe fn atan2(y: f64, x: f64) -> f64;
    safe fn pow(x: f64, y: f64) -> f64;
}
#[cfg(not(target_arch = "wasm32"))]
mod native {
    pub fn sin(v: f64) -> f64 {
        v.sin()
    }
    pub fn cos(v: f64) -> f64 {
        v.cos()
    }
    pub fn hypot(x: f64, y: f64) -> f64 {
        x.hypot(y)
    }
    pub fn atan2(y: f64, x: f64) -> f64 {
        y.atan2(x)
    }
    pub fn pow(x: f64, y: f64) -> f64 {
        x.powf(y)
    }
}
#[cfg(not(target_arch = "wasm32"))]
use native::*;

struct Stroke {
    recipe: Recipe,
    path: Path,
    trail: Trail,
    // If the ending tapers, its final length affects the entire stroke.
    // Keep the already steadied pen positions for a single rendering pass.
    replay: Vec<Sample>,
    length: f64,
}
impl Stroke {
    fn add(&mut self, state: &mut State, p: Sample) {
        if self.recipe.taper.redraw() {
            if let Some(last) = self.replay.last() {
                self.length += hypot(p.x - last.x, p.y - last.y);
            }
            self.replay.push(p);
        }
        Painter {
            cfg: &self.recipe,
            t: &mut self.trail,
            state,
        }
        .walk(p);
    }
    fn finish(&mut self, state: &mut State) {
        let final_sample = self.path.finish();
        let before = self.trail.bounds;
        let redraw = self.recipe.taper.redraw() && !self.replay.is_empty();
        if redraw {
            self.trail = Trail::new(self.recipe.seed);
            self.trail.total = self.length;
            if let (Some(a), Some(b)) = (self.replay.last(), final_sample) {
                self.trail.total += hypot(b.x - a.x, b.y - a.y);
            }
            state.brush.reset();
        }
        let mut brush = Painter {
            cfg: &self.recipe,
            t: &mut self.trail,
            state,
        };
        if redraw {
            for &pos in &self.replay {
                brush.walk(pos);
            }
        }
        if let Some(pos) = final_sample {
            brush.walk(pos);
        }
        brush.finish();
        if redraw {
            if let Some(area) = before {
                grow(&mut self.trail.bounds, area);
            }
            self.trail.dirty = self.trail.bounds;
        }
    }
}
#[derive(Default)]
struct Active {
    parameters: Vec<f64>,
    stroke: Option<Stroke>,
    rects: [i32; 10],
}
thread_local! {static PEN:RefCell<Active>=RefCell::default();}
#[unsafe(no_mangle)]
pub extern "C" fn stroke_settings(n: usize) -> *mut f64 {
    PEN.with_borrow_mut(|s| {
        s.stroke = None;
        if !(69..=524288).contains(&n) {
            return std::ptr::null_mut();
        }
        s.parameters.resize(n, 0.);
        s.parameters.as_mut_ptr()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn stroke_start() -> bool {
    PEN.with_borrow_mut(|s| {
        let Some(recipe) = crate::with(|state| Recipe::parse(&s.parameters, state)) else {
            return false;
        };
        let trail = Trail::new(recipe.seed);
        s.stroke = Some(Stroke {
            recipe,
            path: Path::default(),
            trail,
            replay: vec![],
            length: 0.,
        });
        true
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn stroke_sample(
    x: f64,
    y: f64,
    force: f64,
    ms: f64,
    tilt: f64,
    end: bool,
) -> *const i32 {
    PEN.with_borrow_mut(|s| {
        let Some(stroke) = s.stroke.as_mut() else {
            return std::ptr::null();
        };
        if end {
            crate::with(|state| stroke.finish(state));
        } else if x.abs() <= 1_000_000.
            && y.abs() <= 1_000_000.
            && force.is_finite()
            && ms.is_finite()
        {
            let input = Sample {
                x,
                y,
                time: ms,
                pressure: force.clamp(0., 1.),
                tilt: tilt.is_finite().then(|| tilt.clamp(0., 1.)),
            };
            let point = stroke.path.feed(input, stroke.recipe.delay);
            crate::with(|state| stroke.add(state, point));
        }
        for (r, area) in s
            .rects
            .as_chunks_mut::<5>()
            .0
            .iter_mut()
            .zip([stroke.trail.dirty.take(), stroke.trail.bounds])
        {
            if let Some(Box2 {
                x,
                y,
                right,
                bottom,
            }) = area
            {
                r.copy_from_slice(&[1, x, y, right, bottom]);
            } else {
                r[0] = 0;
            }
        }
        s.rects.as_ptr()
    })
}
