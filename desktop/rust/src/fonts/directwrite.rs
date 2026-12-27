//! Windows may register typefaces outside the user's and system Fonts
//! folders. DirectWrite gives us the local file references without
//! downloading any optional language packs or exposing paths to the page.
use super::{Inventory, ext, revision};
use std::collections::HashSet;
use std::ffi::OsString;
use std::os::windows::ffi::OsStringExt;
use std::path::{Component, Path, PathBuf, Prefix};
use windows::Win32::Graphics::DirectWrite::{
    DWRITE_FACTORY_TYPE_SHARED, DWRITE_LOCALITY_LOCAL, DWriteCreateFactory, IDWriteFactory3,
    IDWriteFontFaceReference, IDWriteLocalFontFileLoader,
};
use windows::core::Interface;

fn disk(path: &Path) -> bool {
    path.is_absolute()
        && matches!(path.components().next(),Some(Component::Prefix(p)) if matches!(p.kind(),Prefix::Disk(_)|Prefix::VerbatimDisk(_)))
}
fn filename(face: &IDWriteFontFaceReference) -> Option<PathBuf> {
    // DirectWrite owns the reference key. Keep file and loader live
    // through both uses, and leave the COM pointer on this thread.
    unsafe {
        if face.GetLocality() != DWRITE_LOCALITY_LOCAL {
            return None;
        }
        let file = face.GetFontFile().ok()?;
        let loader: IDWriteLocalFontFileLoader = file.GetLoader().ok()?.cast().ok()?;
        let mut key = std::ptr::null_mut();
        let mut n = 0;
        file.GetReferenceKey(&mut key, &mut n).ok()?;
        if key.is_null() || n == 0 {
            return None;
        }
        let length = loader.GetFilePathLengthFromKey(key, n).ok()? as usize;
        if !(1..32768).contains(&length) {
            return None;
        }
        let mut name = vec![0u16; length + 1];
        loader.GetFilePathFromKey(key, n, &mut name).ok()?;
        if name[length] != 0 || name[..length].contains(&0) {
            return None;
        }
        let path = PathBuf::from(OsString::from_wide(&name[..length]));
        (disk(&path) && matches!(ext(&path).as_str(), "ttf" | "otf" | "ttc" | "otc"))
            .then_some(path)
    }
}
pub(super) fn available(files: &mut Inventory, refresh: bool) {
    // Unsupported factory versions and custom in-memory font loaders
    // leave the normal on-disk font catalogue fully functional.
    let set = unsafe {
        let Ok(factory) = DWriteCreateFactory::<IDWriteFactory3>(DWRITE_FACTORY_TYPE_SHARED) else {
            return;
        };
        let mut collection = None;
        if factory
            .GetSystemFontCollection(false, &mut collection, refresh)
            .is_err()
        {
            return;
        }
        let Some(collection) = collection else {
            return;
        };
        let Ok(set) = collection.GetFontSet() else {
            return;
        };
        set
    };
    let mut seen = HashSet::new();
    for index in 0..unsafe { set.GetFontCount() }.min(40000) {
        if files.len() >= 20000 {
            break;
        }
        let Ok(face) = (unsafe { set.GetFontFaceReference(index) }) else {
            continue;
        };
        let Some(path) = filename(&face) else {
            continue;
        };
        if files.contains_key(&path) || !seen.insert(path.clone()) {
            continue;
        }
        let Ok(path) = path.canonicalize() else {
            continue;
        };
        if !disk(&path)
            || files.contains_key(&path)
            || !matches!(ext(&path).as_str(), "ttf" | "otf" | "ttc" | "otc")
        {
            continue;
        }
        if let Some(rev) = path.metadata().ok().and_then(|m| revision(&m)) {
            files.insert(path, rev);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_local_drive_paths() {
        for file in [r"C:\Windows\Fonts\cambria.ttc", r"\\?\D:\Fonts\file.otf"] {
            assert!(disk(Path::new(file)));
        }
        for file in [
            r"D:file.ttf",
            r"\Windows\Fonts\test.ttf",
            r"\\nas\share\font.ttf",
            r"\\?\UNC\server\folder\file.ttf",
            r"\\.\NUL",
        ] {
            assert!(!disk(Path::new(file)));
        }
    }
    #[test]
    fn registered_system_faces_have_parseable_local_files() {
        let mut files = Inventory::new();
        available(&mut files, true);
        assert!(files.iter().any(|(path, rev)| {
            super::super::enumerate(path, "test", rev).is_ok_and(|list| !list.is_empty())
        }));
        assert!(files.keys().all(|p| disk(p)));
    }
}
