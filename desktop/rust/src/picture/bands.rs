//! A page of a chapter on its way to the editor while it is being decoded.
//! The editor asks for every band at once. Each request waits for its own,
//! so that the transfer and the first rows of the canvas overlap with the
//! decoder instead of following it.
use super::{MAX_INPUT, jpeg::Reader};
use crate::{files::Files, util::urgent};
use anyhow::{Context, Result, ensure};
use serde_json::Value;
use std::{
    collections::BTreeMap,
    sync::{Condvar, Mutex},
    time::Duration,
};

const HEAD: usize = 4;
const PARTS: usize = 6;
/// None is a band which could not be decoded.
type Band = Option<Vec<u8>>;
/// The number of channels, then the samples. Most scans are stored in
/// colour without having any: each band only travels with what it uses.
fn band(page: &mut Reader<Vec<u8>>, size: usize) -> Band {
    let mut out = vec![0; HEAD + size];
    let mut channels = page.channels;
    if size > 0 {
        page.rows(&mut out[HEAD..])?;
        let pixels = out[HEAD..].as_chunks_mut::<3>().0;
        if channels == 3 && pixels.iter().all(|p| p[0] == p[1] && p[1] == p[2]) {
            channels = 1;
            for i in 1..pixels.len() {
                let value = out[HEAD + i * 3];
                out[HEAD + i] = value;
            }
            out.truncate(HEAD + size / 3);
        }
    }
    out[0] = channels as u8;
    Some(out)
}
#[derive(Default)]
pub struct Bands {
    // Keyed by the page's own increasing number and the band.
    pending: Mutex<BTreeMap<(u64, usize), Band>>,
    ready: Condvar,
}
impl Bands {
    fn put(&self, id: u64, part: usize, band: Band) {
        let mut pending = self.pending.lock().unwrap();
        // A closed tab may leave bands behind. Forget the oldest pages.
        while pending.len() >= 16 * PARTS {
            pending.pop_first();
        }
        pending.insert((id, part), band);
        self.ready.notify_all();
    }
    fn take(&self, id: u64, part: usize) -> Option<Vec<u8>> {
        let mut pending = self.pending.lock().unwrap();
        loop {
            if let Some(band) = pending.remove(&(id, part)) {
                return band;
            }
            let (next, late) = self
                .ready
                .wait_timeout(pending, Duration::from_secs(20))
                .unwrap();
            pending = next;
            if late.timed_out() {
                return None;
            }
        }
    }
    pub fn request(
        self: &std::sync::Arc<Self>,
        files: &Files,
        args: &Value,
        body: Vec<u8>,
    ) -> Result<Vec<u8>> {
        let id = args["stream"].as_u64().context("DataError")?;
        let part = args["part"].as_u64().context("DataError")? as usize;
        let parts = args["parts"].as_u64().context("DataError")? as usize;
        ensure!(part < parts && (2..=PARTS).contains(&parts), "DataError");
        if part > 0 {
            return self.take(id, part).context("NotSupportedError");
        }
        let begin = || -> Result<_> {
            let bytes = if body.is_empty() {
                super::load(files, args)?
            } else {
                body
            };
            ensure!(bytes.len() <= MAX_INPUT, "NotSupportedError");
            ensure!(bytes.starts_with(&[0xff, 0xd8, 0xff]), "NotSupportedError");
            let mut page = Reader::open(bytes, true).context("NotSupportedError")?;
            // Eight rows at least, the height of a block.
            let step = page.height.div_ceil(parts).max(8).next_multiple_of(8);
            let stride = page.width * page.channels;
            let rows = move |i: usize, page: &Reader<Vec<u8>>| {
                stride * (page.height.min((i + 1) * step) - page.height.min(i * step))
            };
            let size = rows(0, &page);
            let mut first = band(&mut page, size).context("NotSupportedError")?;
            first.extend_from_slice(&(page.width as u32).to_le_bytes());
            first.extend_from_slice(&(page.height as u32).to_le_bytes());
            first.extend_from_slice(&page.dpi.to_le_bytes());
            Ok((first, page, rows))
        };
        let begun = begin();
        let (first, mut page, rows) = match begun {
            Ok(page) => page,
            Err(error) => {
                (1..parts).for_each(|i| self.put(id, i, None));
                return Err(error);
            }
        };
        let queue = self.clone();
        std::thread::Builder::new()
            .name("studio-jpeg".into())
            .spawn(move || {
                urgent();
                let mut fine = true;
                for i in 1..parts {
                    let size = rows(i, &page);
                    let next = fine.then(|| band(&mut page, size)).flatten();
                    fine = next.is_some();
                    queue.put(id, i, next);
                }
            })
            .context("NotReadableError")?;
        Ok(first)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::Arc;
    fn page(w: usize, h: usize, gray: bool, progressive: bool) -> Vec<u8> {
        let space = if gray {
            mozjpeg::ColorSpace::JCS_GRAYSCALE
        } else {
            mozjpeg::ColorSpace::JCS_RGB
        };
        let mut encoder = mozjpeg::Compress::new(space);
        encoder.set_size(w, h);
        encoder.set_quality(88.);
        // Keep a grey page stored in colour exactly grey.
        encoder.set_chroma_sampling_pixel_sizes((1, 1), (1, 1));
        if progressive {
            encoder.set_progressive_mode();
        }
        // Colour only in the lower half of the colour pages.
        let pixels: Vec<u8> = (0..w * h)
            .flat_map(|i| {
                let v = ((i / 7 * 31) ^ (i >> 9)) as u8;
                let tint = if i > w * h / 2 {
                    (i / 40 % 97) as u8
                } else {
                    0
                };
                let n = if gray { 1 } else { 3 };
                [v, v.wrapping_add(tint), v][..n].to_vec()
            })
            .collect();
        let mut encoder = encoder.start_compress(Vec::new()).unwrap();
        encoder.write_scanlines(&pixels).unwrap();
        encoder.finish().unwrap()
    }
    fn collect(bands: &Arc<Bands>, id: u64, parts: usize, data: &[u8]) -> Vec<Result<Vec<u8>>> {
        let home = tempfile::tempdir().unwrap();
        let files = Files::new(home.path());
        std::thread::scope(|scope| {
            let jobs: Vec<_> = (0..parts)
                .rev()
                .map(|part| {
                    let (bands, files) = (bands.clone(), &files);
                    let body = if part == 0 { data.to_vec() } else { Vec::new() };
                    scope.spawn(move || {
                        bands.request(files, &json!({"stream":id,"part":part,"parts":parts}), body)
                    })
                })
                .collect();
            jobs.into_iter()
                .rev()
                .map(|job| job.join().unwrap())
                .collect()
        })
    }
    #[test]
    fn bands_joined_in_order_are_the_whole_page() {
        let bands = Arc::new(Bands::default());
        let mut id = 0;
        for (w, h) in [(641, 1023), (1800, 607), (8000, 40), (900, 300)] {
            for (gray, progressive) in [(true, false), (false, false), (false, true)] {
                let data = page(w, h, gray, progressive);
                let whole = super::super::decode_for_view(&data, true).unwrap();
                for parts in 2..=PARTS {
                    id += 1;
                    let parts: Vec<_> = collect(&bands, id, parts, &data)
                        .into_iter()
                        .map(Result::unwrap)
                        .collect();
                    let small = w * h < 262144;
                    let mut joined = Vec::new();
                    for (i, part) in parts.iter().enumerate() {
                        let samples = &part[HEAD..part.len() - if i == 0 { 16 } else { 0 }];
                        match part[0] {
                            1 if !gray => samples.iter().for_each(|&v| joined.extend([v; 3])),
                            n => {
                                assert_eq!(
                                    n,
                                    if small {
                                        4
                                    } else if gray {
                                        1
                                    } else {
                                        3
                                    }
                                );
                                joined.extend_from_slice(samples);
                            }
                        }
                    }
                    assert_eq!(parts[0][parts[0].len() - 16..], whole[..16]);
                    assert!(joined == whole[super::super::HEAD..], "{w}x{h}");
                }
            }
        }
        assert!(bands.pending.lock().unwrap().is_empty());
    }
    #[test]
    fn a_damaged_page_fails_without_a_band_left_waiting() {
        let bands = Arc::new(Bands::default());
        let good = page(1400, 1100, false, false);
        for (id, cut) in [(1, 10), (2, good.len() / 9), (3, good.len() - 200)] {
            let out = collect(&bands, id, 4, &good[..cut]);
            assert!(out.iter().any(Result::is_err));
            assert!(out.last().unwrap().is_err());
        }
        let mut noisy = good.clone();
        let middle = noisy.len() / 2;
        noisy[middle..middle + 40].fill(0xff);
        assert!(collect(&bands, 4, 3, &noisy).last().unwrap().is_err());
        assert!(collect(&bands, 5, 3, b"\x89PNG").iter().all(Result::is_err));
        assert!(bands.pending.lock().unwrap().is_empty());
    }
}
