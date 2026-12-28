//! JPEG pages, whole or band by band. See jpeg.c for the errors.
use std::borrow::Cow;
use std::ffi::{c_int, c_uchar, c_ulong, c_void};
use std::ptr::NonNull;

type Handle = *mut c_void;
unsafe extern "C" {
    fn typer_jpeg_open(
        data: *const c_uchar,
        size: c_ulong,
        width: *mut c_int,
        height: *mut c_int,
        space: *mut c_int,
    ) -> Handle;
    fn typer_jpeg_start(reader: Handle, channels: c_int) -> c_int;
    fn typer_jpeg_rows(reader: Handle, rows: *mut c_uchar, stride: c_ulong, count: c_int) -> c_int;
    fn typer_jpeg_close(reader: Handle);
}

pub(super) struct Reader<'a> {
    handle: NonNull<c_void>,
    pub width: usize,
    pub height: usize,
    pub channels: usize,
    pub dpi: f64,
    left: usize,
    // Read by the library until the handle is closed.
    _data: Cow<'a, [u8]>,
}
// SAFETY: the library keeps its state in the handle, used by its owner only.
unsafe impl Send for Reader<'_> {}
impl Drop for Reader<'_> {
    fn drop(&mut self) {
        // SAFETY: opened once in `open` and owned by this value.
        unsafe { typer_jpeg_close(self.handle.as_ptr()) }
    }
}
impl<'a> Reader<'a> {
    // libjpeg keeps a pointer into this buffer. Only accept a borrowed
    // slice or an owned Vec, whose allocations stay put as the handle moves.
    pub fn open(data: Cow<'a, [u8]>, compact: bool) -> Option<Self> {
        let bytes = data.as_ref();
        let size = bytes.len().try_into().ok()?;
        let dpi = super::resolution::jpeg(bytes)?;
        let (mut width, mut height, mut space) = (0, 0, 0);
        // SAFETY: the bytes live as long as the reader and each pointer is
        // a distinct integer.
        let handle = NonNull::new(unsafe {
            typer_jpeg_open(bytes.as_ptr(), size, &mut width, &mut height, &mut space)
        })?;
        let mut reader = Self {
            handle,
            width: 0,
            height: 0,
            channels: 4,
            dpi,
            left: 0,
            _data: data,
        };
        const GRAY: c_int = 1;
        const YCBCR: c_int = 3;
        if !(GRAY..=YCBCR).contains(&space) {
            return None;
        }
        reader.width = width.try_into().ok().filter(|n| (1..=60000).contains(n))?;
        reader.height = height.try_into().ok().filter(|n| (1..=60000).contains(n))?;
        let pixels = reader.width * reader.height;
        if pixels > super::MAX_PIXELS {
            return None;
        }
        if compact && pixels >= 262144 {
            reader.channels = if space == GRAY { 1 } else { 3 };
        }
        reader.left = reader.height;
        // SAFETY: the header has been read by this handle.
        (unsafe { typer_jpeg_start(handle.as_ptr(), reader.channels as c_int) } != 0)
            .then_some(reader)
    }
    /// Decode as many rows as the slice holds, from the top of the page.
    pub fn rows(&mut self, out: &mut [u8]) -> Option<()> {
        let stride = self.width * self.channels;
        let count = out.len() / stride;
        if !out.len().is_multiple_of(stride) || count == 0 || count > self.left {
            return None;
        }
        // SAFETY: the slice holds `count` rows of `stride` samples, which
        // the reader still has to produce.
        let done = unsafe {
            typer_jpeg_rows(
                self.handle.as_ptr(),
                out.as_mut_ptr(),
                stride as c_ulong,
                count as c_int,
            )
        };
        self.left -= count;
        (done != 0).then_some(())
    }
}

pub(super) fn decode(data: &[u8], compact: bool) -> Option<Vec<u8>> {
    let mut reader = Reader::open(Cow::Borrowed(data), compact)?;
    let mut out = super::packet(reader.width, reader.height, reader.dpi, reader.channels)?;
    reader.rows(&mut out[super::HEAD..])?;
    Some(out)
}
