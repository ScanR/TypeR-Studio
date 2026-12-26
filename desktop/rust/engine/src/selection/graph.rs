//! FIFO push-relabel with global relabels from the sink. Strokes are the
//! implicit source. The graph holds at most eight residual arcs per pixel.
use std::collections::VecDeque;

const INF: u32 = u32::MAX;
const EPS: f64 = 1e-5;
#[derive(Clone, Copy, Default)]
struct Link {
    to: u32,
    room: f32,
}
impl Link {
    fn open(self) -> bool {
        self.room as f64 > EPS
    }
}

pub(super) struct Graph {
    links: Vec<[Link; 8]>,
    drain: Vec<f32>,
    excess: Vec<f64>,
}
impl Graph {
    pub fn new(n: usize) -> Self {
        Self {
            links: vec![[Link::default(); 8]; n],
            drain: vec![0.; n],
            excess: vec![0.; n],
        }
    }
    pub fn cost(&mut self, p: usize, weight: f64) {
        self.drain[p] = (self.drain[p] as f64 + weight) as f32;
    }
    pub fn seed(&mut self, p: usize, weight: f64) {
        self.excess[p] += weight;
    }
    pub fn connect(&mut self, p: usize, q: usize, k: usize, w: f64) {
        self.links[p][k] = Link {
            to: q as u32,
            room: w as f32,
        };
        self.links[q][(k + 4) & 7] = Link {
            to: p as u32,
            room: w as f32,
        };
    }
    fn measure(&self, far: &mut [u32], next: &mut [u8], walk: &mut Vec<u32>) {
        far.fill(INF);
        next.fill(0);
        walk.clear();
        for (i, &d) in self.drain.iter().enumerate() {
            if d as f64 > EPS {
                far[i] = 1;
                walk.push(i as u32);
            }
        }
        let mut at = 0;
        while at < walk.len() {
            let i = walk[at] as usize;
            at += 1;
            for (k, link) in self.links[i].iter().enumerate() {
                // Open or closed at this end, a link may carry flow back.
                let j = link.to as usize;
                if far[j] == INF
                    && self.links[j][(k + 4) & 7].to == i as u32
                    && self.links[j][(k + 4) & 7].open()
                {
                    far[j] = far[i] + 1;
                    walk.push(j as u32);
                }
            }
        }
    }

    pub fn min_cut(mut self) -> Vec<u8> {
        let n = self.links.len();
        let mut far = vec![INF; n];
        let mut next = vec![0; n];
        let mut walk = Vec::with_capacity(n);
        self.measure(&mut far, &mut next, &mut walk);
        let mut queued = vec![false; n];
        let mut queue = VecDeque::with_capacity(n.min(65_536));
        for (i, &e) in self.excess.iter().enumerate() {
            if e > EPS && far[i] != INF {
                queued[i] = true;
                queue.push_back(i as u32);
            }
        }
        let mut work = 0;
        while let Some(v) = queue.pop_front() {
            let i = v as usize;
            queued[i] = false;
            let mut have = self.excess[i];
            while have > EPS {
                let level = far[i];
                if level == INF {
                    break;
                }
                if level == 1 && self.drain[i] as f64 > EPS {
                    let amount = have.min(self.drain[i] as f64);
                    self.drain[i] = (self.drain[i] as f64 - amount) as f32;
                    have -= amount;
                    if have <= EPS {
                        break;
                    }
                }
                let mut k = next[i] as usize;
                while k < 8 {
                    let link = self.links[i][k];
                    let j = link.to as usize;
                    work += 1;
                    if link.open() && far[j] == level - 1 {
                        let sent = have.min(link.room as f64);
                        self.links[i][k].room = (link.room as f64 - sent) as f32;
                        let back = &mut self.links[j][(k + 4) & 7].room;
                        *back = (*back as f64 + sent) as f32;
                        have -= sent;
                        self.excess[j] += sent;
                        if !queued[j] {
                            queued[j] = true;
                            queue.push_back(link.to);
                        }
                        if have <= EPS {
                            break;
                        }
                    }
                    k += 1;
                }
                next[i] = k as u8;
                if have <= EPS {
                    break;
                }
                let mut low = if self.drain[i] as f64 > EPS { 0 } else { INF };
                for &link in &self.links[i] {
                    if link.open() {
                        low = low.min(far[link.to as usize]);
                    }
                }
                work += 8;
                far[i] = low.saturating_add(1);
                next[i] = 0;
            }
            self.excess[i] = have;
            if work >= n * 17 {
                self.measure(&mut far, &mut next, &mut walk);
                work = 0;
            }
        }
        // The selected side consists of vertices still reachable from excess.
        let mut side = vec![0; n];
        walk.clear();
        for (i, &e) in self.excess.iter().enumerate() {
            if e > EPS {
                side[i] = 1;
                walk.push(i as u32);
            }
        }
        let mut at = 0;
        while at < walk.len() {
            let i = walk[at] as usize;
            at += 1;
            for &link in &self.links[i] {
                if link.open() && side[link.to as usize] == 0 {
                    side[link.to as usize] = 1;
                    walk.push(link.to);
                }
            }
        }
        side
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_energy_on_small_grids() {
        // Compare with all possible classifications, independently of the
        // flow implementation. Include cycles and links that saturate.
        for seed in 0..40 {
            let mut graph = Graph::new(9);
            let mut state = seed as u32;
            let mut random = || {
                state = state.wrapping_mul(1664525).wrapping_add(1013904223);
                ((state >> 28) + 1) as f64 / 8.
            };
            for i in 0..9 {
                graph.seed(i, random());
                graph.cost(i, random());
                if i % 3 != 2 {
                    graph.connect(i, i + 1, 0, random());
                }
                if i < 6 {
                    graph.connect(i, i + 3, 2, random());
                }
            }
            let energy = |set: usize| {
                let mut e = 0.;
                for i in 0..9 {
                    if set & (1 << i) == 0 {
                        e += graph.excess[i];
                    } else {
                        e += graph.drain[i] as f64;
                        for l in &graph.links[i] {
                            if set & (1 << l.to) == 0 {
                                e += l.room as f64;
                            }
                        }
                    }
                }
                e
            };
            let mut optimal = (f64::INFINITY, Vec::new());
            for set in 0..512 {
                let e = energy(set);
                if e < optimal.0 {
                    optimal = (e, vec![set]);
                } else if e == optimal.0 {
                    optimal.1.push(set);
                }
            }
            let selected = graph
                .min_cut()
                .iter()
                .enumerate()
                .fold(0usize, |v, (i, &b)| v | ((b as usize) << i));
            assert!(
                optimal.1.contains(&selected),
                "graph {seed}, mask {selected} vs {optimal:?}"
            );
        }
    }
}
