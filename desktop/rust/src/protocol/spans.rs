//! Avoid sending long runs of flat pixels through the webview. A compact
//! response contains the untouched spans followed by an ordered list of
//! (offset, length, byte) records. Everything is relative to the original.

pub(super) fn pack(bytes: &mut Vec<u8>) -> bool {
    const STEP: usize = 64;
    const MIN: usize = 256;
    let n = bytes.len();
    if !(256 * 1024..=64 * 1024 * 1024).contains(&n) {
        return false;
    }
    // Skip compressed or noisy files without walking every byte. Sample
    // the middle of 128 regions. Every emitted run is checked in full.
    let mut flat = 0;
    for i in 0..128 {
        let at = (n / STEP * (2 * i + 1) / 256) * STEP;
        let part = &bytes[at..at + STEP];
        let value = part[0];
        if part == [value; STEP] {
            flat += 1;
        }
    }
    if flat < 32 {
        return false;
    }
    let mut spans = Vec::new();
    let blocks = bytes.as_chunks::<STEP>().0;
    let mut i = 0;
    let mut skipped = 0;
    while i < blocks.len() {
        let start = i;
        let byte = blocks[i][0];
        let flat = [byte; STEP];
        i += 1;
        if blocks[start] != flat {
            continue;
        }
        while i < blocks.len() && blocks[i] == flat {
            i += 1;
        }
        let length = (i - start) * STEP;
        if length >= MIN {
            if spans.len() == 65536 {
                return false;
            }
            skipped += length;
            spans.push((start * STEP, i * STEP, byte));
        }
    }
    // Do not pay for metadata and another allocation for a marginal saving.
    if skipped < n * 3 / 8 + spans.len() * 9 + 8 {
        return false;
    }
    // Only now overwrite the original. The destination never overtakes
    // the unread data, and the trailer fits in the same allocation.
    let mut read = 0;
    let mut write = 0;
    for &(at, stop, _) in &spans {
        if at > read && read != write {
            bytes.copy_within(read..at, write);
        }
        write += at - read;
        read = stop;
    }
    bytes.copy_within(read.., write);
    bytes.truncate(n - skipped);
    for &(at, stop, value) in &spans {
        bytes.extend_from_slice(&(at as u32).to_le_bytes());
        bytes.extend_from_slice(&((stop - at) as u32).to_le_bytes());
        bytes.push(value);
    }
    bytes.extend_from_slice(&(spans.len() as u32).to_le_bytes());
    bytes.extend_from_slice(&(n as u32).to_le_bytes());
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    fn round_trip(original: Vec<u8>, should_pack: bool) {
        let mut bytes = original.clone();
        let ok = pack(&mut bytes);
        assert_eq!(ok, should_pack, "input size {}", original.len());
        if !ok {
            assert_eq!(bytes, original);
            return;
        }
        let get = |at| u32::from_le_bytes(bytes[at..at + 4].try_into().unwrap()) as usize;
        assert_eq!(get(bytes.len() - 4), original.len());
        let count = get(bytes.len() - 8);
        let tail = bytes.len() - 8 - 9 * count;
        let mut from = 0;
        let mut to = 0;
        for i in 0..count {
            let at = tail + 9 * i;
            let start = get(at);
            let stop = start + get(at + 4);
            let n = start - to;
            assert_eq!(original[to..start], bytes[from..from + n]);
            assert!(original[start..stop].iter().all(|&v| v == bytes[at + 8]));
            to = stop;
            from += n;
        }
        assert_eq!(original[to..], bytes[from..tail]);
    }
    #[test]
    fn exact_spans_do_not_swallow_edge_pixels() {
        let n = 256 * 1024;
        round_trip(vec![0; n - 1], false);
        round_trip(vec![0; n], true);
        round_trip(vec![255; n], true);
        round_trip((0..n).map(|i| i as u8).collect(), false);
        for offset in 0..64 {
            let mut input = vec![17; n + offset];
            input[offset..n / 4 + offset].fill(0);
            input[n / 4 + offset..n / 2 + offset].fill(255);
            input[n / 2 + offset..n / 2 + offset + 512].fill(200);
            input[n / 2 + offset + 255] = 1;
            input[n - 1] = 91;
            for x in (n * 3 / 4..n).step_by(2) {
                input[x] = 2;
            }
            round_trip(input, true);
        }
    }
}
