//! A long stroke can cover the same area hundreds of times before
//! the pointer is released. Retain the combined opacity of each mark
//! before applying the stroke's opacity, never the underlying paper.
use super::{Pixel, pixels};
use std::cell::RefCell;

const SIDE: usize = 128;
// Reaching the tile limit disables reuse on subsequent
// previews. Do not evict other tiles during the current preview.
const MAX_TILES: usize = 4 * 1024 * 1024 / (SIDE * SIDE);

#[derive(Default)]
struct Tile {
    top: usize,
    left: usize,
    alpha: Vec<u8>,
}
#[derive(Default)]
struct Coverage {
    tiles: Vec<Tile>,
    used: usize,
}
impl Coverage {
    fn clear(&mut self) {
        self.used = 0;
    }
    fn tile(&mut self, left: usize, top: usize, write: bool) -> Option<&mut [u8]> {
        let index = self.tiles[..self.used]
            .iter()
            .position(|t| t.left == left && t.top == top);
        if let Some(i) = index {
            return Some(&mut self.tiles[i].alpha);
        }
        if !write || self.used == MAX_TILES {
            return None;
        }
        if self.used == self.tiles.len() {
            self.tiles.push(Tile::default());
        }
        let tile = &mut self.tiles[self.used];
        self.used += 1;
        tile.top = top;
        tile.left = left;
        tile.alpha.clear();
        tile.alpha.resize(SIDE * SIDE, 0);
        Some(&mut tile.alpha)
    }
    fn transfer<const WRITE: bool>(
        &mut self,
        [x, y, w, h]: [usize; 4],
        color: u32,
        data: &mut Vec<Pixel>,
    ) -> bool {
        if !(1..=512).contains(&w) || !(1..=512).contains(&h) || x > 131072 || y > 131072 {
            return false;
        }
        if data.len() < w * h {
            if WRITE {
                return false;
            }
            data.resize(w * h, [0; 4]);
        }
        let [_, r, g, b] = color.to_be_bytes();
        for top in (y / SIDE * SIDE..y + h).step_by(SIDE) {
            for left in (x / SIDE * SIDE..x + w).step_by(SIDE) {
                let col = x.max(left);
                let len = (left + SIDE).min(x + w) - col;
                let mut tile = self.tile(left, top, WRITE);
                if WRITE && tile.is_none() {
                    return false;
                }
                for row in y.max(top)..(top + SIDE).min(y + h) {
                    let i = (row - y) * w + col - x;
                    let j = (row - top) * SIDE + col - left;
                    let part = &mut data[i..i + len];
                    match tile.as_deref_mut() {
                        None => part.fill([0; 4]),
                        Some(alpha) => {
                            for (a, pixel) in alpha[j..j + len].iter_mut().zip(part) {
                                if WRITE {
                                    *a = pixel[3];
                                } else {
                                    *pixel = [r, g, b, *a];
                                }
                            }
                        }
                    }
                }
            }
        }
        true
    }
}
thread_local! {
    static CURRENT: RefCell<Coverage> = RefCell::default();
}
#[unsafe(no_mangle)]
pub extern "C" fn round_reset() {
    CURRENT.with_borrow_mut(Coverage::clear);
}
#[unsafe(no_mangle)]
pub extern "C" fn round_load(x: usize, y: usize, w: usize, h: usize, color: u32) -> bool {
    pixels::with(|p| {
        CURRENT.with_borrow_mut(|s| s.transfer::<false>([x, y, w, h], color, &mut p.dst))
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn round_store(x: usize, y: usize, w: usize, h: usize) -> bool {
    pixels::with(|p| CURRENT.with_borrow_mut(|s| s.transfer::<true>([x, y, w, h], 0, &mut p.dst)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shifted_patch_reads_only_the_previous_coverage() {
        let mut state = Coverage::default();
        let mut src: Vec<_> = (0..259 * 133).map(|i| [4, 5, 6, (i % 256) as u8]).collect();
        assert!(state.transfer::<true>([103, 127, 259, 133], 0, &mut src));
        let mut out = vec![[255; 4]; 451 * 276];
        assert!(state.transfer::<false>([1, 2, 451, 276], 0x102030, &mut out));
        for (i, p) in out.iter().enumerate() {
            let (x, y) = (i % 451 + 1, i / 451 + 2);
            if (103..362).contains(&x) && (127..260).contains(&y) {
                assert_eq!(*p, [16, 32, 48, src[(y - 127) * 259 + x - 103][3]]);
            } else {
                assert_eq!(p[3], 0);
            }
        }
        state.clear();
        assert!(state.transfer::<false>([103, 127, 259, 133], 0, &mut out));
        assert!(out[..259 * 133].iter().all(|p| p[3] == 0));
        assert!(state.transfer::<true>([104, 128, 1, 1], 0, &mut vec![[12; 4]]));
        assert!(state.transfer::<false>([103, 127, 259, 133], 0, &mut out));
        assert_eq!(out[260][3], 12);
        assert_eq!(out[..259 * 133].iter().filter(|p| p[3] != 0).count(), 1);
    }

    #[test]
    fn too_many_tiles_stop_new_writes_without_losing_the_previous_frame() {
        let mut state = Coverage::default();
        let mut point = vec![[255; 4]];
        for i in 0..MAX_TILES {
            assert!(state.transfer::<true>([i * SIDE, 0, 1, 1], 0, &mut point));
        }
        assert!(!state.transfer::<true>([MAX_TILES * SIDE, 0, 1, 1], 0, &mut point));
        assert!(state.transfer::<false>([0, 0, 1, 1], 0x123456, &mut point));
        assert_eq!(point[0], [18, 52, 86, 255]);
        assert!(!state.transfer::<true>([0, 0, 1, 2], 0, &mut point));
        for bounds in [
            [0, 0, 0, 1],
            [0, 0, 1, 513],
            [usize::MAX, 0, 1, 1],
            [0, usize::MAX, 1, 1],
        ] {
            assert!(!state.transfer::<false>(bounds, 0, &mut point));
        }
    }
}
