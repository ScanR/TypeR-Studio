//! Effects are painted over the letter colour and under its inside
//! stroke. Build both planes from exactly the same glyph placement and
//! coverage, even when only one plane will be handed to the effect stack.
use super::{Mask, weight::Spread};
use tiny_skia_path::Path;
#[derive(Clone, Copy, Default)]
pub(super) struct Style {
    mode: u32,
    alpha: u8,
}
impl Style {
    pub fn new(mode: u32, alpha: u32) -> Self {
        Self {
            mode,
            alpha: alpha.min(255) as u8,
        }
    }
    pub fn only(self) -> bool {
        self.mode & 8 != 0
    }
    pub fn widths(self, size: f64, edge: f64) -> [f64; 2] {
        let outside = match self.mode & 3 {
            1 => size * 0.5,
            2 => 0.,
            _ => size,
        };
        let inside = size - outside;
        [
            if outside > 0. && !self.only() {
                outside * 2. + edge
            } else {
                0.
            },
            if inside > 0. && self.mode & 4 == 0 {
                (inside * 2. - edge).max(0.1)
            } else {
                0.
            },
        ]
    }
    #[inline]
    pub fn shade(self, at: usize, ink: super::runs::Ink) -> super::overlay::Pixel {
        let super::runs::Ink {
            face,
            outside,
            inside,
        } = ink;
        let scale = |v: u8| {
            if self.alpha == 255 {
                v
            } else {
                mul(v, self.alpha)
            }
        };
        let a = face[3];
        let inner = if inside[3] == 0 {
            0
        } else {
            mul(a, scale(inside[3]))
        };
        let (text, behind) = if self.only() {
            (0, 0)
        } else {
            (a - inner, scale(outside[3].min(255 - a)))
        };
        super::overlay::Pixel::from(
            at,
            text + inner + behind,
            text,
            (inside, inner),
            (outside, behind),
        )
    }
}
#[inline]
fn mul(a: u8, b: u8) -> u8 {
    ((u32::from(a) * u32::from(b) + 127) / 255) as u8
}

#[derive(Default)]
struct Plane {
    main: Mask,
    copy: Mask,
    active: bool,
    copied: bool,
}
impl Plane {
    fn reset(&mut self) {
        self.active = false;
        self.copied = false;
    }
    fn prepare(&mut self, [w, h]: [usize; 2]) -> &mut Mask {
        if !self.active {
            self.main.reset(w, h);
            self.active = true;
        }
        &mut self.main
    }
    fn finalise(&mut self, n: usize) {
        if self.active {
            if self.copied {
                self.main.union(&self.copy);
            }
            if n > 1 {
                self.main.reduce(n);
            }
        }
    }
}
// The final radius and the intermediate radii of a punctuation mark
// are unioned. Otherwise coincident curves can cancel in the winding sum.
#[derive(Default)]
pub(super) struct Outline {
    planes: [Plane; 2],
    size: [usize; 2],
}
impl Outline {
    pub fn reset(&mut self, w: usize, h: usize) {
        self.size = [w, h];
        for p in &mut self.planes {
            p.reset();
        }
    }
    pub fn paint(
        &mut self,
        path: &Path,
        [x, y]: [f64; 2],
        scale: [f64; 2],
        spread: Spread,
        swept: bool,
        join: Option<&mut Mask>,
    ) -> Option<()> {
        let p = &mut self.planes[usize::from(swept)];
        let mask = p.prepare(self.size);
        if let Some(local) = join {
            mask.joined(local, path, x, y, scale)?;
        } else {
            mask.paint(path, x, y, scale)?;
        }
        if let Some((dx, dy)) = spread.last() {
            if !p.copied {
                p.copy.reset(self.size[0], self.size[1]);
                p.copied = true;
            }
            p.copy.paint(path, x + dx, y + dy, scale)?;
        }
        Some(())
    }
    pub fn reduce(&mut self, n: usize) {
        for p in &mut self.planes {
            p.finalise(n);
        }
    }
    pub fn masks(&self) -> [Option<&Mask>; 2] {
        self.planes.each_ref().map(|p| p.active.then_some(&p.main))
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn edges_shrink_the_inside_radius_only() {
        let widths = |mode| Style::new(mode, 255).widths(6., 1.);
        assert_eq!(widths(0), [13., 0.]);
        assert_eq!(widths(1), [7., 5.]);
        assert_eq!(widths(2), [0., 11.]);
        assert_eq!(widths(1 | 4), [7., 0.]);
        assert_eq!(widths(1 | 8), [0., 5.]);
        assert_eq!(widths(2 | 4), [0., 0.]);
    }
    #[test]
    fn clipped_and_whole_strokes_use_the_same_letter_coverage() {
        for alpha in [0, 64, 127, 255] {
            let complete = Style::new(1, alpha);
            let clipped = Style::new(1 | 8, alpha);
            let blue = [0, 0, 255, 0];
            for ink in 0..=255 {
                for band in [0, 32, 64, 128, 255] {
                    let colours = crate::runs::Ink::new([255, 0, 0, 0], blue, ink, [0, band]);
                    let a = complete.shade(0, colours).paint(colours.face);
                    let b = clipped.shade(0, colours).paint(colours.face);
                    assert_eq!(a[3], ink);
                    assert!(b[3] <= ink);
                    assert_eq!(mul(ink, a[2]), b[3]);
                    if b[3] != 0 {
                        assert_eq!(b[2], 255);
                    }
                }
            }
        }
    }
}
