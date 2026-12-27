//! Undo memory counts only pixels no longer held by the current page.
//! Frames share blocks of surface identifiers. Scanning 150 revisions
//! visits each distinct block and asks the host about each retained image
//! at most once. Typed views keep their own identity, even with one buffer.
use std::cell::RefCell;
const MAX_SURFACES: usize = 131072;
const MAX_WORDS: usize = 1024 * 1024;
const MAX_FRAMES: usize = 32768;
const BLOCK: usize = 64;

struct Packet {
    cells: Box<[u32]>,
    touched: u32,
}
#[derive(Default)]
struct Index {
    words: usize,
    generation: u32,
    objects: Vec<u32>,
    packets: Vec<Packet>,
    frames: Vec<Box<[usize]>>,
    input: Vec<u32>,
    dropped: usize,
}
impl Index {
    fn reserve(&mut self, len: usize) -> *mut u32 {
        self.input.clear();
        if len > MAX_SURFACES {
            return std::ptr::null_mut();
        }
        self.input.resize(len, 0);
        self.input.as_mut_ptr()
    }
    fn register(&mut self, base: u32) -> Option<u32> {
        if self.frames.len() >= MAX_FRAMES || self.words + self.input.len() > MAX_WORDS {
            return None;
        }
        if let Some(&highest) = self.input.iter().max() {
            if highest as usize >= MAX_SURFACES {
                return None;
            }
            if self.objects.len() <= highest as usize {
                self.objects.resize(highest as usize + 1, 0);
            }
        }
        let prior = self.frames.get((base as usize).wrapping_sub(1));
        let mut row = Vec::with_capacity(self.input.len().div_ceil(BLOCK));
        for (i, cells) in self.input.chunks(BLOCK).enumerate() {
            let slot = prior
                .and_then(|p| p.get(i))
                .copied()
                .filter(|&k| self.packets[k].cells.as_ref() == cells);
            row.push(slot.unwrap_or_else(|| {
                self.packets.push(Packet {
                    cells: cells.into(),
                    touched: 0,
                });
                self.words += cells.len();
                self.packets.len() - 1
            }));
        }
        if prior.is_some_and(|p| p.as_ref() == row) {
            return Some(base);
        }
        self.words += row.len();
        self.frames.push(row.into_boxed_slice());
        Some(self.frames.len() as u32)
    }

    fn measure(
        &mut self,
        removable: usize,
        limit: f64,
        mut bytes: impl FnMut(u32) -> f64,
    ) -> Option<f64> {
        if self.input.is_empty() || removable >= self.input.len() || limit.is_nan() {
            return None;
        }
        self.generation = self.generation.wrapping_add(1);
        if self.generation == 0 {
            self.objects.fill(0);
            for packet in &mut self.packets {
                packet.touched = 0;
            }
            self.generation = 1;
        }
        self.dropped = 0;
        let mut retained = 0.;
        let current = self.input.len() - 1;
        for (i, &id) in self.input.iter().enumerate().rev() {
            let before = retained;
            let row = self.frames.get((id as usize).checked_sub(1)?)?;
            for &k in row {
                let packet = &mut self.packets[k];
                if packet.touched == self.generation {
                    continue;
                }
                packet.touched = self.generation;
                for &index in &packet.cells {
                    let tag = &mut self.objects[index as usize];
                    if *tag == self.generation {
                        continue;
                    }
                    *tag = self.generation;
                    if i != current {
                        let n = bytes(index);
                        if !n.is_finite() || n < 0. {
                            return None;
                        }
                        retained += n;
                    }
                }
            }
            if retained > limit && i < removable {
                self.dropped = i + 1;
                return Some(before);
            }
        }
        Some(retained)
    }
}
thread_local! {static INDEX:RefCell<Index>=RefCell::new(Index::default());}
#[unsafe(no_mangle)]
pub extern "C" fn history_input(n: usize) -> *mut u32 {
    INDEX.with_borrow_mut(|index| index.reserve(n))
}
#[unsafe(no_mangle)]
pub extern "C" fn history_frame(base: u32) -> u32 {
    INDEX.with_borrow_mut(|index| index.register(base).unwrap_or_default())
}
fn surface_length(index: u32) -> f64 {
    super::host::surface_size(index)
}
#[unsafe(no_mangle)]
pub extern "C" fn history_size(removable: usize, limit: f64) -> f64 {
    INDEX.with_borrow_mut(|index| {
        index
            .measure(removable, limit, surface_length)
            .unwrap_or(-1.)
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn history_discard() -> usize {
    INDEX.with_borrow(|index| index.dropped)
}

// A coalesced entry is only mutable when it is the live tip and has
// never been written to disk. A continuous gesture has no time limit.
#[unsafe(no_mangle)]
pub extern "C" fn history_merge(
    index: i32,
    count: i32,
    same: bool,
    gesture: bool,
    elapsed: f64,
    saved: bool,
) -> bool {
    same && index >= 0 && count > 0 && index == count - 1 && !saved && (gesture || elapsed < 1500.)
}
#[unsafe(no_mangle)]
pub extern "C" fn history_push(index: i32, count: i32, max: i32) -> i32 {
    if index < -1 || index >= count || count < 0 || max < 1 || index >= max {
        return -1;
    }
    // Number of entries left after dropping both the redo tail and
    // the oldest revision if the new one reaches the depth limit.
    (index + 1).min(max - 1)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn frame(index: &mut Index, base: u32, items: &[u32]) -> u32 {
        index.input = items.into();
        index.register(base).unwrap()
    }
    #[test]
    fn revisions_share_unchanged_blocks_but_not_mutable_byte_sizes() {
        let mut index = Index::default();
        let mut cells: Vec<_> = (0..400).collect();
        let a = frame(&mut index, 0, &cells);
        assert_eq!(frame(&mut index, a, &cells), a);
        cells[12] = 411;
        let b = frame(&mut index, a, &cells);
        assert_eq!(index.packets.len(), 8);
        cells[372] = 517;
        let c = frame(&mut index, b, &cells);
        assert_eq!(index.packets.len(), 9);
        index.input = vec![a, b, c, c];
        let mut seen = Vec::new();
        assert_eq!(
            index.measure(2, 20., |k| {
                seen.push(k);
                11.
            }),
            Some(11.)
        );
        assert_eq!(index.dropped, 1);
        assert_eq!(seen, [372, 12]);
        assert_eq!(index.measure(1, 1., |_| 2.), Some(2.));
        assert_eq!(index.dropped, 1);
        assert_eq!(index.measure(0, 0., |_| 3.), Some(6.));
        assert_eq!(index.dropped, 0);
        assert_eq!(index.measure(2, -1., |_| 0.), Some(0.));
        assert_eq!(index.dropped, 2);
        index.generation = u32::MAX;
        assert_eq!(index.measure(2, 4., |_| 2.), Some(4.));
        assert_eq!(index.dropped, 0);
        index.input = vec![a, b, c, a];
        assert_eq!(index.measure(0, f64::INFINITY, |k| k as f64), Some(928.));
    }
    #[test]
    fn malformed_catalogues_do_not_discard_history() {
        let mut index = Index::default();
        assert!(index.reserve(MAX_SURFACES + 1).is_null());
        index.input = vec![u32::MAX];
        assert!(index.register(0).is_none());
        let a = frame(&mut index, 0, &[2, 3, 4, 0]);
        let b = frame(&mut index, 0, &[2, 3]);
        index.input = vec![a, b, b];
        assert_eq!(index.measure(0, 10., |_| -1.), None);
        assert_eq!(index.measure(3, 10., |_| 0.), None);
        index.input = vec![0];
        assert_eq!(index.measure(0, 0., |_| 0.), None);
        index.words = MAX_WORDS;
        assert!(index.register(0).is_none());
        assert_eq!(history_push(-1, 0, 150), 0);
        assert_eq!(history_push(149, 150, 150), 149);
        assert_eq!(history_push(150, 150, 150), -1);
        assert!(history_merge(2, 3, true, false, 1499., false));
        assert!(!history_merge(2, 3, true, false, 1500., false));
        assert!(history_merge(2, 3, true, true, 2500., false));
        assert!(!history_merge(2, 3, true, true, 2500., true));
        assert!(!history_merge(1, 3, true, true, 200., false));
    }
}
