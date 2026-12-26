//! Use the same library as the export path. The TurboJPEG API handles
//! malformed streams inside the codec, returning errors rather than
//! unwinding through Rust (the release binary aborts on a panic).
use std::ffi::{c_int, c_ulong, c_void};

type Handle = *mut c_void;
unsafe extern "C" {
    fn tjInitDecompress() -> Handle;
    fn tjDestroy(h: Handle) -> c_int;
    fn tjDecompressHeader3(
        h: Handle,
        data: *const u8,
        len: c_ulong,
        width: *mut c_int,
        height: *mut c_int,
        subsampling: *mut c_int,
        space: *mut c_int,
    ) -> c_int;
    fn tjDecompress2(
        h: Handle,
        data: *const u8,
        len: c_ulong,
        dest: *mut u8,
        width: c_int,
        pitch: c_int,
        height: c_int,
        pixel: c_int,
        flags: c_int,
    ) -> c_int;
}
struct Decoder(Handle);
impl Drop for Decoder {
    fn drop(&mut self) {
        // SAFETY: created successfully in decode, owned only by this object.
        unsafe {
            tjDestroy(self.0);
        }
    }
}

pub(super) fn decode(data: &[u8]) -> Option<Vec<u8>> {
    let size = data.len().try_into().ok()?;
    // SAFETY: no preconditions, check allocation before use.
    let handle = unsafe { tjInitDecompress() };
    if handle.is_null() {
        return None;
    }
    let dec = Decoder(handle);
    let (mut width, mut height, mut sampling, mut space) = (0, 0, 0, 0);
    // SAFETY: immutable bytes live through both calls. All out-parameters
    // are distinct c_int locations and the handle is unique to this thread.
    if unsafe {
        tjDecompressHeader3(
            dec.0,
            data.as_ptr(),
            size,
            &mut width,
            &mut height,
            &mut sampling,
            &mut space,
        )
    } != 0
        || !(0..=2).contains(&space)
    {
        return None;
    }
    let dpi = super::resolution::jpeg(data)?;
    let mut out = super::packet(width.try_into().ok()?, height.try_into().ok()?, dpi)?;
    const TJPF_RGBA: c_int = 7;
    const TJFLAG_ACCURATEDCT: c_int = 4096;
    const TJFLAG_STOPONWARNING: c_int = 8192;
    const TJFLAG_LIMITSCANS: c_int = 32768;
    // SAFETY: width and height are the exact header dimensions, positive
    // and bounded by packet. Pitch matches the RGBA row allocation. No
    // scaling or output padding is requested.
    let status = unsafe {
        tjDecompress2(
            dec.0,
            data.as_ptr(),
            size,
            out[super::HEAD..].as_mut_ptr(),
            width,
            width * 4,
            height,
            TJPF_RGBA,
            TJFLAG_ACCURATEDCT | TJFLAG_STOPONWARNING | TJFLAG_LIMITSCANS,
        )
    };
    (status == 0).then_some(out)
}
