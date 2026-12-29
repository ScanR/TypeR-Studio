use super::controls::{Noise, Pen, Sample};
use super::recipe::Recipe;
use super::{atan2, cos, hypot, pow, sin};
use crate::{Box2, State, brush::Point};
use std::f64::consts::{FRAC_PI_2, PI, TAU};
const SIZE: usize = 0;
const FLOW: usize = 1;
const OPACITY: usize = 2;
const THICKNESS: usize = 3;
const TEXTURE: usize = 4;
const SPRAY_SIZE: usize = 5;
const SPRAY_COUNT: usize = 6;
const GAP: usize = 7;

#[derive(Default)]
pub struct Trail {
    pen: Pen,
    noise: Noise,
    n: usize,
    spare: Vec<usize>,
    spent: bool,
    last: Option<Sample>,
    heading: f64,
    started: bool,
    step: f64,
    rest: f64,
    cut: Point,
    ribbon_tip: usize,
    pub total: f64,
    pub bounds: Option<Box2>,
    pub dirty: Option<Box2>,
}
pub fn grow(target: &mut Option<Box2>, area: Box2) {
    let out = target.get_or_insert(area);
    out.x = out.x.min(area.x);
    out.y = out.y.min(area.y);
    out.right = out.right.max(area.right);
    out.bottom = out.bottom.max(area.bottom);
}
impl Trail {
    pub fn new(seed: u32) -> Self {
        Self {
            noise: Noise(seed),
            ..Self::default()
        }
    }
    fn next_tip(&mut self, cfg: &Recipe) -> usize {
        let n = cfg.tips.len();
        let k = self.n;
        self.n += 1;
        if matches!(cfg.order, 4 | 5) && k >= n {
            self.spent = true;
        }
        if n == 1 {
            return 0;
        }
        match cfg.order {
            1 => {
                let base = k % (2 * n - 2);
                if base < n { base } else { 2 * n - 2 - base }
            }
            2 | 4 => k.min(n - 1),
            3 => (self.noise.next() * n as f64) as usize % n,
            5 => {
                if self.spare.is_empty() {
                    self.spare.extend(0..n);
                    for i in (1..n).rev() {
                        let j = (self.noise.next() * (i + 1) as f64) as usize;
                        self.spare.swap(i, j);
                    }
                }
                self.spare[k.min(n - 1)]
            }
            _ => k % n,
        }
    }
    #[inline]
    fn flip(&mut self, mode: u8) -> bool {
        mode == 1 || (mode == 2 && self.noise.next() < 0.5)
    }
}
pub struct Painter<'a> {
    pub cfg: &'a Recipe,
    pub t: &'a mut Trail,
    pub state: &'a mut State,
}
impl Painter<'_> {
    #[inline]
    fn value(&mut self, property: usize, base: f64) -> f64 {
        self.cfg.motions[property].value(
            base,
            &self.t.pen,
            &mut self.t.noise,
            &self.cfg.taper,
            self.t.total,
        )
    }
    fn touch(&mut self, mut area: Box2) {
        let e = self.cfg.rim;
        area.x = area.x.saturating_sub(e);
        area.y = area.y.saturating_sub(e);
        area.right = area.right.saturating_add(e);
        area.bottom = area.bottom.saturating_add(e);
        grow(&mut self.t.bounds, area);
        grow(&mut self.t.dirty, area);
    }
    #[inline]
    fn density(&mut self) -> f64 {
        if let Some(paper) = self.state.paper.as_ref() {
            self.value(TEXTURE, paper.density).clamp(0., 1.)
        } else {
            0.
        }
    }
    fn dab(
        &mut self,
        center: [f64; 2],
        across: f64,
        turn: f64,
        thickness: f64,
        flow: f64,
        density: f64,
    ) {
        let cfg = self.cfg;
        let index = self.t.next_tip(cfg);
        if self.t.spent && self.t.n > cfg.tips.len() {
            return;
        }
        let tip = &cfg.tips[index];
        let flip = u32::from(self.t.flip(cfg.flips[0])) | u32::from(self.t.flip(cfg.flips[1])) << 1;
        if flow <= 0. || thickness <= 0. {
            return;
        }
        let longest = tip.width.max(tip.height);
        let mut w = across * tip.width / longest;
        let mut h = across * tip.height / longest;
        if cfg.along {
            w *= thickness;
        } else {
            h *= thickness;
        }
        let [cx, cy] = center;
        let (c, s) = (cos(turn), sin(turn));
        let ex = (w * 0.5 * c).abs() + (h * 0.5 * s).abs() + 1.;
        let ey = (w * 0.5 * s).abs() + (h * 0.5 * c).abs() + 1.;
        let area = Box2 {
            x: (cx - ex).floor() as i32,
            y: (cy - ey).floor() as i32,
            right: (cx + ex).ceil() as i32,
            bottom: (cy + ey).ceil() as i32,
        };
        let brush = &mut self.state.brush;
        brush.dab(
            tip.level(w, brush.hard),
            area,
            cx,
            cy,
            w,
            h,
            c,
            s,
            flow,
            flip,
            density,
            self.state.paper.as_ref().filter(|p| p.per_dab),
        );
        self.touch(area);
    }
    fn plot(&mut self, x: f64, y: f64) -> f64 {
        let cfg = self.cfg;
        if self.t.spent {
            return cfg.size;
        }
        let size = self.value(SIZE, cfg.size).max(cfg.min_size);
        let base = self.value(FLOW, cfg.flow);
        let flow =
            (base * cfg.motions[OPACITY].amount(&self.t.pen, &mut self.t.noise)).clamp(0., 1.);
        let thickness = self.value(THICKNESS, cfg.thickness);
        let density = self.density();
        if let Some(s) = &cfg.spray {
            let grain = self
                .value(SPRAY_SIZE, if s.linked { size } else { s.size })
                .max(0.5);
            let count = (self.value(SPRAY_COUNT, s.density) + 0.5)
                .floor()
                .clamp(1., 100.) as usize;
            for _ in 0..count {
                let radius = pow(self.t.noise.next(), s.exponent) * (size * 0.5);
                let angle = self.t.noise.next() * TAU;
                let center = [x + cos(angle) * radius, y + sin(angle) * radius];
                let mut turn = s.angle;
                if s.line {
                    turn += self.t.heading - FRAC_PI_2;
                }
                if s.center {
                    turn += angle - FRAC_PI_2;
                }
                if s.random != 0. {
                    turn += (self.t.noise.next() * 2. - 1.) * PI * s.random;
                }
                self.dab(center, grain, turn, thickness, flow, density);
            }
        } else {
            let mut turn = cfg.turn;
            if cfg.line {
                turn += self.t.heading - FRAC_PI_2;
            }
            if cfg.random != 0. {
                turn += (self.t.noise.next() * 2. - 1.) * PI * cfg.random;
            }
            self.dab([x, y], size, turn, thickness, flow, density);
        }
        size
    }
    fn cut(&mut self, x: f64, y: f64, u: f64) -> Point {
        let cfg = self.cfg;
        let size = self.value(SIZE, cfg.size).max(0.5);
        let half = if cfg.thick_across {
            size * self.value(THICKNESS, cfg.thickness)
        } else {
            size
        } * 0.5;
        let angle = self.t.heading;
        Point {
            x,
            y,
            nx: -sin(angle),
            ny: cos(angle),
            half,
            u,
        }
    }
    fn band(&mut self, id: usize, a: Point, b: Point, flow: f64, density: f64) {
        let tip = &self.cfg.tips[id];
        let reach = a.half.max(b.half) + 1.;
        let area = Box2 {
            x: (a.x.min(b.x) - reach).floor() as i32,
            y: (a.y.min(b.y) - reach).floor() as i32,
            right: (a.x.max(b.x) + reach).ceil() as i32,
            bottom: (a.y.max(b.y) + reach).ceil() as i32,
        };
        let mut across = a.half + b.half;
        if self.cfg.quarter & 1 != 0 {
            across = across * tip.width / tip.height;
        }
        let brush = &mut self.state.brush;
        brush.band(
            tip.level(across, brush.hard),
            area,
            a,
            b,
            flow,
            density,
            self.cfg.quarter,
            self.state.paper.as_ref().filter(|p| p.per_dab),
        );
        self.touch(area);
    }
    fn spacing(&mut self, size: f64) -> f64 {
        (self.value(GAP, self.cfg.gap) * size).max(0.3)
    }
    pub fn walk(&mut self, end: Sample) {
        let cfg = self.cfg;
        let Some(start) = self.t.last else {
            self.t.last = Some(end);
            self.t.pen.pressure = end.pressure;
            self.t.pen.tilt = end.tilt;
            if !cfg.needs_direction {
                self.plot(end.x, end.y);
                self.t.started = true;
            }
            return;
        };
        let (dx, dy) = (end.x - start.x, end.y - start.y);
        let length = hypot(dx, dy);
        if length <= 0. || !length.is_finite() {
            return;
        }
        let direction = atan2(dy, dx);
        if !self.t.started {
            self.t.heading = direction;
        } else {
            let mut angle = direction - self.t.heading;
            while angle > PI {
                angle -= TAU;
            }
            while angle < -PI {
                angle += TAU;
            }
            self.t.heading += angle * (length / (cfg.size * 0.25).max(2.)).min(1.);
        }
        let speed = (length / (end.time - start.time).max(1.) / 3.).clamp(0., 1.);
        let origin = self.t.pen.at;
        let interpolate =
            |pen: &mut Pen, t: f64| pen.interpolate(start, end, speed, origin + length * t, t);
        if cfg.ribbon {
            let stride = (cfg.size / 8.).clamp(1., 4.);
            if !self.t.started {
                interpolate(&mut self.t.pen, 0.);
                self.t.ribbon_tip = self.t.next_tip(cfg);
                self.t.cut = self.cut(start.x, start.y, 0.);
                self.t.started = true;
            }
            let mut done = -self.t.rest;
            loop {
                let id = self.t.ribbon_tip;
                let tip = &cfg.tips[id];
                let ratio = if cfg.quarter & 1 != 0 {
                    tip.width / tip.height
                } else {
                    tip.height / tip.width
                };
                let full = (self.value(SIZE, cfg.size).max(0.5)
                    * ratio
                    * if cfg.thick_across { 1. } else { cfg.thickness })
                .max(0.5);
                let a = self.t.cut;
                let remain = (1. - a.u) * full;
                let step = stride.min(remain.max(0.05));
                if done + step > length {
                    break;
                }
                done += step;
                let share = done / length;
                interpolate(&mut self.t.pen, share.clamp(0., 1.));
                let u = if remain <= stride {
                    1.
                } else {
                    a.u + step / full
                };
                let b = self.cut(start.x + dx * share, start.y + dy * share, u);
                let flow = self.value(FLOW, cfg.flow).clamp(0., 1.);
                let density = self.density();
                if !self.t.spent {
                    self.band(id, a, b, flow, density);
                }
                self.t.cut = b;
                if u >= 1. {
                    self.t.cut.u = 0.;
                    let tip = self.t.next_tip(cfg);
                    if !self.t.spent {
                        self.t.ribbon_tip = tip;
                    }
                }
            }
            self.t.rest = length - done;
        } else {
            if !self.t.started {
                interpolate(&mut self.t.pen, 0.);
                let size = self.plot(start.x, start.y);
                self.t.started = true;
                self.t.step = self.spacing(size);
            }
            if self.t.step == 0. {
                self.t.step = self.spacing(cfg.size);
            }
            let mut at = self.t.step - self.t.rest;
            while at <= length {
                let t = at / length;
                interpolate(&mut self.t.pen, t);
                let size = self.plot(start.x + dx * t, start.y + dy * t);
                self.t.step = self.spacing(size);
                at += self.t.step;
            }
            self.t.rest = length - (at - self.t.step);
        }
        self.t.pen.at = origin + length;
        self.t.last = Some(end);
    }
    pub fn finish(&mut self) {
        if let Some(last) = self.t.last.filter(|_| !self.t.started) {
            if self.cfg.ribbon {
                let id = self.t.next_tip(self.cfg);
                let half = self.cfg.size * 0.5;
                let a = Point {
                    x: last.x - half,
                    y: last.y,
                    nx: 0.,
                    ny: 1.,
                    half,
                    u: 0.,
                };
                let b = Point {
                    x: last.x + half,
                    u: 1.,
                    ..a
                };
                self.band(
                    id,
                    a,
                    b,
                    self.cfg.flow.clamp(0., 1.),
                    self.state.paper.as_ref().map_or(0., |p| p.density),
                );
            } else {
                self.plot(last.x, last.y);
            }
            self.t.started = true;
        }
    }
}
