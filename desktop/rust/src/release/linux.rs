//! Distinguish the mounted application from a distribution package, the
//! portable tarball and a parent application which also used an AppImage.
use anyhow::{Result, ensure};
use std::{
    fs::{self, File, Metadata},
    io::{Read, Seek, SeekFrom},
    os::unix::fs::MetadataExt,
    path::{Path, PathBuf},
};

const ENTRY: &str = "fr.hayasaku.typer_studio.rust.desktop";
const ELF_CPU: u16 = if cfg!(target_arch = "aarch64") {
    183
} else {
    62
};

pub(super) fn check_binary(file: &Path, image: bool) -> Result<()> {
    let mut input = File::open(file)?;
    let mut hdr = [0; 64];
    input.read_exact(&mut hdr)?;
    ensure!(
        &hdr[..6] == b"\x7fELF\x02\x01" && u16::from_le_bytes([hdr[18], hdr[19]]) == ELF_CPU,
        "Wrong Linux executable"
    );
    ensure!(
        (&hdr[8..11] == b"AI\x02") == image,
        "Wrong Linux package type"
    );
    if image {
        // In the pinned type-2 launcher the SquashFS starts immediately
        // after the ELF64 section table. Never execute a staged package
        // just to ask it for its format or its filesystem offset.
        let table = u64::from_le_bytes(hdr[40..48].try_into().unwrap());
        let width = u16::from_le_bytes([hdr[58], hdr[59]]);
        let count = u16::from_le_bytes([hdr[60], hdr[61]]);
        ensure!(
            width == 64 && count != 0 && (64..super::MAX).contains(&table),
            "Invalid launcher"
        );
        let offset = table + u64::from(width) * u64::from(count);
        input.seek(SeekFrom::Start(offset))?;
        let mut block = [0; 48];
        input.read_exact(&mut block)?;
        let used = u64::from_le_bytes(block[40..48].try_into().unwrap());
        ensure!(
            &block[..4] == b"hsqs"
                && used >= 96
                && used <= input.metadata()?.len().saturating_sub(offset),
            "Incomplete AppImage"
        );
    }
    Ok(())
}

fn mounted(exe: &Path, dir: &Path, image: &Path) -> Option<PathBuf> {
    if !dir.is_absolute() || !image.is_absolute() {
        return None;
    }
    let dir = dir.canonicalize().ok()?;
    if dir.join("typer-studio-rust") != exe
        || dir.join("AppRun").canonicalize().ok()? != exe
        || !dir.join(ENTRY).is_file()
    {
        return None;
    }
    let file = image.canonicalize().ok()?;
    if file == exe || !file.is_file() {
        return None;
    }
    check_binary(&file, true).ok()?;
    Some(file)
}
pub(crate) fn app_image(exe: &Path) -> Option<PathBuf> {
    let app = std::env::var_os("APPIMAGE")?;
    let dir = std::env::var_os("APPDIR")?;
    mounted(exe, Path::new(&dir), Path::new(&app))
}

// A downloaded update may sit in a running editor for hours. Don't
// overwrite a new copy the user has installed in the meantime, even when
// it has the same file name and length.
pub(super) fn unchanged(path: &Path, initial: &Metadata) -> bool {
    fs::symlink_metadata(path).is_ok_and(|now| {
        now.is_file()
            && initial.is_file()
            && now.dev() == initial.dev()
            && now.ino() == initial.ino()
            && now.len() == initial.len()
            && now.ctime() == initial.ctime()
            && now.ctime_nsec() == initial.ctime_nsec()
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;
    #[test]
    fn only_a_matching_mount_can_supply_the_relaunch_path() {
        let dir = tempfile::tempdir().unwrap();
        let base = dir.path();
        let exe = base.join("typer-studio-rust");
        let image = base.join("TypeR image");
        fs::copy("/usr/bin/true", &exe).unwrap();
        check_binary(&exe, false).unwrap();
        assert!(check_binary(&exe, true).is_err());
        let mut bytes = [0u8; 224];
        bytes[..6].copy_from_slice(b"\x7fELF\x02\x01");
        bytes[8..11].copy_from_slice(b"AI\x02");
        bytes[18..20].copy_from_slice(&ELF_CPU.to_le_bytes());
        bytes[40] = 64;
        bytes[58] = 64;
        bytes[60] = 1;
        bytes[128..132].copy_from_slice(b"hsqs");
        bytes[168] = 96;
        fs::write(&image, bytes).unwrap();
        check_binary(&image, true).unwrap();
        assert!(check_binary(&image, false).is_err());
        assert_eq!(mounted(&exe, base, &image), None);
        symlink("typer-studio-rust", base.join("AppRun")).unwrap();
        fs::write(base.join(ENTRY), b"[Desktop Entry]").unwrap();
        assert_eq!(mounted(&exe, base, &image), Some(image.clone()));
        assert_eq!(mounted(&exe, base, Path::new("TypeR image")), None);
        assert_eq!(mounted(&exe, &base.join("usr"), &image), None);
        assert_eq!(mounted(Path::new("/usr/bin/true"), base, &image), None);
        let before = image.metadata().unwrap();
        assert!(unchanged(&image, &before));
        let other = base.join("other");
        fs::write(&other, bytes).unwrap();
        fs::rename(&other, &image).unwrap();
        assert!(!unchanged(&image, &before));
        fs::write(&image, &bytes[..223]).unwrap();
        assert!(check_binary(&image, true).is_err());
        assert_eq!(mounted(&exe, base, &image), None);
        bytes[40..48].fill(255);
        fs::write(&image, bytes).unwrap();
        assert!(check_binary(&image, true).is_err());
    }
}
