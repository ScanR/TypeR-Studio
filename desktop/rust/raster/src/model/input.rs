//! Planar model input and masked image reconstruction.
pub(super) fn planar(rgba: &[[u8; 4]], mask: &[u8], out: &mut [f32]) -> bool {
    let n = rgba.len();
    let (r, rest) = out.split_at_mut(n);
    let (g, rest) = rest.split_at_mut(n);
    let (b, holes) = rest.split_at_mut(n);
    let mut grey = true;
    for (i, p) in rgba.iter().enumerate() {
        grey &= p[0] == p[1] && p[1] == p[2];
        r[i] = f32::from(p[0]) / 255.;
        g[i] = f32::from(p[1]) / 255.;
        b[i] = f32::from(p[2]) / 255.;
    }
    for (target, &v) in holes.iter_mut().zip(mask) {
        *target = if v != 0 { 1. } else { 0. };
    }
    grey
}
pub(super) fn restore(rgba: &mut [[u8; 4]], mask: &[u8], values: &[f32], grey: bool) {
    let n = rgba.len();
    for (i, (p, &marked)) in rgba.iter_mut().zip(mask).enumerate() {
        if marked != 0 {
            let channel = |j| (f64::from(values[j]) * 255. + 0.5) as u8;
            let [r, g, b] = [channel(i), channel(i + n), channel(i + 2 * n)];
            if grey {
                let l = (0.299 * f64::from(r) + 0.587 * f64::from(g) + 0.114 * f64::from(b) + 0.5)
                    as u8;
                *p = [l, l, l, 255];
            } else {
                *p = [r, g, b, 255];
            }
        }
        p[3] = 255;
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn single_rounding_for_normalized_bytes() {
        let mut out = vec![0.; 256 * 3];
        let mut input = (0..=255).map(|v| [v, v, v, 255]).collect::<Vec<_>>();
        assert!(planar(&input, &[], &mut out));
        for (i, &v) in out.iter().enumerate() {
            assert_eq!(v, (f64::from(i as u8) / 255.) as f32);
        }
        input.fill([0; 4]);
        restore(&mut input, &[1; 256], &out, true);
        for (i, &p) in input.iter().enumerate() {
            assert_eq!(p, [i as u8, i as u8, i as u8, 255]);
        }
    }
}
