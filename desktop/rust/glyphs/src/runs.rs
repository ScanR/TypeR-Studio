//! A run can change both font and colour. Resolve the winding rule
//! separately for each run, even for adjacent faces of the same colour.
//! Keep all outer strokes behind the letters, including an earlier run.
#[derive(Default)]
pub(super) struct Runs {
    layers: Vec<Pixel>,
    remaining: usize,
}
#[derive(Clone, Copy, Default)]
struct Pixel {
    rgb: [u8; 3],
    alpha: u8,
    outline: u8,
}
impl Pixel {
    fn add(&mut self, front: [u8; 4], alpha: u8, under: u8) {
        self.outline = self.outline.max(under);
        if alpha == 0 {
            return;
        }
        if alpha == 255 || self.alpha == 0 {
            self.rgb.copy_from_slice(&front[..3]);
            self.alpha = alpha;
            return;
        }
        let a = u32::from(alpha) * 255;
        let b = u32::from(self.alpha) * (255 - u32::from(alpha));
        for (dst, src) in self.rgb.iter_mut().zip(front) {
            *dst = ((u32::from(src) * a + u32::from(*dst) * b + (a + b) / 2) / (a + b)) as u8;
        }
        self.alpha = ((a + b + 127) / 255) as u8;
    }
}
impl Runs {
    pub fn prepare(&mut self, area: usize, start: bool) -> bool {
        if start {
            self.layers.clear();
            self.layers.resize(area, Pixel::default());
            self.remaining = 12 * 1024 * 1024;
        }
        if self.layers.len() != area || self.remaining < area {
            return false;
        }
        self.remaining -= area;
        true
    }
    pub fn join(&mut self, i: usize, front: [u8; 4], a: u8, under: u8) -> ([u8; 4], u8, u8) {
        let dst = &mut self.layers[i];
        dst.add(front, a, under);
        let [r, g, b] = dst.rgb;
        ([r, g, b, 0], dst.alpha, dst.outline)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn new_colour_covers_earlier_ink_while_all_outlines_stay_behind() {
        let mut runs = Runs::default();
        assert!(runs.prepare(20, true));
        assert_eq!(
            runs.join(4, [12, 12, 12, 0], 255, 70),
            ([12, 12, 12, 0], 255, 70)
        );
        assert_eq!(
            runs.join(4, [212, 0, 110, 0], 128, 255),
            ([112, 6, 61, 0], 255, 255)
        );
        assert_eq!(runs.join(4, [255; 4], 0, 0), ([112, 6, 61, 0], 255, 255));
        assert_eq!(runs.join(5, [255; 4], 0, 40), ([0; 4], 0, 40));
        assert!(runs.prepare(20, true));
        assert_eq!(runs.join(4, [100; 4], 124, 0), ([100, 100, 100, 0], 124, 0));
    }
}
