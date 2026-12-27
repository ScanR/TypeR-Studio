//! The document's bottom-to-top layer order, expanded once per revision.
//! Index zero is the page. Real entries use one-based stack indices,
//! independent of the IDs stored by Photoshop or assigned by the editor.
mod commands;
use std::cell::RefCell;
use std::cmp::Reverse;
use std::collections::BinaryHeap;

const MAX: usize = 262144;
const FOLDER: u32 = 1;
const HIDDEN: u32 = 2;
const CLOSED: u32 = 4;
const STYLED: u32 = 8;
const CLIPPING: u32 = 16;
const BACKGROUND: u32 = 32;

const INVISIBLE: u32 = 1; // a parent hid this row
const FOLDED: u32 = 2;
const INSIDE_HIDDEN: u32 = 4; // below the nearest isolated group
const ISOLATED: u32 = 8;
const BASE: u32 = 16;
const SKIP_SLOT: u32 = 32;
#[derive(Clone, Copy, Default)]
#[repr(C)]
struct Layer {
    parent: u32,
    flags: u32,
    opacity: f64,
}
impl Layer {
    fn has(self, flags: u32) -> bool {
        self.flags & flags != 0
    }
}

#[derive(Clone, Copy, Default)]
#[repr(C)]
struct Row {
    depth: u32,
    state: u32,
    clip: u32,
    nearest: u32,
    outer: u32,
    slot: u32,
    above: f64,
    inside: f64,
}
const _: () = assert!(std::mem::size_of::<Layer>() == 16 && std::mem::size_of::<Row>() == 40);
impl Row {
    fn has(self, flags: u32) -> bool {
        self.state & flags != 0
    }
}

#[derive(Default)]
struct Tree {
    input: Vec<Layer>,
    rows: Vec<Row>,
    // Linked by parent in the original order, including folders appearing
    // above their contents in a PSD and non-contiguous restored groups.
    first: Vec<u32>,
    next: Vec<u32>,
    slots: Vec<u32>,
    order: Vec<u32>,
    selected: Vec<u32>,
    result: Vec<u32>,
    ready: bool,
}
impl Tree {
    fn build(&mut self) -> bool {
        self.ready = false;
        self.slots.clear();
        self.order.clear();
        self.selected.clear();
        let n = self.input.len();
        if !(2..=MAX + 1).contains(&n) {
            return false;
        }
        self.rows.clear();
        self.rows.resize(n, Row::default());
        self.first.clear();
        self.next.clear();
        self.first.resize(n, 0);
        self.next.resize(n, 0);
        for id in (1..n).rev() {
            let node = self.input[id];
            let parent = node.parent as usize;
            if parent >= n
                || parent == id
                || (parent != 0 && !self.input[parent].has(FOLDER))
                || !node.opacity.is_finite()
            {
                return false;
            }
            self.next[id] = self.first[parent];
            self.first[parent] = id as u32;
            if node.has(FOLDER) && node.has(STYLED) {
                self.rows[id].state |= ISOLATED;
            }
        }
        // Clipping is a relation between adjacent siblings. A clipped
        // folder becomes an isolated rendering unit for its whole chain.
        for id in 2..n {
            let layer = self.input[id];
            if layer.has(CLIPPING)
                && !layer.has(FOLDER)
                && layer.parent == self.input[id - 1].parent
            {
                let base = match self.rows[id - 1].clip {
                    0 => id - 1,
                    k => k as usize,
                };
                self.rows[id].clip = base as u32;
                if self.input[base].has(FOLDER) {
                    self.rows[base].state |= BASE | ISOLATED;
                }
            }
        }
        self.rows[0].above = 1.;
        self.input[0] = Layer {
            opacity: 1.,
            ..Layer::default()
        };
        // Walk iteratively. The parent's resolved properties are available
        // on entry, Photoshop action slots are assigned on exit.
        let mut current = self.first[0] as usize;
        let mut visited = 0;
        while current != 0 {
            visited += 1;
            self.order.push(current as u32);
            let layer = self.input[current];
            let p = layer.parent as usize;
            let parent = self.input[p];
            let before = self.rows[p];
            let row = &mut self.rows[current];
            if p != 0 {
                row.depth = before.depth + 1;
                if before.has(FOLDED) || parent.has(CLOSED) {
                    row.state |= FOLDED;
                }
                if before.has(INVISIBLE) || parent.has(HIDDEN) {
                    row.state |= INVISIBLE;
                }
                if before.has(ISOLATED) {
                    row.nearest = layer.parent;
                    row.outer = if before.outer == 0 {
                        layer.parent
                    } else {
                        before.outer
                    };
                } else {
                    row.nearest = before.nearest;
                    row.outer = before.outer;
                }
            }
            if layer.has(BACKGROUND) || before.has(SKIP_SLOT) {
                row.state |= SKIP_SLOT;
            } else if layer.has(FOLDER) {
                self.slots.push(0);
            }
            if !row.has(INVISIBLE) {
                row.above = before.above * parent.opacity;
            }
            row.inside = layer.opacity;
            if p != 0 && !before.has(ISOLATED) {
                row.inside *= before.inside;
                if parent.has(HIDDEN) || before.has(INSIDE_HIDDEN) {
                    row.state |= INSIDE_HIDDEN;
                }
            }
            if self.first[current] != 0 {
                current = self.first[current] as usize;
                continue;
            }
            loop {
                if !self.rows[current].has(SKIP_SLOT) {
                    self.slots.push(current as u32);
                    self.rows[current].slot = self.slots.len() as u32;
                }
                let next = self.next[current];
                if next != 0 {
                    current = next as usize;
                    break;
                }
                current = self.input[current].parent as usize;
                if current == 0 {
                    break;
                }
            }
        }
        // A cycle cannot be reached from the page.
        self.ready = visited + 1 == n;
        self.ready
    }

    fn children(&self, id: u32) -> impl Iterator<Item = u32> + '_ {
        std::iter::successors(Some(self.first[id as usize]), |&k| {
            Some(self.next[k as usize])
        })
        .take_while(|&k| k != 0)
    }
    fn family(&mut self, root: u32) -> bool {
        if !self.ready || root == 0 || root as usize >= self.rows.len() {
            return false;
        }
        // Preserve the insertion order of repeated left-to-right scans.
        // Only a child preceding its parent waits for another pass.
        let mut queue = BinaryHeap::new();
        self.result.clear();
        self.result.push(0);
        self.result.push(root);
        for i in self.children(root) {
            queue.push(Reverse((0_u32, i)));
        }
        while let Some(Reverse((round, id))) = queue.pop() {
            self.result.push(id);
            for k in self.children(id) {
                queue.push(Reverse((round + u32::from(k < id), k)));
            }
        }
        self.result[0] = (self.result.len() - 1) as u32;
        true
    }
}

thread_local! {static TREE:RefCell<Tree>=RefCell::new(Tree::default());}

#[unsafe(no_mangle)]
pub extern "C" fn layer_input(n: usize) -> *mut u8 {
    TREE.with_borrow_mut(|tree| {
        tree.ready = false;
        tree.input.clear();
        if !(1..=MAX).contains(&n) {
            return std::ptr::null_mut();
        }
        tree.input.resize(n + 1, Layer::default());
        tree.input[1..].as_mut_ptr().cast()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn layer_build() -> *const u8 {
    TREE.with_borrow_mut(|tree| {
        if tree.build() {
            tree.rows[1..].as_ptr().cast()
        } else {
            std::ptr::null()
        }
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn layer_family(root: u32) -> *const u32 {
    TREE.with_borrow_mut(|tree| {
        if tree.family(root) {
            tree.result.as_ptr()
        } else {
            std::ptr::null()
        }
    })
}

#[cfg(test)]
mod tests;
