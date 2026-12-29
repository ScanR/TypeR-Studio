//! Sequence alignment for SFX editing. Prefer keeping the longest common
//! subsequence, then reuse the places of deleted letters for replacements.
pub fn align(before: &[f64], after: &[f64]) -> Vec<f64> {
    let n = before.len();
    let m = after.len();
    let mut table = vec![0u8; (n + 1) * (m + 1)];
    for i in (0..n).rev() {
        let row = i * (m + 1);
        for j in (0..m).rev() {
            let k = row + j;
            table[k] = if before[i] == after[j] {
                1 + table[k + m + 2]
            } else {
                table[k + m + 1].max(table[k + 1])
            };
        }
    }
    let mut output = Vec::with_capacity(m);
    let mut i = 0;
    let mut free = 0;
    for (j, &glyph) in after.iter().enumerate() {
        while i < n && before[i] != glyph {
            let k = i * (m + 1) + j;
            if table[k + m + 1] < table[k + 1] {
                break;
            }
            i += 1;
        }
        if i < n && before[i] == glyph {
            output.push(i as f64);
            i += 1;
            free = i;
        } else if free < i {
            output.push(free as f64);
            free += 1;
        } else {
            output.push(-1.);
        }
    }
    output
}

// A channel per control means a size adjustment never moves the other
// letters. Preserve the integer wrap and the seed used by existing PSDs.
pub fn chance(seed: u32, key: u32, channel: u32) -> f64 {
    let mut h = seed
        .wrapping_mul(374761393)
        .wrapping_add(key.wrapping_mul(668265263))
        .wrapping_add(channel.wrapping_mul(2246822519));
    h = (h ^ (h >> 15)).wrapping_mul(2246822507);
    h = (h ^ (h >> 13)).wrapping_mul(3266489909);
    h ^= h >> 16;
    (f64::from(h) / f64::from(u32::MAX)) * 2. - 1.
}
pub fn mesh(seed: u32, key: u32, amount: f64) -> [f64; 18] {
    let draw = |channel, f| chance(seed, key, channel) * f * amount;
    let tall = draw(6, 0.45);
    let taper = draw(7, 0.3);
    let lean = draw(8, 0.28);
    let foot = draw(9, 0.22);
    let belly = draw(10, 0.22);
    let waist = draw(11, 0.16);
    let mut result = [0.; 18];
    for i in 0..3 {
        let side = i as f64 - 1.;
        result[2 * i] = lean - taper * side;
        result[2 * i + 1] = tall * side / 2.;
        result[6 + 2 * i] = belly * side + lean / 2.;
        result[7 + 2 * i] = waist;
        result[13 + 2 * i] = foot * side / 2.;
    }
    result
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn retyping_keeps_a_pose_and_frames_delimit_replacements() {
        assert_eq!(align(&[1., 2., 3.], &[1., 2., 2., 3.]), [0., 1., -1., 2.]);
        assert_eq!(align(&[1., 2., 3.], &[1., 7., 3.]), [0., 1., 2.]);
        assert_eq!(align(&[1., 1., 3.], &[1., 3., 5.]), [0., 2., -1.]);
        assert_eq!(align(&[1., 2., 3., 4.], &[9., 8.]), [0., 1.]);
    }
}
