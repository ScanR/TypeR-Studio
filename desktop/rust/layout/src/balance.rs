//! Choose the most balanced breaks for a requested number of lines.
//! States only span reachable gaps. Measure a fragment once even if it
//! could fit at many heights in a bubble. Ties prefer earlier breaks.

pub fn balance(n: usize, targets: &[f64], width: impl Fn(usize, usize) -> f64) -> Option<Vec<u32>> {
    let rows = targets.len();
    if rows < 2 || rows > n || n > 65_536 || !targets.iter().all(|v| v.is_finite()) {
        return None;
    }
    if rows == n {
        return Some((1..n as u32).collect());
    }
    let choices = n - rows + 1;
    if choices.checked_mul(rows)? > 4_194_304 {
        return None;
    }
    let slots = choices.checked_mul(n)?;
    // Large passages with very few lines need no complete pair matrix.
    let mut memo = if rows > 3 && slots <= 4_194_304 {
        vec![f64::NAN; slots]
    } else {
        Vec::new()
    };
    let mut current = vec![0.; choices];
    let mut rest = vec![0.; choices];
    let mut cuts = vec![0_u32; (rows - 1) * choices];
    for line in (0..rows).rev() {
        let positions = if line == 0 { 1 } else { choices };
        for pos in 0..positions {
            let from = pos + line;
            if line + 1 == rows {
                let miss = width(from, n) - targets[line];
                current[pos] = miss * miss;
                continue;
            }
            let mut best = f64::INFINITY;
            let mut choice = 0;
            for (next, &remainder) in rest.iter().enumerate().skip(pos) {
                if remainder >= best {
                    continue;
                }
                let to = next + line + 1;
                let measured = if !memo.is_empty() {
                    let at = from * choices + next - pos;
                    let value = &mut memo[at];
                    if value.is_nan() {
                        *value = width(from, to);
                    }
                    *value
                } else {
                    width(from, to)
                };
                let error = measured - targets[line];
                let cost = error * error + remainder;
                if cost < best {
                    best = cost;
                    choice = to;
                }
            }
            if choice == 0 {
                return None;
            }
            current[pos] = best;
            cuts[line * choices + pos] = choice as u32;
        }
        std::mem::swap(&mut current, &mut rest);
    }
    let mut result = Vec::with_capacity(rows - 1);
    let mut pos = 0;
    for line in 0..rows - 1 {
        let next = cuts[line * choices + pos];
        result.push(next);
        pos = (next as usize).checked_sub(line + 1)?;
    }
    Some(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{cell::RefCell, collections::HashSet};
    #[test]
    fn each_pair_is_shaped_once() {
        let seen = RefCell::new(HashSet::new());
        let cuts = balance(42, &[7.; 6], |a, b| {
            assert!(seen.borrow_mut().insert((a, b)));
            (b - a) as f64
        })
        .unwrap();
        assert_eq!(cuts, [7, 14, 21, 28, 35]);
        assert!(seen.borrow().len() <= 42 * 43 / 2);
    }
    #[test]
    fn stable_first_minimum_and_full_count() {
        assert_eq!(balance(5, &[2.5; 2], |a, b| (b - a) as f64).unwrap(), [2]);
        assert_eq!(
            balance(500, &[1.; 500], |_, _| panic!()).unwrap().len(),
            499
        );
    }
}
