//! Sparse 64 × 64 coverage tiles. Read only the dirty part of the current
//! stroke, even when the document is many thousands of pixels tall.
use crate::sample::{Level, Paper};
use std::collections::BTreeMap;
const TILE: i32 = 64;
const PIXELS: usize = TILE as usize * TILE as usize;

#[derive(Clone, Copy)]
pub struct Box2 {
    pub x: i32,
    pub y: i32,
    pub right: i32,
    pub bottom: i32,
}
impl Box2 {
    fn tiles(self, mut apply: impl FnMut((i32, i32), Self)) {
        if self.right <= self.x || self.bottom <= self.y {
            return;
        }
        for ty in self.y.div_euclid(TILE)..=(self.bottom - 1).div_euclid(TILE) {
            let y = ty * TILE;
            for tx in self.x.div_euclid(TILE)..=(self.right - 1).div_euclid(TILE) {
                let x = tx * TILE;
                apply(
                    (tx, ty),
                    Self {
                        x: x.max(self.x),
                        y: y.max(self.y),
                        right: x.saturating_add(TILE).min(self.right),
                        bottom: y.saturating_add(TILE).min(self.bottom),
                    },
                );
            }
        }
    }
    fn width(self) -> usize {
        (self.right - self.x) as usize
    }
    fn height(self) -> usize {
        (self.bottom - self.y) as usize
    }
    fn at(self, x: i32, y: i32) -> usize {
        (y - self.y) as usize * self.width() + (x - self.x) as usize
    }
}
#[derive(Clone, Copy, Default)]
pub struct Point {
    pub x: f64,
    pub y: f64,
    pub nx: f64,
    pub ny: f64,
    pub half: f64,
    pub u: f64,
}
struct Tile {
    alpha: Vec<f32>,
    colors: Vec<f32>,
}
fn index(x: i32, y: i32) -> usize {
    (y.rem_euclid(TILE) * TILE + x.rem_euclid(TILE)) as usize
}
impl Tile {
    fn new(channels: usize) -> Self {
        Self {
            alpha: vec![0.; PIXELS],
            colors: vec![0.; PIXELS * channels],
        }
    }
    #[inline]
    fn put(&mut self, at: usize, channels: usize, darken: bool, d: f64, ink: [f64; 4]) {
        let a = f64::from(self.alpha[at]);
        if darken && d <= a {
            return;
        }
        self.alpha[at] = if darken { d } else { a + (1. - a) * d } as f32;
        let offset = at * channels;
        for (c, &color) in ink[1..1 + channels].iter().enumerate() {
            let slot = &mut self.colors[offset + c];
            let base = if darken {
                0.
            } else {
                f64::from(*slot) * (1. - d)
            };
            *slot = (base + color * d) as f32;
        }
    }
}
#[derive(Default)]
pub struct Brush {
    pub tone: Option<crate::tone::Tone>,
    pub channels: usize,
    pub colors: [[f64; 3]; 2],
    pub hard: bool,
    pub darken: bool,
    pub inner: f64,
    tiles: BTreeMap<(i32, i32), Tile>,
}
#[allow(clippy::too_many_arguments)]
impl Brush {
    fn mixed(&self, level: Option<&Level>) -> Option<[[f64; 3]; 2]> {
        (self.channels == 3 && level.is_some_and(|plane| plane.channels != 3))
            .then_some(self.colors)
    }
    #[inline]
    fn tip_ink(colors: Option<[[f64; 3]; 2]>, mut ink: [f64; 4]) -> [f64; 4] {
        if let Some([a, b]) = colors {
            let f = ink[1];
            for i in 0..3 {
                ink[i + 1] = a[i] + (b[i] - a[i]) * f;
            }
        }
        ink
    }
    pub fn reset(&mut self) {
        self.tiles.clear();
    }
    pub fn dab(
        &mut self,
        level: Option<&Level>,
        area: Box2,
        cx: f64,
        cy: f64,
        w: f64,
        h: f64,
        cos: f64,
        sin: f64,
        flow: f64,
        flip: u32,
        density: f64,
        paper: Option<&Paper>,
    ) {
        let (hw, hh) = (w * 0.5, h * 0.5);
        let (sx, sy) = level.map_or((0., 0.), |t| (t.w as f64 / w, t.h as f64 / h));
        let mixed = self.mixed(level);
        let radius = hw.min(hh);
        let thin = w.min(1.) * h.min(1.);
        let (inv_x, inv_y) = (1. / hw.max(0.5), 1. / hh.max(0.5));
        let max_r = (1. + 0.5 / radius).powi(2);
        let edge = radius.max(0.5);
        let inner = self.inner;
        let inv_soft = std::f64::consts::PI / (1. - inner);
        let hard = self.hard;
        let channels = self.channels;
        let darken = self.darken;
        area.tiles(|key, rect| {
            let dx = f64::from(rect.x) + 0.5 - cx;
            let mut slot = None;
            let mut entry = Some(self.tiles.entry(key));
            for y in rect.y..rect.bottom {
                let dy = f64::from(y) + 0.5 - cy;
                let mut u = dx * cos + dy * sin;
                let mut v = -dx * sin + dy * cos;
                for x in rect.x..rect.right {
                    // Advance in exactly the same order within each tile as the
                    // preview. Recomputing from x would move a hard edge.
                    let (p, q) = (u, v);
                    u += cos;
                    v -= sin;
                    let ink = if let Some(tip) = level {
                        let p = if flip & 1 != 0 { -p } else { p };
                        let q = if flip & 2 != 0 { -q } else { q };
                        tip.sample((p + hw) * sx - 0.5, (q + hh) * sy - 0.5, hard)
                    } else {
                        let r2 = (p * inv_x).powi(2) + (q * inv_y).powi(2);
                        if r2 >= max_r {
                            continue;
                        }
                        let r = r2.sqrt();
                        let d = if inner >= 1. || hard {
                            ((1. - r) * edge + 0.5).clamp(0., 1.)
                        } else if r <= inner {
                            1.
                        } else if r >= 1. {
                            0.
                        } else {
                            ((r - inner) * inv_soft).cos() * 0.5 + 0.5
                        };
                        [d * thin, 0., 0., 0.]
                    };
                    let mut d = if hard {
                        f64::from(ink[0] >= 0.5)
                    } else {
                        ink[0]
                    };
                    if d <= 0. {
                        continue;
                    }
                    d *= flow;
                    if let Some(texture) = paper {
                        d = texture.tint(d, f64::from(x) + 0.5, f64::from(y) + 0.5, density);
                    }
                    if d > 0. {
                        let tile = slot.get_or_insert_with(|| {
                            entry.take().unwrap().or_insert_with(|| Tile::new(channels))
                        });
                        tile.put(index(x, y), channels, darken, d, Self::tip_ink(mixed, ink));
                    }
                }
            }
        });
    }

    pub fn band(
        &mut self,
        level: Option<&Level>,
        area: Box2,
        from: Point,
        to: Point,
        flow: f64,
        density: f64,
        turn: u32,
        paper: Option<&Paper>,
    ) {
        let mixed = self.mixed(level);
        let hard = self.hard;
        let channels = self.channels;
        let darken = self.darken;
        area.tiles(|key, rect| {
            let mut slot = None;
            let mut entry = Some(self.tiles.entry(key));
            for py in rect.y..rect.bottom {
                for px in rect.x..rect.right {
                    let (x, y) = (f64::from(px) + 0.5, f64::from(py) + 0.5);
                    let a = (x - from.x) * from.ny - (y - from.y) * from.nx;
                    let b = (x - to.x) * to.ny - (y - to.y) * to.nx;
                    if a < 0. || b >= 0. {
                        continue;
                    }
                    let t = a / (a - b);
                    let lerp = |f: f64, v: f64| f + (v - f) * t;
                    let (cx, cy) = (lerp(from.x, to.x), lerp(from.y, to.y));
                    let half = lerp(from.half, to.half);
                    let (nx, ny) = (lerp(from.nx, to.nx), lerp(from.ny, to.ny));
                    let len = (nx * nx + ny * ny).sqrt();
                    let len = if len == 0. { 1. } else { len };
                    let side = (x - cx) * (nx / len) + (y - cy) * (ny / len);
                    if side < -half - 0.5 || side > half + 0.5 {
                        continue;
                    }
                    let ink = if let Some(tip) = level {
                        let on = lerp(from.u, to.u);
                        let across = (side + half) / (2. * half);
                        let (u, v) = match turn {
                            0 => (1. - across, on),
                            1 => (on, across),
                            2 => (across, 1. - on),
                            _ => (1. - on, 1. - across),
                        };
                        let (w, h) = (tip.w as f64, tip.h as f64);
                        let (mut u, mut v) = (u * w - 0.5, v * h - 0.5);
                        if turn & 1 != 0 {
                            u = u.clamp(0., w - 1.);
                        } else {
                            v = v.clamp(0., h - 1.);
                        }
                        tip.sample(u, v, hard)
                    } else {
                        [(half - side.abs() + 0.5).clamp(0., 1.), 0., 0., 0.]
                    };
                    let mut d = if hard {
                        f64::from(ink[0] >= 0.5)
                    } else {
                        ink[0]
                    };
                    if d <= 0. {
                        continue;
                    }
                    d *= flow;
                    if let Some(texture) = paper {
                        d = texture.tint(d, x, y, density);
                    }
                    if d <= 0. {
                        continue;
                    }
                    let tile = slot.get_or_insert_with(|| {
                        entry.take().unwrap().or_insert_with(|| Tile::new(channels))
                    });
                    tile.put(
                        index(px, py),
                        channels,
                        darken,
                        d,
                        Self::tip_ink(mixed, ink),
                    );
                }
            }
        });
    }
    // The blurred alpha needs only a sliding vertical window of horizontal
    // averages. A wide or tall stroke used to allocate two padded images here.
    fn edges(&self, area: Box2, rim: usize) -> Vec<f32> {
        let span = 2 * rim + 1;
        let stripe = (2 * 1024 * 1024 / span).max(TILE as usize);
        let mut result = vec![0_f32; area.width() * area.height()];
        let norm = 1. / span as f64;
        for start in (0..area.width()).step_by(stripe) {
            let width = (area.width() - start).min(stripe);
            let mut line = vec![0_f32; width + 2 * rim];
            let mut ring = vec![0_f32; width * span];
            let mut sums = vec![0_f64; width];
            let x0 = area.x + start as i32 - rim as i32;
            for y in 0..area.height() + 2 * rim {
                let py = area.y - rim as i32 + y as i32;
                line.fill(0.);
                let mut offset = 0;
                while offset < line.len() {
                    let px = x0 + offset as i32;
                    let len = (line.len() - offset).min((TILE - px.rem_euclid(TILE)) as usize);
                    let key = (px.div_euclid(TILE), py.div_euclid(TILE));
                    if let Some(tile) = self.tiles.get(&key) {
                        let from = index(px, py);
                        line[offset..offset + len].copy_from_slice(&tile.alpha[from..from + len]);
                    }
                    offset += len;
                }
                // Cache the centre row in its eventual output slot until all
                // rows below it have been accumulated.
                if (rim..area.height() + rim).contains(&y) {
                    let row = (y - rim) * area.width() + start;
                    result[row..row + width].copy_from_slice(&line[rim..rim + width]);
                }
                let row = y % span * width;
                let mut sum: f64 = line[..span].iter().map(|&v| f64::from(v)).sum();
                for x in 0..width {
                    let avg = (sum * norm) as f32;
                    sums[x] += f64::from(avg) - f64::from(ring[row + x]);
                    ring[row + x] = avg;
                    if x + 1 < width {
                        sum += f64::from(line[x + span]) - f64::from(line[x]);
                    }
                }
                if y >= 2 * rim {
                    let row = (y - 2 * rim) * area.width() + start;
                    for (here, &sum) in result[row..row + width].iter_mut().zip(&sums) {
                        if *here > 0. {
                            *here = ((f64::from(*here) - sum * norm) * 2.5).clamp(0., 1.) as f32;
                        }
                    }
                }
            }
        }
        result
    }

    // A flat ink stroke has only a coverage plane. Read its sparse rows
    // directly over the undo pixels instead of allocating a temporary
    // RGBA f32 surface. Keep both roundings performed by read() and apply().
    pub fn solid_over(&self, area: Box2, ink: [f64; 3], opacity: f64, out: &mut [[u8; 4]]) {
        let color = ink.map(|v| f64::from(v as f32));
        let opaque = color.map(|v| v.round_ties_even() as u8);
        area.tiles(|key, rect| {
            let Some(tile) = self.tiles.get(&key) else {
                return;
            };
            let n = rect.width();
            for y in rect.y..rect.bottom {
                let i = index(rect.x, y);
                let pos = area.at(rect.x, y);
                let row = &tile.alpha[i..i + n];
                for (dest, &coverage) in out[pos..pos + n].iter_mut().zip(row) {
                    if coverage <= 0. {
                        continue;
                    }
                    let alpha = if self.hard {
                        f64::from(coverage >= 0.5)
                    } else {
                        f64::from(coverage)
                    };
                    let a = f64::from((alpha * opacity) as f32);
                    if a <= 0. {
                        continue;
                    }
                    if a == 1. || dest[3] == 0 {
                        *dest = [
                            opaque[0],
                            opaque[1],
                            opaque[2],
                            (a * 255.).round_ties_even() as u8,
                        ];
                        continue;
                    }
                    let keep = f64::from(dest[3]) / 255. * (1. - a);
                    let total = a + keep;
                    for j in 0..3 {
                        dest[j] = ((color[j] * a + f64::from(dest[j]) * keep) / total)
                            .round_ties_even() as u8;
                    }
                    dest[3] = (total * 255.).round_ties_even() as u8;
                }
            }
        });
    }
    pub fn read(
        &self,
        area: Box2,
        ink: [f64; 3],
        sub: [f64; 3],
        opacity: f64,
        rim: usize,
        dark: f64,
        power: f64,
        out: &mut [[f32; 4]],
        paper: Option<&Paper>,
    ) {
        let edges = (rim > 0).then(|| self.edges(area, rim));
        area.tiles(|key, rect| {
            let Some(tile) = self.tiles.get(&key) else {
                return;
            };
            for y in rect.y..rect.bottom {
                let i = index(rect.x, y);
                let pos = area.at(rect.x, y);
                for (offset, x) in (rect.x..rect.right).enumerate() {
                    let n = i + offset;
                    let dst = pos + offset;
                    let mut a = f64::from(tile.alpha[n]);
                    if a <= 0. {
                        continue;
                    }
                    let mut rgb = match self.channels {
                        1 => {
                            let gray = (f64::from(tile.colors[n]) / a).clamp(0., 1.);
                            std::array::from_fn(|c| ink[c] + (sub[c] - ink[c]) * gray)
                        }
                        3 => std::array::from_fn(|c| f64::from(tile.colors[3 * n + c]) / a),
                        _ => ink,
                    };
                    if let Some(tone) = self.tone.as_ref() {
                        let amount = tone.ink(f64::from(x), f64::from(y));
                        if tone.background {
                            rgb =
                                std::array::from_fn(|c| ink[c] + (sub[c] - ink[c]) * (1. - amount));
                        } else {
                            a *= amount;
                        }
                    }
                    if let Some(texture) = paper {
                        a = texture.tint(
                            a,
                            f64::from(x) + 0.5,
                            f64::from(y) + 0.5,
                            texture.density,
                        );
                    }
                    if self.hard {
                        a = f64::from(a >= 0.5);
                    }
                    let pixel = &mut out[dst];
                    let base = a * opacity;
                    if let Some(rim) = &edges {
                        let more = f64::from(rim[dst]) * a;
                        let k = 1. - more * dark;
                        for c in 0..3 {
                            pixel[c] = (f64::from(rgb[c] as f32) * k) as f32;
                        }
                        pixel[3] = (base + (1. - base) * more * power) as f32;
                    } else {
                        *pixel = [rgb[0] as f32, rgb[1] as f32, rgb[2] as f32, base as f32];
                    }
                }
            }
        })
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn one_ink_pass_matches_rgba_over_transparent_and_colored_pixels() {
        let mut brush = Brush::default();
        let area = Box2 {
            x: -77,
            y: -89,
            right: 132,
            bottom: 113,
        };
        for (x, y, k) in [(0., 0., 1.0), (21., 43.5, 0.5), (-34., 6., 0.723)] {
            brush.dab(None, area, x, y, 68., 50., 0.6, 0.8, k, 0, 1., None);
        }
        let n = area.width() * area.height();
        let mut paint = vec![[0.; 4]; n];
        let original: Vec<[u8; 4]> = (0..n)
            .map(|i| {
                [
                    i as u8,
                    (i * 15) as u8,
                    (i * 17) as u8,
                    match i % 5 {
                        0 => 0,
                        1 => 255,
                        _ => ((i * 3) >> 1) as u8,
                    },
                ]
            })
            .collect();
        for hard in [true, false] {
            brush.hard = hard;
            for ink in [
                [0., 0., 0.],
                [255., 255., 255.],
                [123.5, 54.49, 233.99],
                [98., 237., 9.],
            ] {
                for opacity in [0., f64::from(f32::MIN_POSITIVE), 0.099, 0.5, 0.802, 1.] {
                    let mut reference = crate::blend::Surface {
                        under: original.clone(),
                        ..Default::default()
                    };
                    paint.fill([0.; 4]);
                    brush.read(area, ink, [0.; 3], opacity, 0, 0., 0., &mut paint, None);
                    reference.apply(&paint, 0, false, false, 0., opacity, false, None);
                    let mut actual = original.clone();
                    brush.solid_over(area, ink, opacity, &mut actual);
                    if let Some(i) = actual
                        .iter()
                        .zip(&reference.under)
                        .position(|(a, b)| a != b)
                    {
                        panic!(
                            "hard={hard} opacity={opacity} ink={ink:?} pixel={i} {:?} expected {:?}",
                            actual[i], reference.under[i]
                        );
                    }
                }
            }
        }
    }
    #[test]
    fn large_dab_keeps_only_covered_tiles() {
        let mut brush = Brush::default();
        let area = Box2 {
            x: -740,
            y: -640,
            right: 650,
            bottom: 730,
        };
        brush.dab(None, area, 0., 0., 5., 5., 1., 0., 1., 0, 1., None);
        assert_eq!(brush.tiles.len(), 4);
        brush.reset();
        assert!(brush.tiles.is_empty());
    }
    #[test]
    fn rolling_edges_match_a_direct_average() {
        let mut brush = Brush::default();
        let area = Box2 {
            x: -72,
            y: -24,
            right: 143,
            bottom: 78,
        };
        brush.dab(
            None, area, 24.5, 23., 146., 107., 0.6, 0.8, 0.94, 0, 1., None,
        );
        let sample = |x: i32, y: i32| {
            brush
                .tiles
                .get(&(x.div_euclid(TILE), y.div_euclid(TILE)))
                .map_or(0_f32, |t| t.alpha[index(x, y)])
        };
        for r in [1, 5, 21, 75] {
            let norm = 1. / f64::from(2 * r + 1);
            let edges = brush.edges(area, r as usize);
            for y in (area.y..area.bottom).step_by(7) {
                for x in (area.x..area.right).step_by(7) {
                    let here = sample(x, y);
                    let mut sum = 0.;
                    for dy in -r..=r {
                        let h: f64 = (-r..=r).map(|dx| sample(x + dx, y + dy) as f64).sum();
                        sum += f64::from((h * norm) as f32);
                    }
                    let expected = ((f64::from(here) - sum * norm) * 2.5).clamp(0., 1.) as f32;
                    assert_eq!(edges[area.at(x, y)], expected, "{x},{y}, r={r}");
                }
            }
        }
    }
}
