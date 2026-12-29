use super::controls::{Motion, Taper};
use super::{cos, sin};
use crate::{Level, Paper, State};
use std::f64::consts::PI;

pub struct Tip {
    pub width: f64,
    pub height: f64,
    planes: Vec<Level>,
}
impl Tip {
    fn new(raw: Level) -> Self {
        let (width, height) = (raw.w as f64, raw.h as f64);
        Self {
            width,
            height,
            planes: raw.pyramid(),
        }
    }
    pub fn level(&self, across: f64, hard: bool) -> Option<&Level> {
        let target = if hard { across * 2. } else { across };
        let mut i = 0;
        while i + 1 < self.planes.len() && self.planes[i + 1].w as f64 >= target {
            i += 1;
        }
        self.planes.get(i)
    }
}
pub struct Spray {
    pub size: f64,
    pub linked: bool,
    pub density: f64,
    pub exponent: f64,
    pub angle: f64,
    pub line: bool,
    pub center: bool,
    pub random: f64,
}
pub struct Recipe {
    pub size: f64,
    pub gap: f64,
    pub flow: f64,
    pub thickness: f64,
    pub turn: f64,
    pub line: bool,
    pub random: f64,
    pub needs_direction: bool,
    pub delay: f64,
    pub seed: u32,
    pub order: u8,
    pub flips: [u8; 2],
    pub ribbon: bool,
    pub along: bool,
    pub quarter: u32,
    pub thick_across: bool,
    pub min_size: f64,
    pub spray: Option<Spray>,
    pub taper: Taper,
    pub motions: [Motion; 8],
    pub tips: Vec<Tip>,
    pub rim: i32,
}
impl Recipe {
    pub fn parse(src: &[f64], state: &mut State) -> Option<Self> {
        let (p, mut tail) = src.split_at_checked(45)?;
        if src.iter().any(|v| !v.is_finite()) {
            return None;
        }
        state.brush.colors = [p[39..42].try_into().ok()?, p[42..45].try_into().ok()?];
        let scale = p[1];
        let size = p[0] * scale;
        if !(0.001..=5000.).contains(&size) || p[3].abs() > 10. || !(0.0..=4096.0).contains(&p[16])
        {
            return None;
        }
        let mut motions: [Motion; 8] = std::array::from_fn(|_| Motion::default());
        for motion in &mut motions {
            motion.decode(&mut tail)?;
        }
        if !tail.is_empty() {
            return None;
        }
        let degrees = PI / 180.;
        let quarter = ((p[5] / 90. + 0.5).floor() as i32).rem_euclid(4) as u32;
        let along = p[13] != 0.;
        let (ribbon, line) = (p[12] != 0., p[10] != 0.);
        let spray = if p[20] != 0. {
            if !(0.0..=100.0).contains(&p[23]) || !(0.0..=5000.).contains(&(p[21] * scale)) {
                return None;
            }
            Some(Spray {
                size: p[21] * scale,
                linked: p[22] != 0.,
                density: p[23],
                exponent: if p[24] >= 0. {
                    0.5 + p[24] * 1.5
                } else {
                    0.5 / (1. - p[24] * 3.)
                },
                angle: p[25] * degrees,
                line: p[26] != 0.,
                center: p[27] != 0.,
                random: p[28],
            })
        } else {
            None
        };
        let needs_direction = line || ribbon || spray.as_ref().is_some_and(|s| s.line);
        if p[29] != 0. {
            let picture = state.levels.pop()?;
            let theta = p[34] * PI / 180.;
            state.paper = Some(Paper {
                width: picture.w,
                height: picture.h,
                scale: p[33],
                cos: cos(theta),
                sin: sin(theta),
                density: p[32],
                mode: p[30] as u32,
                per_dab: p[31] != 0.,
                light: picture.luminance(p[35], p[36], p[37] != 0., p[38] != 0.),
            });
        }
        let mut tips: Vec<_> = state.levels.drain(..).map(Tip::new).collect();
        if tips.is_empty() {
            tips.push(Tip {
                width: 1.,
                height: 1.,
                planes: vec![],
            });
        }
        let kind = p[17] as u8;
        let k = if kind == 1 { 1. } else { scale };
        Some(Self {
            size,
            flow: p[2],
            thickness: p[3],
            gap: p[4],
            turn: p[5] * degrees,
            delay: p[6].clamp(0., 100.) * 0.25,
            order: p[7] as u8,
            flips: [p[8] as u8, p[9] as u8],
            line,
            random: p[11],
            ribbon,
            along,
            quarter,
            thick_across: along == (quarter & 1 == 0),
            min_size: if p[14] != 0. { 1. } else { 0.05 },
            seed: p[15] as u32,
            rim: p[16] as i32,
            taper: Taper {
                kind,
                start: p[18] * k,
                end: p[19] * k,
            },
            spray,
            motions,
            tips,
            needs_direction,
        })
    }
}
