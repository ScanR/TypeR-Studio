//! Optional histogram matching for generated patches. A passing
//! interval is defined only by occupied bins in the source.
fn table(from: &[u32; 256], to: &[u32; 256]) -> [u8; 256] {
    let mut anchors = Vec::with_capacity(256);
    let mut t = 0;
    let mut dst = to[0];
    let mut src = 0;
    for (v, &count) in from.iter().enumerate() {
        if count == 0 {
            continue;
        }
        src += count;
        let at = 2 * src - count;
        while t < 255 && 2 * dst < at {
            t += 1;
            dst += to[t];
        }
        anchors.push((v as f64, t as f64));
    }
    let first = anchors[0];
    let last = *anchors.last().unwrap();
    let mut i = 0;
    std::array::from_fn(|v| {
        let x = v as f64;
        while i < anchors.len() - 1 && anchors[i].0 < x {
            i += 1;
        }
        if x <= first.0 || x >= last.0 {
            let (a, b) = if x <= first.0 { first } else { last };
            (x + b - a) as u8
        } else {
            let (x0, y0) = anchors[i - 1];
            let (x1, y1) = anchors[i];
            (y0 + (y1 - y0) * (x - x0) / (x1 - x0)).round_ties_even() as u8
        }
    })
}

/// The gap can be larger than the user's selection. It excludes
/// the retouched pixels from both histograms.
pub fn correct(data: &mut [u8], page: &[u8], gap: &[u8]) -> bool {
    if data.len() != page.len()
        || data.len() != gap.len()
        || !data.len().is_multiple_of(4)
        || data.len() > 64 * 1024 * 1024
    {
        return false;
    }
    let mut from = [[0u32; 256]; 3];
    let mut to = [[0u32; 256]; 3];
    let mut total = 0;
    for ((a, b), m) in data
        .as_chunks::<4>()
        .0
        .iter()
        .zip(page.as_chunks::<4>().0)
        .zip(gap.as_chunks::<4>().0)
    {
        if m[3] != 0 {
            continue;
        }
        for k in 0..3 {
            from[k][a[k] as usize] += 1;
            to[k][b[k] as usize] += 1;
        }
        total += 1;
    }
    if total < 500 {
        return true;
    }
    let [r, g, b] = std::array::from_fn(|k| table(&from[k], &to[k]));
    for p in data.as_chunks_mut::<4>().0 {
        p[0] = r[p[0] as usize];
        p[1] = g[p[1] as usize];
        p[2] = b[p[2] as usize];
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn empty_bins_are_interpolated_with_even_rounding() {
        let mut src = [0; 256];
        let mut dst = [0; 256];
        src[50] = 270;
        src[54] = 270;
        dst[40] = 270;
        dst[42] = 270;
        let map = table(&src, &dst);
        assert_eq!(&map[49..56], &[39, 40, 40, 41, 42, 42, 43]);
    }
    #[test]
    fn need_enough_unmasked_samples() {
        let page = [255; 2000];
        let mut data = [101; 2000];
        let mut mask = [0; 2000];
        mask[3] = 1;
        assert!(correct(&mut data, &page, &mask));
        assert_eq!(data, [101; 2000]);
        mask[3] = 0;
        assert!(correct(&mut data, &page, &mask));
        assert_eq!(&data[0..4], &[255, 255, 255, 101]);
    }
}
