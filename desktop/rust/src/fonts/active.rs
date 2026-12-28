//! Core Text knows about language packs outside /System/Library/Fonts,
//! process registrations and named variable faces. Keep the path private
//! and use the same file ids and revision checks as for an installed font.
use super::{Entry, Face, Inventory, ext, revision};
use crate::util::drained;
use objc2_core_foundation::{
    CFArray, CFBoolean, CFDictionary, CFNumber, CFRetained, CFString, CFType, CFURL,
};
use objc2_core_text::{
    CTFont, CTFontCollection, CTFontDescriptor, kCTFontCollectionRemoveDuplicatesOption,
    kCTFontDisplayNameAttribute, kCTFontFamilyNameAttribute, kCTFontNameAttribute,
    kCTFontStyleNameAttribute, kCTFontSymbolicTrait, kCTFontTraitsAttribute, kCTFontURLAttribute,
};
use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;

pub(super) struct Active {
    path: PathBuf,
    name: String,
    family: String,
    style: String,
    display: String,
    serif: bool,
}
fn identity(d: &CTFontDescriptor) -> Option<(String, PathBuf)> {
    // Check the attribute types before using either Core Foundation value.
    unsafe {
        let path = d
            .attribute(kCTFontURLAttribute)?
            .downcast::<CFURL>()
            .ok()?
            .to_file_path()?;
        if !matches!(ext(&path).as_str(), "ttf" | "otf" | "ttc" | "otc") {
            return None;
        }
        let name = d
            .attribute(kCTFontNameAttribute)?
            .downcast::<CFString>()
            .ok()?
            .to_string();
        Some((name, path))
    }
}
impl Active {
    fn read(d: &CTFontDescriptor) -> Option<Self> {
        // All attributes have documented Core Foundation types. Downcast
        // the optional values before converting to Rust-owned strings.
        unsafe {
            let value = |key: &CFString| {
                d.attribute(key)?
                    .downcast::<CFString>()
                    .ok()
                    .map(|s| s.to_string())
            };
            let (name, path) = identity(d)?;
            let family = value(kCTFontFamilyNameAttribute)?;
            let style = value(kCTFontStyleNameAttribute).unwrap_or_else(|| "Regular".into());
            let display = d
                .localized_attribute(kCTFontDisplayNameAttribute, std::ptr::null_mut())
                .and_then(|v| v.downcast::<CFString>().ok())
                .map(|s| s.to_string())
                .unwrap_or_else(|| name.clone());
            // CSS fallback starts from the actual writing style. Serif
            // faces have a different system substitute for Hebrew and
            // Devanagari, even when both lack a nominal Latin glyph.
            let serif = d
                .attribute(kCTFontTraitsAttribute)
                .and_then(|v| v.downcast::<CFDictionary>().ok())
                // Core Text supplies CFString keys and retained CF
                // values. Check the actual number type separately.
                .and_then(|traits| {
                    CFRetained::cast_unchecked::<CFDictionary<CFString, CFType>>(traits)
                        .get(kCTFontSymbolicTrait)
                })
                .and_then(|v| v.downcast::<CFNumber>().ok())
                .and_then(|n| n.as_i64())
                .is_some_and(|n| matches!((n as u32) >> 28, 1..=5 | 7));
            Some(Self {
                serif,
                path,
                name,
                family,
                style,
                display,
            })
        }
    }
    fn preferred(&self) -> Option<PathBuf> {
        // Resolve duplicates such as the system's separate PingFang UI
        // collection and a user's corrected copy of an existing typeface.
        preferred(&self.name)
    }
}
fn preferred(name: &str) -> Option<PathBuf> {
    unsafe {
        let font = CTFont::with_name(&CFString::from_str(name), 12., std::ptr::null());
        if font.post_script_name().to_string() != name {
            return None;
        }
        font.attribute(kCTFontURLAttribute)?
            .downcast::<CFURL>()
            .ok()?
            .to_file_path()?
            .canonicalize()
            .ok()
    }
}
pub(super) fn fallback(name: &str) -> Option<PathBuf> {
    if !matches!(
        name,
        "ZapfDingbatsITC"
            | "LucidaGrande"
            | "LucidaGrande-Bold"
            | "GeezaPro"
            | "GeezaPro-Bold"
            | "Thonburi"
            | "Thonburi-Bold"
            | "KohinoorDevanagari-Regular"
            | "KohinoorDevanagari-Bold"
            | "Helvetica"
            | "Helvetica-Bold"
            | "Helvetica-Oblique"
            | "Helvetica-BoldOblique"
            | "TimesNewRomanPSMT"
            | "TimesNewRomanPS-BoldMT"
            | "TimesNewRomanPS-ItalicMT"
            | "TimesNewRomanPS-BoldItalicMT"
            | "ITFDevanagari-Book"
            | "ITFDevanagari-Bold"
    ) {
        return None;
    }
    let path = preferred(name)?;
    (path.starts_with("/System/Library/Fonts") || path.starts_with("/System/Library/AssetsV2"))
        .then_some(path)
}
// Directory notifications and registration notifications are coalesced
// before rebuilding the list. Mark the old registrations stale immediately
// so a refresh that races the debounce cannot reuse them.
static CHANGES: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
pub(super) fn generation() -> usize {
    CHANGES.load(std::sync::atomic::Ordering::Acquire)
}

// An automatic focus check still scans all the watched directories and
// compares all registered PostScript names. Full matching (including
// localization and duplicate resolution) is needed after a registration
// notification, a changed source, or when either observer is unavailable.
pub(super) fn unchanged(
    scanned: &Inventory,
    entries: &BTreeMap<String, Entry>,
    active: &[Face],
    before: usize,
) -> bool {
    if active.is_empty() || before == 0 || before != generation() || !same_files(scanned, entries) {
        return false;
    }
    // SAFETY: this API returns an immutable array of CFString names.
    let items: CFRetained<CFArray<CFString>> = unsafe {
        CFRetained::cast_unchecked(objc2_core_text::CTFontManagerCopyAvailablePostScriptNames())
    };
    if items.len() != active.len() {
        return false;
    }
    let names = items
        .iter()
        .map(|name| name.to_string())
        .collect::<std::collections::HashSet<_>>();
    names.len() == active.len()
        && active
            .iter()
            .all(|face| names.contains(&face.postscript_name))
        && generation() == before
}
fn same_files(files: &Inventory, entries: &BTreeMap<String, Entry>) -> bool {
    let mut matched = 0;
    for entry in entries.values() {
        if let Some(rev) = files.get(&entry.path) {
            if rev != &entry.revision {
                return false;
            }
            matched += 1;
        } else {
            // A language pack activated outside a watched directory.
            if entry.path.canonicalize().ok().as_ref() != Some(&entry.path)
                || entry
                    .path
                    .metadata()
                    .ok()
                    .and_then(|m| revision(&m))
                    .as_ref()
                    != Some(&entry.revision)
            {
                return false;
            }
        }
    }
    matched == files.len()
}
pub(super) fn available(files: &mut Inventory) -> Vec<Active> {
    // The collection returns an immutable array of CTFontDescriptor.
    let items: CFRetained<CFArray<CTFontDescriptor>> = unsafe {
        let options = CFDictionary::from_slices(
            &[kCTFontCollectionRemoveDuplicatesOption],
            &[CFBoolean::new(true)],
        );
        let fonts = CTFontCollection::from_available_fonts(Some((*options).as_ref()));
        let Some(items) = fonts.matching_font_descriptors() else {
            return Vec::new();
        };
        CFRetained::cast_unchecked(items)
    };
    let mut choices = BTreeMap::new();
    for d in items.iter().take(40000) {
        let Some(mut item) = drained(|| Active::read(&d)) else {
            continue;
        };
        if !files.contains_key(&item.path) {
            let Ok(path) = item.path.canonicalize() else {
                continue;
            };
            if !matches!(ext(&path).as_str(), "ttf" | "otf" | "ttc" | "otc") {
                continue;
            }
            let Some(rev) = path.metadata().ok().and_then(|m| revision(&m)) else {
                continue;
            };
            files.insert(path.clone(), rev);
            item.path = path;
        }
        if choices.contains_key(&item.name)
            && drained(|| item.preferred()).as_ref() != Some(&item.path)
        {
            continue;
        }
        choices.insert(item.name.clone(), item);
    }
    choices.into_values().collect()
}
pub(super) fn resolve(active: Vec<Active>, entries: &BTreeMap<String, Entry>) -> Vec<Face> {
    let by_path = entries
        .values()
        .map(|v| (&v.path, v))
        .collect::<HashMap<_, _>>();
    let mut duplicates = std::collections::HashSet::new();
    let mut seen = std::collections::HashSet::new();
    for f in entries.values().flat_map(|e| &e.faces) {
        if !seen.insert(f.postscript_name.as_str()) {
            duplicates.insert(f.postscript_name.as_str());
        }
    }
    active
        .into_iter()
        .filter_map(|item| {
            // The description is localized. Resolve duplicate font data
            // by PostScript name, as a call to local() would do.
            let chosen = if duplicates.contains(item.name.as_str()) {
                item.preferred()
                    .and_then(|path| by_path.get(&path))
                    .filter(|entry| entry.faces.iter().any(|f| f.postscript_name == item.name))
            } else {
                None
            };
            let file = chosen.or_else(|| by_path.get(&item.path))?;
            // A variable font's named instances share its one SFNT face.
            // Never substitute a different sibling inside a collection.
            let face = match file.faces.as_slice() {
                [one, rest @ ..] if rest.iter().all(|face| face.index == one.index) => one,
                faces => faces.iter().find(|f| f.postscript_name == item.name)?,
            };
            Some(Face {
                map_by_name: file.path.starts_with("/System/Library")
                    && !item.name.starts_with("PingFang"),
                serif: item.serif,
                postscript_name: item.name,
                family: item.family,
                style: item.style,
                full_name: item.display,
                ..face.clone()
            })
        })
        .collect()
}
// Font Book and language packs can change the active registry without
// touching a watched font folder. Coalesce both sources in the same queue.
pub(super) fn listen(send: crossbeam_channel::Sender<()>) {
    use objc2_core_foundation::{CFNotificationCenter, CFNotificationSuspensionBehavior};
    use objc2_core_text::kCTFontManagerRegisteredFontsChangedNotification as CHANGED;
    use std::{ffi::c_void, sync::OnceLock};
    static CHANNEL: OnceLock<crossbeam_channel::Sender<()>> = OnceLock::new();
    unsafe extern "C-unwind" fn changed(
        _center: *mut CFNotificationCenter,
        _observer: *mut c_void,
        _name: *const CFString,
        _object: *const c_void,
        _info: *const CFDictionary,
    ) {
        use std::sync::atomic::Ordering;
        // Zero also means the two observers are not installed yet.
        if generation() != 0 {
            CHANGES.fetch_add(1, Ordering::Release);
        }
        if let Some(tx) = CHANNEL.get() {
            let _ = tx.try_send(());
        }
    }
    if CHANNEL.set(send).is_err() {
        return;
    }
    // The single desktop instance and this callback live for the entire
    // process. No pointers to borrowed or foreign data escape the call.
    let mut count = 0;
    for center in [
        CFNotificationCenter::local_center(),
        CFNotificationCenter::distributed_center(),
    ]
    .into_iter()
    .flatten()
    {
        count += 1;
        unsafe {
            center.add_observer(
                std::ptr::addr_of!(CHANNEL).cast(),
                Some(changed),
                Some(CHANGED),
                std::ptr::null(),
                CFNotificationSuspensionBehavior::Coalesce,
            );
        }
    }
    if count == 2 {
        CHANGES.store(1, std::sync::atomic::Ordering::Release);
    }
}

pub(super) const SUBSTITUTES: [&str; 13] = [
    "HiraginoSans-W3",
    "HiraginoSans-W6",
    "PingFangSC-Regular",
    "PingFangSC-Semibold",
    "PingFangTC-Regular",
    "PingFangTC-Semibold",
    "AppleSDGothicNeo-Regular",
    "AppleSDGothicNeo-Bold",
    "STSongti-SC-Regular",
    "STSongti-SC-Bold",
    "HiraMinProN-W3",
    "HiraMinProN-W6",
    "AppleMyungjo",
];
/// A Latin font without kanji still needs the rotation axis of its CJK
/// substitute for a vertical line. Read six characters, leaving complete
/// system fonts unloaded until the user actually types in their script.
pub(super) fn column_axes(out: &mut Vec<u8>) {
    use objc2_core_foundation::CGRect;
    use objc2_core_text::CTFontOrientation;
    use std::ptr::NonNull;
    let mut chars = [0x7b2c_u16, 0x916c, 0x58a8, 0x9f0e, 0x91cf, 0x610f];
    let mut glyphs = [0_u16; 6];
    for name in SUBSTITUTES {
        let mut boxes = [CGRect::default(); 6];
        // The aligned input and output buffers each contain six elements.
        let axis = unsafe {
            let font = CTFont::with_name(&CFString::from_str(name), 1000., std::ptr::null());
            if font.post_script_name().to_string() != name
                || !font.glyphs_for_characters(
                    NonNull::from(&mut chars[0]),
                    NonNull::from(&mut glyphs[0]),
                    6,
                )
            {
                continue;
            }
            if font.has_table(u32::from_be_bytes(*b"hvgl")) {
                // Match the outline's control bounds. Typographic bounds
                // on these faces are snapped outwards to whole units.
                let mut low = f64::INFINITY;
                let mut high = f64::NEG_INFINITY;
                for glyph in glyphs {
                    if let Some(path) = font.path_for_glyph(glyph, std::ptr::null()) {
                        let rect = objc2_core_graphics::CGPath::bounding_box(Some(&path));
                        low = low.min(rect.origin.y);
                        high = high.max(rect.origin.y + rect.size.height);
                    }
                }
                if low >= high {
                    continue;
                }
                0.5 + (high + low) / 2000.
            } else {
                let bounds = font.bounding_rects_for_glyphs(
                    CTFontOrientation::Horizontal,
                    NonNull::from(&mut glyphs[0]),
                    boxes.as_mut_ptr(),
                    6,
                );
                0.5 + (bounds.origin.y + bounds.size.height / 2.) / 1000.
            }
        };
        if !(0.5..=1.5).contains(&axis) {
            continue;
        }
        let key = format!("axis:{name}");
        out.extend_from_slice(&(key.len() as u16).to_le_bytes());
        out.extend_from_slice(&8u32.to_le_bytes());
        out.extend_from_slice(key.as_bytes());
        out.extend_from_slice(&axis.to_le_bytes());
    }
}
#[cfg(test)]
mod tests {
    #[test]
    fn new_files_and_changed_sources_need_fresh_descriptions() {
        use super::{Entry, same_files};
        let path = std::path::PathBuf::from("first.ttc");
        let revision = "one".to_owned();
        let entry = Entry {
            path: path.clone(),
            revision: revision.clone(),
            faces: vec![],
        };
        let mut entries = std::collections::BTreeMap::from([("previous".to_owned(), entry)]);
        let files = [(path.clone(), revision)].into();
        assert!(same_files(&files, &entries));
        let mut changed = files.clone();
        changed.insert(path.clone(), "new".into());
        assert!(!same_files(&changed, &entries));
        let mut added = files.clone();
        added.insert("extra.otf".into(), "new".into());
        assert!(!same_files(&added, &entries));
        assert!(!same_files(&Default::default(), &entries));
        let extra = tempfile::NamedTempFile::new().unwrap();
        extra.as_file().set_len(64).unwrap();
        let entry = Entry {
            path: extra.path().canonicalize().unwrap(),
            revision: super::revision(&extra.as_file().metadata().unwrap()).unwrap(),
            faces: vec![],
        };
        entries.insert("language-pack".to_owned(), entry);
        assert!(same_files(&files, &entries));
        extra.as_file().set_len(96).unwrap();
        assert!(!same_files(&files, &entries));
    }

    #[test]
    fn local_registration_coalesces() {
        use objc2_core_foundation::CFNotificationCenter;
        use objc2_core_text::kCTFontManagerRegisteredFontsChangedNotification as CHANGED;
        let (send, recv) = crossbeam_channel::bounded(1);
        super::listen(send);
        let before = super::generation();
        let center = CFNotificationCenter::local_center().unwrap();
        for _ in 0..3 {
            // The local center never notifies any other process.
            unsafe {
                center.post_notification(Some(CHANGED), std::ptr::null(), None, true);
            }
        }
        assert_eq!(recv.try_recv(), Ok(()));
        assert!(recv.try_recv().is_err());
        if before != 0 {
            assert!(super::generation() >= before + 3);
        }
    }
}
