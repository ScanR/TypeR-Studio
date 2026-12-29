//! Horizontal room between the text centerline and the closest bubble
//! border. Keep short fringes exact and cache the minima of larger ranges.
use super::STATE;

const BLOCK: usize = 8;
#[derive(Default)]
pub(super) struct Room {
    pub cy: f64,
    top: f64,
    half: Vec<f64>,
    ranges: Vec<f64>,
    stride: usize,
}
impl Room {
    pub fn load(&mut self, top: f64, cy: f64, half: &[f64]) {
        self.cy = cy;
        self.top = top;
        if self.half == half {
            return;
        }
        self.half.clear();
        self.half.extend_from_slice(half);
        self.ranges.clear();
        let stride = half.len() / BLOCK;
        self.stride = stride;
        for data in half.as_chunks::<BLOCK>().0 {
            self.ranges
                .push(data.iter().copied().fold(f64::INFINITY, f64::min));
        }
        let mut offset = 0;
        let mut span = 1;
        while span * 2 <= stride {
            self.ranges.resize(offset + 2 * stride, 0.);
            for i in 0..=stride - 2 * span {
                self.ranges[offset + stride + i] =
                    self.ranges[offset + i].min(self.ranges[offset + i + span]);
            }
            span *= 2;
            offset += stride;
        }
    }
    pub fn narrowest(&self, from: f64, to: f64) -> f64 {
        let first = (from - self.top).floor();
        let last = first.max((to - self.top).ceil() - 1.);
        if first < 0. || last >= self.half.len() as f64 {
            return -1.;
        }
        let (a, b) = (first as usize, last as usize + 1);
        let (lo, hi) = (a.div_ceil(BLOCK), b / BLOCK);
        let mut min = f64::INFINITY;
        if hi > lo {
            let level = (hi - lo).ilog2() as usize;
            let at = self.stride * level;
            min = self.ranges[at + lo].min(self.ranges[at + hi - (1 << level)]);
            for &v in &self.half[a..lo * BLOCK] {
                if v < min {
                    min = v;
                }
            }
            for &v in &self.half[hi * BLOCK..b] {
                if v < min {
                    min = v;
                }
            }
        } else {
            for &v in &self.half[a..b] {
                if v < min {
                    min = v;
                }
            }
        }
        min
    }
}
fn distance(rect: &[f64; 4], x: f64, y: f64) -> f64 {
    let [l, t, r, b] = *rect;
    let dx = if x < l {
        l - x
    } else if x > r {
        x - r
    } else {
        0.
    };
    let dy = if y < t {
        t - y
    } else if y > b {
        y - b
    } else {
        0.
    };
    (dx * dx + dy * dy).sqrt()
}

#[unsafe(no_mangle)]
pub extern "C" fn lettering_room(
    others: usize,
    cx: f64,
    top: f64,
    lent: f64,
    h: usize,
) -> *const f64 {
    STATE.with_borrow_mut(|s| {
        if others > 1024 || h > 65536 || s.input.len() < (others + 1) * 4 + h {
            return std::ptr::null();
        }
        let (boxes, mut rows) = s.input.split_at((others + 1) * 4);
        let boxes = boxes.as_chunks::<4>().0;
        let mine = |x, y| {
            let d = distance(&boxes[0], x, y) - lent;
            d <= 0. || boxes[1..].iter().all(|other| distance(other, x, y) >= d)
        };
        s.output.clear();
        for row in 0..h {
            let Some((&count, remaining)) = rows.split_first() else {
                return std::ptr::null();
            };
            let Some((spans, tail)) = remaining.split_at_checked(count as usize) else {
                return std::ptr::null();
            };
            rows = tail;
            let mut half = -1.;
            let y = top + row as f64 + 0.5;
            if let Some(&[left, right]) = spans
                .as_chunks::<2>()
                .0
                .iter()
                .find(|[a, b]| *a <= cx && cx < *b)
                && mine(cx, y)
            {
                if right - left > 65536. || !cx.is_finite() || cx.abs() > 1e8 {
                    return std::ptr::null();
                }
                let mut a = cx.floor();
                let mut b = cx.ceil();
                while a - 1. >= left && mine(a - 0.5, y) {
                    a -= 1.;
                }
                while b + 1. <= right && mine(b + 0.5, y) {
                    b += 1.;
                }
                a = a.max(left);
                b = b.min(right);
                if b > a {
                    half = (cx - a).min(b - cx);
                }
            }
            s.output.push(half);
        }
        s.output.as_ptr()
    })
}

#[cfg(test)]
mod tests {
    #[test]
    fn exact_minima_across_block_boundaries() {
        for n in [1, 8, 15, 16, 19, 33, 65, 123, 192, 509] {
            let mut room = super::Room::default();
            let values: Vec<_> = (0..n).map(|i| ((i * 71 + 13) % 91) as f64 - 1.).collect();
            room.load(4.5, 35., &values);
            let mut minimum;
            for a in 0..n {
                minimum = f64::INFINITY;
                for (b, &value) in values.iter().enumerate().skip(a) {
                    minimum = minimum.min(value);
                    assert_eq!(room.narrowest(4.75 + a as f64, 5.25 + b as f64), minimum);
                }
            }
        }
    }
}
