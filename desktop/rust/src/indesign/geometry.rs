use super::{child, num, path};
use anyhow::{Context, Result, ensure};
use roxmltree::Node;
use serde::Serialize;

pub(super) type Matrix = [f64; 6];
pub(super) const IDENTITY: Matrix = [1., 0., 0., 1., 0., 0.];
type Point = [f64; 2];

pub(super) fn values<const N: usize>(text: &str) -> Option<[f64; N]> {
    let mut iter = text.split_whitespace();
    let mut out = [0.; N];
    for x in &mut out {
        *x = num(iter.next()?)?;
    }
    iter.next().is_none().then_some(out)
}
pub(super) fn transform(n: Node<'_, '_>) -> Matrix {
    n.attribute("ItemTransform")
        .and_then(values)
        .unwrap_or(IDENTITY)
}
pub(super) fn compose([a, b, c, d, e, f]: Matrix, [u, v, w, x, y, z]: Matrix) -> Matrix {
    [
        a * u + c * v,
        b * u + d * v,
        a * w + c * x,
        b * w + d * x,
        a * y + c * z + e,
        b * y + d * z + f,
    ]
}
pub(super) fn inverse([a, b, c, d, e, f]: Matrix) -> Matrix {
    let k = a * d - b * c;
    let k = if k == 0. { 1e-12 } else { k };
    [
        d / k,
        -b / k,
        -c / k,
        a / k,
        (c * f - d * e) / k,
        (b * e - a * f) / k,
    ]
}
fn apply([a, b, c, d, e, f]: Matrix, [x, y]: Point) -> Point {
    [a * x + c * y + e, b * x + d * y + f]
}
#[derive(Serialize, Clone, Copy)]
pub(super) struct Bounds {
    top: f64,
    left: f64,
    bottom: f64,
    right: f64,
}
impl Bounds {
    pub fn page(el: Node<'_, '_>) -> Result<Self> {
        let [top, left, bottom, right] =
            values(el.attribute("GeometricBounds").unwrap_or("0 0 792 612"))
                .context("Invalid page rectangle")?;
        ensure!(right > left && bottom > top, "Empty page rectangle");
        Ok(Self {
            top,
            left,
            bottom,
            right,
        })
    }
    pub fn distance_from(&self, point: Point, to_page: Matrix) -> f64 {
        let [x, y] = apply(to_page, point);
        (self.left - x)
            .max(0.)
            .max(x - self.right)
            .hypot((self.top - y).max(0.).max(y - self.bottom))
    }
    pub fn center(self) -> Point {
        [
            (self.left + self.right) * 0.5,
            (self.top + self.bottom) * 0.5,
        ]
    }
}
#[derive(Serialize)]
pub(super) struct Path {
    open: bool,
    points: Vec<Knot>,
}
#[derive(Serialize)]
struct Knot {
    anchor: Point,
    left: Point,
    right: Point,
}
pub(super) fn bounds(paths: &[Path], m: Matrix) -> Option<Bounds> {
    let mut anchors = paths
        .iter()
        .flat_map(|p| &p.points)
        .map(|p| apply(m, p.anchor));
    let [x, y] = anchors.next()?;
    let mut result = Bounds {
        left: x,
        top: y,
        right: x,
        bottom: y,
    };
    for [x, y] in anchors {
        result.left = result.left.min(x);
        result.right = result.right.max(x);
        result.top = result.top.min(y);
        result.bottom = result.bottom.max(y);
    }
    Some(result)
}
pub(super) fn paths(el: Node<'_, '_>) -> Result<Vec<Path>> {
    let Some(geometry) = path(el, &["Properties", "PathGeometry"]) else {
        return Ok(vec![]);
    };
    let mut paths = Vec::new();
    for shape in geometry
        .children()
        .filter(|n| n.has_tag_name("GeometryPathType"))
    {
        let Some(points) = child(shape, "PathPointArray") else {
            continue;
        };
        let mut knots = Vec::new();
        for p in points
            .children()
            .filter(|n| n.has_tag_name("PathPointType"))
        {
            let point = |key: &str| {
                p.attribute(key)
                    .filter(|s| !s.is_empty())
                    .or_else(|| p.attribute("Anchor"))
                    .map_or(Some([0., 0.]), values)
                    .context("Invalid path point")
            };
            knots.push(Knot {
                anchor: point("Anchor")?,
                left: point("LeftDirection")?,
                right: point("RightDirection")?,
            });
        }
        if !knots.is_empty() {
            paths.push(Path {
                open: shape.attribute("PathOpen") == Some("true"),
                points: knots,
            });
        }
    }
    Ok(paths)
}
