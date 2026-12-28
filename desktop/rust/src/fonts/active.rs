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
fn descriptors(unique: bool) -> Option<CFRetained<CFArray<CTFontDescriptor>>> {
    // Core Text returns immutable arrays of CTFontDescriptor, with an
    // optional dictionary of string keys and boolean values.
    unsafe {
        let options = CFDictionary::from_slices(
            &[kCTFontCollectionRemoveDuplicatesOption],
            &[CFBoolean::new(true)],
        );
        let fonts = CTFontCollection::from_available_fonts(unique.then_some((*options).as_ref()));
        Some(CFRetained::cast_unchecked(
            fonts.matching_font_descriptors()?,
        ))
    }
}
// A focus change asks for new files even when Font Book has sent no
// notification. Check the names and backing files before asking Core
// Text to localize and deduplicate every face again. A real notification
// always goes through available(), even when the file dates are unchanged.
pub(super) fn unchanged(
    scanned: &Inventory,
    entries: &BTreeMap<String, Entry>,
    active: &[Face],
) -> bool {
    if active.is_empty() || scanned.len() > entries.len() {
        return false;
    }
    let Some(items) = descriptors(false) else {
        return false;
    };
    if items.len() > 40000 || items.len() < active.len() {
        return false;
    }
    let mut files = scanned.clone();
    let mut names = HashMap::with_capacity(active.len());
    for d in items.iter() {
        let Some((name, mut path)) = identity(&d) else {
            return false;
        };
        if !files.contains_key(&path) {
            let Ok(key) = path.canonicalize() else {
                return false;
            };
            let Some(rev) = key.metadata().ok().and_then(|m| revision(&m)) else {
                return false;
            };
            files.insert(key.clone(), rev);
            path = key;
        }
        if names.contains_key(&name) {
            let Some(chosen) = preferred(&name) else {
                return false;
            };
            path = chosen;
        }
        names.insert(name, path);
    }
    same_sources(&files, entries, active, &names)
}
fn same_sources(
    files: &Inventory,
    entries: &BTreeMap<String, Entry>,
    active: &[Face],
    names: &HashMap<String, PathBuf>,
) -> bool {
    names.len() == active.len()
        && files.len() == entries.len()
        && entries
            .values()
            .all(|e| files.get(&e.path) == Some(&e.revision))
        && active.iter().all(|face| {
            entries
                .get(&face.id)
                .is_some_and(|e| names.get(&face.postscript_name) == Some(&e.path))
        })
}

pub(super) fn available(files: &mut Inventory) -> Vec<Active> {
    let Some(items) = descriptors(true) else {
        return Vec::new();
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
        if let Some(tx) = CHANNEL.get() {
            let _ = tx.try_send(());
        }
    }
    if CHANNEL.set(send).is_err() {
        return;
    }
    // The single desktop instance and this callback live for the entire
    // process. No pointers to borrowed or foreign data escape the call.
    for center in [
        CFNotificationCenter::local_center(),
        CFNotificationCenter::distributed_center(),
    ]
    .into_iter()
    .flatten()
    {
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
    fn new_files_and_changed_registrations_need_fresh_descriptions() {
        use super::{Entry, Face, same_sources};
        let path = std::path::PathBuf::from("first.ttc");
        let revision = "one".to_owned();
        let entry = Entry {
            path: path.clone(),
            revision: revision.clone(),
            faces: vec![],
        };
        let entries = [("previous".to_owned(), entry)].into();
        let active = [Face {
            postscript_name: "Face-One".into(),
            full_name: "Face One".into(),
            family: "Face".into(),
            style: "One".into(),
            id: "previous".into(),
            revision: revision.clone(),
            index: 0,
            map_by_name: false,
            serif: false,
        }];
        let files = [(path.clone(), revision)].into();
        let names = [("Face-One".to_owned(), path.clone())].into();
        let current = |files: &_, names: &_| same_sources(files, &entries, &active, names);
        assert!(current(&files, &names));
        let mut changed = files.clone();
        changed.insert(path.clone(), "new".into());
        assert!(!current(&changed, &names));
        let mut added = files.clone();
        added.insert("extra.otf".into(), "new".into());
        assert!(!current(&added, &names));
        assert!(!current(&Default::default(), &names));
        let mut replaced = names.clone();
        replaced.insert("Face-One".into(), "other.ttc".into());
        assert!(!current(&files, &replaced));
        let renamed = [("Different".to_owned(), path.clone())].into();
        assert!(!current(&files, &renamed));
        let mut registered = names.clone();
        registered.insert("Face-Two".into(), path);
        assert!(!current(&files, &registered));
    }

    #[test]
    fn local_registration_coalesces() {
        use objc2_core_foundation::CFNotificationCenter;
        use objc2_core_text::kCTFontManagerRegisteredFontsChangedNotification as CHANGED;
        let (send, recv) = crossbeam_channel::bounded(1);
        super::listen(send);
        let center = CFNotificationCenter::local_center().unwrap();
        for _ in 0..3 {
            // The local center never notifies any other process.
            unsafe {
                center.post_notification(Some(CHANGED), std::ptr::null(), None, true);
            }
        }
        assert_eq!(recv.try_recv(), Ok(()));
        assert!(recv.try_recv().is_err());
    }
}
