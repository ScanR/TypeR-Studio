//! Content-aware fill. Preserve the seed, scan order and Float32 storage
//! boundaries of the reference worker. Intermediate arithmetic uses f64 so a
//! near-tie between patches doesn't cascade into different source choices.
mod adapt;
mod copy;
mod dots;
mod field;
mod grid;
mod healing;
pub use healing::healing_source;
mod lines;
mod screen;
pub use copy::{DotProfile, copy_tone};
mod level;
mod matching;
mod seed;

type Rgb = [f32; 3];
type Grad = [f32; 2];

const HALF: usize = 3;
const MAX_LEVELS: usize = 8;
const STRUCTURE: f64 = 0.6;
const LIMIT: usize = 4 * 1024 * 1024;

#[derive(Clone, Copy)]
struct Match {
    x: i32,
    y: i32,
    mirror: bool,
    d: f32,
}
impl Default for Match {
    fn default() -> Self {
        Self {
            x: -1,
            y: 0,
            mirror: false,
            d: f32::INFINITY,
        }
    }
}

struct Level {
    w: usize,
    h: usize,
    rgb: Vec<Rgb>,
    hole: Vec<u8>,
    known: Vec<u8>,
    half: usize,
    band: Vec<u32>,
    sources: Vec<u32>,
    valid: Vec<u8>,
    nearest: Vec<Match>,
    grad: Vec<Grad>,
    luma: Vec<f32>,
    conf: Vec<f32>,
}

struct Rng(u32);
impl Rng {
    #[inline]
    fn draw(&mut self) -> f64 {
        let mut a = self.0;
        a ^= a << 13;
        a ^= a >> 17;
        a ^= a << 5;
        self.0 = a;
        f64::from(a) / 4294967296.
    }
    #[inline]
    fn offset(&mut self, radius: i32) -> i32 {
        ((self.draw() * 2. - 1.) * f64::from(radius) + 0.5).floor() as i32
    }
    #[inline]
    fn index(&mut self, n: usize) -> usize {
        (self.draw() * n as f64) as usize
    }
}

struct Votes {
    acc: Vec<Rgb>,
    weight: Vec<f32>,
}

#[derive(Clone, Copy)]
pub struct Settings {
    pub mirror: bool,
    pub adapt: bool,
    pub tone: bool,
}

pub fn fill(
    width: usize,
    height: usize,
    rgba: &[u8],
    mask: &[u8],
    source: &[u8],
    settings: Settings,
    progress: &mut dyn FnMut(f64),
) -> Option<Vec<u8>> {
    let n = width.checked_mul(height)?;
    if n == 0 || n > LIMIT || rgba.len() != 4 * n || mask.len() != n || source.len() != n {
        return None;
    }
    let mut out = rgba.to_vec();
    if !mask.iter().any(|&v| v != 0) {
        return Some(out);
    }
    let mut rng = Rng(0x9e3779b9);
    let tone = if settings.tone {
        screen::detect(width, height, rgba, mask)
    } else {
        None
    };
    let first = if let Some(tone) = &tone {
        tone.render(&mut out);
        if tone.whole {
            return Some(out);
        }
        let mut mask = mask.to_vec();
        let mut source = source.to_vec();
        tone.clear(&mut mask, &mut source);
        Level::new(width, height, &out, &mask, &source)
    } else {
        Level::new(width, height, rgba, mask, source)
    };
    let mut levels = vec![first];
    while levels.len() < MAX_LEVELS {
        let fine = levels.last()?;
        let [x0, x1, y0, y1] = fine.bounds()?;
        let (w, h) = (x1 + 1 - x0, y1 + 1 - y0);
        if w.max(h) <= 40 || w.min(h) <= 3 || fine.w.min(fine.h) <= 14 {
            break;
        }
        levels.push(fine.coarser());
    }
    for level in &mut levels {
        level.prepare();
    }
    if levels.iter().all(|l| l.sources.is_empty()) {
        levels[0].diffuse();
    } else {
        let end = levels.len() - 1;
        let rounds = |k| {
            if k == end {
                10
            } else if k == 0 {
                3
            } else {
                4
            }
        };
        let total = levels
            .iter()
            .enumerate()
            .map(|(k, l)| l.band.len() * rounds(k))
            .sum::<usize>()
            .max(1);
        let mut done = 0usize;
        for k in (0..=end).rev() {
            let (left, right) = levels.split_at_mut(k + 1);
            let level = &mut left[k];
            if let Some(coarse) = right.first() {
                level.refine(coarse);
            } else {
                level.diffuse();
            }
            level.seed(&mut rng);
            if level.sources.is_empty() {
                done += level.band.len() * rounds(k);
                continue;
            }
            level.update_all();
            level.initialize(&mut rng, settings.mirror);
            let radius = if k == end {
                level.w.max(level.h) as i32
            } else {
                24
            };
            let mut final_votes = None;
            for round in 0..rounds(k) {
                let passes = if round != 0 {
                    2
                } else if k == end {
                    6
                } else {
                    4
                };
                for pass in 0..passes {
                    level.search(pass % 2 == 0, radius, settings.mirror, &mut rng);
                }
                let last = round + 1 == rounds(k) && k == 0;
                let votes = level.vote(if last { 0.25 } else { 0.5 });
                if last && settings.adapt {
                    final_votes = votes;
                }
                level.update_all();
                done += level.band.len();
                progress((done as f64 / total as f64).min(0.99));
            }
            if let Some(votes) = final_votes {
                adapt::apply(&mut levels, &votes);
            }
        }
    }
    let level = &levels[0];
    for (i, pixel) in out.as_chunks_mut::<4>().0.iter_mut().enumerate() {
        if level.hole[i] != 0 {
            pixel[..3].copy_from_slice(&level.rgb[i].map(|v| v.round_ties_even() as u8));
            pixel[3] = 255;
        }
    }
    if let Some(tone) = tone {
        tone.render(&mut out);
    }
    Some(out)
}
