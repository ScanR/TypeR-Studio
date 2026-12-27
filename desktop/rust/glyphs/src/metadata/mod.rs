//! Metrics and substitutions that Photoshop uses beyond ordinary text
//! shaping. Read the original program without mutating its shared bytes.
//! Variable instances have already been pinned by the host.
mod alternates;
mod cff;
mod kern;

const fn tag(value: &[u8; 4]) -> u32 {
    u32::from_be_bytes(*value)
}
fn short(data: &[u8], at: usize) -> Option<u16> {
    Some(u16::from_be_bytes(
        data.get(at..at.checked_add(2)?)?.try_into().ok()?,
    ))
}
fn long(data: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_be_bytes(
        data.get(at..at.checked_add(4)?)?.try_into().ok()?,
    ))
}
#[derive(Clone, Copy)]
struct Table<'a> {
    record: usize,
    offset: usize,
    data: &'a [u8],
}
struct Program<'a> {
    font: &'a [u8],
    count: usize,
}
impl<'a> Program<'a> {
    fn parse(font: &'a [u8]) -> Option<Self> {
        let count = usize::from(short(font, 4)?);
        (count <= 512 && font.len() >= 12 + 16 * count).then_some(Self { font, count })
    }
    fn table(&self, name: &[u8; 4]) -> Option<Table<'a>> {
        let record = (0..self.count)
            .map(|i| 12 + 16 * i)
            .find(|at| long(self.font, *at) == Some(tag(name)))?;
        let offset = long(self.font, record + 8)? as usize;
        let size = long(self.font, record + 12)? as usize;
        let data = self.font.get(offset..offset.checked_add(size)?)?;
        Some(Table {
            record,
            offset,
            data,
        })
    }
    fn measures(&self, out: &mut Vec<f64>) -> Option<()> {
        let head = self.table(b"head")?.data;
        let units = f64::from(short(head, 18)?);
        if units == 0. {
            return None;
        }
        let bottom = self
            .table(b"CFF ")
            .and_then(|t| cff::bottom(t.data))
            .unwrap_or(f64::from(short(head, 38)? as i16));
        let cap = self.table(b"OS/2").and_then(|t| {
            if short(t.data, 0)? < 2 {
                return None;
            }
            let n = short(t.data, 88)? as i16;
            (n > 0).then_some(f64::from(n) / units)
        });
        out.clear();
        // Negative size means the browser owns kerning. Zero means
        // there is a real table and it contains no space pairs.
        out.extend([cap.unwrap_or_default(), -bottom / units, -1.]);
        if let Some(kern) = self.table(b"kern")
            && let Some(map) = self.table(b"cmap")
            && let Some(pairs) = kern::spaces(map.data, kern.data)
        {
            out[2] = pairs.len() as f64;
            for (code, value) in pairs {
                out.extend([f64::from(code), f64::from(value) / units]);
            }
        }
        Some(())
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn type_measures() -> *const f64 {
    super::GLYPHS.with_borrow_mut(|s| {
        let Some(p) = Program::parse(s.programs.primary()) else {
            return std::ptr::null();
        };
        if p.measures(&mut s.face_metrics).is_some() {
            s.face_metrics.as_ptr()
        } else {
            std::ptr::null()
        }
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn type_alternates() -> u32 {
    super::GLYPHS.with_borrow(|s| {
        Program::parse(s.programs.primary())
            .and_then(|p| alternates::inspect(&p))
            .unwrap_or(0)
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn type_substitutions(which: u32) -> *const u32 {
    super::GLYPHS.with_borrow_mut(|s| {
        let Some(p) = Program::parse(s.programs.primary()) else {
            return std::ptr::null();
        };
        if alternates::patches(&p, which, &mut s.changes).is_some() {
            s.changes.as_ptr()
        } else {
            std::ptr::null()
        }
    })
}
