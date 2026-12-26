use super::{Style, over, with};
use std::f64::consts::TAU;

impl Style {
    fn overlay(&mut self, mut color: impl FnMut(f64, f64, &[[f32; 4]]) -> [f64; 4], opacity: f64) {
        for y in 0..self.sh {
            let base = (y + self.oy) * self.w + self.ox;
            for x in 0..self.sw {
                if self.shape[base + x] <= 0. {
                    continue;
                }
                let [r, g, b, a] = color(x as f64, y as f64, &self.colors);
                over(&mut self.output[y * self.sw + x], [r, g, b], a * opacity);
            }
        }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn fx_gradient(
    style: u32,
    reverse: u32,
    cx: f64,
    cy: f64,
    c: f64,
    s: f64,
    turn: f64,
    half: f64,
    chord: f64,
    opacity: f64,
) {
    with(|fx| {
        if fx.colors.len() != 1025 || half <= 0. || chord <= 0. {
            return;
        }
        fx.overlay(
            |x, y, colors| {
                let dx = x + 0.5 - cx;
                let dy = y + 0.5 - cy;
                let along = dx * c - dy * s;
                let t = match style {
                    1 => dx.hypot(dy) / half,
                    2 => (along.abs() + (dx * s + dy * c).abs()) / half,
                    3 => (along / (chord * 0.5)).abs(),
                    4 => {
                        let v = (turn - (-dy).atan2(dx)) / TAU;
                        v - v.floor()
                    }
                    _ => along / chord + 0.5,
                }
                .clamp(0., 1.);
                let t = if reverse == 0 { t } else { 1. - t };
                colors[(t * 1024.).round() as usize].map(f64::from)
            },
            opacity,
        );
    })
}

// JavaScript Math.round resolves negative halves toward positive infinity.
fn js_round(x: f64) -> f64 {
    let low = x.floor();
    if x - low >= 0.5 { low + 1. } else { low }
}

#[unsafe(no_mangle)]
pub extern "C" fn fx_pattern(
    w: usize,
    h: usize,
    c: f64,
    s: f64,
    scale: f64,
    fx: f64,
    fy: f64,
    phase_x: f64,
    phase_y: f64,
    opacity: f64,
) {
    with(|st| {
        if crate::area(w, h) != Some(st.colors.len()) || !(0.01..=10.).contains(&scale) {
            return;
        }
        let (tw, th) = (w as f64 * scale, h as f64 * scale);
        let hw = (tw / 2.).ceil();
        let hh = (th / 2.).ceil();
        let rx = hw * c.abs() + hh * s.abs();
        let ry = hw * s.abs() + hh * c.abs();
        let bias_x = 0.5 + rx.round() - rx;
        let bias_y = 0.5 + ry.round() - ry;
        let sx = w as f64 / (2. * hw);
        let sy = h as f64 / (2. * hh);
        let rotated = s.abs() > 1e-10 || c < 0.;
        let xmax = (w - 1) as f64;
        let ymax = (h - 1) as f64;
        st.overlay(
            |x, y, colors| {
                let dx = x + fx - phase_x;
                let dy = y + fy - phase_y;
                let (u, v) = if rotated {
                    let cx = (((dx * c - dy * s) / tw + 1e-10).floor() + 0.5) * tw;
                    let cy = (((dy * c + dx * s) / th + 1e-10).floor() + 0.5) * th;
                    let px = dx - js_round(cx * c + cy * s) + bias_x;
                    let py = dy - js_round(cy * c - cx * s) + bias_y;
                    (
                        ((px * c - py * s) * sx + xmax * 0.5).clamp(0., xmax),
                        ((py * c + px * s) * sy + ymax * 0.5).clamp(0., ymax),
                    )
                } else {
                    (
                        ((dx - (dx / tw).floor() * tw) / scale).max(0.),
                        ((dy - (dy / th).floor() * th) / scale).max(0.),
                    )
                };
                let x = (u as usize).min(w - 1);
                let y = (v as usize).min(h - 1);
                let tu = u - x as f64;
                let tv = v - y as f64;
                let right = if x + 1 == w { 0 } else { x + 1 };
                let below = if y + 1 == h { 0 } else { y + 1 };
                let a = colors[y * w + x];
                let b = colors[y * w + right];
                let d = colors[below * w + x];
                let e = colors[below * w + right];
                let wa = a[3] as f64 * (1. - tu) * (1. - tv);
                let wb = b[3] as f64 * tu * (1. - tv);
                let wd = d[3] as f64 * (1. - tu) * tv;
                let we = e[3] as f64 * tu * tv;
                let sum = wa + wb + wd + we;
                let mix = |i: usize| {
                    (a[i] as f64 * wa + b[i] as f64 * wb + d[i] as f64 * wd + e[i] as f64 * we)
                        / sum
                };
                if sum <= 0. {
                    [0.; 4]
                } else {
                    [mix(0), mix(1), mix(2), opacity * sum / 255.]
                }
            },
            1.,
        );
    })
}
