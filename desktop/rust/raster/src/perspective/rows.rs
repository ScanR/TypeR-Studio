use super::{DEG, Line};
// The last bit of the entropy score breaks exact ties between mirrored
// rows. Use the same log and exp as the renderer for this reduction.
#[cfg(target_arch = "wasm32")]
#[link(wasm_import_module = "math")]
unsafe extern "C" {
    safe fn log(x: f64) -> f64;
    safe fn exp(x: f64) -> f64;
}
#[cfg(not(target_arch = "wasm32"))]
fn log(x: f64) -> f64 {
    x.ln()
}
#[cfg(not(target_arch = "wasm32"))]
fn exp(x: f64) -> f64 {
    x.exp()
}

const SWEEP: usize = 60;
const N: usize = 2 * SWEEP + 1;

/// A row aligns with the direction that concentrates ink into the
/// fewest parallel strips in a circular patch.
struct Patch {
    marks: Vec<[f64; 3]>,
    bins: Vec<f64>,
    mass: f64,
}
impl Patch {
    fn score(&mut self, slant: (f64, f64)) -> f64 {
        let (sin, cos) = slant;
        let dx = cos / 2.;
        let dy = sin / 2.;
        let middle = (self.bins.len() / 2) as f64;
        self.bins.fill(0.);
        for &[x, y, ink] in &self.marks {
            let t = y * dx - x * dy + middle;
            let at = t.floor();
            let b = at as usize;
            let f = t - at;
            self.bins[b] += ink * (1. - f);
            self.bins[b + 1] += ink * f;
        }
        let mut entropy = 0.;
        for &v in &self.bins {
            if v <= 0. {
                continue;
            }
            let p = v / self.mass;
            entropy -= p * log(p);
        }
        self.bins.len() as f64 / exp(entropy)
    }
    fn direction(&mut self, lean: f64, rot: &[(f64, f64); N]) -> Option<(f64, f64)> {
        let mut scores = [0.; N];
        let mut top = 0;
        for (i, &tilt) in rot.iter().enumerate() {
            scores[i] = self.score(tilt);
            if scores[i] > scores[top] {
                top = i;
            }
        }
        if top == 0 || top == N - 1 {
            return None;
        }
        let mut best = scores[top];
        let mid = *scores.select_nth_unstable_by(SWEEP, f64::total_cmp).1;
        let stands = best / mid;
        if stands < 1.25 {
            return None;
        }
        let center = lean + (top as f64 - SWEEP as f64) * DEG;
        let mut angle = center;
        for k in -9..=9 {
            let tilt = center + (k as f64 / 10.) * DEG;
            let value = self.score(tilt.sin_cos());
            if value > best {
                best = value;
                angle = tilt;
            }
        }
        let prev = self.score((angle - 0.1 * DEG).sin_cos());
        let next = self.score((angle + 0.1 * DEG).sin_cos());
        let bend = prev - 2. * best + next;
        if bend < 0. {
            angle += (0.05 * (prev - next) / bend).clamp(-0.1, 0.1) * DEG;
        }
        Some((angle, ((stands - 1.25) / 0.5 + 0.2).min(1.)))
    }
}
pub(super) fn find(
    ink: &[f32],
    w: usize,
    h: usize,
    wanted: usize,
    lean: f64,
    lines: &mut Vec<Line>,
) {
    let r = wanted.min((w.min(h) / 2).saturating_sub(1));
    if r < 16 {
        return;
    }
    let mut patch = Patch {
        marks: Vec::new(),
        bins: vec![0.; 2 * r.div_ceil(2) + 4],
        mass: 0.,
    };
    let radius = r as f64;
    let centers = |size: usize| {
        let span = size - 2 * r;
        let count = span.div_ceil(r);
        (0..=count).map(move |i| radius + (span * i) as f64 / count as f64)
    };
    let rot = std::array::from_fn(|a| (lean + (a as f64 - SWEEP as f64) * DEG).sin_cos());
    for cy in centers(h) {
        for cx in centers(w) {
            patch.marks.clear();
            let (mut sx, mut sy, mut mass) = (0., 0., 0.);
            let left = (cx - radius).ceil() as usize;
            let right = ((cx + radius).floor() as usize).min(w - 1);
            for y in (cy - radius).ceil() as usize..=((cy + radius).floor() as usize).min(h - 1) {
                let dy = y as f64 - cy;
                for x in left..=right {
                    let value = ink[y * w + x] as f64;
                    if value < 0.05 {
                        continue;
                    }
                    let dx = x as f64 - cx;
                    if dx * dx + dy * dy > radius * radius {
                        continue;
                    }
                    patch.marks.push([dx, dy, value]);
                    sx += x as f64 * value;
                    sy += y as f64 * value;
                    mass += value;
                }
            }
            let count = patch.marks.len();
            if count < 120 {
                continue;
            }
            let stride = count.div_ceil(4000);
            if stride > 1 {
                for i in 0..count / stride {
                    patch.marks[i] = patch.marks[i * stride];
                }
                patch.marks.truncate(count / stride);
                patch.mass = patch.marks.iter().map(|p| p[2]).sum();
            } else {
                patch.mass = mass;
            }
            let Some((angle, clear)) = patch.direction(lean, &rot) else {
                continue;
            };
            let (dy, dx) = angle.sin_cos();
            lines.push(Line {
                x: sx / mass,
                y: sy / mass,
                dx,
                dy,
                length: 3. * radius * clear,
                clear,
            });
        }
    }
}
