//! Photoshop's Faux Bold can be an outline, or several copies shifted
//! by fractions of a page pixel. These are unions of opaque contours.
//! Accumulating their windings would darken every anti-aliased edge.
use super::Mask;
use tiny_skia_path::Path;
#[derive(Default)]
pub(super) struct Copies {
    faces: [Mask; 5],
    used: usize,
    rim: Mask,
    rim_active: bool,
    inner: Mask,
    inner_active: bool,
    w: usize,
    h: usize,
}
#[derive(Clone, Copy)]
pub(super) struct Spread {
    offsets: [(f64, f64); 5],
    count: usize,
}
impl Spread {
    pub fn new(page: f64, right: f64, down: f64, middle: bool) -> Self {
        let mut offsets = [(0., 0.); 5];
        let count = if right > 0. || down > 0. {
            // The first and last copies are also the centres of the two
            // strokes. A thin stem needs a midpoint on each row.
            let (far_x, far_y) = (right + page, down + page);
            offsets[0] = (far_x, 0.);
            offsets[1] = (0., far_y);
            if middle {
                offsets[2] = (far_x / 2., 0.);
                offsets[3] = (far_x / 2., far_y);
                offsets[4] = (far_x, far_y);
                5
            } else {
                offsets[2] = (far_x, far_y);
                3
            }
        } else {
            0
        };
        Self { offsets, count }
    }
    pub fn len(self) -> usize {
        self.count
    }
}
impl Copies {
    pub fn reset(&mut self, w: usize, h: usize) {
        self.w = w;
        self.h = h;
        self.used = 0;
        self.rim_active = false;
        self.inner_active = false;
    }
    pub fn body(
        &mut self,
        p: &Path,
        x: f64,
        y: f64,
        k: [f64; 2],
        spread: Spread,
        mut joins: Option<&mut Mask>,
    ) -> Option<()> {
        if spread.count == 0 {
            return Some(());
        }
        if self.w * self.h > 600_000 {
            return None;
        }
        for mask in self
            .faces
            .get_mut(self.used..spread.count)
            .unwrap_or_default()
        {
            mask.reset(self.w, self.h);
        }
        self.used = self.used.max(spread.count);
        for (face, &(dx, dy)) in self.faces.iter_mut().zip(&spread.offsets[..spread.count]) {
            if let Some(local) = joins.as_deref_mut() {
                face.joined(local, p, x + dx, y + dy, k)?;
            } else {
                face.paint(p, x + dx, y + dy, k)?;
            }
        }
        Some(())
    }
    pub fn outline(
        &mut self,
        p: &Path,
        pos: [f64; 2],
        k: [f64; 2],
        spread: Spread,
        inner: bool,
    ) -> Option<()> {
        if spread.count == 0 {
            return Some(());
        }
        let (mask, ready) = if inner {
            (&mut self.inner, &mut self.inner_active)
        } else {
            (&mut self.rim, &mut self.rim_active)
        };
        if !*ready {
            mask.reset(self.w, self.h);
            *ready = true;
        }
        let (dx, dy) = spread.offsets[spread.count - 1];
        mask.paint(p, pos[0] + dx, pos[1] + dy, k)
    }
    pub fn merge(&self, ink: &mut Mask, rim: &mut Mask, inner: &mut Mask) {
        for extra in &self.faces[..self.used] {
            ink.union(extra);
        }
        if self.rim_active {
            rim.union(&self.rim);
        }
        if self.inner_active {
            inner.union(&self.inner);
        }
    }
}
