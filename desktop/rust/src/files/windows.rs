//! Compare the actual open file, even if a different document inherits
//! its path, creation time, last write time and byte count.
use std::{
    fmt::Write,
    fs::{File, OpenOptions},
    io,
    os::windows::{fs::OpenOptionsExt, io::AsRawHandle},
    path::Path,
};
use windows_sys::Win32::Storage::FileSystem::{
    BY_HANDLE_FILE_INFORMATION, FILE_BASIC_INFO, FILE_FLAG_OPEN_REPARSE_POINT, FILE_ID_INFO,
    FILE_READ_ATTRIBUTES, FileBasicInfo, FileIdInfo, GetFileInformationByHandle,
    GetFileInformationByHandleEx,
};

pub(super) fn attributes(path: &Path) -> io::Result<File> {
    OpenOptions::new()
        .access_mode(FILE_READ_ATTRIBUTES)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)
}

fn identity(file: &File) -> Option<(u64, u128)> {
    let handle = file.as_raw_handle();
    let mut id = FILE_ID_INFO::default();
    // SAFETY: file owns the handle for the duration of both synchronous
    // calls. Each information class uses its own exact output type and size.
    unsafe {
        if GetFileInformationByHandleEx(
            handle,
            FileIdInfo,
            (&raw mut id).cast(),
            std::mem::size_of_val(&id) as u32,
        ) != 0
        {
            return Some((
                id.VolumeSerialNumber,
                u128::from_le_bytes(id.FileId.Identifier),
            ));
        }
        // Some filesystems only expose the earlier 64-bit identifier.
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        if GetFileInformationByHandle(handle, &mut info) == 0 {
            return None;
        }
        let index = (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow);
        Some((u64::from(info.dwVolumeSerialNumber), u128::from(index)))
    }
}

// A moved temporary handle can still report an unknown volume. Hold the
// installed file by its new name before releasing the writer to finalize
// its timestamps. Never adopt the revision of an unrelated replacement.
pub(super) fn receipt(path: &Path, saved: File) -> File {
    if let Some((old_volume, old_id)) = identity(&saved)
        && old_id != 0
        && let Ok(installed) = attributes(path)
        && let Some((volume, id)) = identity(&installed)
        && old_id == id
        && (old_volume == 0 || old_volume == volume)
    {
        return installed;
    }
    saved
}

pub(super) fn extend(stamp: &mut String, file: &File) {
    if let Some((volume, id)) = identity(file) {
        let _ = write!(stamp, ":{volume}:{id}");
    }
    let mut basic = FILE_BASIC_INFO::default();
    // SAFETY: file and the correctly sized output record outlive the call.
    if unsafe {
        GetFileInformationByHandleEx(
            file.as_raw_handle(),
            FileBasicInfo,
            (&raw mut basic).cast(),
            std::mem::size_of_val(&basic) as u32,
        )
    } != 0
    {
        let _ = write!(stamp, ":{}", basic.ChangeTime);
    }
}
