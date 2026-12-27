//! Placement in the Layers panel and simultaneous moves in the document.
//! The caller owns bitmaps and editable properties. Only stack references,
//! parent and clipping changes are sent back for the new immutable revision.
use super::{BACKGROUND, CLIPPING, FOLDER, Layer, MAX, TREE, Tree};
use std::cmp::Reverse;
use std::collections::BinaryHeap;

const LOCKED: u32 = 64;
const BELOW: u32 = 0;
const ABOVE: u32 = 1;
const INSIDE: u32 = 2;
const ROOT: u32 = 1;
const CLIP: u32 = 2;
const COUNT: usize = 5;

impl Layer {
    fn link(self) -> usize {
        (self.flags >> 8) as usize
    }
    fn sibling(self, parent: u32) -> bool {
        self.parent == parent && !self.has(FOLDER)
    }
    fn movable(self) -> bool {
        !self.has(LOCKED | BACKGROUND | FOLDER)
    }
}
impl Tree {
    fn valid_selection(&self) -> bool {
        self.ready
            && !self.selected.is_empty()
            && self
                .selected
                .iter()
                .all(|&id| id != 0 && (id as usize) < self.input.len())
    }
    fn linked(&self) -> Option<(Vec<u32>, Vec<bool>)> {
        let mut linked = vec![false; self.input.len()];
        let mut seen = vec![false; self.input.len()];
        for &id in &self.selected {
            let link = self.input[id as usize].link();
            *linked.get_mut(link)? = true;
            seen[id as usize] = true;
        }
        linked[0] = false;
        let mut list = self.selected.clone();
        for (i, node) in self.input.iter().enumerate().skip(1) {
            if !seen[i] && *linked.get(node.link())? {
                seen[i] = true;
                list.push(i as u32);
            }
        }
        Some((list, seen))
    }
    pub(super) fn expand(&mut self, move_pixels: bool) -> bool {
        if !self.valid_selection() {
            return false;
        }
        let Some((list, mut seen)) = self.linked() else {
            return false;
        };
        self.result.clear();
        self.result.push(0);
        if move_pixels {
            // A linked group can contain an explicitly selected layer.
            // Expand in selection order, visiting each descendant once.
            seen.fill(false);
            let mut queue = BinaryHeap::new();
            for id in list {
                queue.push(Reverse((0_u32, id)));
                while let Some(Reverse((pass, index))) = queue.pop() {
                    let offset = index as usize;
                    if seen[offset] {
                        continue;
                    }
                    seen[offset] = true;
                    if self.input[offset].movable() {
                        self.result.push(index);
                    }
                    for k in self.children(index) {
                        queue.push(Reverse((pass + u32::from(index != id && k < index), k)));
                    }
                }
            }
            // Clipped artwork follows its base even when it is hidden.
            for (i, row) in self.rows.iter().enumerate().skip(1) {
                if row.clip != 0 && seen[row.clip as usize] && !seen[i] && self.input[i].movable() {
                    self.result.push(i as u32);
                }
            }
        } else {
            self.result.extend(list);
        }
        self.result[0] = (self.result.len() - 1) as u32;
        true
    }

    pub(super) fn reorder(&mut self, target: u32, position: u32, copy: bool) -> bool {
        let n = self.input.len();
        if !self.valid_selection() || target == 0 || target as usize >= n || position > INSIDE {
            return false;
        }
        // Output is [insertion, parent, selected count, moved count, rest
        // count], then selected ids, the unaffected order and (id, flags)
        // for each member of the moved forest, all in stack order.
        self.result.clear();
        self.result.resize(COUNT, 0);
        let mut chosen = vec![false; n];
        let mut family = vec![false; n];
        let mut under = vec![false; n];
        let mut inside = vec![false; n];
        for &id in &self.selected {
            chosen[id as usize] = true;
        }
        for &id in &self.order {
            let i = id as usize;
            let layer = self.input[i];
            let p = layer.parent as usize;
            under[i] = under[p] || chosen[p];
            inside[i] = inside[p] || id == target;
            family[i] = family[p] || (chosen[i] && !under[i] && (copy || !layer.has(BACKGROUND)));
        }
        if !copy && family[target as usize] {
            return true;
        }
        for &id in &self.selected {
            let i = id as usize;
            if family[i] && !under[i] {
                self.result.push(id);
            }
        }
        let count = self.result.len() - COUNT;
        if count == 0 {
            return true;
        }
        let here = self.input[target as usize];
        let mut parent = if position == INSIDE && here.has(FOLDER) {
            target
        } else {
            here.parent
        };
        let mut at = None;
        for i in 1..n {
            if !copy && family[i] {
                continue;
            }
            if at.is_none()
                && (i as u32 == target || (position == BELOW && here.has(FOLDER) && inside[i]))
            {
                at = Some(self.result.len() - COUNT - count + usize::from(position == ABOVE));
            }
            self.result.push(i as u32);
        }
        let rest = &self.result[COUNT + count..];
        let Some(mut slot) = at else {
            return false;
        };
        let take = |i: usize| self.input[rest[i] as usize];
        if slot == 0 && take(0).has(BACKGROUND) {
            slot = 1;
            parent = 0;
        }
        // Copying into one's own descendant would bind the fresh folder
        // to an interior copy and give it no route back to the page.
        if copy && family[parent as usize] {
            self.result.truncate(COUNT);
            return true;
        }
        let clipped = |l: Layer| l.sibling(parent) && l.has(CLIPPING);
        let into = slot < rest.len() && clipped(take(slot));
        let mut below = slot > 0 && clipped(take(slot - 1));
        let others = rest.len();
        let mut prior = vec![0; n];
        let (mut last, mut moved) = (0, 0);
        for (i, layer) in self.input.iter().enumerate().skip(1) {
            let index = i as u32;
            let p = layer.parent as usize;
            let lower = std::mem::replace(&mut prior[p], index);
            if !family[i] {
                continue;
            }
            let mut flags = 0;
            if !family[p] {
                let block = last != 0 && lower == last;
                below = !layer.has(FOLDER) && (into || (layer.has(CLIPPING) && (block || below)));
                flags = ROOT | if below { CLIP } else { 0 };
                last = index;
            }
            self.result.extend([index, flags]);
            moved += 1;
        }
        self.result[..COUNT].copy_from_slice(&[
            slot as u32,
            parent,
            count as u32,
            moved,
            others as u32,
        ]);
        true
    }
}

// No need to index an entire flat document to nudge one unlinked layer.
#[unsafe(no_mangle)]
pub extern "C" fn layer_movable(flags: u32) -> bool {
    Layer {
        flags,
        ..Layer::default()
    }
    .movable()
}
#[unsafe(no_mangle)]
pub extern "C" fn layer_targets(n: usize) -> *mut u32 {
    TREE.with_borrow_mut(|tree| {
        tree.selected.clear();
        if !tree.ready || !(1..=MAX).contains(&n) {
            return std::ptr::null_mut();
        }
        tree.selected.resize(n, 0);
        tree.selected.as_mut_ptr()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn layer_expand(moving: bool) -> *const u32 {
    TREE.with_borrow_mut(|tree| {
        if tree.expand(moving) {
            tree.result.as_ptr()
        } else {
            std::ptr::null()
        }
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn layer_drop(target: u32, position: u32, copy: bool) -> *const u32 {
    TREE.with_borrow_mut(|tree| {
        if tree.reorder(target, position, copy) {
            tree.result.as_ptr()
        } else {
            std::ptr::null()
        }
    })
}
