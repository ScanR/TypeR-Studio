//! Write a local PSD from its metadata and channel references. All blocks
//! belong to an existing write lease. Closing, cancelling or losing the
//! page drops both the temporary file and every retained block.
use super::snapshot::Span;
use anyhow::{Context, Result, ensure};
use std::io::{BufWriter, Write};
use std::sync::atomic::{AtomicUsize, Ordering};
use typer_engine::packbits::template;

static RETAINED: AtomicUsize = AtomicUsize::new(0);
const MAX_HELD: usize = 256 * 1024 * 1024;
const MAX_PARTS: usize = 131072;

enum Part {
    Packed(Vec<u8>),
    Pinned(Span),
}
#[derive(Default)]
pub struct Parts {
    slots: Vec<Part>,
    held: usize,
}
impl Drop for Parts {
    fn drop(&mut self) {
        RETAINED.fetch_sub(self.held, Ordering::Relaxed);
    }
}

#[derive(Clone, Copy)]
enum Block<'a> {
    Bytes(&'a [u8]),
    Pinned(&'a Span),
}
impl Block<'_> {
    fn write(self, to: &mut impl Write) -> Result<()> {
        match self {
            Self::Bytes(data) => to.write_all(data)?,
            Self::Pinned(span) => span.copy_to(to)?,
        }
        Ok(())
    }
}

fn word(bytes: &[u8], index: usize) -> Result<usize> {
    let start = index * 4;
    let data = bytes.get(start..start + 4).context("DataError")?;
    Ok(u32::from_le_bytes(data.try_into()?) as usize)
}

impl Parts {
    // A receipt keeps the channel lengths and cropped bounds intact.
    // The top bit in the count marks two extra words, slot and byte size.
    pub fn hold(&mut self, data: Vec<u8>) -> Vec<u8> {
        let cap = data.capacity();
        if data.len() < 1024 || self.slots.len() >= MAX_PARTS || cap > MAX_HELD {
            return data;
        }
        if RETAINED.fetch_add(cap, Ordering::Relaxed) > MAX_HELD - cap {
            RETAINED.fetch_sub(cap, Ordering::Relaxed);
            return data;
        }
        self.held += cap;
        let mut receipt = Vec::with_capacity(44);
        receipt.extend_from_slice(&data[..36]);
        receipt[3] = 0x80;
        receipt.extend_from_slice(&((self.slots.len() + 1) as u32).to_le_bytes());
        receipt.extend_from_slice(&(data.len() as u32).to_le_bytes());
        self.slots.push(Part::Packed(data));
        receipt
    }
    pub fn pin(&mut self, spans: Vec<Span>) -> Result<usize> {
        ensure!(
            !spans.is_empty() && self.slots.len() + spans.len() <= MAX_PARTS,
            "QuotaExceededError"
        );
        let first = self.slots.len() + 1;
        self.slots.extend(spans.into_iter().map(Part::Pinned));
        Ok(first)
    }

    /// TRP1 + count, metadata length, shared row table length, final size.
    /// Each triple selects a retained or inline block by slot, start and
    /// length. The last triple is the merged image. The unpatched metadata
    /// follows the triples, then any inline bytes in order.
    pub fn write(&self, file: impl Write, packet: &mut [u8]) -> Result<u64> {
        ensure!(
            packet.len() <= 128 * 1024 * 1024 && packet.starts_with(b"TRP1"),
            "DataError"
        );
        let count = word(packet, 1)?;
        let header_len = word(packet, 2)?;
        let table = word(packet, 3)?;
        let expected = word(packet, 4)?;
        ensure!(
            count <= MAX_PARTS && header_len <= 32 * 1024 * 1024 && expected <= i32::MAX as usize,
            "QuotaExceededError"
        );
        let n = 20 + (count + 1) * 12;
        ensure!(packet.len() >= n + header_len, "DataError");
        let (directory, body) = packet.split_at_mut(n);
        let (header, bytes) = body.split_at_mut(header_len);
        let mut cursor = 0;
        let mut offsets = Vec::with_capacity(count + 1);
        let mut blocks = Vec::with_capacity(count + 1);
        for triple in directory[20..].as_chunks::<12>().0 {
            let slot = word(triple, 0)?;
            let start = word(triple, 1)?;
            let len = word(triple, 2)?;
            let stop = start.checked_add(len).context("DataError")?;
            ensure!(len > 0 && len <= i32::MAX as usize, "DataError");
            offsets.push(len as u32);
            let block = if slot == 0 {
                ensure!(start == cursor, "DataError");
                cursor = stop;
                Block::Bytes(bytes.get(start..stop).context("DataError")?)
            } else {
                match self.slots.get(slot - 1).context("InvalidStateError")? {
                    Part::Packed(data) => {
                        ensure!(start >= 36, "DataError");
                        Block::Bytes(data.get(start..stop).context("DataError")?)
                    }
                    Part::Pinned(span) => {
                        ensure!(start == 0 && span.len() == len, "DataError");
                        Block::Pinned(span)
                    }
                }
            };
            blocks.push(block);
        }
        ensure!(cursor == bytes.len(), "DataError");
        let merged = blocks.pop().context("DataError")?;
        let merged_len = offsets.pop().context("DataError")? as usize;
        let layout = template::arrange(header, &mut offsets).context("DataError")?;
        let repeat = if table == 0 { 1 } else { 3 };
        ensure!(
            layout.size + merged_len * repeat == expected && table < merged_len,
            "DataError"
        );
        let mut out = BufWriter::with_capacity(256 * 1024, file);
        let mut from = 0;
        for (end, block) in offsets.into_iter().zip(blocks) {
            let end = end as usize;
            out.write_all(header.get(from..end).context("DataError")?)?;
            block.write(&mut out)?;
            from = end;
        }
        out.write_all(header.get(from..layout.stop).context("DataError")?)?;
        out.write_all(&[0; 3][..layout.padding])?;
        out.write_all(&header[layout.resume..])?;
        if table > 0 {
            let Block::Bytes(data) = merged else {
                anyhow::bail!("DataError")
            };
            let (sizes, rows) = data.split_at(table);
            for chunk in [sizes, rows] {
                for _ in 0..3 {
                    out.write_all(chunk)?;
                }
            }
        } else {
            merged.write(&mut out)?;
        }
        out.flush()?;
        Ok(expected as u64)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    fn packet(wide: bool, repeat: bool, stored: u32) -> Vec<u8> {
        let width = if wide { 8 } else { 4 };
        let mut header = vec![0; 34 + width * 2];
        header[..6].copy_from_slice(if wide { b"8BPS\0\x02" } else { b"8BPS\0\x01" });
        header[23] = 8;
        header[25] = 3;
        let start = header.len();
        header.extend_from_slice(&1u16.to_be_bytes());
        header.extend_from_slice(&[0; 16]);
        header.extend_from_slice(&2u16.to_be_bytes());
        for i in [3u16, 4] {
            header.extend_from_slice(&i.to_be_bytes());
            header.extend_from_slice(&2u64.to_be_bytes()[8 - width..]);
        }
        header.extend_from_slice(b"8BIMnorm");
        header.extend_from_slice(&[0; 8]);
        header.extend_from_slice(&[128, 0, 128, 1]);
        let length = header.len() - start;
        header[start - 1] = length as u8;
        header[start - 1 - width] = (length + width) as u8;
        header.extend_from_slice(&[0; 18]);
        let size = header.len() as u32 + 16 + if repeat { 18 } else { 6 };
        let mut data = b"TRP1".to_vec();
        for n in [
            2,
            header.len() as u32,
            if repeat { 2 } else { 0 },
            size,
            0,
            0,
            3,
            stored,
            36,
            11,
            0,
            3,
            6,
        ] {
            data.extend_from_slice(&n.to_le_bytes());
        }
        data.extend_from_slice(&header);
        data.extend_from_slice(b"Hi!ABqrst");
        data
    }
    fn held() -> Parts {
        let mut parts = Parts::default();
        let mut rgb = vec![0; 5000];
        rgb[36..47].copy_from_slice(b"hello world");
        let answer = parts.hold(rgb);
        assert_eq!(answer.len(), 44);
        assert_eq!(answer[3], 128);
        assert_eq!(word(&answer, 9).unwrap(), 1);
        assert_eq!(word(&answer, 10).unwrap(), 5000);
        parts
    }
    #[test]
    fn header_offsets_alignment_masks_and_grayscale_rgb() {
        for wide in [false, true] {
            for repeat in [false, true] {
                let mut output = vec![];
                let size = held()
                    .write(&mut output, &mut packet(wide, repeat, 1))
                    .unwrap() as usize;
                assert_eq!(output.len(), size);
                let mut end = Vec::from(*b"\0\0Hi!\0\x01hello world\0\0");
                end.extend_from_slice(&[0; 18]);
                if repeat {
                    end.extend_from_slice(b"ABABABqrstqrstqrst");
                } else {
                    end.extend_from_slice(b"ABqrst");
                }
                assert!(output.ends_with(&end));
            }
        }
    }
    #[test]
    fn rejects_truncation_overflow_stale_or_foreign_slots() {
        let parts = held();
        for wide in [false, true] {
            let bytes = packet(wide, false, 1);
            for end in 0..bytes.len() {
                assert!(
                    parts
                        .write(std::io::sink(), &mut bytes[..end].to_vec())
                        .is_err()
                );
            }
            for at in 0..14 {
                let mut invalid = bytes.clone();
                invalid[at * 4..at * 4 + 4].fill(0xff);
                assert!(parts.write(std::io::sink(), &mut invalid).is_err());
            }
            assert!(
                parts
                    .write(std::io::sink(), &mut packet(wide, false, 2))
                    .is_err()
            );
            assert!(
                Parts::default()
                    .write(std::io::sink(), &mut packet(wide, true, 1))
                    .is_err()
            );
        }
    }
    #[test]
    fn errors_flushing_the_writer_are_propagated() {
        let mut output = [0; 99];
        assert!(
            held()
                .write(&mut output[..], &mut packet(true, true, 1))
                .is_err()
        );
    }
}
