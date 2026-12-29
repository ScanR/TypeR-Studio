//! Fit words to a bubble's actual outline. Font metrics come from the same
//! shaped strings used for rendering. All calculations up to the final layer
//! coordinates are double precision, including the cost of a line break.
mod room;
use room::Room;
use std::cell::RefCell;

#[derive(Clone, Copy, Default)]
struct Word {
    start: f64,
    gap: f64,
    hyphen: f64,
    can_cut: bool,
}
#[derive(Clone, Copy, Default)]
struct Band {
    top: f64,
    bottom: f64,
}
#[derive(Default)]
struct Layout {
    words: Vec<Word>,
    end: f64,
    lead: f64,
    asc: f64,
    desc: f64,
    bands: Vec<Band>,
    caps: Vec<f64>,
    fixed: Vec<f64>,
    reach: Vec<usize>,
    next: Vec<usize>,
}
impl Layout {
    fn load(&mut self, metrics: &[f64], words: &[[f64; 3]]) {
        let (lead, asc, desc, hyphen) = (metrics[0], metrics[1], metrics[2], metrics[3]);
        self.lead = lead;
        self.asc = asc;
        self.desc = desc;
        self.words.clear();
        let mut start = 0.;
        for (i, &[w, gap, hy]) in words.iter().enumerate() {
            let can_cut = hy != 0. && i + 1 < words.len();
            self.words.push(Word {
                start,
                gap,
                hyphen: if can_cut { hyphen } else { 0. },
                can_cut,
            });
            start = start + w + gap;
        }
        self.end = start;
    }
    fn finish(&self, i: usize) -> f64 {
        if i == self.words.len() {
            self.end
        } else {
            self.words[i].start
        }
    }
    fn width(&self, first: usize, end: usize) -> f64 {
        let last = self.words[end - 1];
        self.finish(end) - self.words[first].start - last.gap + last.hyphen
    }
    fn height(&self, k: f64, lines: usize) -> f64 {
        ((lines - 1) as f64 * self.lead + self.asc + self.desc) * k
    }
    fn set_bands(&mut self, room: &Room, k: f64, n: usize) {
        let top = room.cy - self.height(k, n) / 2.;
        self.bands.clear();
        self.caps.resize(n, 0.);
        for line in 0..n {
            let dy = line as f64 * self.lead;
            self.bands.push(Band {
                top: top + dy * k,
                bottom: top + (dy + self.asc + self.desc) * k,
            });
        }
    }
    fn set_caps(&mut self, room: &Room, clear: f64) {
        for (cap, band) in self.caps.iter_mut().zip(&self.bands) {
            *cap = 2. * (room.narrowest(band.top - clear, band.bottom + clear) - clear);
        }
    }

    // reach[i] holds one plus the latest reachable word boundary at or
    // before i. Its value suffices to tell whether any possible start in
    // [from,end) exists. A soft hyphen only costs width at a line ending.
    fn fits(&mut self, k: f64) -> bool {
        let m = self.words.len();
        let n = self.caps.len();
        if n > m || n == 0 {
            return false;
        }
        self.reach.clear();
        self.reach.resize(m + 1, 1);
        self.next.resize(m + 1, 0);
        for (line, &limit) in self.caps.iter().enumerate() {
            let cap = limit / k;
            if cap <= 0. || cap.is_nan() {
                return false;
            }
            let last = m - (n - 1 - line);
            self.next[..=line].fill(0);
            let mut start = 0;
            let mut found = 0;
            for end in line + 1..=last {
                let word = self.words[end - 1];
                let prefix = self.finish(end);
                while start < end && prefix - self.words[start].start - word.gap > cap {
                    start += 1;
                }
                // Use the last reachable boundary for the optional hyphen
                // only when it is on or after the moving width threshold.
                let at = self.reach[end - 1];
                if at > start
                    && (word.hyphen == 0.
                        || prefix - self.words[at - 1].start - word.gap + word.hyphen <= cap)
                {
                    found = end + 1;
                }
                self.next[end] = found;
            }
            if found == 0 {
                return false;
            }
            std::mem::swap(&mut self.reach, &mut self.next);
        }
        self.reach[m] == m + 1
    }
    fn possible(&mut self, room: &Room, k: f64, r: f64) -> bool {
        self.set_caps(room, r);
        if self.fixed.is_empty() {
            self.fits(k)
        } else {
            self.caps.iter().zip(&self.fixed).all(|(&cap, &w)| w <= cap)
        }
    }
    fn clearance(&mut self, room: &Room, k: f64, n: usize) -> f64 {
        self.set_bands(room, k, n);
        if !self.possible(room, k, 0.) {
            return -1.;
        }
        let mut hi = room.narrowest(self.bands[0].top, self.bands[n - 1].bottom);
        let mut lo = 0.;
        for _ in 0..12 {
            if hi - lo <= 0.25 {
                break;
            }
            let r = (lo + hi) / 2.;
            if self.possible(room, k, r) {
                lo = r;
            } else {
                hi = r;
            }
        }
        lo
    }
    fn best(&mut self, room: &Room, k: f64) -> (f64, usize) {
        let mut choices = [-1.; 14];
        let mut best = -1.;
        for (i, clear) in choices.iter_mut().enumerate().take(self.words.len()) {
            let h = self.height(k, i + 1) / 2.;
            if room.narrowest(room.cy - h, room.cy + h) <= 0. {
                break;
            }
            *clear = self.clearance(room, k, i + 1);
            if *clear > best {
                best = *clear;
            }
        }
        if best < 0. {
            return (-1., 0);
        }
        let at = choices.iter().position(|v| *v >= best * 0.9).unwrap_or(0);
        (choices[at], at + 1)
    }
    fn breaks(&mut self, room: &Room, k: f64, n: usize, clear: f64, out: &mut Vec<f64>) {
        self.set_bands(room, k, n);
        self.set_caps(room, 0.);
        let m = self.words.len();
        let total = self.width(0, m) * k;
        let sum = self.caps.iter().fold(0., |a, b| a + b.max(1.));
        let size = (self.asc + self.desc) * k;
        let size = if size == 0. { 1. } else { size };
        let targets: Vec<_> = self
            .caps
            .iter()
            .map(|&cap| total * cap.max(1.) / sum)
            .collect();
        self.set_caps(room, clear);
        let mut cost = vec![f64::INFINITY; m + 1];
        let mut next = cost.clone();
        let mut back = vec![0usize; n * (m + 1)];
        cost[0] = 0.;
        for (line, target) in targets.into_iter().enumerate() {
            next.fill(f64::INFINITY);
            let last = m - (n - 1 - line);
            let row = &mut back[line * (m + 1)..];
            for (from, &current) in cost.iter().enumerate().take(last).skip(line) {
                if !current.is_finite() {
                    continue;
                }
                for end in from + 1..=last {
                    let width = self.width(from, end) * k;
                    let split = self.words[end - 1].can_cut;
                    if width > self.caps[line] {
                        if split {
                            continue;
                        }
                        break;
                    }
                    let miss = (width - target) / size;
                    let price = current + miss * miss + if split { 6. } else { 0. };
                    if price < next[end] {
                        next[end] = price;
                        row[end] = from;
                    }
                }
            }
            std::mem::swap(&mut cost, &mut next);
        }
        out.push(cost[m]);
        if !cost[m].is_finite() {
            return;
        }
        out.resize(1 + 4 * n, 0.);
        let mut end = m;
        for i in (0..n).rev() {
            let start = back[i * (m + 1) + end];
            let line = self.bands[i];
            out[1 + 4 * i..5 + 4 * i].copy_from_slice(&[
                end as f64,
                self.width(start, end) * k,
                line.top,
                line.bottom,
            ]);
            end = start;
        }
    }
}
#[derive(Default)]
struct State {
    layout: Layout,
    room: Room,
    input: Vec<f64>,
    output: Vec<f64>,
}
thread_local! {static STATE:RefCell<State>=RefCell::default();}
#[unsafe(no_mangle)]
pub extern "C" fn lettering_input(n: usize) -> *mut f64 {
    STATE.with_borrow_mut(|s| {
        if n > 4 * 1024 * 1024 {
            return std::ptr::null_mut();
        }
        s.input.resize(n, 0.);
        s.input.as_mut_ptr()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn lettering_fit(
    op: u32,
    m: usize,
    height: usize,
    k: f64,
    n: usize,
    clear: f64,
) -> *const f64 {
    STATE.with_borrow_mut(|s| {
        let State {
            input,
            output,
            room,
            layout,
        } = s;
        if m == 0
            || m > 1024
            || n > 64
            || n > m
            || height > 65536
            || !k.is_finite()
            || k <= 0.
            || input.len() != 6 + 3 * m + height + n
        {
            return std::ptr::null();
        }
        let words = input[6..6 + 3 * m].as_chunks::<3>().0;
        if words.iter().any(|w| w[0] < 0. || w[1] < 0.) {
            return std::ptr::null();
        }
        layout.load(input, words);
        room.load(input[4], input[5], &input[6 + 3 * m..6 + 3 * m + height]);
        let extra = &input[input.len() - n..];
        output.clear();
        layout.fixed.clear();
        match op {
            0 => {
                let (v, lines) = layout.best(room, k);
                output.extend([v, lines as f64]);
            }
            1 if n > 0 => layout.breaks(room, k, n, clear, output),
            2 | 3 if n > 0 => {
                if op == 2 {
                    let mut at = 0;
                    for &val in extra {
                        let end = val as usize;
                        if end <= at || end > m {
                            return std::ptr::null();
                        }
                        layout.fixed.push(layout.width(at, end) * k);
                        at = end;
                    }
                }
                output.push(layout.clearance(room, k, n));
            }
            4 if n > 0 => {
                layout.caps.clear();
                layout.caps.extend_from_slice(extra);
                output.push(f64::from(layout.fits(k)));
            }
            _ => return std::ptr::null(),
        }
        output.as_ptr()
    })
}
