//! Automatic page registration for Auto-Align Layers and Generative Fill.
//! All coordinates use pixel centres, including at the edges of a crop.
mod ecc;
mod features;
pub mod ground;
mod image;
mod math;
mod ransac;
mod warp;

use crate::geometry::Point;
use features::Detail;
use image::Gray;
use math::*;
use std::sync::OnceLock;
pub use warp::{Warped, warp};

#[derive(Clone, Copy, PartialEq, Eq)]
enum Kind {
    Shift,
    Similarity,
    Affine,
    Projective,
}
impl Kind {
    fn need(self) -> usize {
        self as usize + 1
    }
}
pub struct Layer<'a> {
    pub data: &'a [u8],
    pub width: usize,
    pub height: usize,
    pub x: f64,
    pub y: f64,
    pub fixed: bool,
}
#[derive(Debug)]
pub enum Movement {
    Shift([i32; 2]),
    Matrix([f64; 9]),
    Unchanged,
    Failed,
}
pub struct Alignment {
    pub reference: usize,
    pub moves: Vec<Movement>,
    pub resized: Vec<usize>,
}

struct Item {
    full: Size,
    fine: Gray,
    details: Vec<Detail>,
    levels: OnceLock<Vec<ecc::Level>>,
}
impl Item {
    fn new(layer: &Layer<'_>, fine_scale: f64, detail_scale: f64) -> Self {
        let full = [layer.width, layer.height];
        let scaled = |scale: f64| full.map(|v| ((v as f64 * scale).round() as usize).max(1));
        let raw = Gray::from_rgba(layer.data, full);
        let fine = if fine_scale == 1. {
            raw
        } else {
            raw.resized(scaled(fine_scale)).into_owned()
        };
        let small = fine.resized(scaled(detail_scale));
        let mut details = features::details(&small);
        let sx = small.w as f64 / layer.width as f64;
        let sy = small.h as f64 / layer.height as f64;
        for d in &mut details {
            d.point = Point((d.point.0 + 0.5) / sx - 0.5, (d.point.1 + 0.5) / sy - 0.5);
        }
        Self {
            full,
            fine,
            details,
            levels: OnceLock::new(),
        }
    }
    fn ladder(&self) -> &[ecc::Level] {
        self.levels
            .get_or_init(|| ecc::ladder(&self.fine, self.full))
    }
}
struct Edge {
    from: usize,
    to: usize,
    link: ransac::Link,
}
struct Step {
    parent: usize,
    child: usize,
    edge: usize,
}

pub fn analyse(
    layers: &[Layer<'_>],
    projection: &str,
    mut progress: impl FnMut(u8) -> bool,
) -> Option<Alignment> {
    let n = layers.len();
    if !(2..=64).contains(&n) {
        return None;
    }
    let mut total = 0usize;
    let mut biggest = 0;
    for l in layers {
        let area = l.width.checked_mul(l.height)?;
        total = total.checked_add(area)?;
        if area == 0
            || total > 48 * 1024 * 1024
            || l.width.max(l.height) > 60_000
            || l.data.len() != 4 * area
            || !l.x.is_finite()
            || !l.y.is_finite()
            || l.x.abs() > 1e8
            || l.y.abs() > 1e8
        {
            return None;
        }
        biggest = biggest.max(area);
    }
    let wanted = match projection {
        "reposition" => Some(Kind::Shift),
        "collage" => Some(Kind::Similarity),
        "perspective" => Some(Kind::Projective),
        _ => None,
    };
    let fine_scale = (3.5e6 / biggest as f64).sqrt().min(1.);
    let detail_scale = (2.2e6 / biggest as f64).sqrt().min(fine_scale);
    let mut items = Vec::with_capacity(n);
    let mut say = |v: f64| progress((v * 100.).round() as u8).then_some(());
    for (i, l) in layers.iter().enumerate() {
        items.push(Item::new(l, fine_scale, detail_scale));
        say((i + 1) as f64 / n as f64 * 0.35)?;
    }
    let mut rng = Random(0x7e5e);
    let mut links = Vec::new();
    let mut weight = vec![0usize; n];
    let all = n * (n - 1) / 2;
    let mut done = 0;
    for i in 0..n {
        for j in i + 1..n {
            if layers[i].fixed && layers[j].fixed {
                continue;
            }
            if let Some(link) =
                ransac::between(&items[j], &items[i], wanted, detail_scale, &mut rng)
            {
                weight[i] += link.count;
                weight[j] += link.count;
                links.push(Edge {
                    from: j,
                    to: i,
                    link,
                });
            }
            done += 1;
            say(0.35 + done as f64 / all as f64 * 0.3)?;
        }
    }
    let reference = layers
        .iter()
        .position(|l| l.fixed)
        .or_else(|| (0..n).rev().max_by_key(|&i| weight[i]))?;
    let mut placed = vec![None; n];
    placed[reference] = Some(ID);
    let mut order = Vec::new();
    loop {
        let mut max = 0;
        let mut next = None;
        for (i, e) in links.iter().enumerate() {
            if placed[e.from].is_some() == placed[e.to].is_some() {
                continue;
            }
            let (parent, child) = if placed[e.from].is_some() {
                (e.from, e.to)
            } else {
                (e.to, e.from)
            };
            if !layers[child].fixed && e.link.count > max {
                max = e.link.count;
                next = Some(Step {
                    parent,
                    child,
                    edge: i,
                });
            }
        }
        let Some(step) = next else {
            break;
        };
        placed[step.child] = Some(ID);
        order.push(step);
    }
    // A cached pyramid may otherwise outlive its final neighbour by the
    // whole duration of a chapter alignment.
    let mut used = vec![0; n];
    for step in &order {
        used[step.parent] += 1;
        used[step.child] += 1;
    }
    for (
        i,
        &Step {
            child,
            parent,
            edge,
        },
    ) in order.iter().enumerate()
    {
        let e = &links[edge];
        let link = &e.link;
        let kind = if link.resized {
            Kind::Similarity
        } else {
            wanted.unwrap_or(if link.kind == Kind::Projective {
                Kind::Projective
            } else {
                Kind::Affine
            })
        };
        let mut h = if e.from == child {
            link.h
        } else {
            inverse(link.h)?
        };
        if let Some(w) = inverse(h)
            && let Some(result) = ecc::refine(&items[parent], &items[child], w, kind)
            && apart(&result, &w, corners(items[parent].full))
                <= 4f64.max(6. / detail_scale).max(4. * link.spread)
            && let Some(back) = inverse(result).filter(|m| ransac::sane(m, items[child].full))
        {
            h = back;
        }
        placed[child] = Some(normalize(mul(placed[parent]?, h)));
        for j in [child, parent] {
            used[j] -= 1;
            if used[j] == 0 {
                items[j].levels.take();
            }
        }
        say(0.65 + (i + 1) as f64 / order.len() as f64 * 0.35)?;
    }
    let origin = translate(layers[reference].x, layers[reference].y);
    let mut resized = Vec::new();
    let moves = layers
        .iter()
        .enumerate()
        .map(|(i, l)| {
            if i == reference || l.fixed {
                return Movement::Unchanged;
            }
            let Some(local) = placed[i] else {
                return Movement::Failed;
            };
            let m = normalize(mul(origin, mul(local, translate(-l.x, -l.y))));
            let whole = [m[2], m[5]].map(|v| (v + 0.5).floor() as i32);
            let points = corners(items[i].full);
            let off = apart(&m, &translate(m[2], m[5]), points);
            let far = (m[2] - f64::from(whole[0])).hypot(m[5] - f64::from(whole[1]));
            if (projection == "reposition" && off < 1.) || (off < 0.1 && far < 0.1) {
                if whole == [0, 0] {
                    Movement::Unchanged
                } else {
                    Movement::Shift(whole)
                }
            } else {
                if projection == "reposition" {
                    resized.push(i);
                }
                if apart(&m, &ID, points) < 0.02 {
                    Movement::Unchanged
                } else {
                    Movement::Matrix(m)
                }
            }
        })
        .collect();
    Some(Alignment {
        reference,
        moves,
        resized,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn projection_limits_and_alpha() {
        let p = [10, 20, 30, 255, 1, 2, 3, 0];
        let same = warp(&p, 2, 1, -1., 2., ID, None).unwrap();
        assert_eq!(same.data, [10, 20, 30, 255, 0, 0, 0, 0]);
        assert_eq!((same.left, same.top), (-1, 2));
        let mask = warp(&p, 2, 1, 0., 0., ID, Some(255)).unwrap();
        assert_eq!(mask.data, [10, 10, 10, 255, 1, 1, 1, 255]);
        assert!(warp(&p, 2, 1, 0., 0., [0.; 9], None).is_none());
        assert!(
            warp(
                &p,
                2,
                1,
                0.,
                0.,
                [1e9, 0., 0., 0., 1., 0., 0., 0., 1.],
                None
            )
            .is_none()
        );
        assert!(warp(&p, 3, 1, 0., 0., ID, None).is_none());
    }
    #[test]
    fn unmatchable_and_interrupted() {
        let layers = [false, true, false].map(|fixed| Layer {
            width: 7,
            height: 15,
            x: 0.,
            y: 0.,
            fixed,
            data: &[255; 420],
        });
        let found = analyse(&layers, "auto", |_| true).unwrap();
        assert_eq!(found.reference, 1);
        assert!(matches!(
            found.moves.as_slice(),
            [Movement::Failed, Movement::Unchanged, Movement::Failed]
        ));
        assert!(analyse(&layers, "auto", |_| false).is_none());
    }
}
