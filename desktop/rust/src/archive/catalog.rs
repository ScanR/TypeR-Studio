//! Reuse one verified table of contents per window. No open descriptors,
//! compressed payloads or decoded pages survive a read. Files::inspect
//! still checks the exact grant and revision before and after each access.
use super::{Key, Record, rar};
use std::sync::{Arc, Mutex};

pub(super) const MAX_NAMES: usize = 512 * 1024;

pub(super) enum Catalog {
    Zip(Vec<Record>),
    Rar(Vec<rar::Location>),
}
struct Saved {
    key: Key,
    stamp: String,
    entries: Arc<Catalog>,
}

#[derive(Default)]
pub(crate) struct ChapterCache(Mutex<Option<Saved>>);
impl ChapterCache {
    pub(super) fn get(&self, key: &Key, stamp: &str) -> Option<Arc<Catalog>> {
        let slot = self.0.lock().unwrap();
        let saved = slot.as_ref()?;
        (saved.key == *key && saved.stamp == stamp).then(|| saved.entries.clone())
    }
    pub(super) fn put(&self, key: Key, stamp: &str, entries: Catalog) {
        // A filesystem exposing only length and last-write time cannot
        // distinguish replacements. Keep the ordinary parser on those.
        if !crate::files::strong_stamp(stamp) {
            return;
        }
        // RAR applies the same cap before copying any file names.
        if let Catalog::Zip(rows) = &entries
            && rows.iter().map(|r| r.name.len()).sum::<usize>() > MAX_NAMES
        {
            return;
        }
        self.0.lock().unwrap().replace(Saved {
            key,
            stamp: stamp.to_owned(),
            entries: Arc::new(entries),
        });
    }
}
