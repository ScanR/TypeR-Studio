use rustybuzz::ttf_parser::OutlineBuilder;
use tiny_skia_path::{LineJoin, Path, PathBuilder, Stroke};

#[derive(Default)]
pub(super) struct Shape {
    builder: PathBuilder,
    pub count: usize,
}

impl Shape {
    pub fn path(self) -> Option<Path> {
        (self.count <= 8192)
            .then(|| self.builder.finish())
            .flatten()
    }
}
impl OutlineBuilder for Shape {
    fn move_to(&mut self, x: f32, y: f32) {
        self.count += 1;
        if self.count <= 8192 {
            self.builder.move_to(x, y);
        }
    }
    fn line_to(&mut self, x: f32, y: f32) {
        self.count += 1;
        if self.count <= 8192 {
            self.builder.line_to(x, y);
        }
    }
    fn quad_to(&mut self, x: f32, y: f32, x1: f32, y1: f32) {
        self.count += 1;
        if self.count <= 8192 {
            self.builder.quad_to(x, y, x1, y1);
        }
    }
    fn curve_to(&mut self, x: f32, y: f32, x1: f32, y1: f32, x2: f32, y2: f32) {
        self.count += 1;
        if self.count <= 8192 {
            self.builder.cubic_to(x, y, x1, y1, x2, y2);
        }
    }
    fn close(&mut self) {
        if self.count <= 8192 {
            self.builder.close();
        }
    }
}

#[derive(Default, Clone, Copy)]
struct Contour {
    area: f64,
    left: f32,
    right: f32,
    top: f32,
    bottom: f32,
}
impl Contour {
    fn include(&mut self, point: tiny_skia_path::Point) {
        self.left = self.left.min(point.x);
        self.right = self.right.max(point.x);
        self.bottom = self.bottom.min(point.y);
        self.top = self.top.max(point.y);
    }
    fn contains(&self, other: &Self) -> bool {
        self.left <= other.left
            && self.right >= other.right
            && self.top >= other.top
            && self.bottom <= other.bottom
            && self.area.abs() > other.area.abs()
    }
}
// Counterforms follow the side chosen for their surrounding shape.
// Separate pieces can be drawn in opposite directions, even within
// one glyph (the acute accent of Wildjess É is one example).
fn outside(path: &Path) -> Option<Vec<bool>> {
    use tiny_skia_path::PathSegment::*;
    let (mut prev, mut start) = (
        tiny_skia_path::Point::default(),
        tiny_skia_path::Point::default(),
    );
    let mut contours = Vec::new();
    let mut cur = Contour::default();
    for segment in path.segments() {
        let end = match segment {
            MoveTo(p) => {
                cur = Contour {
                    area: 0.,
                    left: p.x,
                    right: p.x,
                    top: p.y,
                    bottom: p.y,
                };
                prev = p;
                start = p;
                continue;
            }
            LineTo(p) => p,
            QuadTo(a, p) => {
                cur.include(a);
                p
            }
            CubicTo(a, b, p) => {
                cur.include(a);
                cur.include(b);
                p
            }
            Close => start,
        };
        cur.include(end);
        cur.area += f64::from(prev.x) * f64::from(end.y) - f64::from(end.x) * f64::from(prev.y);
        prev = end;
        if matches!(segment, Close) {
            if contours.len() >= 256 {
                return None;
            }
            contours.push(cur);
        }
    }
    Some(
        contours
            .iter()
            .map(|part| {
                let mut outer = part;
                for other in &contours {
                    if other.contains(part) && other.area.abs() > outer.area.abs() {
                        outer = other;
                    }
                }
                outer.area < 0.
            })
            .collect(),
    )
}
// Advance the outside of each closed glyph contour by half the weight.
// Keep the opposite side for counters (e.g. the centre of O). TrueType and
// CFF outlines generally wind in opposite directions, so read the actual
// winding instead of inferring it from the file's extension.
fn expanded_outline(base: &Path, ring: &Path) -> Option<Path> {
    use tiny_skia_path::PathSegment::*;
    let side = outside(base)?;
    let mut out = PathBuilder::new();
    let mut second = false;
    let mut ends = 0;
    for segment in ring.segments() {
        if *side.get(ends / 2)? == second {
            match segment {
                MoveTo(p) => out.move_to(p.x, p.y),
                LineTo(p) => out.line_to(p.x, p.y),
                QuadTo(a, p) => out.quad_to(a.x, a.y, p.x, p.y),
                CubicTo(a, b, p) => out.cubic_to(a.x, a.y, b.x, b.y, p.x, p.y),
                Close => out.close(),
            }
        }
        if matches!(segment, Close) {
            second = !second;
            ends += 1;
        }
    }
    if ends != 2 * side.len() {
        return None;
    }
    out.finish()
}

pub(super) fn expand(path: &Path, width: f32, zoom: f32, join: bool, ring: bool) -> Option<Path> {
    let stroke = Stroke {
        width,
        line_join: if join {
            LineJoin::Miter
        } else {
            LineJoin::Round
        },
        miter_limit: if join { 4.0 } else { 2.0 },
        ..Default::default()
    };
    let wide = path.stroke(&stroke, zoom)?;
    if ring {
        Some(wide)
    } else {
        expanded_outline(path, &wide).or(Some(wide))
    }
}
// The fallback face has no italic of its own. Skew the outline just as
// the synthetic oblique canvas does, not its rectangular ink box.
pub(super) fn slanted(
    face: &rustybuzz::Face<'_>,
    id: rustybuzz::ttf_parser::GlyphId,
) -> Option<(f64, f64)> {
    let mut shape = Shape::default();
    face.outline_glyph(id, &mut shape)?;
    let path = shape.path()?;
    let (mut low, mut high) = (f64::INFINITY, f64::NEG_INFINITY);
    for p in path.points() {
        let x = f64::from(p.x) + 0.25 * f64::from(p.y);
        low = low.min(x);
        high = high.max(x);
    }
    (low.is_finite() && high.is_finite()).then_some((low, high))
}
