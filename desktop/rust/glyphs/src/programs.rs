//! A font program can occupy several MiB. Alternating the same two
//! typefaces across a chapter must not repeatedly copy either file.
//! A system face can be a primary, a fallback, or both. Its id belongs
//! to one immutable renderer allocation and never depends on the name.
use std::collections::VecDeque;

use std::{cell::OnceCell, ops::Deref, sync::Arc};

// Both parsers see the same immutable bytes. The browser only gets the
// output address on allocation, before either parser takes a reference.
// The much more numerous table-inspection queries do not create shapers.
#[derive(Default)]
pub(super) struct Program {
    bytes: Arc<Vec<u8>>,
    #[cfg(feature = "hinted")]
    pub hint: std::cell::RefCell<super::hinted::Hinting>,
    system: u8,
    font: OnceCell<Option<harfrust::Font>>,
}
impl Program {
    pub fn allocate(&mut self, len: usize) -> *mut u8 {
        self.font.take();
        #[cfg(feature = "hinted")]
        {
            *self.hint.get_mut() = Default::default();
        }
        let data = Arc::make_mut(&mut self.bytes);
        data.resize(len, 0);
        data.as_mut_ptr()
    }
    pub fn face(&self) -> Option<Face<'_>> {
        let parsed = ttf_parser::Face::parse(&self.bytes, 0).ok()?;
        let font = self
            .font
            .get_or_init(|| {
                let blob: Arc<dyn AsRef<[u8]> + Send + Sync> = self.bytes.clone();
                harfrust::Font::new(blob, 0)
            })
            .as_ref()?;
        Some(Face {
            parsed,
            #[cfg(feature = "hinted")]
            program: self,
            font,
            system: self.system,
        })
    }
}
impl Deref for Program {
    type Target = [u8];
    fn deref(&self) -> &Self::Target {
        &self.bytes
    }
}
pub(super) struct Face<'a> {
    parsed: ttf_parser::Face<'a>,
    #[cfg(feature = "hinted")]
    pub program: &'a Program,
    pub font: &'a harfrust::Font,
    pub system: u8,
}
impl<'a> Deref for Face<'a> {
    type Target = ttf_parser::Face<'a>;
    fn deref(&self) -> &Self::Target {
        &self.parsed
    }
}

const MAX_FILE: usize = 24 * 1024 * 1024;
const BUDGET: usize = 32 * 1024 * 1024;
const SLOTS: usize = CHAIN + 2;
pub(super) const CHAIN: usize = 6;
#[derive(Clone, Copy)]
pub(super) enum Alternatives<'a> {
    Base(&'a Program),
    Ordered(&'a Programs),
}
impl<'a> Alternatives<'a> {
    pub fn first(self) -> &'a Program {
        match self {
            Self::Ordered(set) => set.fallback(),
            Self::Base(alt) => alt,
        }
    }
    pub fn iter(self) -> impl Iterator<Item = &'a Program> {
        let mut start = Some(self.first());
        let remaining = match self {
            Self::Ordered(set) => Some(set),
            _ => None,
        };
        std::iter::from_fn(move || start.take()).chain(
            remaining
                .into_iter()
                .flat_map(|set| set.extra[..set.count].iter().map(move |&id| set.get(id))),
        )
    }
}
pub(super) const PRESENT: usize = 1;
#[derive(Default)]
pub(super) struct Programs {
    entries: VecDeque<(u32, Program)>,
    empty: Program,
    primary: u32,
    substitute: u32,
    extra: [u32; CHAIN],
    count: usize,
    occupied: usize,
}

impl Programs {
    fn get(&self, key: u32) -> &Program {
        self.entries
            .iter()
            .rev()
            .find_map(|(id, data)| (*id == key).then_some(data))
            .unwrap_or(&self.empty)
    }
    pub fn primary(&self) -> &Program {
        self.get(self.primary)
    }
    pub fn fallback(&self) -> &Program {
        self.get(self.substitute)
    }

    pub fn ordered(&self) -> Alternatives<'_> {
        Alternatives::Ordered(self)
    }
    // A logical run may require multiple fallback faces. Keep the primary
    // and all previous faces alive until the run is complete. For several
    // large programs the WebView's font stack handles the whole run.
    pub fn extend(&mut self, index: usize, key: u32, len: usize) -> usize {
        if index == 0
            || index > CHAIN
            || index != self.count + 1
            || self.substitute == 0
            || key == self.primary
            || key == self.substitute
            || self.extra[..self.count].contains(&key)
            || key == 0
            || !(12..=MAX_FILE).contains(&len)
        {
            return 0;
        }
        let address = if let Some(i) = self.entries.iter().position(|(id, _)| *id == key) {
            if self.entries[i].1.len() != len {
                return 0;
            }
            let used = self.entries.remove(i).unwrap();
            self.entries.push_back(used);
            PRESENT
        } else {
            while self.occupied + len > BUDGET || self.entries.len() >= SLOTS {
                let Some(i) = self.entries.iter().position(|(id, _)| {
                    *id != self.primary
                        && *id != self.substitute
                        && !self.extra[..self.count].contains(id)
                }) else {
                    return 0;
                };
                let (_, evicted) = self.entries.remove(i).unwrap();
                self.occupied -= evicted.len();
            }
            let mut data = Program {
                system: (key >> 24) as u8,
                ..Default::default()
            };
            let dst = data.allocate(len) as usize;
            self.occupied += len;
            self.entries.push_back((key, data));
            dst
        };
        self.extra[self.count] = key;
        self.count += 1;
        address
    }
    // Return the address to populate (always outside the null page),
    // PRESENT for an immutable hit, or zero to use native Canvas instead.
    pub fn activate(&mut self, key: u32, len: usize, regional: bool) -> usize {
        if key == 0 || !(12..=MAX_FILE).contains(&len) || (regional && self.primary == 0) {
            return 0;
        }
        // A primary used with successive regional substitutes is not
        // stale even if its own byte address has not changed.
        if regional
            && let Some(i) = self.entries.iter().position(|(id, _)| *id == self.primary)
            && let Some(active) = self.entries.remove(i)
        {
            self.entries.push_back(active);
        }
        let address = if let Some(i) = self.entries.iter().position(|(id, _)| *id == key) {
            if self.entries[i].1.len() != len {
                return 0;
            }
            let used = self.entries.remove(i).unwrap();
            self.entries.push_back(used);
            if !regional {
                while self.occupied > BUDGET && self.entries.len() > 1 {
                    if let Some((_, data)) = self.entries.pop_front() {
                        self.occupied -= data.len();
                    }
                }
            }
            PRESENT
        } else {
            // Keep the primary live for shaping a mixed run. A pair of
            // unusually large files may exceed the budget for that run
            // only, and is still bounded by the module's memory limit.
            let keep = if regional { self.primary } else { 0 };
            while self.occupied + len > BUDGET || self.entries.len() >= SLOTS {
                let Some(i) = self.entries.iter().position(|(id, _)| *id != keep) else {
                    break;
                };
                if let Some((_, data)) = self.entries.remove(i) {
                    self.occupied -= data.len();
                }
            }
            let mut data = Program {
                system: (key >> 24) as u8,
                ..Default::default()
            };
            let dst = data.allocate(len) as usize;
            self.occupied += len;
            self.entries.push_back((key, data));
            dst
        };
        self.count = 0;
        if regional {
            self.substitute = key;
        } else {
            self.primary = key;
            self.substitute = 0;
        }
        address
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn fallback_priority_does_not_depend_on_file_recency() {
        let mut p = Programs::default();
        for n in 1..=8 {
            assert!(p.activate(n, 12, false) > 1);
            Arc::get_mut(&mut p.entries.back_mut().unwrap().1.bytes).unwrap()[0] = n as u8;
        }
        assert_eq!(p.activate(2, 12, false), PRESENT);
        assert_eq!(p.activate(6, 12, true), PRESENT);
        assert_eq!(p.extend(1, 2, 12), 0);
        assert_eq!(p.extend(2, 4, 12), 0);
        assert_eq!(p.extend(1, 4, 12), PRESENT);
        assert_eq!(p.extend(2, 4, 12), 0);
        assert_eq!(p.extend(2, 7, 12), PRESENT);
        assert_eq!(p.extend(3, 3, 12), PRESENT);
        assert_eq!(p.extend(4, 8, 12), PRESENT);
        assert_eq!(p.extend(5, 1, 12), PRESENT);
        assert!(p.extend(6, 9, 12) > 1);
        assert_eq!(p.extend(7, 10, 12), 0);
        assert_eq!(
            p.ordered().iter().map(|x| x[0]).collect::<Vec<_>>(),
            [6, 4, 7, 3, 8, 1, 0]
        );
        assert_eq!(p.primary()[0], 2);
        assert_eq!(p.activate(3, 12, true), PRESENT);
        assert_eq!(p.ordered().iter().count(), 1);
    }
    #[test]
    fn a_face_can_switch_roles_without_copying() {
        let mut p = Programs::default();
        assert_eq!(p.activate(0, 15, false), 0);
        assert_eq!(p.activate(2, 15, true), 0);
        assert!(p.activate(1, 20, false) > 1);
        Arc::get_mut(&mut p.entries[0].1.bytes).unwrap()[1] = 7;
        assert!(p.activate(2, 40, true) > 1);
        Arc::get_mut(&mut p.entries[1].1.bytes).unwrap()[2] = 9;
        assert_eq!(p.primary()[1], 7);
        assert_eq!(p.fallback()[2], 9);
        assert_eq!(p.activate(2, 40, false), PRESENT);
        assert_eq!(p.activate(1, 20, true), PRESENT);
        assert_eq!(p.primary()[2], 9);
        assert_eq!(p.fallback()[1], 7);
        assert_eq!(p.activate(2, 44, false), 0);
        assert_eq!(p.primary()[2], 9);
    }
    #[test]
    fn prune_by_recency_while_preserving_the_run() {
        let mut p = Programs::default();
        for n in 1..=8 {
            assert!(p.activate(n, 12, false) > 1);
        }
        assert_eq!(p.activate(1, 12, false), PRESENT);
        for n in 9..=20 {
            assert!(p.activate(n, 16, true) > 1);
        }
        assert_eq!(p.primary().len(), 12);
        assert_eq!(p.fallback().len(), 16);
        assert_eq!(p.entries.len(), 8);
        assert_eq!(p.occupied, 124);
        assert!(p.activate(2, 12, false) > 1);
        assert_eq!(p.activate(1, 12, false), PRESENT);
        assert!(p.fallback().is_empty());
    }
    #[test]
    fn cap_both_active_and_unused_bytes() {
        let mut p = Programs::default();
        assert_eq!(p.activate(9, MAX_FILE + 1, false), 0);
        assert!(p.activate(3, MAX_FILE, false) > 1);
        assert!(p.activate(4, MAX_FILE, true) > 1);
        assert_eq!(p.primary().len(), MAX_FILE);
        assert_eq!(p.fallback().len(), MAX_FILE);
        assert!(p.activate(8, 1024, false) > 1);
        assert!(p.occupied <= BUDGET);
        assert_eq!(p.activate(4, MAX_FILE, false), PRESENT);
    }
}
