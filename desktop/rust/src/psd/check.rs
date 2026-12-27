//! Validate an unchanged PSD before copying it in a batch. For raw data a
//! bounded range suffices. For PackBits, walk the control bytes in each
//! row without allocating, uploading or converting a bitmap. Any unusual
//! layout goes back through the normal editable document reader.
use anyhow::{Context, Result, bail, ensure};
use std::io::{Read, Seek, SeekFrom};

#[derive(Clone, Copy, Debug, Default)]
pub(super) struct Size {
    row: usize,
    rows: usize,
}
impl Size {
    pub fn from_record(entry: &[u8], unit: usize) -> Result<Self> {
        let mut flags = [0i32; 4];
        for (out, v) in flags.iter_mut().zip(entry.as_chunks::<4>().0) {
            *out = i32::from_be_bytes(*v);
        }
        let [top, left, bottom, right] = flags;
        let width = (i64::from(right) - i64::from(left)).try_into()?;
        let height = (i64::from(bottom) - i64::from(top)).try_into()?;
        Self::new(width, height, 1, unit)
    }
    pub fn from_header(header: &[u8]) -> Result<Self> {
        let n = u16::from_be_bytes(header[12..14].try_into()?) as usize;
        let h = u32::from_be_bytes(header[14..18].try_into()?) as usize;
        let w = u32::from_be_bytes(header[18..22].try_into()?) as usize;
        let unit = usize::from(header[23]) / 8;
        let base = usize::from(header[25]);
        ensure!(
            (base..=base + 1).contains(&n) && w > 0 && h > 0,
            "NotSupportedError"
        );
        Self::new(w, h, n, unit)
    }
    fn new(w: usize, h: usize, n: usize, unit: usize) -> Result<Self> {
        ensure!(
            w <= 300000
                && h <= 300000
                && w * h <= 32 * 1024 * 1024
                && n <= 4
                && (1..=4).contains(&unit),
            "NotSupportedError"
        );
        ensure!(w * h * n * unit <= 128 * 1024 * 1024, "NotSupportedError");
        Ok(Self {
            row: w * unit,
            rows: h * n,
        })
    }
    pub fn check(&self, input: &mut (impl Read + Seek), wide: bool, len: u64) -> Result<()> {
        let mut field = [0; 2];
        input.read_exact(&mut field)?;
        let bytes = usize::try_from(len)?.checked_sub(2).context("DataError")?;
        match u16::from_be_bytes(field) {
            0 => {
                ensure!(self.rows * self.row == bytes, "DataError");
                input.seek(SeekFrom::Current(bytes as i64))?;
            }
            1 => {
                let word = if wide { 4 } else { 2 };
                let meta = self.rows * word;
                ensure!(meta <= bytes, "DataError");
                let mut table = vec![0; meta];
                input.read_exact(&mut table)?;
                let mut left = bytes - meta;
                let mut line = Vec::new();
                for slice in table.chunks_exact(word) {
                    let size = slice.iter().fold(0usize, |x, &v| x * 256 + v as usize);
                    ensure!(
                        size <= self.row * 2 + 128 && size <= left,
                        "NotSupportedError"
                    );
                    line.resize(size, 0);
                    input.read_exact(&mut line)?;
                    ensure!(check_row(&line, self.row), "DataError");
                    left -= size;
                }
                ensure!(left == 0, "DataError");
            }
            _ => bail!("NotSupportedError"),
        }
        Ok(())
    }
}
fn check_row(mut data: &[u8], mut pixels: usize) -> bool {
    while let Some((&n, rest)) = data.split_first() {
        let (encoded, decoded) = match usize::from(n) {
            128 => (0, 0),
            n if n < 128 => (n + 1, n + 1),
            n => (1, 257 - n),
        };
        if encoded > rest.len() || decoded > pixels {
            return false;
        }
        data = &rest[encoded..];
        pixels -= decoded;
    }
    pixels == 0
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;
    #[test]
    fn exact_framing_for_raw_and_rle_8_and_16_bit_files() {
        for wide in [false, true] {
            let size = Size::new(4, 2, 1, 2).unwrap();
            let raw = vec![0; 18];
            let mut rle = vec![0, 1];
            for n in [2u32, 10] {
                rle.extend_from_slice(&n.to_be_bytes()[if wide { 0 } else { 2 }..]);
            }
            rle.extend_from_slice(&[249, 255, 128, 7, 0, 1, 2, 3, 4, 5, 6, 7]);
            for data in [raw, rle] {
                let mut cursor = Cursor::new(&data);
                size.check(&mut cursor, wide, data.len() as u64).unwrap();
                assert_eq!(cursor.position(), data.len() as u64);
                for n in 0..data.len() {
                    assert!(
                        size.check(&mut Cursor::new(&data[..n]), wide, n as u64)
                            .is_err()
                    );
                }
            }
        }
        assert!(!check_row(&[254, 33, 3, 4], 7));
        assert!(!check_row(&[253, 33], 3));
        assert!(!check_row(&[255], 2));
    }
}
