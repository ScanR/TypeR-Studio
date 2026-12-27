//! The CFF top dictionary sometimes records a deeper descender than
//! the SFNT head. Read the FontBBox tuple directly, including BCD reals.
use super::short;

fn index(d: &[u8], start: usize) -> Option<(usize, &[u8])> {
    let n = usize::from(short(d, start)?);
    if n == 0 {
        return Some((start + 2, &[]));
    }
    let unit = usize::from(*d.get(start + 2)?);
    if !(1..=4).contains(&unit) {
        return None;
    }
    let base = start + 3 + unit * (n + 1) - 1;
    let offset = |item: usize| {
        let p = start + 3 + item * unit;
        d.get(p..p + unit)?.iter().try_fold(0usize, |x, b| {
            x.checked_mul(256)?.checked_add(usize::from(*b))
        })
    };
    let end = base.checked_add(offset(n)?)?;
    let b = base.checked_add(offset(0)?)?;
    let e = base.checked_add(offset(1)?)?;
    if b <= base || e > end || end > d.len() {
        return None;
    }
    Some((end, d.get(b..e)?))
}
fn real(data: &mut &[u8]) -> Option<f64> {
    let mut text = String::new();
    while text.len() < 80 {
        let (&b, tail) = data.split_first()?;
        *data = tail;
        for v in [b >> 4, b & 15] {
            match v {
                0..=9 => text.push(char::from(b'0' + v)),
                10 => text.push('.'),
                11 => text.push('E'),
                12 => text.push_str("E-"),
                14 => text.push('-'),
                15 => return text.parse::<f64>().ok().filter(|x| x.is_finite()),
                _ => return None,
            }
        }
    }
    None
}
fn number(op: u8, rem: &mut &[u8]) -> Option<f64> {
    let byte = |data: &mut &[u8]| {
        let (&first, rest) = data.split_first()?;
        *data = rest;
        Some(first)
    };
    Some(match op {
        28 => f64::from(i16::from_be_bytes([byte(rem)?, byte(rem)?])),
        29 => f64::from(i32::from_be_bytes([
            byte(rem)?,
            byte(rem)?,
            byte(rem)?,
            byte(rem)?,
        ])),
        30 => real(rem)?,
        32..=246 => f64::from(op) - 139.,
        247..=250 => f64::from(op - 247) * 256. + f64::from(byte(rem)?) + 108.,
        251..=254 => -f64::from(op - 251) * 256. - f64::from(byte(rem)?) - 108.,
        _ => return None,
    })
}
pub(super) fn bottom(data: &[u8]) -> Option<f64> {
    if data.first() != Some(&1) {
        return None;
    }
    let (to, _) = index(data, usize::from(*data.get(2)?))?;
    let (_, mut dict) = index(data, to)?;
    let mut stack = [0.; 4];
    let mut count = 0usize;
    while let Some((&op, rest)) = dict.split_first() {
        dict = rest;
        if op == 5 {
            return (count >= 4).then(|| stack[(count - 3) & 3]);
        }
        if op <= 21 {
            if op == 12 {
                dict = dict.get(1..)?;
            }
            count = 0;
        } else {
            stack[count & 3] = number(op, &mut dict)?;
            count += 1;
        }
    }
    None
}
#[cfg(test)]
mod tests {
    #[test]
    fn rejects_truncated_dicts() {
        // FontBBox [0, -21.5, 107, 108].
        let cff = [
            1, 0, 4, 1, 0, 1, 1, 1, 2, b'X', 0, 1, 1, 1, 10, 139, 30, 0xe2, 0x1a, 0x5f, 246, 247,
            0, 5,
        ];
        assert_eq!(super::bottom(&cff), Some(-21.5));
        for n in 0..cff.len() {
            assert_eq!(super::bottom(&cff[..n]), None);
        }
    }
}
