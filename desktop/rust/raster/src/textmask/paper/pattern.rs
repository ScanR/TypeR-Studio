use super::{Sample, TOLERANCE, Window};

// A long non-paper component close to the letters may be the outline
// of their balloon. Do not fit the colour of the paper to that outline.
impl Window {
    pub(super) fn lines(&self, near: &mut [Sample], median: [u8; 3]) {
        let mut map = vec![u32::MAX; self.w * self.h];
        let mut any = false;
        for (i, p) in near.iter().enumerate() {
            if p.colour
                .iter()
                .zip(median)
                .any(|(&a, b)| a.abs_diff(b) > TOLERANCE as u8)
            {
                map[p.index] = i as u32;
                any = true;
            }
        }
        if !any {
            return;
        }
        let mut piece = Vec::new();
        let mut lined = 0;
        for s in 0..near.len() {
            let at = near[s].index;
            if map[at] == u32::MAX {
                continue;
            }
            piece.clear();
            piece.push(s);
            map[at] = u32::MAX;
            let mut k = 0;
            while k < piece.len() {
                let i = near[piece[k]].index;
                k += 1;
                self.around(i, |j| {
                    if map[j] != u32::MAX {
                        piece.push(map[j] as usize);
                        map[j] = u32::MAX;
                    }
                });
            }
            if piece.len() >= 4 * self.band {
                for &j in &piece {
                    near[j].line = true;
                }
                lined += piece.len();
            }
        }
        if lined * 2 > near.len() {
            for p in near {
                p.line = false;
            }
        }
    }

    // Only the small, disconnected specks participate in the period
    // test. Two perpendicular repeats are required on a tilted screen.
    pub(super) fn has_tone(&self, samples: &[Sample], band: usize) -> bool {
        if samples
            .iter()
            .filter(|p| !p.keep && !p.line)
            .take(8)
            .count()
            < 8
        {
            return false;
        }
        let mut marks = vec![0u32; self.w * self.h];
        for p in samples.iter().filter(|p| !p.keep && !p.line) {
            marks[p.index] = 1;
        }
        let max_size = 9.max((band * band + 2) / 4);
        let mut dots = 0u32;
        let mut pixels = 0usize;
        let mut piece = Vec::new();
        for p in samples {
            if marks[p.index] != 1 {
                continue;
            }
            piece.clear();
            piece.push(p.index);
            marks[p.index] = 0;
            let mut k = 0;
            while k < piece.len() {
                let i = piece[k];
                k += 1;
                self.around(i, |j| {
                    if marks[j] == 1 {
                        marks[j] = 0;
                        piece.push(j);
                    }
                });
            }
            if piece.len() > max_size {
                continue;
            }
            dots += 1;
            pixels += piece.len();
            for &i in &piece {
                marks[i] = dots + 1;
            }
        }
        let count = samples.len() as f64;
        if dots < 8 || (pixels as f64) < count * 0.015 {
            return false;
        }
        let need =
            6.max((pixels as f64 * 0.18f64.max(pixels as f64 / count + 0.09)).ceil() as usize);
        let spots: Vec<_> = samples
            .iter()
            .filter(|p| marks[p.index] > 1)
            .map(|p| (p.index, p.index % self.w))
            .collect();
        let repeats = |dx: isize, dy: usize| {
            let mut pairs = 0;
            for &(i, x) in &spots {
                let Some(u) = x.checked_add_signed(dx) else {
                    continue;
                };
                if u >= self.w {
                    continue;
                }
                let at = i - x + u + dy * self.w;
                if at < marks.len() && marks[at] > 1 && marks[at] != marks[i] {
                    pairs += 1;
                    if pairs >= need {
                        return true;
                    }
                }
            }
            false
        };
        for step in 3..=16.min(band + 2) {
            if repeats(step as isize, 0) || repeats(0, step) {
                return true;
            }
        }
        for dx in 2..=8.min(band + 2) {
            for dy in 1..=dx {
                if repeats(dx as isize, dy) && repeats(-(dy as isize), dx) {
                    return true;
                }
                if dy < dx && repeats(-(dx as isize), dy) && repeats(dy as isize, dx) {
                    return true;
                }
            }
        }
        false
    }
}
