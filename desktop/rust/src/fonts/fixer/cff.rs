//! CFF1 outlines for the point editor. Reduce each cubic by matching
//! the two endpoint tangents in least squares. For high curvature,
//! subdivide at t=1/2 before the reduction. Preserve actual pen nodes.
use super::{Glyph, Point};
use anyhow::{Context, Result, ensure};
use ttf_parser::{Face, GlyphId, OutlineBuilder};

type P = [f64; 2];
fn middle(a: P, b: P) -> P {
    [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5]
}
#[derive(Default)]
pub(super) struct Path {
    contours: Vec<Vec<Point>>,
    pending: Vec<Point>,
    pen: P,
    start: P,
    points: usize,
    invalid: bool,
}
impl Path {
    #[cfg(target_os = "macos")]
    pub(super) fn into_glyph(self, width: u16, budget: &mut usize) -> Result<Glyph> {
        ensure!(!self.invalid, "Invalid provisional outline");
        *budget = budget
            .checked_sub(self.points)
            .context("Too many provisional outlines")?;
        Ok(Glyph {
            width,
            lsb: None,
            contours: self.contours,
        })
    }
    fn push(&mut self, point: P, on_curve: bool) {
        let round = |v: f64| (v + 0.5).floor();
        let [x, y] = point.map(round);
        self.points += 1;
        if self.points > 65535 || ![x, y].into_iter().all(|v| (-32768. ..=32767.).contains(&v)) {
            self.invalid = true;
            return;
        }
        self.pending.push(Point {
            x: x as i16,
            y: y as i16,
            on_curve,
        });
        if on_curve {
            self.pen = point;
        }
    }
    fn reduce(&mut self, a: P, b: P, c: P, d: P) {
        let control = std::array::from_fn(|i| 0.75 * (b[i] + c[i]) - 0.25 * (a[i] + d[i]));
        self.push(control, false);
        self.push(d, true);
    }
}
impl OutlineBuilder for Path {
    fn move_to(&mut self, x: f32, y: f32) {
        self.close();
        self.start = [x.into(), y.into()];
        self.line_to(x, y);
    }
    fn line_to(&mut self, x: f32, y: f32) {
        self.push([x.into(), y.into()], true);
    }
    fn quad_to(&mut self, x1: f32, y1: f32, x: f32, y: f32) {
        self.push([x1.into(), y1.into()], false);
        self.line_to(x, y);
    }
    fn curve_to(&mut self, x1: f32, y1: f32, x2: f32, y2: f32, x: f32, y: f32) {
        let a = self.pen;
        let b = [f64::from(x1), f64::from(y1)];
        let c = [f64::from(x2), f64::from(y2)];
        let d = [f64::from(x), f64::from(y)];
        let error: f64 = (0..2)
            .map(|i| (d[i] - a[i] + 3. * (b[i] - c[i])).powi(2))
            .sum();
        if error <= 4. || a == b && c == d {
            self.reduce(a, b, c, d);
        } else {
            let ab = middle(a, b);
            let bc = middle(b, c);
            let cd = middle(c, d);
            let left = middle(ab, bc);
            let right = middle(bc, cd);
            let center = middle(left, right);
            self.reduce(a, ab, left, center);
            self.reduce(center, right, cd, d);
        }
    }
    fn close(&mut self) {
        // A straight edge back to the start is implicit in a closed
        // TrueType contour. A curve, however, has a final control handle.
        let n = self.pending.len();
        if self.pen == self.start && (n == 1 || n > 1 && self.pending[n - 2].on_curve) {
            self.pending.pop();
        }
        if !self.pending.is_empty() {
            self.contours.push(std::mem::take(&mut self.pending));
        }
    }
}

pub(super) fn read(data: &[u8]) -> Result<Vec<Glyph>> {
    let face = Face::parse(data, 0)?;
    let cff = face.tables().cff.context("CFF outlines")?;
    ensure!(
        cff.number_of_glyphs() == face.number_of_glyphs(),
        "Mismatch in glyph count"
    );
    let mut glyphs = Vec::with_capacity(face.number_of_glyphs() as usize);
    let mut budget = 2_000_000usize;
    for id in 0..face.number_of_glyphs() {
        let gid = GlyphId(id);
        let mut path = Path::default();
        let rect = cff.outline(gid, &mut path);
        path.close();
        ensure!(
            !path.invalid
                && (rect.is_ok()
                    || matches!(rect, Err(ttf_parser::CFFError::ZeroBBox))
                        && path.contours.is_empty()),
            "CFF path"
        );
        budget = budget
            .checked_sub(path.points)
            .context("Font has too many points")?;
        let width = cff
            .glyph_width(gid)
            .filter(|v| *v != 0)
            .or_else(|| face.glyph_hor_advance(gid))
            .context("CFF width")?;
        glyphs.push(Glyph {
            width,
            lsb: None,
            contours: path.contours,
        });
    }
    ensure!(budget < 2_000_000, "No CFF outlines");
    Ok(glyphs)
}
