//! Marching squares. Each cell stores the two incoming edge flags, the two
//! visited bits, and which way through a saddle. The JS reference stores a
//! pair of i32 links and a mark per edge. A byte per cell suffices here.
use super::Point;

const TOP: usize = 0;
const RIGHT: usize = 1;
const BOTTOM: usize = 2;
const LEFT: usize = 3;
const LIMIT: usize = 1_048_576;
const MAX_LOOPS: usize = 65536;

struct Grid<'a> {
    values: &'a [u8],
    width: usize,
    height: usize,
    cells: Vec<u8>,
    iso: f64,
}
impl Grid<'_> {
    #[inline]
    fn at(&self, x: usize, y: usize) -> u8 {
        if x == 0 || x > self.width || y == 0 || y > self.height {
            0
        } else {
            self.values[(y - 1) * self.width + x - 1]
        }
    }
    fn crossings(&mut self) {
        for j in 0..=self.height {
            let (mut a, mut d) = (0, 0);
            for i in 0..=self.width {
                let b = self.at(i + 1, j);
                let c = self.at(i + 1, j + 1);
                let flags = u8::from(a as f64 >= self.iso)
                    | (u8::from(b as f64 >= self.iso) << 1)
                    | (u8::from(c as f64 >= self.iso) << 2)
                    | (u8::from(d as f64 >= self.iso) << 3);
                let route = match flags {
                    0 | 15 => {
                        a = b;
                        d = c;
                        continue;
                    }
                    1 | 14 | 4 | 11 => 3,
                    2 | 13 | 7 | 8 => 1,
                    3 | 6 | 9 | 12 => 2,
                    _ => {
                        let filled = (a as f64 + b as f64 + c as f64 + d as f64) >= 4.0 * self.iso;
                        if filled == (flags == 5) { 1 } else { 3 }
                    }
                };
                let top = (flags ^ (flags >> 1)) & 1;
                let left = (flags ^ (flags >> 3)) & 1;
                self.cells[j * (self.width + 1) + i] = route | (top << 2) | (left << 3);
                a = b;
                d = c;
            }
        }
    }
    fn pos(&self, cell: usize, edge: usize) -> Point {
        let x = cell % (self.width + 1);
        let y = cell / (self.width + 1);
        let a = self.at(x, y) as f64;
        let b = if edge == 0 {
            self.at(x + 1, y)
        } else {
            self.at(x, y + 1)
        } as f64;
        let t = if a == b {
            0.5
        } else {
            ((self.iso - a) / (b - a)).clamp(0.0, 1.0)
        };
        let p = Point(x as f64 - 0.5, y as f64 - 0.5);
        if edge == 0 {
            Point(p.0 + t, p.1)
        } else {
            Point(p.0, p.1 + t)
        }
    }
    fn follow(&mut self, start: usize, edge: usize, left: &mut usize) -> Option<Vec<Point>> {
        let stride = self.width + 1;
        // The reference follows the first neighbour recorded. With a
        // row-major scan this is the one above a horizontal edge or to
        // the left of a vertical edge.
        let (mut cell, mut entry) = if edge == 0 {
            (start.checked_sub(stride)?, BOTTOM)
        } else {
            (start.checked_sub(1)?, RIGHT)
        };
        let mut points = Vec::new();
        loop {
            let (origin, dir) = match entry {
                TOP => (cell, 0),
                RIGHT => (cell + 1, 1),
                BOTTOM => (cell + stride, 0),
                _ => (cell, 1),
            };
            let mask = 1 << (dir + 2);
            let flags = self.cells.get_mut(origin)?;
            if *flags & mask == 0 {
                break;
            }
            *flags &= !mask;
            *left = left.checked_sub(1)?;
            points.push(self.pos(origin, dir));
            let out = entry ^ (self.cells[cell] & 3) as usize;
            cell = match out {
                TOP => cell.checked_sub(stride)?,
                RIGHT => cell + 1,
                BOTTOM => cell + stride,
                LEFT => cell.checked_sub(1)?,
                _ => unreachable!(),
            };
            entry = out ^ 2;
        }
        Some(points)
    }
}
pub(super) fn loops(alpha: &[u8], w: usize, h: usize, iso: f64) -> Option<Vec<Vec<Point>>> {
    if w == 0
        || h == 0
        || w > 65536
        || h > 65536
        || w.checked_mul(h)? != alpha.len()
        || !(0.0 < iso && iso <= 255.0)
    {
        return None;
    }
    let mut grid = Grid {
        width: w,
        height: h,
        values: alpha,
        cells: vec![0; (w + 1) * (h + 1)],
        iso,
    };
    grid.crossings();
    let mut left = LIMIT;
    let mut result = Vec::new();
    for cell in 0..grid.cells.len() {
        if grid.cells[cell] & 12 == 0 {
            continue;
        }
        for edge in 0..2 {
            if grid.cells[cell] & (4 << edge) == 0 {
                continue;
            }
            let points = grid.follow(cell, edge, &mut left)?;
            if points.len() >= 4 {
                if result.len() >= MAX_LOOPS {
                    return None;
                }
                result.push(points);
            }
        }
    }
    Some(result)
}

pub(super) fn area(points: &[Point]) -> f64 {
    let mut sum = 0.0;
    for (i, p) in points.iter().enumerate() {
        let q = &points[(i + 1) % points.len()];
        sum += p.0 * q.1 - q.0 * p.1;
    }
    sum * 0.5
}
pub(super) fn orient(loops: &mut [Vec<Point>]) -> Option<()> {
    if loops.len() > 8192 {
        return None;
    }
    let bounds = loops
        .iter()
        .map(|points| {
            let mut b = [
                f64::INFINITY,
                f64::INFINITY,
                f64::NEG_INFINITY,
                f64::NEG_INFINITY,
            ];
            for &Point(x, y) in points {
                b[0] = b[0].min(x);
                b[1] = b[1].min(y);
                b[2] = b[2].max(x);
                b[3] = b[3].max(y);
            }
            b
        })
        .collect::<Vec<_>>();
    // Finish testing containment before reversing any loop. Keeping the same
    // order of endpoints also avoids a rounding change on a shared edge.
    let mut flip = Vec::new();
    for (i, points) in loops.iter().enumerate() {
        let Point(x, y) = points[0];
        let mut outer = true;
        for (j, b) in bounds.iter().enumerate() {
            if i == j || x < b[0] || y < b[1] || x > b[2] || y > b[3] {
                continue;
            }
            let other = &loops[j];
            let mut last = *other.last()?;
            for &Point(px, py) in other {
                if (py > y) != (last.1 > y) && x < (last.0 - px) * (y - py) / (last.1 - py) + px {
                    outer = !outer;
                }
                last = Point(px, py);
            }
        }
        flip.push((area(points) > 0.0) != outer);
    }
    for (points, flip) in loops.iter_mut().zip(flip) {
        if flip {
            points.reverse();
        }
    }
    Some(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn all_binary_three_by_three_masks_on_either_side_of_a_saddle() {
        for value in 0u32..512 {
            let alpha: Vec<_> = (0..9)
                .map(|i| if value & (1 << i) != 0 { 255 } else { 0 })
                .collect();
            for iso in [127., 128.] {
                let paths = loops(&alpha, 3, 3, iso).unwrap();
                let mut count = 4 * value.count_ones() as usize;
                for y in 0..3 {
                    for x in 0..3 {
                        if alpha[y * 3 + x] == 0 {
                            continue;
                        }
                        if y > 0 && alpha[(y - 1) * 3 + x] > 0 {
                            count -= 2;
                        }
                        if x > 0 && alpha[y * 3 + x - 1] > 0 {
                            count -= 2;
                        }
                    }
                }
                assert_eq!(paths.iter().map(Vec::len).sum::<usize>(), count);
            }
        }
    }
}
