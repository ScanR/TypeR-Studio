use super::super::pyramid;
use super::{
    Image,
    ink::{luma, median, percentile},
};

impl Image {
    // Prove the outside paper can be extended by predicting a held-out
    // ring. A border or a detailed drawing should remain visible.
    pub fn background(&self, wall: &[f32], edge: f64, cover: &[u8]) -> Option<Vec<[u8; 3]>> {
        let (w, h) = (self.w, self.h);
        let mut detail = Vec::new();
        for y in 1..h - 1 {
            for x in (1..w - 1).step_by(2) {
                let i = y * w + x;
                let d = f64::from(wall[i]);
                if d >= edge + 4. && d <= edge + 16. && cover[i] == 0 {
                    detail.push(
                        (4. * self.lum(i)
                            - self.lum(i - 1)
                            - self.lum(i + 1)
                            - self.lum(i - w)
                            - self.lum(i + w))
                        .abs(),
                    );
                }
            }
        }
        if detail.len() <= 60
            || percentile(&mut detail, 0.75) > 20.
            || percentile(&mut detail, 0.9) > 45.
        {
            return None;
        }
        detail.clear();
        for i in (0..w * h).step_by(3) {
            if cover[i] == 0 && f64::from(wall[i]) <= edge + 20. {
                detail.push(self.lum(i));
            }
        }
        let tone = median(&mut detail);
        let mut rgb = vec![[0f32; 3]; w * h];
        let mut known = vec![0; w * h];
        for i in 0..w * h {
            if cover[i] != 0 || f64::from(wall[i]) > edge + 20. || (self.lum(i) - tone).abs() > 28.
            {
                continue;
            }
            known[i] = 1;
            rgb[i] = std::array::from_fn(|c| f32::from(self.rgba[i][c]));
        }
        let mut test = known.clone();
        for (v, &d) in test.iter_mut().zip(wall) {
            if f64::from(d) < edge + 11. {
                *v = 0;
            }
        }
        let mut guess = rgb.clone();
        pyramid::fill(w, h, &test, &mut guess);
        detail.clear();
        for i in (0..w * h).step_by(2) {
            let d = f64::from(wall[i]);
            if cover[i] == 0 && d >= edge + 4. && d < edge + 11. {
                detail.push((luma(guess[i].map(f64::from)) - self.lum(i)).abs());
            }
        }
        if detail.len() <= 60 || median(&mut detail) > 2.5 || percentile(&mut detail, 0.9) > 15. {
            return None;
        }
        drop(guess);
        pyramid::fill(w, h, &known, &mut rgb);
        Some(
            rgb.iter()
                .zip(cover)
                .map(|(color, &v)| {
                    if v != 0 {
                        color.map(|x| x.round_ties_even() as u8)
                    } else {
                        [0; 3]
                    }
                })
                .collect(),
        )
    }
}
