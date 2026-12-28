use anyhow::{Context, Result, ensure};
use serde::Serialize;
use std::{
    fs,
    io::{self, Read, Write},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

pub fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

/// Let Read fill Vec's spare capacity rather than zeroing every page
/// before copying it. A member must never consume the next one's header.
pub fn append_exact(reader: impl Read, out: &mut Vec<u8>, size: usize) -> io::Result<()> {
    out.try_reserve_exact(size)
        .map_err(|_| io::ErrorKind::OutOfMemory)?;
    if reader.take(size as u64).read_to_end(out)? != size {
        return Err(io::ErrorKind::UnexpectedEof.into());
    }
    Ok(())
}

pub fn read_bytes(reader: impl Read, size: usize) -> io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    append_exact(reader, &mut bytes, size)?;
    Ok(bytes)
}

pub fn token() -> String {
    let mut buf = [0; 16];
    getrandom::fill(&mut buf).expect("system entropy");
    format!("{:032x}", u128::from_le_bytes(buf))
}

pub fn profile() -> Result<PathBuf> {
    let path = if let Some(path) = std::env::var_os("TYPER_USER_DATA") {
        PathBuf::from(path)
    } else {
        dirs::config_dir()
            .context("No application support directory")?
            .join("TypeR Studio Rust")
    };
    fs::create_dir_all(&path)?;
    Ok(path.canonicalize()?)
}

pub fn atomic_write(path: &Path, bytes: &[u8]) -> Result<()> {
    let parent = path.parent().context("Missing parent")?;
    fs::create_dir_all(parent)?;
    let mut tmp = tempfile::NamedTempFile::new_in(parent)?;
    tmp.write_all(bytes)?;
    tmp.as_file().sync_data()?;
    tmp.persist(path)?;
    Ok(())
}

pub fn write_json(path: &Path, value: &impl Serialize) -> Result<()> {
    atomic_write(path, &serde_json::to_vec(value)?)
}

pub fn read_json<T: serde::de::DeserializeOwned>(path: &Path) -> Option<T> {
    serde_json::from_slice(&fs::read(path).ok()?).ok()
}

pub fn leaf(name: &str) -> Result<&str> {
    ensure!(
        !name.is_empty() && name != "." && name != ".." && !name.contains(['/', '\\', '\0']),
        "Invalid name"
    );
    #[cfg(windows)]
    {
        let stem = name
            .split('.')
            .next()
            .unwrap_or("")
            .trim_end()
            .to_ascii_uppercase();
        ensure!(
            !name.contains(':')
                && !name.ends_with([' ', '.'])
                && !matches!(&*stem, "CON" | "NUL" | "PRN" | "AUX")
                && !(stem.len() == 4
                    && (stem.starts_with("COM") || stem.starts_with("LPT"))
                    && stem.as_bytes()[3].is_ascii_digit()),
            "Invalid name"
        );
    }
    Ok(name)
}

// Rust returns verbatim paths on Windows. Do not pass a drive or UNC
// prefix that Photoshop's File() and the TypeR panel cannot recognise.
// Keep the original absolute path internally for access control and I/O.
pub fn display_path(path: &Path) -> PathBuf {
    #[cfg(windows)]
    if let Some(s) = path.to_str() {
        if let Some(share) = s.strip_prefix(r"\\?\UNC\") {
            return PathBuf::from(format!(r"\\{share}"));
        }
        if let Some(disk) = s.strip_prefix(r"\\?\")
            && disk.as_bytes().get(1) == Some(&b':')
            && disk.as_bytes()[0].is_ascii_alphabetic()
        {
            return PathBuf::from(disk);
        }
    }
    path.to_owned()
}

pub fn ext(path: &Path) -> String {
    path.extension()
        .and_then(|v| v.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase()
}

pub fn log(dir: &Path, message: impl std::fmt::Display) {
    let path = dir.join("logs/main.log");
    let _ = fs::create_dir_all(path.parent().unwrap());
    if fs::metadata(&path).is_ok_and(|m| m.len() > 256 * 1024) {
        let _ = fs::rename(&path, dir.join("logs/main.old.log"));
    }
    if let Ok(mut file) = fs::OpenOptions::new().append(true).create(true).open(&path) {
        let mut line: String = message.to_string().chars().take(4000).collect();
        if let Some(home) = dirs::home_dir() {
            line = line.replace(&*home.to_string_lossy(), "~");
        }
        let _ = writeln!(
            file,
            "{} TypeR Studio Rust {} {}",
            now(),
            env!("CARGO_PKG_VERSION"),
            line
        );
    }
}
pub fn hidden(exe: &Path) -> std::process::Command {
    let mut command = std::process::Command::new(exe);
    // Keep host allocator settings out of Python, Torch and local AI.
    #[cfg(target_os = "macos")]
    if std::env::var_os(crate::HOST_CACHE.0).as_deref()
        == Some(std::ffi::OsStr::new(crate::HOST_CACHE.1))
    {
        command.env_remove(crate::HOST_CACHE.0);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    command.stdin(std::process::Stdio::null());
    command
}

/// Free what a system call leaves for later on this thread. AppKit only does
/// it on the window's thread. On any other one, the objects behind every
/// font, response or file URL would otherwise stay until the thread ends.
pub fn drained<T>(work: impl FnOnce() -> T) -> T {
    #[cfg(target_os = "macos")]
    return objc2::rc::autoreleasepool(|_| work());
    #[cfg(not(target_os = "macos"))]
    work()
}

/// Give the pages which a finished job left empty back to the system. The
/// allocator keeps them for a next job that may never come.
pub fn settle() {
    #[cfg(target_os = "macos")]
    // SAFETY: a null zone means every zone, and any thread may call this.
    unsafe {
        unsafe extern "C" {
            fn malloc_zone_pressure_relief(zone: *mut std::ffi::c_void, goal: usize) -> usize;
        }
        malloc_zone_pressure_relief(std::ptr::null_mut(), 0);
    }
    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    // SAFETY: glibc takes its own locks.
    unsafe {
        libc::malloc_trim(0);
    }
}

/// Someone is waiting for this thread. Without it macOS may start the work
/// on an efficiency core, at a low clock.
pub fn urgent() {
    #[cfg(target_os = "macos")]
    // SAFETY: only changes the class of the calling thread.
    unsafe {
        libc::pthread_set_qos_class_self_np(libc::qos_class_t::QOS_CLASS_USER_INTERACTIVE, 0);
    }
}

#[test]
fn bounded_reads_keep_the_prefix_and_leave_the_following_record_unread() {
    let mut input = &b"onetwoend"[..];
    let mut data = b"abc".to_vec();
    append_exact(&mut input, &mut data, 3).unwrap();
    assert_eq!(data, b"abcone");
    assert!(read_bytes(&mut input, 0).unwrap().is_empty());
    assert_eq!(read_bytes(&mut input, 3).unwrap(), b"two");
    assert_eq!(input, b"end");
    assert_eq!(
        read_bytes(input, 4).unwrap_err().kind(),
        io::ErrorKind::UnexpectedEof
    );
    assert_eq!(
        read_bytes(&b""[..], usize::MAX).unwrap_err().kind(),
        io::ErrorKind::OutOfMemory
    );
}
