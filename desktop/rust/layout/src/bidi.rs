//! The editor stores text offsets in UTF-16. Keep every combining mark
//! and second surrogate paired with the character before it. The original
//! browser classifies Unicode and supplies shaped widths from its fonts.
const LEFT: u8 = 1;
const RIGHT: u8 = 2;
const NUMBER: u8 = 3;
const CARRIED: u8 = 4;
const SPACE: u8 = 16;
const JOIN: u8 = 32;
const START: u8 = 64;

pub fn levels(kinds: &[u8], rtl: bool) -> Vec<u8> {
    let base = if rtl { RIGHT } else { LEFT };
    let mut strong = base;
    let mut resolved = Vec::with_capacity(kinds.len());
    for x in kinds {
        let k = match x & 7 {
            CARRIED => resolved.last().copied().unwrap_or(0),
            NUMBER if strong == LEFT => LEFT,
            NUMBER => NUMBER,
            v @ (LEFT | RIGHT) => {
                strong = v;
                v
            }
            _ => 0,
        };
        resolved.push(k);
    }
    let level = |v| match v {
        RIGHT => 1,
        NUMBER => 2,
        LEFT if rtl => 2,
        _ => 0,
    };
    let side = |v| if v == NUMBER { RIGHT } else { v };
    let mut prev = base;
    let mut i = 0;
    while i < resolved.len() {
        if resolved[i] != 0 {
            prev = side(resolved[i]);
            resolved[i] = level(resolved[i]);
            i += 1;
        } else {
            let start = i;
            while i < resolved.len() && resolved[i] == 0 {
                i += 1;
            }
            let after = side(resolved.get(i).copied().unwrap_or(base));
            let neutral = if prev == after {
                level(prev)
            } else {
                u8::from(rtl)
            };
            resolved[start..i].fill(neutral);
        }
    }
    resolved
}
pub fn order(levels: &[u8]) -> Vec<u32> {
    let mut order: Vec<u32> = (0..levels.len() as u32).collect();
    let high = levels.iter().copied().max().unwrap_or(0);
    let low = levels
        .iter()
        .copied()
        .filter(|v| v % 2 == 1)
        .min()
        .unwrap_or(if high % 2 == 1 {
            high
        } else {
            high.saturating_sub(1)
        })
        .max(1);
    for level in (low..=high).rev() {
        let mut i = 0;
        while i < order.len() {
            if levels[order[i] as usize] < level {
                i += 1;
                continue;
            }
            let start = i;
            while i < order.len() && levels[order[i] as usize] >= level {
                i += 1;
            }
            order[start..i].reverse();
        }
    }
    order
}
struct Letter {
    from: usize,
    to: usize,
    level: u8,
    width: f64,
}
pub fn boxes(
    kinds: &[u8],
    rtl: bool,
    mut x: f64,
    extent: f64,
    measure: impl Fn(usize, usize, u32) -> f64,
) -> Vec<f64> {
    let runs = levels(kinds, rtl);
    let mut letters = Vec::new();
    let mut cursor = 0;
    while cursor < kinds.len() {
        let from = cursor;
        cursor += 1;
        while cursor < kinds.len() && kinds[cursor] & START == 0 {
            cursor += 1;
        }
        letters.push(Letter {
            from,
            to: cursor,
            level: runs[from],
            width: 0.,
        });
    }
    let joined = |k: usize| kinds.get(k).is_some_and(|v| v & JOIN != 0);
    let mut i = 0;
    while i < letters.len() {
        let mut j = i + 1;
        while j < letters.len() && letters[j].level == letters[i].level {
            j += 1;
        }
        let first = letters[i].from;
        let mut before = 0.;
        for l in &mut letters[i..j] {
            if l.level % 2 == 1 {
                let link = joined(l.from);
                let flags = u32::from(link && l.from > 0 && joined(l.from - 1))
                    | (u32::from(link && joined(l.to)) << 1);
                l.width = measure(l.from, l.to, flags);
            } else {
                let after = measure(first, l.to, 0);
                l.width = (after - before).max(0.);
                before = after;
            }
        }
        if letters[i].level % 2 == 1 {
            let mut k = i;
            while k < j {
                if kinds[letters[k].from] & SPACE != 0 {
                    k += 1;
                    continue;
                }
                let start = k;
                let mut sum = 0.;
                while k < j && kinds[letters[k].from] & SPACE == 0 {
                    sum += letters[k].width;
                    k += 1;
                }
                if k - start > 1 && sum > 0. {
                    let scale = measure(letters[start].from, letters[k - 1].to, 0) / sum;
                    for l in &mut letters[start..k] {
                        l.width *= scale;
                    }
                }
            }
        }
        i = j;
    }
    let total = letters.iter().map(|l| l.width).sum::<f64>();
    let scale = if total > 0. { extent / total } else { 0. };
    let levels: Vec<_> = letters.iter().map(|l| l.level).collect();
    let mut result = vec![0.; kinds.len() * 3];
    for index in order(&levels) {
        let l = &letters[index as usize];
        let right = x + l.width * scale;
        for i in l.from..l.to {
            result[i * 3..i * 3 + 3].copy_from_slice(&[x, right, f64::from(l.level % 2)]);
        }
        x = right;
    }
    result
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn neutral_run_follows_both_neighbors() {
        assert_eq!(
            levels(&[1, 0, 3, 2, 0, 3, 4, 0, 1], false),
            [0, 0, 0, 1, 1, 2, 2, 0, 0]
        );
        assert_eq!(
            order(&[0, 0, 0, 1, 1, 2, 2, 0, 0]),
            [0, 1, 2, 5, 6, 4, 3, 7, 8]
        );
        assert_eq!(order(&[2, 2, 2]), [0, 1, 2]);
    }
    #[test]
    fn second_utf16_unit_never_advances() {
        let c = boxes(
            &[RIGHT | START, CARRIED, RIGHT | START],
            true,
            0.,
            20.,
            |a, b, _| (b - a) as f64,
        );
        assert_eq!(&c[..3], &c[3..6]);
        assert_eq!(c[6], 0.);
        assert_eq!(c[1], 20.);
    }
}
