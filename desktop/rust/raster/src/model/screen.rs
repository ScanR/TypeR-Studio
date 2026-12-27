//! Provide the detector's contrast pass on WebKit builds where a worker
//! canvas has no filter property. Blur the premultiplied detail before
//! compositing it over the model's pad colour. Both dark and light text
//! should end up dark relative to their neighbourhood.
use crate::styles::blend::{premultiply, straight};
type Rgba = [u8; 4];

fn small(input: &[Rgba], out: &mut [Rgba], w: usize, h: usize) {
    let mut buffer = vec![[0; 4]; w + 4];
    for y in 0..h {
        buffer[2..w + 2].copy_from_slice(&input[y * w..(y + 1) * w]);
        for (x, p) in buffer.windows(5).enumerate() {
            out[x * h + y] = std::array::from_fn(|k| {
                let a = |i: usize| u32::from(p[i][k]);
                ((a(0) + a(4) + 3 * (a(1) + a(3)) + 4 * a(2) + 6) / 12) as u8
            });
        }
    }
}
// The three 19-tap box averages of the 10 px blur can be computed
// with six additions per sample and a single rounding per axis.
fn wide(input: &[Rgba], out: &mut [Rgba], w: usize, h: usize) {
    const SIZE: usize = 19;
    const DIV: i32 = 19 * 19 * 19;
    let mut row = vec![[0i32; 4]; w + 6 * (SIZE - 1)];
    for y in 0..h {
        row.fill([0; 4]);
        for (dst, pixel) in row[3 * (SIZE - 1)..]
            .iter_mut()
            .zip(&input[y * w..(y + 1) * w])
        {
            *dst = pixel.map(i32::from);
        }
        let mut len = row.len();
        for _ in 0..3 {
            let mut sum = [0i32; 4];
            for v in &row[..SIZE - 1] {
                for k in 0..4 {
                    sum[k] += v[k];
                }
            }
            len -= SIZE - 1;
            for x in 0..len {
                let p = row[x];
                for (value, delta) in sum.iter_mut().zip(row[x + SIZE - 1]) {
                    *value += delta;
                }
                row[x] = sum;
                for (value, delta) in sum.iter_mut().zip(p) {
                    *value -= delta;
                }
            }
        }
        for (x, p) in row[27..27 + w].iter().enumerate() {
            out[x * h + y] = p.map(|v| ((v + DIV / 2) / DIV) as u8);
        }
    }
}
pub(super) fn contrast(pixels: &mut [Rgba], w: usize, h: usize, base: u8) {
    let mut tmp = vec![[0; 4]; pixels.len()];
    let mut bg = vec![[0; 4]; pixels.len()];
    for p in &mut *pixels {
        *p = premultiply(*p);
    }
    small(pixels, &mut tmp, w, h);
    small(&tmp, pixels, h, w);
    for p in &mut *pixels {
        let cover = (u32::from(base) * (255 - u32::from(p[3])) + 127) / 255;
        for v in &mut p[..3] {
            *v = v.saturating_add(cover as u8);
        }
        p[3] = 255;
    }
    wide(pixels, &mut tmp, w, h);
    wide(&tmp, &mut bg, h, w);
    for (p, blur) in pixels.iter_mut().zip(bg) {
        let distance = |q: Rgba| i32::from(q[0]) + 2 * i32::from(q[1]) + i32::from(q[2]);
        let delta = (distance(straight(blur)) - distance(*p)).abs();
        let gray = crate::pixels::byte(215. - 1.5 * f64::from(delta));
        *p = [gray, gray, gray, 255];
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn software_reference_step_response() {
        let mut row = vec![[0; 4]; 137];
        row[37..].fill([255; 4]);
        let mut dest = row.clone();
        small(&row, &mut dest, 137, 1);
        assert_eq!(
            dest[35..40].iter().map(|p| p[0]).collect::<Vec<_>>(),
            [21, 85, 170, 234, 255]
        );
        wide(&row, &mut dest, 137, 1);
        assert_eq!(
            dest[37..64].iter().map(|p| p[0]).collect::<Vec<_>>(),
            [
                133, 143, 153, 162, 172, 181, 190, 198, 206, 213, 219, 225, 230, 234, 238, 241,
                244, 247, 249, 251, 252, 253, 254, 254, 255, 255, 255
            ]
        );
    }
}
