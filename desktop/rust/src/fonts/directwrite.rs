//! Windows may register typefaces outside the user's and system Fonts
//! folders. DirectWrite gives us the local file references without
//! downloading any optional language packs or exposing paths to the page.
use super::{Inventory, ext, revision};
use std::collections::HashSet;
use std::ffi::OsString;
use std::os::windows::ffi::OsStringExt;
use std::path::{Component, Path, PathBuf, Prefix};
use windows::Win32::Graphics::DirectWrite::{
    DWRITE_FACTORY_TYPE_SHARED, DWRITE_LOCALITY_LOCAL, DWriteCreateFactory, IDWriteFactory,
    IDWriteFactory3, IDWriteFontCollection, IDWriteFontFile, IDWriteFontSet,
    IDWriteLocalFontFileLoader,
};
use windows::core::Interface;

fn disk(path: &Path) -> bool {
    path.is_absolute()
        && matches!(path.components().next(),Some(Component::Prefix(p)) if matches!(p.kind(),Prefix::Disk(_)|Prefix::VerbatimDisk(_)))
}
fn filename(file: &IDWriteFontFile) -> Option<PathBuf> {
    // DirectWrite owns the reference key. Keep file and loader live
    // through both uses, and leave the COM pointer on this thread.
    unsafe {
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
fn local_set(refresh: bool) -> Option<IDWriteFontSet> {
    let mut collection = None;
    // SAFETY: DirectWrite initializes the collection for this call. Do
    // not include downloadable fonts in the set exposed to the editor.
    unsafe {
        let factory = DWriteCreateFactory::<IDWriteFactory3>(DWRITE_FACTORY_TYPE_SHARED).ok()?;
        factory
            .GetSystemFontCollection(false, &mut collection, refresh)
            .ok()?;
        collection?.GetFontSet().ok()
    }
}

// Older DirectWrite implementations can expose local families but no
// font set. Only use face creation on that path, never during the normal
// fast enumeration. Multi-file legacy faces cannot be opened as one font.
fn families(collection: &IDWriteFontCollection, mut add: impl FnMut(&IDWriteFontFile) -> bool) {
    let mut remaining = 40000;
    // SAFETY: indices come from the COM collections. GetFiles is called
    // with an array of exactly one live slot after checking its count.
    unsafe {
        for index in 0..collection.GetFontFamilyCount().min(20000) {
            let Ok(family) = collection.GetFontFamily(index) else {
                continue;
            };
            for i in 0..family.GetFontCount().min(remaining) {
                remaining -= 1;
                let Ok(font) = family.GetFont(i) else {
                    continue;
                };
                let Ok(face) = font.CreateFontFace() else {
                    continue;
                };
                let mut count = 0;
                let mut file = None;
                if face.GetFiles(&mut count, None).is_ok()
                    && count == 1
                    && face.GetFiles(&mut count, Some(&mut file)).is_ok()
                    && let Some(file) = file
                    && !add(&file)
                {
                    return;
                }
            }
            if remaining == 0 {
                break;
            }
        }
    }
}

fn local_families(refresh: bool) -> Option<IDWriteFontCollection> {
    let mut collection = None;
    // SAFETY: this API returns the installed system collection and
    // retains its own references after the factory is released.
    unsafe {
        let factory = DWriteCreateFactory::<IDWriteFactory>(DWRITE_FACTORY_TYPE_SHARED).ok()?;
        factory
            .GetSystemFontCollection(&mut collection, refresh)
            .ok()?;
    }
    collection
}

fn insert(files: &mut Inventory, seen: &mut HashSet<PathBuf>, file: &IDWriteFontFile) {
    let Some(path) = filename(file) else { return };
    if files.contains_key(&path) || !seen.insert(path.clone()) {
        return;
    }
    let Ok(path) = path.canonicalize() else {
        return;
    };
    if !disk(&path)
        || files.contains_key(&path)
        || !matches!(ext(&path).as_str(), "ttf" | "otf" | "ttc" | "otc")
    {
        return;
    }
    if let Some(rev) = path.metadata().ok().and_then(|m| revision(&m)) {
        files.insert(path, rev);
    }
}

pub(super) fn available(files: &mut Inventory, refresh: bool) {
    if files.len() >= 20000 {
        return;
    }
    let mut seen = HashSet::new();
    if let Some(set) = local_set(refresh) {
        // SAFETY: use only local face references owned by this set.
        for index in 0..unsafe { set.GetFontCount() }.min(40000) {
            let Ok(face) = (unsafe { set.GetFontFaceReference(index) }) else {
                continue;
            };
            if unsafe { face.GetLocality() } != DWRITE_LOCALITY_LOCAL {
                continue;
            }
            if let Ok(file) = unsafe { face.GetFontFile() } {
                insert(files, &mut seen, &file);
                if files.len() >= 20000 {
                    break;
                }
            }
        }
    } else if let Some(collection) = local_families(refresh) {
        families(&collection, |file| {
            insert(files, &mut seen, file);
            files.len() < 20000
        });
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
    fn family_enumeration_resolves_local_font_data() {
        let mut files = Inventory::new();
        let mut seen = HashSet::new();
        let collection = local_families(false).unwrap();
        families(&collection, |file| {
            insert(&mut files, &mut seen, file);
            files.len() < 16
        });
        assert!(files.iter().any(|(path, rev)| {
            super::super::enumerate(path, "family", rev).is_ok_and(|list| !list.is_empty())
        }));
        assert!(files.keys().all(|p| disk(p)));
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
