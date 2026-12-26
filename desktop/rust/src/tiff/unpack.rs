use super::directory::Order;
use anyhow::{Result, bail, ensure};

pub(super) fn decode(
    mut bytes: Vec<u8>,
    size: usize,
    compression: usize,
    w: usize,
    fill: usize,
) -> Result<Vec<u8>> {
    if compression == 1 {
        ensure!(bytes.len() == size, "DataError");
        return Ok(bytes);
    }
    ensure!(size <= 256 * 1024 * 1024, "NotSupportedError");
    let mut out = vec![0; size];
    match compression {
        4 => {
            let stride = w.div_ceil(8);
            let mut rows = out.chunks_exact_mut(stride);
            if fill == 2 {
                bytes.iter_mut().for_each(|v| *v = v.reverse_bits());
            }
            let ok = fax::decoder::decode_g4(
                bytes.into_iter(),
                w as u32,
                Some((size / stride) as u32),
                |runs| {
                    let Some(row) = rows.next() else {
                        return;
                    };
                    for (x, c) in fax::decoder::pels(runs, w as u32).enumerate() {
                        if c == fax::Color::Black {
                            row[x / 8] |= 128 >> (x % 8);
                        }
                    }
                },
            );
            ensure!(ok.is_some() && rows.len() == 0, "DataError");
        }
        5 => {
            use weezl::{BitOrder, LzwStatus, decode::Decoder};
            let mut decoder = Decoder::with_tiff_size_switch(BitOrder::Msb, 8);
            // Reserve a guard byte so an extra decoded pixel cannot look
            // like a complete strip just because the output buffer filled.
            out.push(0);
            let (mut read, mut written) = (0, 0);
            loop {
                let result = decoder.decode_bytes(&bytes[read..], &mut out[written..]);
                read += result.consumed_in;
                written += result.consumed_out;
                ensure!(written <= size, "DataError");
                match result.status {
                    Ok(LzwStatus::Done) => break,
                    Ok(LzwStatus::Ok) if result.consumed_in != 0 || result.consumed_out != 0 => {
                        continue;
                    }
                    _ => bail!("DataError"),
                }
            }
            ensure!(written == size, "DataError");
            out.truncate(size);
        }
        8 | 32946 => {
            let got = libdeflater::Decompressor::new().zlib_decompress(&bytes, &mut out);
            ensure!(got.is_ok_and(|n| n == size), "DataError");
        }
        32773 => {
            ensure!(
                typer_engine::packbits::unpack(&bytes, &mut out).is_some(),
                "DataError"
            );
        }
        _ => bail!("NotSupportedError"),
    }
    Ok(out)
}

pub(super) fn reverse_prediction(
    raw: &mut [u8],
    stride: usize,
    channels: usize,
    depth: usize,
    order: Order,
) {
    for row in raw.chunks_exact_mut(stride) {
        if depth == 8 {
            for x in channels..row.len() {
                row[x] = row[x].wrapping_add(row[x - channels]);
            }
        } else {
            for x in (2 * channels..row.len()).step_by(2) {
                let value = order
                    .short(&row[x..])
                    .wrapping_add(order.short(&row[x - 2 * channels..]));
                let value = if order.0 {
                    value.to_le_bytes()
                } else {
                    value.to_be_bytes()
                };
                row[x..x + 2].copy_from_slice(&value);
            }
        }
    }
}
#[cfg(test)]
mod tests {
    #[test]
    fn lzw_requires_the_exact_strip_and_a_terminator() {
        let data = [128u8, 0, 0, 32, 32, 24, 16, 11, 1];
        assert_eq!(
            super::decode(data.to_vec(), 6, 5, 3, 1).unwrap(),
            [0, 1, 2, 3, 4, 5]
        );
        for len in [0, 1, 2, 5, 7, 30] {
            assert!(super::decode(data.to_vec(), len, 5, 3, 1).is_err());
        }
        for n in 0..data.len() {
            assert!(super::decode(data[..n].to_vec(), 6, 5, 3, 1).is_err());
        }
    }
}
