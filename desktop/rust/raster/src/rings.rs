//! Selection edges and Photoshop work paths. Trace turns instead of
//! allocating a JavaScript pair for every pixel along each edge. On a
//! straight run, the farthest point from a line is always an endpoint.
use crate::pixels;
use std::cell::RefCell;
use std::cmp::Reverse;
use std::collections::BinaryHeap;

type Point = [i32; 2];
const RINGS: usize = 300;
const DETAILED: usize = 3800;
const MAX_VERTICES: usize = 2_097_152;

#[derive(Default)]
struct Workspace {
    edges: Vec<u8>,
    vertices: Vec<Point>,
    keep: Vec<u8>,
    stack: Vec<(usize, usize)>,
    out: Vec<u32>,
}
#[derive(Eq, PartialEq, Ord, PartialOrd)]
struct Ring {
    // Smaller area means a worse fit. Prefer the earlier contour at a tie.
    twice_area: Reverse<i64>,
    order: usize,
    vertices: Vec<Point>,
}
fn twice_area(points: &[Point]) -> i64 {
    let mut prev = *points.last().unwrap();
    let mut sum = 0;
    for &[x, y] in points {
        sum += i64::from(prev[0]) * i64::from(y) - i64::from(prev[1]) * i64::from(x);
        prev = [x, y];
    }
    sum.abs()
}
#[inline]
fn length_sq(a: Point, b: Point) -> i64 {
    i64::from(a[0] - b[0]).pow(2) + i64::from(a[1] - b[1]).pow(2)
}

impl Workspace {
    fn cracks(&mut self, mask: &[u8], w: usize, h: usize) {
        let s = w + 1;
        self.edges.resize(s * (h + 1), 0);
        self.edges.fill(0);
        let edges = &mut self.edges;
        for y in 0..h {
            let row = y * w;
            let at = y * s;
            let mut x = 0;
            while x < w {
                if mask[row + x] == 0 {
                    x += if x + 8 <= w && mask[row + x..row + x + 8] == [0; 8] {
                        8
                    } else {
                        1
                    };
                    continue;
                }
                edges[at + s + x] |= 8;
                while x < w && mask[row + x] != 0 {
                    let i = row + x;
                    if y > 0
                        && y + 1 < h
                        && x + 8 <= w
                        && mask[i..i + 8] == [1; 8]
                        && mask[i - w..i - w + 8] == [1; 8]
                        && mask[i + w..i + w + 8] == [1; 8]
                    {
                        x += 8;
                        continue;
                    }
                    if y == 0 || mask[row + x - w] == 0 {
                        edges[at + x] |= 1;
                    }
                    if y + 1 == h || mask[row + x + w] == 0 {
                        edges[at + s + x + 1] |= 4;
                    }
                    x += 1;
                }
                edges[at + x] |= 2;
            }
        }
    }

    fn trace(&mut self, start: usize, stride: usize) -> bool {
        let mut previous = 0;
        let mut i = start;
        self.vertices.clear();
        loop {
            let bits = self.edges[i];
            if bits == 0 {
                break;
            }
            let step = match bits {
                // Both edges at a saddle go along the same axis. Vertices
                // have a fixed winding, so turn right from the previous edge.
                5 if previous == 8 => 1,
                5 => 4,
                10 if previous == 1 => 2,
                10 => 8,
                _ => bits,
            };
            self.edges[i] ^= step;
            if step != previous {
                if self.vertices.len() >= MAX_VERTICES {
                    return false;
                }
                self.vertices
                    .push([(i % stride) as i32, (i / stride) as i32]);
                previous = step;
            }
            i = match step {
                1 => i + 1,
                2 => i + stride,
                4 => i - 1,
                8 => i - stride,
                _ => return false,
            };
            if i == start {
                break;
            }
        }
        true
    }

    // Douglas-Peucker split at the point farthest from the first vertex.
    // Compare integer cross products, taking one square root per split.
    fn simplify(&mut self, tolerance: f64) {
        let p = &mut self.vertices;
        let n = p.len();
        let mut far = 1;
        let mut best = -1;
        for i in 1..n {
            let d = length_sq(p[0], p[i]);
            if d > best {
                far = i;
                best = d;
            }
        }
        p.push(p[0]);
        self.keep.resize(n, 0);
        self.keep.fill(0);
        self.keep[0] = 1;
        self.keep[far] = 1;
        self.stack.clear();
        self.stack.extend([(0, far), (far, n)]);
        while let Some((lo, hi)) = self.stack.pop() {
            if hi - lo < 2 {
                continue;
            }
            let a = p[lo];
            let b = p[hi];
            let dx = i64::from(b[0] - a[0]);
            let dy = i64::from(b[1] - a[1]);
            let len = dx * dx + dy * dy;
            let mut worst = 0;
            let mut split = lo;
            for (j, &pt) in p[lo + 1..hi].iter().enumerate() {
                let dist = if len == 0 {
                    length_sq(a, pt)
                } else {
                    (dx * i64::from(a[1] - pt[1]) - dy * i64::from(a[0] - pt[0])).abs()
                };
                if dist > worst {
                    worst = dist;
                    split = lo + 1 + j;
                }
            }
            let error = if len == 0 {
                (worst as f64).sqrt()
            } else {
                worst as f64 / (len as f64).sqrt()
            };
            if error > tolerance {
                self.keep[split] = 1;
                self.stack.extend([(lo, split), (split, hi)]);
            }
        }
        let mut count = 0;
        for i in 0..n {
            if self.keep[i] != 0 {
                p[count] = p[i];
                count += 1;
            }
        }
        p.truncate(count);
    }

    fn paths(&mut self, mask: &[u8], w: usize, h: usize) -> bool {
        self.cracks(mask, w, h);
        let mut heap: BinaryHeap<Ring> = BinaryHeap::new();
        let mut order = 0;
        let mut total = 0;
        let mut i = 0;
        while i < self.edges.len() {
            if i + 8 <= self.edges.len() && self.edges[i..i + 8] == [0; 8] {
                i += 8;
                continue;
            }
            while self.edges[i] != 0 {
                if !self.trace(i, w + 1) {
                    return false;
                }
                if self.vertices.len() < 4 || twice_area(&self.vertices) < 18 {
                    continue;
                }
                self.simplify(1.1);
                if self.vertices.len() < 3 {
                    continue;
                }
                let area = twice_area(&self.vertices);
                order += 1;
                if heap.len() == RINGS {
                    if area <= heap.peek().unwrap().twice_area.0 {
                        continue;
                    }
                    total -= heap.pop().unwrap().vertices.len();
                }
                total += self.vertices.len();
                if total > MAX_VERTICES {
                    return false;
                }
                heap.push(Ring {
                    twice_area: Reverse(area),
                    order,
                    vertices: self.vertices.clone(),
                });
            }
            i += 1;
        }
        let mut rings = heap.into_sorted_vec();
        if order <= RINGS {
            rings.sort_unstable_by_key(|r| r.order);
        }
        self.out.clear();
        self.out.push(rings.len() as u32);
        for mut ring in rings {
            if total > DETAILED && ring.vertices.len() > 60 {
                std::mem::swap(&mut self.vertices, &mut ring.vertices);
                self.simplify(2.2);
                std::mem::swap(&mut self.vertices, &mut ring.vertices);
            }
            self.out.push(ring.vertices.len() as u32);
            for [x, y] in ring.vertices {
                self.out.extend([x as u32, y as u32]);
            }
        }
        true
    }
}
thread_local! {static PATHS:RefCell<Workspace>=RefCell::default();}
#[unsafe(no_mangle)]
pub extern "C" fn selection_rings(w: usize, h: usize) -> *const u32 {
    pixels::with(|p| {
        PATHS.with_borrow_mut(|s| {
            if crate::area(w, h) != Some(p.mask.len())
                || w > 300000
                || h > 300000
                || !s.paths(&p.mask, w, h)
            {
                return std::ptr::null();
            }
            s.out.as_ptr()
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn all_four_by_four_masks_have_a_closed_boundary() {
        let mut s = Workspace::default();
        for v in 0u32..=65535 {
            let mask: [u8; 16] = std::array::from_fn(|i| ((v >> i) & 1) as u8);
            s.cracks(&mask, 4, 4);
            let mut area = 0i32;
            for i in 0..s.edges.len() {
                while s.edges[i] != 0 {
                    assert!(s.trace(i, 5));
                    let p = &s.vertices;
                    assert!(p.len() >= 4);
                    let mut a = *p.last().unwrap();
                    for &b in p {
                        assert!(a[1] == b[1] || a[0] == b[0]);
                        area += a[0] * b[1] - a[1] * b[0];
                        a = b;
                    }
                }
            }
            assert_eq!(area, 2 * v.count_ones() as i32);
        }
    }
    #[test]
    fn rectangle_has_four_vertices_regardless_of_its_width() {
        let mut s = Workspace::default();
        assert!(s.paths(&vec![1; 300000], 100000, 3));
        assert_eq!(s.out, [1, 4, 0, 0, 100000, 0, 100000, 3, 0, 3]);
    }
}
