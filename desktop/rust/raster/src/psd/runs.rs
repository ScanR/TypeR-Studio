//! PackBits bands reuse the interleaver's output area until all planes
//! are complete. A PSB row length is four bytes, a PSD length is two.
//! No address, allocation size or slice is taken from the file unchecked.
use super::{BLOCK, TILE};

fn lengths(input: &[u8], large: bool) -> impl Iterator<Item = usize> + '_ {
    input
        .chunks_exact(if large { 4 } else { 2 })
        .map(move |row| {
            if large {
                u32::from_be_bytes(row.try_into().unwrap()) as usize
            } else {
                u16::from_be_bytes(row.try_into().unwrap()) as usize
            }
        })
}

fn header(rows: usize, large: bool) -> Option<usize> {
    (1..=TILE / 2)
        .contains(&rows)
        .then(|| rows * if large { 4 } else { 2 })
}
#[unsafe(no_mangle)]
pub extern "C" fn psd_run_bytes(rows: usize, large: bool) -> usize {
    let Some(table) = header(rows, large) else {
        return 0;
    };
    BLOCK.with_borrow(|block| {
        let input = &block[TILE * 4..];
        lengths(&input[..table], large)
            .try_fold(0_usize, |sum, n| sum.checked_add(n))
            .filter(|&n| n <= input.len() - table)
            .unwrap_or(0)
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn psd_runs(
    plane: usize,
    width: usize,
    rows: usize,
    large: bool,
    bytes: usize,
) -> bool {
    let Some(table) = header(rows, large) else {
        return false;
    };
    if plane >= 4 || width == 0 || width > TILE / rows || bytes > TILE * 4 - table {
        return false;
    }
    BLOCK.with_borrow_mut(|block| {
        let (output, input) = block.split_at_mut(TILE * 4);
        let counts = lengths(&input[..table], large);
        let mut data = &input[table..table + bytes];
        let dest = &mut output[plane * TILE..plane * TILE + width * rows];
        for (row, n) in dest.chunks_exact_mut(width).zip(counts) {
            let Some((packed, rest)) = data.split_at_checked(n) else {
                return false;
            };
            if typer_channels::unpack(packed, row).is_none() {
                return false;
            }
            data = rest;
        }
        data.is_empty()
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn tables_and_rows_stay_inside_the_recycled_tile() {
        for large in [false, true] {
            let table = if large { 8 } else { 4 };
            BLOCK.with_borrow_mut(|block| {
                block.fill(0x33);
                let tmp = &mut block[TILE * 4..];
                tmp[..table].fill(0);
                tmp[table / 2 - 1] = 3;
                tmp[table - 1] = 5;
                tmp[table..table + 8].copy_from_slice(&[128, 253, 17, 3, 44, 55, 66, 77]);
            });
            assert_eq!(psd_run_bytes(2, large), 8);
            for plane in 0..4 {
                assert!(psd_runs(plane, 4, 2, large, 8));
                BLOCK.with_borrow(|b| {
                    assert_eq!(
                        &b[TILE * plane..TILE * plane + 9],
                        &[17, 17, 17, 17, 44, 55, 66, 77, 0x33]
                    );
                });
            }
            assert!(!psd_runs(4, 4, 2, large, 8));
            assert!(!psd_runs(0, 0, 2, large, 8));
            assert!(!psd_runs(0, 4, 0, large, 8));
            assert!(!psd_runs(0, 4, 2, large, 7));
            assert!(!psd_runs(0, 4, 2, large, 9));
            assert!(!psd_runs(0, 3, 2, large, 8));
            assert!(!psd_runs(0, 5, 2, large, 8));
            assert!(!psd_runs(0, TILE, 2, large, 8));
            assert!(!psd_runs(0, 4, 2, large, usize::MAX));
            assert_eq!(psd_run_bytes(TILE + 1, large), 0);
            BLOCK.with_borrow_mut(|block| block[TILE * 4..].fill(255));
            assert_eq!(psd_run_bytes(20, large), 0);
        }
    }
}
