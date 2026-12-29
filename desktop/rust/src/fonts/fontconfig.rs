//! Fontconfig tracks the user's configured font folders, including
//! application-specific directories outside the usual XDG locations.
//! Copy the folder names once on the font thread. The Rust watcher and
//! sparse SFNT reader can then handle new files before a cache refresh.
use std::{
    collections::{BTreeMap, BTreeSet},
    ffi::{CStr, OsStr, c_void},
    os::unix::ffi::OsStrExt,
    path::{Path, PathBuf},
};

#[link(name = "fontconfig")]
unsafe extern "C" {
    fn FcConfigGetFontDirs(config: *mut c_void) -> *mut c_void;
    fn FcStrListNext(list: *mut c_void) -> *const u8;
    fn FcStrListDone(list: *mut c_void);
    fn FcNameParse(pattern: *const u8) -> *mut c_void;
    fn FcPatternDestroy(pattern: *mut c_void);
    fn FcConfigSubstitute(config: *mut c_void, pattern: *mut c_void, kind: i32) -> i32;
    fn FcDefaultSubstitute(pattern: *mut c_void);
    fn FcFontMatch(config: *mut c_void, pattern: *mut c_void, result: *mut i32) -> *mut c_void;
    fn FcPatternGetString(
        pattern: *const c_void,
        property: *const std::ffi::c_char,
        index: i32,
        value: *mut *mut u8,
    ) -> i32;
    fn FcPatternGetCharSet(
        pattern: *const c_void,
        property: *const std::ffi::c_char,
        index: i32,
        value: *mut *mut c_void,
    ) -> i32;
    fn FcCharSetHasChar(set: *const c_void, codepoint: u32) -> i32;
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

struct Pattern(std::ptr::NonNull<c_void>);
impl Drop for Pattern {
    fn drop(&mut self) {
        // SAFETY: FcNameParse and FcFontMatch each transfer an owned reference.
        unsafe { FcPatternDestroy(self.0.as_ptr()) }
    }
}

// Use the configured sans-serif fallback for this writing system. In
// particular, four different faces may share a single collection on Linux.
fn substitute(lang: &str, sample: char, weight: &str) -> Option<String> {
    use std::{
        ffi::CString,
        ptr::{NonNull, null_mut},
    };
    let query = CString::new(format!(
        "sans-serif:lang={lang}:charset={:x}:weight={weight}",
        sample as u32
    ))
    .ok()?;
    // SAFETY: Both patterns are local, non-null and live for the duration
    // of the match. The character set and the NUL-terminated name are
    // borrowed from the matched pattern, and never escape it. A null
    // configuration selects the process's current fontconfig configuration.
    unsafe {
        let request = Pattern(NonNull::new(FcNameParse(query.as_ptr().cast()))?);
        if FcConfigSubstitute(null_mut(), request.0.as_ptr(), 0) == 0 {
            return None;
        }
        FcDefaultSubstitute(request.0.as_ptr());
        let mut result = 0;
        let found = Pattern(NonNull::new(FcFontMatch(
            null_mut(),
            request.0.as_ptr(),
            &mut result,
        ))?);
        let mut charset = null_mut();
        let mut name = null_mut();
        // Fontconfig can return the closest Latin-only font if no face
        // covers the script. Leave that case to the system webview.
        if result != 0
            || FcPatternGetCharSet(found.0.as_ptr(), c"charset".as_ptr(), 0, &mut charset) != 0
            || charset.is_null()
            || FcCharSetHasChar(charset, sample as u32) == 0
            || FcPatternGetString(found.0.as_ptr(), c"postscriptname".as_ptr(), 0, &mut name) != 0
            || name.is_null()
        {
            return None;
        }
        let name = CStr::from_ptr(name.cast()).to_str().ok()?;
        (!name.is_empty()).then(|| name.to_owned())
    }
}

pub(super) fn column_faces() -> BTreeMap<&'static str, [Option<String>; 2]> {
    [
        ("ja", "ja", 'あ'),
        ("zh-Hans", "zh-cn", '田'),
        ("zh-Hant", "zh-tw", '田'),
        ("ko", "ko", '한'),
    ]
    .map(|(key, lang, sample)| {
        (
            key,
            ["regular", "bold"].map(|weight| substitute(lang, sample, weight)),
        )
    })
    .into()
}

#[cfg(test)]
#[test]
fn configured_columns_match_the_system_when_available() {
    let faces = column_faces();
    for (key, lang, char) in [
        ("ja", "ja", "3042"),
        ("zh-Hans", "zh-cn", "7530"),
        ("zh-Hant", "zh-tw", "7530"),
        ("ko", "ko", "d55c"),
    ] {
        for (i, weight) in ["regular", "bold"].iter().enumerate() {
            let Some(name) = &faces[key][i] else {
                continue;
            };
            let Ok(run) = std::process::Command::new("fc-match")
                .args([
                    "-f",
                    "%{postscriptname}",
                    &format!("sans-serif:lang={lang}:charset={char}:weight={weight}"),
                ])
                .output()
            else {
                return;
            };
            assert!(run.status.success());
            assert_eq!(name.as_bytes(), run.stdout, "{key} {weight}");
        }
    }
}
