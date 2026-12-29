// The editor never passes a host path to the read or write operations. A grant
// originates at a picker, a system open event or a drop. Only the opaque key and
// the relative components need to survive structured cloning into IndexedDB.
use crate::{
    assets::mime,
    util::{ext, leaf, read_bytes, read_json, token, write_json},
};
use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs::{self, File, Metadata},
    io::{self, Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Instant, UNIX_EPOCH},
};
use tempfile::NamedTempFile;

#[cfg(windows)]
mod windows;

#[derive(Clone, Debug, Serialize, Deserialize)]
struct Grant {
    path: PathBuf,
    folder: bool,
    writable: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize, Eq, PartialEq, Hash)]
pub struct Key {
    pub token: String,
    #[serde(default)]
    pub parts: Vec<String>,
}

impl Key {
    fn child(&self, name: &str) -> Result<Self> {
        leaf(name)?;
        ensure!(
            self.parts.len() < 128 && !name.starts_with('.') && !name.contains(':'),
            "NotAllowedError"
        );
        let mut child = self.clone();
        child.parts.push(name.to_owned());
        Ok(child)
    }
}

// Populate a private sibling without a second pathname lookup of the
// source. If copy-on-write is unavailable the caller streams the records.
#[cfg(target_os = "macos")]
fn clone_for_update(input: &File, path: &Path) -> Option<NamedTempFile> {
    use std::{
        ffi::CString,
        os::unix::{ffi::OsStrExt, io::AsRawFd},
    };
    tempfile::Builder::new()
        .prefix(".typer-")
        .make_in(path.parent()?, |dest| {
            let name = CString::new(dest.as_os_str().as_bytes())?;
            // SAFETY: the source remains open and name is NUL-terminated for
            // the duration of this call. fclonefileat creates a new file only.
            if unsafe { libc::fclonefileat(input.as_raw_fd(), libc::AT_FDCWD, name.as_ptr(), 0) }
                != 0
            {
                return Err(io::Error::last_os_error());
            }
            use std::os::unix::fs::OpenOptionsExt;
            fs::OpenOptions::new()
                .read(true)
                .write(true)
                .custom_flags(libc::O_NOFOLLOW)
                .open(dest)
                .inspect_err(|_| {
                    let _ = fs::remove_file(dest);
                })
        })
        .ok()
}
#[cfg(not(target_os = "macos"))]
fn clone_for_update(_: &File, _: &Path) -> Option<NamedTempFile> {
    None
}

// Hold the source inode across atomic replacements. Where the volume
// supports it, a private, unlinked copy-on-write clone also survives
// in-place edits without duplicating all the pixels in memory.
pub(crate) fn pinned_copy(input: &File) -> io::Result<File> {
    #[cfg(target_os = "macos")]
    if let Some(copy) = clone_for_update(input, &std::env::temp_dir().join("source")) {
        return Ok(copy.into_file());
    }
    #[cfg(target_os = "linux")]
    {
        use std::os::fd::AsRawFd;
        if let Ok(copy) = tempfile::tempfile() {
            // SAFETY: FICLONE takes an open source descriptor by value.
            // Both the source and the private destination live past ioctl.
            if unsafe { libc::ioctl(copy.as_raw_fd(), libc::FICLONE, input.as_raw_fd()) } == 0 {
                return Ok(copy);
            }
        }
    }
    input.try_clone()
}

fn name(path: &Path) -> String {
    path.file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned()
}

fn info(key: &Key, path: &Path, folder: bool) -> Value {
    json!({"key":key, "name":name(path),"kind":if folder{"directory"}else{"file"}})
}

fn stamp(meta: &Metadata) -> String {
    let ticks = meta
        .modified()
        .ok()
        .and_then(|v| v.duration_since(UNIX_EPOCH).ok())
        .unwrap_or_default()
        .as_nanos();
    let len = meta.len();
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        // A writer may preserve both the file size and modification time,
        // even while overwriting the same inode.
        format!(
            "{}:{}:{len}:{ticks}:{}:{}",
            meta.dev(),
            meta.ino(),
            meta.ctime(),
            meta.ctime_nsec()
        )
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        format!("{}:{len}:{ticks}", meta.creation_time())
    }
    #[cfg(not(any(unix, windows)))]
    format!("{len}:{ticks}")
}

// Require file identity and change time in addition to length and mtime.
// Windows can return a shorter stamp on filesystems missing either property.
pub(crate) fn strong_stamp(stamp: &str) -> bool {
    stamp.split(':').count() == 6
}

pub(crate) fn file_stamp(_file: &File, meta: &Metadata) -> String {
    #[cfg(windows)]
    {
        let mut revision = stamp(meta);
        windows::extend(&mut revision, _file);
        revision
    }
    #[cfg(not(windows))]
    stamp(meta)
}

pub(crate) fn saved_version(_path: &Path, file: File) -> io::Result<(Metadata, String)> {
    #[cfg(windows)]
    let file = windows::receipt(_path, file);
    let meta = file.metadata()?;
    let revision = file_stamp(&file, &meta);
    Ok((meta, revision))
}

pub(crate) fn path_version(path: &Path) -> io::Result<(Metadata, String)> {
    #[cfg(windows)]
    {
        let file = windows::attributes(path)?;
        let meta = file.metadata()?;
        let revision = file_stamp(&file, &meta);
        Ok((meta, revision))
    }
    #[cfg(not(windows))]
    {
        let meta = path.symlink_metadata()?;
        let revision = stamp(&meta);
        Ok((meta, revision))
    }
}

fn file_info(path: &Path, meta: &Metadata, revision: Option<&str>) -> Value {
    let modified = meta
        .modified()
        .ok()
        .and_then(|v| v.duration_since(UNIX_EPOCH).ok())
        .unwrap_or_default()
        .as_millis() as u64;
    json!({"size":meta.len(),"modified":modified,"stamp":revision,"name":name(path),"type":mime(path)})
}

pub fn openable(path: &Path) -> bool {
    matches!(
        &*ext(path),
        "png"
            | "jpg"
            | "jpeg"
            | "tif"
            | "tiff"
            | "webp"
            | "psd"
            | "psb"
            | "idml"
            | "indd"
            | "indt"
            | "rar"
            | "zip"
            | "atn"
            | "asl"
            | "sut"
            | "clip"
    )
}

// Children of a granted folder are more restricted than a single file
// explicitly selected by the user. An image export cannot create a program.
fn writable_child(path: &Path) -> bool {
    openable(path)
        || matches!(
            &*ext(path),
            "txt"
                | "json"
                | "tbr"
                | "aco"
                | "ase"
                | "otf"
                | "ttf"
                | "woff"
                | "woff2"
                | "ttc"
                | "otc"
                | "xml"
                | "svg"
                | "pdf"
                | "gif"
                | "csv"
                | "pat"
                | "abr"
                | "cbz"
                | "cbr"
        )
}

struct PendingFile {
    entry: Key,
    path: PathBuf,
    original: Option<String>,
    exclusive: bool,
    last_used: Instant,
    temporary: NamedTempFile,
    parts: crate::psd::write::Parts,
}
type Lease = Arc<Mutex<PendingFile>>;

#[derive(Default)]
struct Active {
    writes: HashMap<String, Lease>,
    known: HashSet<PathBuf>,
}

pub struct Files {
    pub(crate) chapter: crate::archive::ChapterCache,
    store: PathBuf,
    grants: Mutex<BTreeMap<String, Grant>>,
    active: Mutex<Active>,
    // Serialise open/commit transitions, including independent "siloed"
    // streams targeting the same file. Bulk writes do not take this lock.
    transitions: Mutex<()>,
}

impl Files {
    pub fn new(profile: &Path) -> Self {
        let store = profile.join("grants.json");
        Self {
            chapter: Default::default(),
            grants: Mutex::new(read_json(&store).unwrap_or_default()),
            store,
            active: Mutex::default(),
            transitions: Mutex::default(),
        }
    }

    pub fn grant(&self, paths: &[PathBuf], writable: bool, save: bool) -> Result<Vec<Value>> {
        ensure!(!paths.is_empty(), "AbortError");
        let mut grants = self.grants.lock().unwrap();
        let mut additions = BTreeMap::new();
        let mut out = Vec::new();
        for path in paths {
            let path = if save && !path.try_exists()? {
                let parent = path.parent().context("NotFoundError")?.canonicalize()?;
                ensure!(path.symlink_metadata().is_err(), "NotAllowedError");
                parent.join(path.file_name().context("NotAllowedError")?)
            } else {
                path.canonicalize()?
            };
            let folder = path.is_dir();
            ensure!(
                if save {
                    !folder
                } else {
                    folder || path.is_file()
                },
                "TypeMismatchError"
            );
            if folder {
                ensure!(
                    path.parent().is_some()
                        && Some(&path)
                            != dirs::home_dir()
                                .and_then(|p| p.canonicalize().ok())
                                .as_ref()
                        && !path.starts_with(self.store.parent().unwrap()),
                    "NotAllowedError"
                );
            }
            let existing = grants
                .iter()
                .chain(additions.iter())
                .find(|(_, g)| g.path == path && g.folder == folder && g.writable == writable);
            let id = match existing {
                Some((id, _)) => id.clone(),
                None => {
                    let id = token();
                    additions.insert(
                        id.clone(),
                        Grant {
                            path: path.clone(),
                            folder,
                            writable,
                        },
                    );
                    id
                }
            };
            out.push(info(
                &Key {
                    token: id,
                    parts: Vec::new(),
                },
                &path,
                folder,
            ));
        }
        if !additions.is_empty() {
            let ids: Vec<_> = additions.keys().cloned().collect();
            grants.extend(additions);
            if let Err(e) = write_json(&self.store, &*grants) {
                for id in ids {
                    grants.remove(&id);
                }
                return Err(e);
            }
        }
        Ok(out)
    }

    fn path(&self, key: &Key, write: bool, allow_missing: bool) -> Result<PathBuf> {
        let grant = self
            .grants
            .lock()
            .unwrap()
            .get(&key.token)
            .cloned()
            .context("NotAllowedError")?;
        ensure!(!write || grant.writable, "NotAllowedError");
        ensure!(
            key.parts.is_empty() || (grant.folder && key.parts.len() <= 128),
            "NotAllowedError"
        );
        let mut path = grant.path;
        for part in &key.parts {
            leaf(part)?;
            ensure!(
                !part.starts_with('.') && !part.contains(':'),
                "NotAllowedError"
            );
            path.push(part);
        }
        // Re-check the entire chain on every use. A folder may have been
        // replaced by a symlink since it was picked, including between saves.
        match path.symlink_metadata() {
            Ok(meta) => {
                ensure!(
                    (meta.is_file() || meta.is_dir()) && path.canonicalize()? == path,
                    "NotAllowedError"
                );
                ensure!(
                    !key.parts.is_empty() || meta.is_dir() == grant.folder,
                    "TypeMismatchError"
                );
            }
            Err(err) if allow_missing && err.kind() == io::ErrorKind::NotFound => {
                let parent = path.parent().context("NotFoundError")?;
                ensure!(
                    parent.canonicalize()? == parent && parent.is_dir(),
                    "NotAllowedError"
                );
            }
            Err(err) => return Err(err.into()),
        }
        Ok(path)
    }

    pub fn start_in(&self, key: &Key) -> Option<PathBuf> {
        let mut path = self.path(key, false, false).ok()?;
        if path.is_file() {
            path.pop();
        }
        Some(path)
    }
    pub fn inspect<T>(
        &self,
        key: &Key,
        expected: Option<&str>,
        read: impl FnOnce(&File, u64) -> Result<T>,
    ) -> Result<T> {
        let file = File::open(self.path(key, false, false)?)?;
        let meta = file.metadata()?;
        ensure!(meta.is_file(), "TypeMismatchError");
        let before = file_stamp(&file, &meta);
        ensure!(expected.is_none_or(|s| s == before), "NotReadableError");
        let value = read(&file, meta.len())?;
        ensure!(
            file_stamp(&file, &file.metadata()?) == before,
            "NotReadableError"
        );
        Ok(value)
    }

    pub fn stat(&self, key: &Key) -> Result<Value> {
        let path = self.path(key, false, false)?;
        let (meta, revision) = path_version(&path)?;
        ensure!(meta.is_file(), "TypeMismatchError");
        Ok(file_info(&path, &meta, Some(&revision)))
    }
    pub fn access(&self, key: &Key, write: bool) -> bool {
        self.path(key, write, false).is_ok()
    }

    pub fn read(&self, key: &Key, expected: &str, offset: u64, length: usize) -> Result<Vec<u8>> {
        let path = self.path(key, false, false)?;
        let mut file = File::open(path)?;
        let meta = file.metadata()?;
        ensure!(
            meta.is_file()
                && file_stamp(&file, &meta) == expected
                && offset <= meta.len()
                && length <= 64 * 1024 * 1024,
            "NotReadableError"
        );
        if offset != 0 {
            file.seek(SeekFrom::Start(offset))?;
        }
        let bytes = read_bytes(&file, length.min((meta.len() - offset) as usize))?;
        ensure!(
            file_stamp(&file, &file.metadata()?) == expected,
            "NotReadableError"
        );
        Ok(bytes)
    }

    /// What a file is and, unless the page still has this version of it,
    /// its content in the same answer. A larger one is read in blocks.
    pub fn open(&self, key: &Key, known: Option<&str>) -> Result<(Value, Vec<u8>)> {
        let path = self.path(key, false, false)?;
        let file = File::open(&path)?;
        let meta = file.metadata()?;
        ensure!(meta.is_file(), "TypeMismatchError");
        let version = file_stamp(&file, &meta);
        let info = file_info(&path, &meta, Some(&version));
        // WebKitGTK assembles large responses much more slowly than a
        // bounded pair of smaller reads. Each range checks this stamp.
        let inline = if cfg!(target_os = "linux") { 4 } else { 64 };
        if known == Some(&version) || meta.len() > inline * 1024 * 1024 {
            return Ok((info, Vec::new()));
        }
        let bytes = read_bytes(&file, meta.len() as usize)?;
        ensure!(
            file_stamp(&file, &file.metadata()?) == version,
            "NotReadableError"
        );
        Ok((info, bytes))
    }

    pub fn list(&self, key: &Key) -> Result<Value> {
        let root = self.path(key, false, false)?;
        let mut entries = Vec::new();
        for entry in fs::read_dir(root)?.flatten() {
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            if !kind.is_file() && !kind.is_dir() {
                continue;
            }
            let Ok(filename) = entry.file_name().into_string() else {
                continue;
            };
            let Ok(child) = key.child(&filename) else {
                continue;
            };
            let mut item = info(&child, &entry.path(), kind.is_dir());
            if kind.is_file()
                && openable(&entry.path())
                && let Ok(meta) = entry.metadata()
            {
                // The listing only supplies names, dates and sizes. Never
                // open every page to compute a revision for a later edit.
                item["stat"] = file_info(&entry.path(), &meta, None);
            }
            entries.push(item);
        }
        entries.sort_unstable_by(|a, b| a["name"].as_str().cmp(&b["name"].as_str()));
        Ok(Value::Array(entries))
    }

    pub fn child(&self, key: &Key, name: &str, folder: bool, create: bool) -> Result<Value> {
        let child = key.child(name)?;
        let path = self.path(&child, create, create)?;
        if create && !path.try_exists()? {
            if folder {
                fs::create_dir(&path)?;
            } else {
                ensure!(writable_child(&path), "NotAllowedError");
                File::create_new(&path)?;
            }
        }
        ensure!(folder == path.is_dir(), "TypeMismatchError");
        Ok(info(&child, &path, folder))
    }

    pub fn remove(&self, key: &Key, name: &str) -> Result<()> {
        let path = self.path(&key.child(name)?, true, false)?;
        ensure!(path.is_file() && writable_child(&path), "NotAllowedError");
        fs::remove_file(path)?;
        Ok(())
    }

    pub fn same(&self, a: &Key, b: &Key) -> Result<bool> {
        Ok(self.path(a, false, true)? == self.path(b, false, true)?)
    }
    pub fn resolve(&self, key: &Key, child: &Key) -> Result<Value> {
        let root = self.path(key, false, false)?;
        let full = self.path(child, false, false)?;
        Ok(match full.strip_prefix(root) {
            Ok(suffix) => json!(
                suffix
                    .iter()
                    .map(|n| n.to_string_lossy())
                    .collect::<Vec<_>>()
            ),
            Err(_) => Value::Null,
        })
    }

    pub fn remember_for_photoshop(&self, key: &Key) -> Result<PathBuf> {
        let path = self.path(key, false, false)?;
        self.active.lock().unwrap().known.insert(path.clone());
        Ok(crate::util::display_path(&path))
    }
    pub fn known_psd(&self, path: &Path) -> bool {
        if !path.is_absolute() || !matches!(&*ext(path), "psd" | "psb") || !path.is_file() {
            return false;
        }
        let Ok(real) = path.canonicalize() else {
            return false;
        };
        if path != real && path != crate::util::display_path(&real) {
            return false;
        }
        let path = real.as_path();
        let active = self.active.lock().unwrap();
        active.known.contains(path)
            || path
                .parent()
                .is_some_and(|parent| active.known.contains(parent))
    }

    // Streaming transforms share the same exclusive leases and atomic
    // replacement as createWritable. Check both the selected snapshot
    // and the on-disk file again after a potentially long compression.
    pub fn rewrite(
        &self,
        key: &Key,
        expected: &str,
        write: impl FnOnce(&File, u64, &mut File, bool) -> Result<()>,
    ) -> Result<Value> {
        let (id, _) = self.start_write(key, true, false, None)?;
        let run = || {
            let lease = self
                .active
                .lock()
                .unwrap()
                .writes
                .get(&id)
                .cloned()
                .context("InvalidStateError")?;
            let mut state = lease.lock().unwrap();
            ensure!(
                state.original.as_deref() == Some(expected),
                "InvalidModificationError"
            );
            self.inspect(key, Some(expected), |input, len| {
                let clone = clone_for_update(input, &state.path);
                let cloned = clone.is_some();
                if let Some(copy) = clone {
                    state.temporary = copy;
                }
                let out = state.temporary.as_file_mut();
                write(input, len, out, cloned)?;
                Ok(out.metadata()?.len())
            })
        };
        match run() {
            Ok(size) => self.commit(&id, size),
            Err(error) => {
                self.abort(&id);
                Err(error)
            }
        }
    }

    // A closed PSD already validated by the document reader can be kept
    // byte-for-byte, including resources that the editor cannot interpret.
    fn copy_psd(&self, source: &Key, expected: &str, dest: &Key) -> Result<Value> {
        let kind = ext(&self.path(source, false, false)?);
        ensure!(
            matches!(kind.as_str(), "psd" | "psb") && ext(&self.path(dest, true, true)?) == kind,
            "TypeMismatchError"
        );
        let (id, _) = self.start_write(dest, true, false, None)?;
        let result = self.inspect(source, Some(expected), |mut input, size| {
            let lease = self.photoshop_lease(&id)?;
            let mut state = lease.lock().unwrap();
            let mut magic = [0; 4];
            input.read_exact(&mut magic)?;
            ensure!(&magic == b"8BPS", "DataError");
            // Duplicate the file only after checking both grants and the
            // source stamp. On APFS, the two names do not share writes.
            if let Some(copy) = clone_for_update(input, &state.path) {
                if state.original.is_none() {
                    copy.as_file()
                        .set_permissions(state.temporary.as_file().metadata()?.permissions())?;
                }
                state.temporary = copy;
            } else {
                input.rewind()?;
                let output = state.temporary.as_file_mut();
                #[cfg(target_os = "linux")]
                {
                    use std::os::fd::AsRawFd;
                    // SAFETY: both descriptors stay valid for the call.
                    if unsafe { libc::ioctl(output.as_raw_fd(), libc::FICLONE, input.as_raw_fd()) }
                        == 0
                    {
                        return Ok(size);
                    }
                }
                ensure!(
                    io::copy(&mut input.take(size), output)? == size,
                    "NotReadableError"
                );
            }
            Ok(size)
        });
        match result {
            Ok(size) => self.commit(&id, size),
            Err(e) => {
                self.abort(&id);
                Err(e)
            }
        }
    }
    #[cfg(test)]
    fn begin(&self, key: &Key, exclusive: bool) -> Result<String> {
        Ok(self.start_write(key, exclusive, false, None)?.0)
    }

    fn start_write(
        &self,
        key: &Key,
        exclusive: bool,
        keep: bool,
        revision: Option<&str>,
    ) -> Result<(String, u64)> {
        let transition = self.transitions.lock().unwrap();
        let path = self.path(key, true, true)?;
        ensure!(
            key.parts.is_empty() || writable_child(&path),
            "NotAllowedError"
        );
        let (meta, original) = match path_version(&path) {
            Ok((meta, revision)) => {
                ensure!(
                    meta.is_file() && !meta.permissions().readonly(),
                    "NotAllowedError"
                );
                (Some(meta), Some(revision))
            }
            Err(err) if err.kind() == io::ErrorKind::NotFound => (None, None),
            Err(err) => return Err(err.into()),
        };
        // A small PSD may be encoded before the stream is opened. Do not
        // accept a different file as the original during that interval.
        if let Some(expected) = revision {
            ensure!(
                original.as_deref() == Some(expected),
                "InvalidModificationError"
            );
        }
        let mut active = self.active.lock().unwrap();
        active
            .writes
            .retain(|_, lease| lease.lock().unwrap().last_used.elapsed().as_secs() < 30 * 60);
        ensure!(active.writes.len() < 128, "NoModificationAllowedError");
        for pending in active.writes.values() {
            let pending = pending.lock().unwrap();
            ensure!(
                pending.path != path || (!exclusive && !pending.exclusive),
                "NoModificationAllowedError"
            );
        }
        let mut temporary = tempfile::Builder::new()
            .prefix(".typer-")
            .tempfile_in(path.parent().context("NotAllowedError")?)?;
        let id = token();
        let mut size = 0;
        if keep && let Some(expected) = &original {
            let mut input = File::open(&path)?;
            ensure!(
                file_stamp(&input, &input.metadata()?) == *expected,
                "InvalidModificationError"
            );
            size = io::copy(&mut input, temporary.as_file_mut())?;
            ensure!(
                size == meta.as_ref().unwrap().len()
                    && file_stamp(&input, &input.metadata()?) == *expected,
                "InvalidModificationError"
            );
            temporary.as_file_mut().rewind()?;
        }
        active.writes.insert(
            id.clone(),
            Arc::new(Mutex::new(PendingFile {
                entry: key.clone(),
                path,
                original,
                temporary,
                parts: crate::psd::write::Parts::default(),
                last_used: Instant::now(),
                exclusive,
            })),
        );
        drop(transition);
        Ok((id, size))
    }

    #[cfg(test)]
    fn append(&self, id: &str, offset: u64, bytes: &[u8]) -> Result<()> {
        self.put(id, offset, offset, Some(bytes))
    }

    fn put(&self, id: &str, expected: u64, offset: u64, bytes: Option<&[u8]>) -> Result<()> {
        // The editor never needs a temporary file larger than 1 TiB. Seek
        // and truncate create holes on disk without a zero-filled JS buffer.
        ensure!(offset <= 1 << 40, "QuotaExceededError");
        let lease = self
            .active
            .lock()
            .unwrap()
            .writes
            .get(id)
            .cloned()
            .context("InvalidStateError")?;
        let mut write = lease.lock().unwrap();
        let output = write.temporary.as_file_mut();
        ensure!(output.metadata()?.len() == expected, "InvalidStateError");
        if let Some(bytes) = bytes {
            ensure!(
                bytes.len() <= 16 * 1024 * 1024 && offset + bytes.len() as u64 <= 1 << 40,
                "QuotaExceededError"
            );
            output.seek(SeekFrom::Start(offset))?;
            output.write_all(bytes)?;
        } else {
            output.set_len(offset)?;
        }
        write.last_used = Instant::now();
        Ok(())
    }
    fn photoshop_lease(&self, id: &str) -> Result<Lease> {
        let active = self.active.lock().unwrap();
        active.writes.get(id).cloned().context("InvalidStateError")
    }
    pub fn hold_psd(&self, id: &str, bytes: Vec<u8>) -> Result<Vec<u8>> {
        let lease = self.photoshop_lease(id)?;
        let mut pending = lease.lock().unwrap();
        pending.last_used = Instant::now();
        Ok(pending.parts.hold(bytes))
    }
    pub fn pin_psd(&self, id: &str, spans: Vec<crate::psd::snapshot::Span>) -> Result<usize> {
        let lease = self.photoshop_lease(id)?;
        let mut pending = lease.lock().unwrap();
        pending.last_used = Instant::now();
        pending.parts.pin(spans)
    }
    pub fn assemble_psd(&self, id: &str, mut packet: Vec<u8>) -> Result<u64> {
        let lease = self.photoshop_lease(id)?;
        let mut pending = lease.lock().unwrap();
        let parts = std::mem::take(&mut pending.parts);
        let file = pending.temporary.as_file_mut();
        ensure!(file.metadata()?.len() == 0, "InvalidStateError");
        file.rewind()?;
        let size = parts.write(&mut *file, &mut packet)?;
        ensure!(file.metadata()?.len() == size, "InvalidStateError");
        pending.last_used = Instant::now();
        Ok(size)
    }
    pub fn abort(&self, id: &str) {
        self.active.lock().unwrap().writes.remove(id);
    }
    pub fn cancel_all(&self) {
        self.active.lock().unwrap().writes.clear();
    }

    pub fn commit(&self, id: &str, size: u64) -> Result<Value> {
        let _transition = self.transitions.lock().unwrap();
        let lease = self
            .active
            .lock()
            .unwrap()
            .writes
            .remove(id)
            .context("InvalidStateError")?;
        let write = Arc::try_unwrap(lease)
            .map_err(|_| anyhow::anyhow!("InvalidStateError"))?
            .into_inner()
            .unwrap();
        let path = self.path(&write.entry, true, true)?;
        ensure!(
            path == write.path && write.temporary.as_file().metadata()?.len() == size,
            "InvalidStateError"
        );
        write.temporary.as_file().sync_data()?;
        let saved = if let Some(original) = write.original {
            let (current, revision) = path_version(&path)?;
            ensure!(revision == original, "InvalidModificationError");
            write
                .temporary
                .as_file()
                .set_permissions(current.permissions())?;
            write.temporary.persist(&path)?
        } else {
            write.temporary.persist_noclobber(&path)?
        };
        let (meta, revision) = saved_version(&path, saved)?;
        Ok(file_info(&path, &meta, Some(&revision)))
    }

    pub fn request(&self, action: &str, args: &Value, body: &[u8]) -> Result<Value> {
        let key = || serde_json::from_value::<Key>(args["key"].clone());
        let other = || serde_json::from_value::<Key>(args["other"].clone());
        let flag = |name: &str| args[name] == true;
        let name = || args["name"].as_str().context("TypeMismatchError");
        let id = || args["id"].as_str().context("InvalidStateError");
        Ok(match action {
            "stat" => self.stat(&key()?)?,
            "verified" => {
                let files = args["files"].as_array().context("TypeMismatchError")?;
                ensure!((1..=64).contains(&files.len()), "TypeMismatchError");
                let mut count = 0;
                for file in files {
                    let key = serde_json::from_value::<Key>(file["key"].clone())?;
                    let stamp = file["stamp"].as_str().context("TypeMismatchError")?;
                    let Ok(path) = self.path(&key, false, false) else {
                        break;
                    };
                    let Ok((meta, actual)) = path_version(&path) else {
                        break;
                    };
                    if !meta.is_file() || actual != stamp {
                        break;
                    }
                    count += 1;
                }
                json!(count)
            }
            "copy-psd" => self.copy_psd(
                &key()?,
                args["stamp"].as_str().context("NotReadableError")?,
                &other()?,
            )?,
            "permission" => json!(self.access(&key()?, flag("write"))),
            "same" => json!(self.same(&key()?, &other()?)?),
            "list" => self.list(&key()?)?,
            "child" => self.child(&key()?, name()?, flag("directory"), flag("create"))?,
            "resolve" => self.resolve(&key()?, &other()?)?,
            "remove" => {
                self.remove(&key()?, name()?)?;
                Value::Null
            }
            "where" => json!(self.remember_for_photoshop(&key()?)?),
            "begin" => {
                let (id, size) = self.start_write(
                    &key()?,
                    flag("exclusive"),
                    flag("keep"),
                    args["revision"].as_str(),
                )?;
                json!({"id":id,"size":size})
            }
            "write" | "truncate" => {
                self.put(
                    id()?,
                    args["expected"].as_u64().context("InvalidStateError")?,
                    args["offset"].as_u64().context("InvalidStateError")?,
                    (action == "write").then_some(body),
                )?;
                Value::Null
            }
            "commit" => self.commit(id()?, args["size"].as_u64().context("InvalidStateError")?)?,
            "abort" => {
                self.abort(id()?);
                Value::Null
            }
            _ => bail!("NotSupportedError"),
        })
    }
}

pub fn read_image(path: &Path) -> Option<Vec<u8>> {
    if !path.is_absolute()
        || !matches!(
            &*ext(path),
            "png" | "jpg" | "jpeg" | "tif" | "tiff" | "webp" | "psd" | "psb"
        )
    {
        return None;
    }
    let mut input = File::open(path).ok()?;
    let meta = input.metadata().ok()?;
    if !meta.is_file() || !(12..=1 << 30).contains(&meta.len()) {
        return None;
    }
    let mut head = [0; 12];
    input.read_exact(&mut head).ok()?;
    if ![
        b"II*\0".as_slice(),
        b"MM\0*",
        b"\x89PNG\r\n\x1a\n",
        b"\xff\xd8\xff",
        b"8BPS",
    ]
    .iter()
    .any(|sig| head.starts_with(sig))
        && !(head.starts_with(b"RIFF") && &head[8..] == b"WEBP")
    {
        return None;
    }
    let mut result = Vec::with_capacity(meta.len() as usize);
    result.extend_from_slice(&head);
    input.take(meta.len() - 12).read_to_end(&mut result).ok()?;
    Some(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn key(value: &Value) -> Key {
        serde_json::from_value(value["key"].clone()).unwrap()
    }

    #[test]
    fn unchanged_until_closed_and_durable() -> Result<()> {
        let home = tempfile::tempdir()?;
        let root = home.path().join("chapter");
        fs::create_dir(&root)?;
        let profile = home.path().join("settings");
        let files = Files::new(&profile);
        let folder = key(&files.grant(std::slice::from_ref(&root), true, false)?[0]);
        let dir = key(&files.child(&folder, "Été", true, true)?);
        let page = key(&files.child(&dir, "001.psd", false, true)?);
        let path = root.join("Été/001.psd");
        let id = files.begin(&page, true)?;
        assert!(files.begin(&page, false).is_err());
        files.append(&id, 0, b"8BPS")?;
        files.append(&id, 4, b"test")?;
        assert!(fs::read(&path)?.is_empty());
        assert_eq!(files.commit(&id, 8)?["size"], 8);
        let files = Files::new(&profile);
        let stat = files.stat(&page)?;
        assert_eq!(
            files.read(&page, stat["stamp"].as_str().unwrap(), 2, 5)?,
            b"PStes"
        );
        assert_eq!(files.resolve(&folder, &page)?, json!(["Été", "001.psd"]));
        assert!(files.same(&page, &key(&files.grant(&[path], true, false)?[0]))?);
        assert_eq!(files.list(&dir)?[0]["name"], "001.psd");
        files.remove(&dir, "001.psd")?;
        assert!(!files.access(&page, false));
        Ok(())
    }

    #[test]
    fn external_edits_abort_short_and_out_of_order_writes_never_clobber() -> Result<()> {
        let home = tempfile::tempdir()?;
        let files = Files::new(&home.path().join("settings"));
        let target = home.path().join("test.psd");
        fs::write(&target, b"first")?;
        let page = key(&files.grant(std::slice::from_ref(&target), true, false)?[0]);
        let id = files.begin(&page, false)?;
        assert!(files.append(&id, 2, b"no").is_err());
        files.append(&id, 0, b"hi")?;
        assert!(files.commit(&id, 5).is_err());
        assert_eq!(fs::read(&target)?, b"first");
        let id = files.begin(&page, false)?;
        files.append(&id, 0, b"conflict")?;
        fs::write(&target, b"Photoshop")?;
        assert!(files.commit(&id, 8).is_err());
        let next = files.begin(&page, false)?;
        files.abort(&next);
        assert!(files.commit(&next, 0).is_err());
        assert_eq!(fs::read(&target)?, b"Photoshop");
        assert_eq!(fs::read_dir(home.path())?.count(), 2);
        Ok(())
    }

    #[cfg(windows)]
    #[test]
    fn copied_windows_timestamps_do_not_authorize_another_file() -> Result<()> {
        use std::{fs::FileTimes, os::windows::fs::FileTimesExt, time::Duration};
        let home = tempfile::tempdir()?;
        let root = home.path();
        let files = Files::new(&root.join("settings"));
        let target = root.join("page.psd");
        let replacement = root.join("other.psd");
        let at = UNIX_EPOCH + Duration::from_secs(1700000000);
        let write = |path: &Path, data: &[u8]| -> Result<()> {
            let mut file = File::create(path)?;
            file.write_all(data)?;
            file.sync_all()?;
            file.set_times(FileTimes::new().set_modified(at).set_created(at))?;
            Ok(())
        };
        write(&target, b"start")?;
        write(&replacement, b"other")?;
        let page = key(&files.grant(std::slice::from_ref(&target), true, false)?[0]);
        let before = files.stat(&page)?["stamp"].as_str().unwrap().to_owned();
        let pending = files.begin(&page, true)?;
        files.append(&pending, 0, b"edit!")?;
        fs::rename(&target, root.join("old.psd"))?;
        fs::rename(&replacement, &target)?;
        let after = files.stat(&page)?["stamp"].as_str().unwrap().to_owned();
        assert_ne!(before, after);
        assert!(files.read(&page, &before, 0, 5).is_err());
        assert_eq!(
            files.commit(&pending, 5).unwrap_err().to_string(),
            "InvalidModificationError"
        );
        assert_eq!(fs::read(&target)?, b"other");
        assert!(
            files
                .start_write(&page, true, false, Some(&before))
                .is_err()
        );
        assert_eq!(files.read(&page, &after, 0, 5)?, b"other");
        let id = files.begin(&page, true)?;
        files.append(&id, 0, b"final")?;
        let receipt = files.commit(&id, 5)?;
        assert_eq!(receipt, files.stat(&page)?);
        assert_eq!(
            files.read(&page, receipt["stamp"].as_str().unwrap(), 0, 5)?,
            b"final"
        );
        Ok(())
    }

    #[test]
    fn begin_checks_the_revision_before_creating_a_write_lease() -> Result<()> {
        let home = tempfile::tempdir()?;
        let files = Files::new(&home.path().join("settings"));
        let target = home.path().join("test.psd");
        fs::write(&target, b"first")?;
        let page = key(&files.grant(std::slice::from_ref(&target), true, false)?[0]);
        let request =
            json!({"key": page, "revision": files.stat(&page)?["stamp"], "exclusive": true});
        let id = files.request("begin", &request, &[])?["id"]
            .as_str()
            .unwrap()
            .to_owned();
        files.abort(&id);
        fs::write(&target, b"new contents")?;
        let conflict = || {
            assert_eq!(
                files
                    .request("begin", &request, &[])
                    .unwrap_err()
                    .to_string(),
                "InvalidModificationError"
            );
            assert!(files.active.lock().unwrap().writes.is_empty());
        };
        conflict();
        assert_eq!(fs::read(&target)?, b"new contents");
        fs::remove_file(&target)?;
        conflict();
        assert!(!target.exists());
        Ok(())
    }

    #[test]
    fn only_picked_files_and_safe_children() -> Result<()> {
        let home = tempfile::tempdir()?;
        let root = home.path().join("picked");
        fs::create_dir(&root)?;
        let files = Files::new(&home.path().join("settings"));
        let folder = key(&files.grant(std::slice::from_ref(&root), true, false)?[0]);
        for bad in [
            "../bad.png",
            "/a.txt",
            "..",
            ".secret",
            "a\\..\\b.psd",
            "../../a.psd",
            "foo.exe",
            "a:bar.txt",
            "\0.txt",
        ] {
            assert!(files.child(&folder, bad, false, true).is_err(), "{bad}");
        }
        let ro = key(&files.grant(std::slice::from_ref(&root), false, false)?[0]);
        assert!(files.child(&ro, "test.psd", false, true).is_err());
        assert!(
            files
                .list(&Key {
                    token: token(),
                    parts: Vec::new()
                })
                .is_err()
        );
        #[cfg(unix)]
        {
            let outside = home.path().join("outside");
            fs::create_dir(&outside)?;
            std::os::unix::fs::symlink(outside, root.join("link"))?;
            assert!(files.child(&folder, "link", true, false).is_err());
            assert!(
                files
                    .child(&folder.child("link")?, "test.psd", false, true)
                    .is_err()
            );
            assert_eq!(files.list(&folder)?, json!([]));
        }
        Ok(())
    }
}
