//! Resolve the winding rule separately for each run. Its colour may
//! change in either the glyph or the outline. Keep the two outline
//! planes independent until all letters are painted.
type Rgba = [u8; 4];

#[derive(Default)]
pub(super) struct Runs {
    layers: Vec<Ink>,
    remaining: usize,
}

#[derive(Clone, Copy, Default, PartialEq, Debug)]
pub(super) struct Ink {
    pub face: Rgba,
    pub outside: Rgba,
    pub inside: Rgba,
}
impl Ink {
    #[inline]
    pub fn new(mut front: Rgba, back: Rgba, a: u8, [outside, inside]: [u8; 2]) -> Self {
        front[3] = a;
        let [r, g, b, _] = back;
        Self {
            face: front,
            outside: [r, g, b, outside],
            inside: [r, g, b, inside],
        }
    }
    fn add(&mut self, ink: Self) {
        over(&mut self.face, ink.face, false);
        over(&mut self.outside, ink.outside, true);
        over(&mut self.inside, ink.inside, true);
    }
}
#[inline]
fn over(dst: &mut Rgba, front: Rgba, outline: bool) {
    let alpha = front[3];
    if alpha == 0 {
        return;
    }
    if alpha == 255 || dst[3] == 0 {
        *dst = front;
        return;
    }
    let a = u32::from(alpha) * 255;
    let b = u32::from(dst[3]) * (255 - u32::from(alpha));
    for (d, src) in dst[..3].iter_mut().zip(front) {
        *d = ((u32::from(src) * a + u32::from(*d) * b + (a + b) / 2) / (a + b)) as u8;
    }
    // A stroke belongs to the whole layer. Do not double its coverage
    // where adjacent runs of text meet.
    dst[3] = if outline {
        dst[3].max(alpha)
    } else {
        ((a + b + 127) / 255) as u8
    };
}
impl Runs {
    pub fn prepare(&mut self, area: usize, start: bool) -> bool {
        if start {
            self.layers.clear();
            self.layers.resize(area, Ink::default());
            self.remaining = 12 * 1024 * 1024;
        }
        if self.layers.len() != area || self.remaining < area {
            return false;
        }
        self.remaining -= area;
        true
    }
    #[inline]
    pub fn join(&mut self, i: usize, front: Ink) -> Ink {
        let dst = &mut self.layers[i];
        dst.add(front);
        *dst
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn new_colour_covers_earlier_ink_while_all_outlines_stay_behind() {
        let mut runs = Runs::default();
        assert!(runs.prepare(20, true));
        let blue = [0, 0, 255, 0];
        let first = Ink::new([12, 12, 12, 0], blue, 255, [70, 180]);
        assert_eq!(runs.join(4, first), first);
        let other = Ink::new([212, 0, 110, 0], [255, 0, 0, 0], 128, [255, 0]);
        let both = Ink {
            face: [112, 6, 61, 255],
            outside: [255, 0, 0, 255],
            inside: [0, 0, 255, 180],
        };
        assert_eq!(runs.join(4, other), both);
        assert_eq!(runs.join(4, Ink::default()), both);
        assert_eq!(
            runs.join(5, Ink::new([0; 4], blue, 0, [40, 0])).outside,
            [0, 0, 255, 40]
        );
        assert!(runs.prepare(20, true));
        assert_eq!(runs.join(4, first), first);
    }
}
