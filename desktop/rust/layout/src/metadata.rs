//! Match TypeR's XMP records back to the layers Photoshop returned.
//! Each kind of property owns its own claim order. Names and text use
//! the original strings' IDs so two distinct UTF-16 values never merge.
use std::cell::RefCell;
use std::collections::HashMap;

const LIMIT: usize = 524_288;
const NEAREST: u32 = 1;
const GROUP: u32 = 2;

#[derive(Default, Clone, Copy)]
#[repr(C)]
pub struct Item {
    name: u32,
    text: u32,
    x: f64,
    y: f64,
}
#[cfg(target_arch = "wasm32")]
#[link(wasm_import_module = "measure")]
unsafe extern "C" {
    safe fn hypot(x: f64, y: f64) -> f64;
}
#[cfg(not(target_arch = "wasm32"))]
fn hypot(x: f64, y: f64) -> f64 {
    x.hypot(y)
}
impl Item {
    fn coords(self) -> (u32, u32, u64, u64) {
        let bits = |f: f64| if f == 0. { 0 } else { f.to_bits() };
        (self.name, self.text, bits(self.x), bits(self.y))
    }

    fn distance(self, other: Self) -> f64 {
        hypot(self.x - other.x, self.y - other.y)
    }
}

struct Queue {
    heads: HashMap<(u32, u32), u32>,
    next: Vec<u32>,
}
impl Queue {
    fn new(count: usize) -> Self {
        Self {
            heads: HashMap::with_capacity(count),
            next: vec![0; count + 1],
        }
    }
    fn push(&mut self, key: (u32, u32), index: usize) {
        self.next[index + 1] = self.heads.insert(key, (index + 1) as u32).unwrap_or(0);
    }
    fn take(&mut self, key: (u32, u32), items: &[Item], claimed: &[bool], at: Option<Item>) -> u32 {
        let Some(head) = self.heads.get_mut(&key) else {
            return 0;
        };
        while *head != 0 && claimed[*head as usize] {
            *head = self.next[*head as usize];
        }
        let mut best = *head;
        if best == 0 {
            return 0;
        }
        let mut before = 0;
        if let Some(point) = at {
            let mut distance = point.distance(items[best as usize - 1]);
            let mut prior = best;
            let mut candidate = self.next[best as usize];
            while candidate != 0 && distance > 0. {
                if claimed[candidate as usize] {
                    candidate = self.next[candidate as usize];
                    self.next[prior as usize] = candidate;
                    continue;
                }
                let d = point.distance(items[candidate as usize - 1]);
                if d < distance {
                    distance = d;
                    best = candidate;
                    before = prior;
                }
                prior = candidate;
                candidate = self.next[candidate as usize];
            }
        }
        if before == 0 {
            *head = self.next[best as usize];
        } else {
            self.next[before as usize] = self.next[best as usize];
        }
        best
    }
}
fn assign(items: &[Item], entries: &[Item], mode: u32, out: &mut Vec<u32>) {
    let mut by_key = Queue::new(items.len());
    let mut letters = (mode == GROUP).then(|| Queue::new(items.len()));
    let mut claimed = vec![false; items.len() + 1];
    let mut exact = HashMap::new();
    let mut same = Vec::new();
    if mode == NEAREST {
        same.resize(items.len() + 1, 0);
    }
    // Insert in reverse to preserve layer order on ties and duplicates.
    for (i, item) in items.iter().enumerate().rev() {
        if item.name == 0 {
            continue;
        }
        if mode == NEAREST && item.x.is_finite() && item.y.is_finite() {
            same[i + 1] = exact.insert(item.coords(), (i + 1) as u32).unwrap_or(0);
        }
        if let Some(by_letters) = letters.as_mut() {
            by_key.push((item.name, 0), i);
            if item.text != 0 {
                by_letters.push((0, item.text), i);
            }
        } else {
            by_key.push((item.name, item.text), i);
        }
    }
    out.clear();
    for &entry in entries {
        let mut result = 0;
        if entry.name != 0 {
            if let Some(by_letters) = letters.as_mut() {
                result = by_key.take((entry.name, 0), items, &claimed, None);
                if result == 0 && entry.text != 0 {
                    result = by_letters.take((0, entry.text), items, &claimed, None);
                }
            } else {
                let at = (mode == NEAREST && entry.x.is_finite() && entry.y.is_finite())
                    .then_some(entry);
                // Most inter-page text still has the stored click point,
                // even when a short repeated caption has moved in the stack.
                if at.is_some()
                    && let Some(head) = exact.get_mut(&entry.coords())
                {
                    while *head != 0 && claimed[*head as usize] {
                        *head = same[*head as usize];
                    }
                    result = *head;
                }
                if result == 0 {
                    result = by_key.take((entry.name, entry.text), items, &claimed, at);
                }
            }
        }
        claimed[result as usize] = true;
        out.push(result);
    }
}
#[derive(Default)]
struct Workspace {
    data: Vec<Item>,
    output: Vec<u32>,
}
thread_local! {static MAP:RefCell<Workspace>=RefCell::default();}
#[unsafe(no_mangle)]
pub extern "C" fn metadata_input(n: usize) -> *mut Item {
    MAP.with_borrow_mut(|ws| {
        if !(1..=LIMIT).contains(&n) {
            ws.data.clear();
            return std::ptr::null_mut();
        }
        ws.data.resize(n, Item::default());
        ws.data.fill(Item::default());
        ws.data.as_mut_ptr()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn metadata_assign(n: usize, mode: u32) -> *const u32 {
    MAP.with_borrow_mut(|ws| {
        if n == 0 || n >= ws.data.len() || mode > GROUP {
            return std::ptr::null();
        }
        let (items, entries) = ws.data.split_at(n);
        assign(items, entries, mode, &mut ws.output);
        ws.output.as_ptr()
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    fn item(name: u32, text: u32, x: f64) -> Item {
        Item {
            name,
            text,
            x,
            y: 5.0,
        }
    }
    #[test]
    fn same_name_claims_in_order_and_skips_unusable_layers() {
        let a = item(1, 2, 3.0);
        let b = item(1, 3, 3.0);
        let mut out = vec![];
        assign(&[a, Item::default(), a, b], &[b, a, a, b, a], 0, &mut out);
        assert_eq!(out, [4, 1, 3, 0, 0]);
        assign(&[a, a, b], &[Item::default(), a, b], 0, &mut out);
        assert_eq!(out, [0, 1, 3]);
    }
    #[test]
    fn exact_then_nearest_then_first_unclaimed() {
        let src = [-2.0, 0.0, 0.0, 3.0, 4.0, 6.0, 10.0].map(|x| item(1, 2, x));
        let coords = [5.0, 4.0, -0.0, 10.0, f64::NAN, 0.0, 4.0, 6.0].map(|x| item(1, 2, x));
        let mut out = vec![];
        assign(&src, &coords, NEAREST, &mut out);
        assert_eq!(out, [5, 4, 2, 7, 1, 3, 6, 0]);
        assert!(metadata_input(0).is_null());
        assert!(metadata_input(LIMIT + 1).is_null());
        assert!(metadata_assign(0, NEAREST).is_null());
        assert!(!metadata_input(2).is_null());
        assert!(metadata_assign(2, 0).is_null());
        assert!(metadata_assign(1, NEAREST + 2).is_null());
        assert!(!metadata_assign(1, NEAREST).is_null());
    }
    #[test]
    fn folder_names_take_priority_then_letters_across_both_indexes() {
        let src = [
            item(1, 2, 1.0),
            item(1, 3, 1.0),
            item(2, 2, 1.0),
            item(3, 3, 1.0),
        ];
        let entries = [
            item(3, 2, 0.0),
            item(7, 2, 0.0),
            item(1, 2, 0.0),
            item(1, 2, 0.0),
            item(3, 3, 0.0),
        ];
        let mut out = vec![];
        assign(&src, &entries, GROUP, &mut out);
        assert_eq!(out, [4, 1, 2, 3, 0]);
    }
}
