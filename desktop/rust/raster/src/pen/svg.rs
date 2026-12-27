//! Build the Pen overlay in screen coordinates. SVG points have two
//! decimal places, while square markers sit on half-pixel boundaries.
use super::{Path, Point, View, distance};

fn round(v: f64) -> i64 {
    let base = v.floor();
    base as i64 + i64::from(v - base >= 0.5)
}
fn number(s: &mut String, n: i64) {
    if n < 0 {
        s.push('-');
    }
    let mut value = n.unsigned_abs() / 100;
    let cents = (n.unsigned_abs() % 100) as u8;
    let mut digits = [0; 20];
    let mut i = digits.len();
    loop {
        i -= 1;
        digits[i] = b'0' + (value % 10) as u8;
        value /= 10;
        if value == 0 {
            break;
        }
    }
    for &d in &digits[i..] {
        s.push(char::from(d));
    }
    if cents > 0 {
        s.push('.');
        s.push(char::from(b'0' + cents / 10));
        if !cents.is_multiple_of(10) {
            s.push(char::from(b'0' + cents % 10));
        }
    }
}
fn point(s: &mut String, at: Point) {
    number(s, round(100. * at[0]));
    s.push(' ');
    number(s, round(100. * at[1]));
}
impl Path {
    pub(super) fn svg(&mut self, view: View, size: f64) -> *const u32 {
        if self.tree.is_empty()
            || !(view.zoom > 0. && view.zoom <= 1024.)
            || view.offset.iter().any(|v| !v.is_finite() || v.abs() > 1e11)
            || !matches!(size, 0. | 5. | 9.)
        {
            return std::ptr::null();
        }
        self.line.clear();
        self.nodes.clear();
        self.picked.clear();
        let marker = if size == 9. { "h9v9h-9Z" } else { "h5v5h-5Z" };
        for sub in &self.subs {
            if sub.count == 0 {
                continue;
            }
            let end = sub.start + sub.count;
            self.line.push('M');
            point(&mut self.line, view.screen(self.parts[sub.start].curve[0]));
            for (i, p) in self.parts[sub.start..end].iter().enumerate() {
                let c = p.curve;
                if size > 0. {
                    let buf = if self.selection[sub.start + i] == 0 {
                        &mut self.nodes
                    } else {
                        &mut self.picked
                    };
                    let [x, y] = view.screen(c[0]);
                    buf.push('M');
                    number(buf, 100 * round(x - size / 2.) + 50);
                    buf.push(' ');
                    number(buf, 100 * round(y - size / 2.) + 50);
                    buf.push_str(marker);
                }
                if !p.edge {
                    continue;
                }
                let straight = |a: Point, b: Point| a == b || distance(a, b) < 1e-6;
                if straight(c[0], c[1]) && straight(c[2], c[3]) {
                    self.line.push('L');
                } else {
                    self.line.push('C');
                    point(&mut self.line, view.screen(c[1]));
                    self.line.push(' ');
                    point(&mut self.line, view.screen(c[2]));
                    self.line.push(' ');
                }
                point(&mut self.line, view.screen(c[3]));
            }
            if !sub.open && sub.count > 1 {
                self.line.push('Z');
            }
        }
        for (pair, text) in self.lengths.as_chunks_mut::<2>().0.iter_mut().zip([
            &self.line,
            &self.nodes,
            &self.picked,
        ]) {
            pair[0] = text.as_ptr() as usize as u32;
            pair[1] = text.len() as u32;
        }
        self.lengths.as_ptr()
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn javascript_rounding_and_shortest_coordinates() {
        let mut s = String::new();
        for n in [-0.5, 35., 21.49, -21.5, 200., -151.7, 0.49999999999999994] {
            number(&mut s, round(n));
            s.push(' ');
        }
        assert_eq!(s, "0 0.35 0.21 -0.21 2 -1.52 0 ");
    }
}
