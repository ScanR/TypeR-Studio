//! SFX layout. Work on measured graphemes, keeping language, font
//! objects and Photoshop layer identities in the editor. A whole word,
//! including its 33 guide points, crosses the Wasm boundary once.
mod letters;
mod path;
mod settle;
use letters::{chance, mesh};
use path::{CIRCLE, FREE, Line, Path, Point, STAIRS, VERTICAL};
use std::cell::RefCell;
use std::f64::consts::PI;

#[cfg(target_arch = "wasm32")]
#[link(wasm_import_module = "math")]
unsafe extern "C" {
    safe fn sin(v: f64) -> f64;
    safe fn cos(v: f64) -> f64;
    safe fn atan(v: f64) -> f64;
    safe fn atan2(y: f64, x: f64) -> f64;
    safe fn hypot(x: f64, y: f64) -> f64;
}
#[cfg(not(target_arch = "wasm32"))]
mod native {
    pub fn sin(v: f64) -> f64 {
        v.sin()
    }
    pub fn cos(v: f64) -> f64 {
        v.cos()
    }
    pub fn atan(v: f64) -> f64 {
        v.atan()
    }
    pub fn atan2(y: f64, x: f64) -> f64 {
        y.atan2(x)
    }
    pub fn hypot(x: f64, y: f64) -> f64 {
        x.hypot(y)
    }
}
#[cfg(not(target_arch = "wasm32"))]
use native::*;

const MAX_LETTERS: usize = 60;
const MAX_POINTS: usize = 262144;
const HEADER: usize = 36;
const INPUT: usize = 18;
const GUIDE: usize = 33;
const OUTPUT: usize = 29;
const BEGIN: usize = 3 + GUIDE * 2;
const fn rad(d: f64) -> f64 {
    d * PI / 180.
}
const fn deg(a: f64) -> f64 {
    a * 180. / PI
}

struct Word {
    resolution: f64,
    size: f64,
    unit: f64,
    seed: u32,
    chaos: f64,
    perspective: f64,
    bulge: f64,
    zigzag: f64,
    slant: f64,
    turn: f64,
    gap: f64,
    follow: bool,
    rtl: bool,
    origin: Point,
    angle: f64,
    scale: f64,
    c: f64,
    s: f64,
    path: [f64; 6],
    curve: [f64; 3],
    jitter: [f64; 6],
    source: Option<[f64; 4]>,
    line: Line,
}
impl Word {
    fn from_slice(a: &[f64], points: &[f64]) -> Self {
        let resolution = a[0];
        let size = a[1];
        let unit = size * resolution / 72.;
        Self {
            resolution,
            size,
            unit,
            seed: a[2] as u32,
            chaos: a[3].clamp(0., 200.) / 100.,
            perspective: a[4].clamp(-100., 100.) / 100.,
            bulge: a[5].clamp(-100., 100.) / 100.,
            zigzag: a[6].clamp(-25., 25.),
            slant: a[7].clamp(-25., 25.),
            turn: a[8],
            gap: a[9].clamp(-80., 200.) / 100. * unit,
            follow: a[10] != 0.,
            rtl: a[11] != 0.,
            origin: [a[12], a[13]],
            angle: a[14],
            scale: a[15],
            c: cos(rad(a[14])),
            s: sin(rad(a[14])),
            path: a[16..22].try_into().unwrap(),
            curve: a[22..25].try_into().unwrap(),
            jitter: [
                a[25].clamp(0., 45.) / 100.,
                a[26].clamp(0., 30.) / 100.,
                a[27].clamp(0., 35.),
                a[28].clamp(0., 40.) / 100.,
                a[29].clamp(0., 15.),
                a[30].clamp(0., 100.) / 100.,
            ],
            source: (a[31] != 0.).then(|| a[32..36].try_into().unwrap()),
            line: Line::from_points(points),
        }
    }
    fn kind(&self) -> usize {
        self.path[0] as usize
    }
    fn page(&self, x: f64, y: f64) -> Point {
        [
            self.origin[0] + self.scale * (self.c * x - self.s * y),
            self.origin[1] + self.scale * (self.s * x + self.c * y),
        ]
    }
    fn local(&self, x: f64, y: f64) -> Point {
        let dx = (x - self.origin[0]) / self.scale;
        let dy = (y - self.origin[1]) / self.scale;
        [self.c * dx + self.s * dy, -self.s * dx + self.c * dy]
    }
    fn curve_at(&self, k: usize, n: usize, t: f64) -> f64 {
        let amount = self.curve[1].clamp(0., 150.) / 100.;
        match self.curve[0] as usize {
            1 => 1. - amount / 2. + amount * t,
            2 => 1. + amount / 2. - amount * t,
            3 => {
                let peak = (self.curve[2].round() as usize).min(n - 1);
                let far = peak.max(n - 1 - peak).max(1);
                1. - amount / 2. + amount * (1. - k.abs_diff(peak) as f64 / far as f64)
            }
            _ => 1.,
        }
    }
    fn glyph(&self, data: &[f64], k: usize, n: usize) -> Glyph {
        let key = data[0] as u32;
        let t = if n > 1 {
            k as f64 / (n - 1) as f64
        } else {
            0.5
        };
        let toss =
            |slot: usize| self.jitter[slot] * self.chaos * chance(self.seed, key, slot as u32 + 1);
        let mut f = self.curve_at(k, n, t);
        f *= 1. + self.perspective * (t - 0.5) * 1.2;
        f *= 1. + self.bulge * 0.6 * (1. - (2. * t - 1.).abs() - 0.5);
        f *= 1. + toss(0).clamp(-0.6, 0.6);
        let stretch = toss(1).clamp(-0.35, 0.35);
        let sx = 1. + stretch;
        let sy = 1. - stretch * 0.6;
        let turn = (toss(2) + self.zigzag * if k % 2 == 1 { 1. } else { -1. }).clamp(-40., 40.);
        Glyph {
            size: self.size * f.max(0.15),
            sx,
            sy,
            turn,
            shift: toss(3).clamp(-0.5, 0.5),
            skew: (self.slant + toss(4)).clamp(-25., 25.),
            space: data[4],
            joined: data[3] != 0.,
            bound: if self.kind() == VERTICAL {
                data[2]
            } else {
                data[1]
            },
            pose: [0.; 7],
        }
    }
    fn along(&self, item: &Glyph, fit: f64) -> f64 {
        item.bound
            * (item.size / 100.)
            * if self.kind() == VERTICAL {
                item.sy
            } else {
                item.sx
            }
            * fit
    }
    fn after(&self, item: &Glyph, fit: f64) -> f64 {
        if item.joined {
            0.
        } else {
            self.gap * fit + item.space * (self.unit * 0.45 * fit)
        }
    }
    fn natural(&self, row: &[Glyph], fit: f64) -> f64 {
        let mut total = 0.;
        for (i, item) in row.iter().enumerate() {
            total += self.along(item, fit);
            if i + 1 < row.len() {
                total += self.after(item, fit);
            }
        }
        total
    }
    fn fit(&self, row: &[Glyph], previous: f64) -> f64 {
        let wanted = match self.kind() {
            FREE => self.line.length,
            CIRCLE => 0.,
            _ => self.path[5],
        };
        if wanted <= 0. {
            return previous;
        }
        let natural = self.natural(row, 1.);
        if natural > 0. {
            (wanted / natural).clamp(0.05, 20.)
        } else {
            previous
        }
    }
    fn place(&self, row: &mut [Glyph], fit: f64) -> Path<'_> {
        let mut total = self.natural(row, fit);
        if self.kind() == CIRCLE {
            total += self.gap * fit;
        }
        let path = Path::new(&self.path, &self.line, total, self.unit * fit);
        let n = row.len();
        let mut s = 0.;
        let backwards = self.rtl && self.kind() != VERTICAL;
        for i in 0..n {
            let k = if backwards { n - 1 - i } else { i };
            let item = &mut row[k];
            let w = self.along(item, fit);
            let [x, y, a] = path.sample(s + w / 2.);
            let size = item.size * fit;
            let turn = if self.follow && self.kind() != VERTICAL {
                deg(a)
            } else {
                0.
            };
            let lift = item.shift * (size * self.resolution / 72.) * 0.5;
            let x = x + sin(a) * lift;
            let mut y = y - cos(a) * lift;
            if self.kind() == STAIRS {
                y -= (k as f64 - (n - 1) as f64 / 2.)
                    * (self.path[4].clamp(-100., 100.) / 100.)
                    * self.unit
                    * fit;
            }
            item.pose = [
                x,
                y,
                turn + item.turn + self.turn,
                item.skew,
                size,
                item.sx,
                item.sy,
            ];
            s += w;
            if i + 1 < n {
                s += self.after(&row[if backwards { k - 1 } else { k }], fit);
            }
        }
        path
    }

    fn lay_out(&self, row: &mut [Glyph]) -> (Path<'_>, f64) {
        let mut fit = self.fit(row, 1.);
        let mut path = self.place(row, fit);
        if let Some([x, y, amount, radial]) = self.source
            && !row.is_empty()
        {
            let [sx, sy] = self.local(x, y);
            let mut distance = [0.; MAX_LETTERS];
            let (mut near, mut far) = (f64::INFINITY, 0f64);
            for (d, g) in distance.iter_mut().zip(row.iter()) {
                *d = hypot(g.pose[0] - sx, g.pose[1] - sy);
                near = near.min(*d);
                far = far.max(*d);
            }
            let span = if far == near { 1. } else { far - near };
            let amount = amount.clamp(0., 150.) / 100.;
            for (g, d) in row.iter_mut().zip(distance) {
                g.size *= (1. - amount / 2. + amount * (d - near) / span).max(0.2);
            }
            fit = self.fit(row, fit);
            path = self.place(row, fit);
            let radial = radial.clamp(0., 100.) / 100.;
            for g in row {
                let away = deg(atan2(g.pose[1] - sy, g.pose[0] - sx)) + 90.;
                let turn = rad(away - g.pose[2]);
                g.pose[2] += deg(atan2(sin(turn), cos(turn))) * radial;
            }
        }
        (path, fit)
    }

    fn write_glyph(&self, g: &Glyph, data: &[f64], out: &mut [f64]) {
        let mut pose = g.pose;
        if data[10] != 0. {
            for (d, &v) in pose.iter_mut().zip(&data[11..18]) {
                if v.is_finite() {
                    *d = v;
                }
            }
        } else {
            pose[0] += data[5];
            pose[1] += data[6];
            pose[2] += data[7];
            pose[4] *= data[8];
            pose[5] *= data[9];
        }
        out[..7].copy_from_slice(&pose);
        out[7..9].copy_from_slice(&self.page(pose[0], pose[1]));
        out[9] = self.angle + pose[2];
        out[10] = pose[4] * self.scale;
        if self.jitter[5] > 0. && self.chaos > 0. && data[10] == 0. {
            out[11..].copy_from_slice(&mesh(
                self.seed,
                data[0] as u32,
                self.jitter[5] * self.chaos,
            ));
        } else {
            out[11..].fill(0.);
        }
    }
}

struct Glyph {
    size: f64,
    sx: f64,
    sy: f64,
    turn: f64,
    shift: f64,
    skew: f64,
    space: f64,
    joined: bool,
    bound: f64,
    pose: [f64; 7],
}

thread_local! {static VALUES:RefCell<Vec<f64>>=const{RefCell::new(Vec::new())};}
#[unsafe(no_mangle)]
pub extern "C" fn sfx_buffer(len: usize) -> *mut f64 {
    if len > MAX_POINTS * 2 + HEADER + MAX_LETTERS * INPUT {
        return std::ptr::null_mut();
    }
    VALUES.with_borrow_mut(|values| {
        values.resize(len, 0.);
        values.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn sfx_place(n: usize, points: usize) -> u32 {
    if n > MAX_LETTERS || points > MAX_POINTS {
        return 0;
    }
    let input = HEADER + n * INPUT;
    let end = BEGIN + OUTPUT * n;
    VALUES.with_borrow_mut(|v| {
        if v.len() != end.max(input + points * 2)
            || !v[..HEADER].iter().all(|x| x.is_finite())
            || v[15] == 0.
        {
            return 0;
        }
        let word = Word::from_slice(&v[..HEADER], &v[input..input + points * 2]);
        let mut glyphs: Vec<_> = v[HEADER..input]
            .as_chunks::<INPUT>()
            .0
            .iter()
            .enumerate()
            .map(|(i, a)| word.glyph(a, i, n))
            .collect();
        let (path, fit) = word.lay_out(&mut glyphs);
        // Output records are longer than their inputs, write from the end.
        for (i, g) in glyphs.iter().enumerate().rev() {
            let data: [f64; INPUT] = v[HEADER + i * INPUT..HEADER + (i + 1) * INPUT]
                .try_into()
                .unwrap();
            word.write_glyph(
                g,
                &data,
                &mut v[BEGIN + i * OUTPUT..BEGIN + (i + 1) * OUTPUT],
            );
        }
        v[..3].copy_from_slice(&[path.total, fit, word.unit]);
        for i in 0..GUIDE {
            let [x, y, _] = path.sample(path.total * i as f64 / (GUIDE - 1) as f64);
            v[3 + i * 2..5 + i * 2].copy_from_slice(&word.page(x, y));
        }
        u32::from(v[..end].iter().all(|a| a.is_finite()))
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn sfx_relink(n: usize, m: usize) -> u32 {
    if n > MAX_LETTERS || m > MAX_LETTERS {
        return 0;
    }
    VALUES.with_borrow_mut(|v| {
        if v.len() != n + m {
            return 0;
        }
        let result = letters::align(&v[..n], &v[n..]);
        v[..m].copy_from_slice(&result);
        1
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn sfx_axis() -> u32 {
    VALUES.with_borrow_mut(|v| {
        if v.len() < 6 || !v.len().is_multiple_of(2) {
            return 0;
        }
        let a = path::axis(v.as_chunks::<2>().0);
        v[..5].copy_from_slice(&a);
        u32::from(a.iter().all(|q| q.is_finite()))
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn sfx_simplify(tolerance: f64) -> usize {
    VALUES.with_borrow_mut(|v| {
        if v.len() < 6 || !v.len().is_multiple_of(2) || !tolerance.is_finite() {
            return 0;
        }
        path::simplify(v.as_chunks_mut::<2>().0, tolerance)
    })
}
