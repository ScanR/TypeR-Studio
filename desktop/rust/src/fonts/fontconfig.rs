//! Fontconfig tracks the user's configured font folders, including
//! application-specific directories outside the usual XDG locations.
//! Copy the folder names once on the font thread. The Rust watcher and
//! sparse SFNT reader can then handle new files before a cache refresh.
use std::{
    collections::BTreeSet,
    ffi::{CStr, OsStr, c_void},
    os::unix::ffi::OsStrExt,
    path::{Path, PathBuf},
};

#[link(name = "fontconfig")]
unsafe extern "C" {
    fn FcConfigGetFontDirs(config: *mut c_void) -> *mut c_void;
    fn FcStrListNext(list: *mut c_void) -> *const u8;
    fn FcStrListDone(list: *mut c_void);
}
struct List(*mut c_void);
impl Drop for List {
    fn drop(&mut self) {
        // SAFETY: exactly one owner for each non-null iterator.
        unsafe { FcStrListDone(self.0) }
    }
}
pub(super) fn configured(regular: &[PathBuf]) -> Vec<PathBuf> {
    // NULL selects the current system configuration. The returned list
    // contains each configured subdirectory, not only the roots.
    let raw = unsafe { FcConfigGetFontDirs(std::ptr::null_mut()) };
    if raw.is_null() {
        return Vec::new();
    }
    let list = List(raw);
    let mut result = BTreeSet::new();
    for _ in 0..20000 {
        // SAFETY: the iterator remains live and on the current thread.
        let ptr = unsafe { FcStrListNext(list.0) };
        if ptr.is_null() {
            break;
        }
        // Fontconfig owns the NUL-terminated name until the next call.
        let bytes = unsafe { CStr::from_ptr(ptr.cast()) }.to_bytes();
        let path = Path::new(OsStr::from_bytes(bytes));
        if !path.is_absolute() || regular.iter().any(|d| path.starts_with(d)) {
            continue;
        }
        let Ok(dir) = path.canonicalize() else {
            continue;
        };
        if dir.parent().is_some() && dir.is_dir() && !regular.iter().any(|d| dir.starts_with(d)) {
            result.insert(dir);
        }
    }
    result.into_iter().collect()
}
