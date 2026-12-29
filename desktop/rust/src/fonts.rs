// Enumerate names without mapping or loading thousands of whole font files.
// A Blob is materialized only for a face the editor actually uses.
#[cfg(target_os = "macos")]
mod active;
#[cfg(windows)]
mod directwrite;
pub(crate) mod fixer;
#[cfg(target_os = "linux")]
mod fontconfig;
mod variable;
use crate::{Message, util::*};
use anyhow::{Context, Result, bail, ensure};
use notify::{RecursiveMode, Watcher};
use serde::Serialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashSet},
    fs::{self, File},
    io::{Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    thread,
    time::{Duration, UNIX_EPOCH},
};
use tao::event_loop::EventLoopProxy;
use ttf_parser::{name, name_id};

const LIMIT: usize = 50 * 1024 * 1024;
type Inventory = BTreeMap<PathBuf, String>;

#[derive(Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
struct Face {
    postscript_name: String,
    full_name: String,
    family: String,
    style: String,
    id: String,
    index: u32,
    revision: String,
    #[cfg(target_os = "macos")]
    map_by_name: bool,
    #[cfg(target_os = "macos")]
    serif: bool,
}

fn font_dirs() -> Vec<PathBuf> {
    let home = dirs::home_dir().expect("home");
    #[cfg(target_os = "macos")]
    return vec![
        home.join("Library/Fonts"),
        "/Library/Fonts".into(),
        "/System/Library/Fonts".into(),
    ];
    #[cfg(target_os = "windows")]
    return vec![
        dirs::data_local_dir()
            .unwrap_or(home.join("AppData/Local"))
            .join("Microsoft/Windows/Fonts"),
        PathBuf::from(std::env::var_os("SystemRoot").unwrap_or_else(|| r"C:\Windows".into()))
            .join("Fonts"),
    ];
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    vec![
        dirs::data_dir()
            .unwrap_or(home.join(".local/share"))
            .join("fonts"),
        home.join(".fonts"),
        "/usr/local/share/fonts".into(),
        "/usr/share/fonts".into(),
    ]
}

fn revision(meta: &fs::Metadata) -> Option<String> {
    if !meta.is_file() || !(12..=4 * LIMIT as u64).contains(&meta.len()) {
        return None;
    }
    let time = meta
        .modified()
        .ok()?
        .duration_since(UNIX_EPOCH)
        .ok()?
        .as_nanos();
    Some(format!("{}/{time}", meta.len()))
}
fn scan(folders: &[PathBuf], extra: &[PathBuf]) -> Inventory {
    fn visit(dir: &Path, remaining: u8, files: &mut Inventory) {
        let Ok(entries) = fs::read_dir(dir) else {
            return;
        };
        for entry in entries.flatten() {
            if files.len() >= 20000 {
                return;
            }
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            let path = entry.path();
            if kind.is_dir() && remaining > 0 {
                visit(&path, remaining - 1, files);
            } else if kind.is_file()
                && matches!(ext(&path).as_str(), "ttf" | "otf" | "otc" | "ttc")
                && let Some(rev) = entry.metadata().ok().and_then(|m| revision(&m))
            {
                files.insert(path, rev);
            }
        }
    }
    let mut files = BTreeMap::new();
    for dir in folders {
        if let Ok(root) = dir.canonicalize() {
            visit(&root, 4, &mut files);
        }
    }
    for dir in extra {
        visit(dir, 0, &mut files);
    }
    files
}
fn number(bytes: &[u8]) -> usize {
    u32::from_be_bytes(bytes[..4].try_into().unwrap()) as usize
}
fn read_at(f: &mut File, offset: usize, size: usize) -> Result<Vec<u8>> {
    f.seek(SeekFrom::Start(offset as u64))?;
    let mut buf = vec![0; size];
    f.read_exact(&mut buf)?;
    Ok(buf)
}

fn labels(data: &[u8], id: &str, rev: &str, index: u32) -> Option<Face> {
    let names = name::Table::parse(data)?.names;
    let lookup = |key| {
        let mut fallback = None;
        for n in names.into_iter().filter(|n| n.name_id == key) {
            let value = n.to_string().or_else(|| {
                n.name
                    .is_ascii()
                    .then(|| String::from_utf8_lossy(n.name).into_owned())
            });
            if let Some(value) = value.filter(|s| !s.trim().is_empty() && s.len() <= 1024) {
                if n.language_id == 0x409 {
                    return Some(value);
                }
                if fallback.is_none() {
                    fallback = Some(value);
                }
            }
        }
        fallback
    };
    let ps = lookup(name_id::POST_SCRIPT_NAME)?;
    Some(Face {
        family: lookup(name_id::TYPOGRAPHIC_FAMILY)
            .or_else(|| lookup(name_id::FAMILY))
            .unwrap_or_else(|| ps.clone()),
        style: lookup(name_id::TYPOGRAPHIC_SUBFAMILY)
            .or_else(|| lookup(name_id::SUBFAMILY))
            .unwrap_or_else(|| "Regular".into()),
        full_name: lookup(name_id::FULL_NAME).unwrap_or_else(|| ps.clone()),
        postscript_name: ps,
        id: id.into(),
        index,
        revision: rev.into(),
        #[cfg(target_os = "macos")]
        map_by_name: false,
        #[cfg(target_os = "macos")]
        serif: false,
    })
}
fn enumerate(path: &Path, id: &str, rev: &str) -> Result<Vec<Face>> {
    let mut file = File::open(path)?;
    let head = read_at(&mut file, 0, 12)?;
    let offsets = if &head[..4] == b"ttcf" {
        let count = number(&head[8..]);
        ensure!((1..=1024).contains(&count), "Invalid collection");
        read_at(&mut file, 12, count * 4)?
            .as_chunks::<4>()
            .0
            .iter()
            .map(|b| number(b))
            .collect::<Vec<_>>()
    } else {
        vec![0]
    };
    let mut faces = Vec::new();
    for (i, offset) in offsets.into_iter().enumerate() {
        let sfnt = read_at(&mut file, offset, 12)?;
        if !matches!(&sfnt[..4], b"OTTO" | b"true" | b"\0\x01\0\0") {
            continue;
        }
        let n = u16::from_be_bytes([sfnt[4], sfnt[5]]) as usize;
        if n > 256 {
            continue;
        }
        let dir = read_at(&mut file, offset + 12, n * 16)?;
        if let Some(row) = dir.as_chunks::<16>().0.iter().find(|r| &r[..4] == b"name") {
            let len = number(&row[12..]);
            if len > 1024 * 1024 {
                continue;
            }
            let names = read_at(&mut file, number(&row[8..]), len)?;
            if let Some(face) = labels(&names, id, rev, i as u32) {
                let variable = dir.as_chunks::<16>().0.iter().find(|r| &r[..4] == b"fvar");
                if let Some(row) = variable
                    && faces.len() < 4096
                    && number(&row[12..]) <= 1024 * 1024
                    && let Ok(data) = read_at(&mut file, number(&row[8..]), number(&row[12..]))
                    && let Some(siblings) = variable::variants(&face, &names, &data)
                {
                    faces.extend(siblings);
                }
                faces.push(face);
            }
        }
    }
    Ok(faces)
}

// Read one face, not the whole collection. A language pack such as
// PingFang can have dozens of faces sharing almost all of its outlines.
fn from_collection(file: &mut File, size: usize, index: usize) -> Result<Vec<u8>> {
    let header = read_at(file, 0, 12)?;
    ensure!(
        &header[..4] == b"ttcf" && index < number(&header[8..]) && index < 1024,
        "Invalid collection index"
    );
    let offset = number(&read_at(file, 12 + 4 * index, 4)?);
    let prefix = read_at(file, offset, 12)?;
    let count = u16::from_be_bytes([prefix[4], prefix[5]]) as usize;
    ensure!(
        (1..=256).contains(&count) && matches!(&prefix[..4], b"OTTO" | b"true" | b"\0\x01\0\0"),
        "Invalid collection"
    );
    let mut out = read_at(file, offset, 12 + count * 16)?;
    let mut checksum = None;
    let mut seen = HashSet::with_capacity(count);
    for i in 0..count {
        let at = 12 + 16 * i;
        let record = &out[at..at + 16];
        let tag = u32::from_be_bytes(record[..4].try_into().unwrap());
        let start = number(&record[8..]);
        let len = number(&record[12..]);
        let cursor = out.len();
        ensure!(
            start <= size && len <= size - start && seen.insert(tag) && cursor + len <= LIMIT * 4,
            "Invalid font table"
        );
        out[at + 8..at + 12].copy_from_slice(&(cursor as u32).to_be_bytes());
        file.seek(SeekFrom::Start(start as u64))?;
        out.resize((cursor + len).next_multiple_of(4), 0);
        file.read_exact(&mut out[cursor..cursor + len])?;
        if tag == u32::from_be_bytes(*b"head") && len >= 12 {
            checksum = Some(cursor + 8);
            out[cursor + 8..cursor + 12].fill(0);
        }
    }
    if let Some(at) = checksum {
        let sum = out.as_chunks::<4>().0.iter().fold(0u32, |sum, word| {
            sum.wrapping_add(u32::from_be_bytes(*word))
        });
        out[at..at + 4].copy_from_slice(&0xb1b0afbau32.wrapping_sub(sum).to_be_bytes());
    }
    ttf_parser::RawFace::parse(&out, 0)?;
    Ok(out)
}

fn face_id(bytes: &[u8]) -> Option<String> {
    let raw = ttf_parser::RawFace::parse(bytes, 0).ok()?;
    let mut identity = String::new();
    for name in [b"glyf", b"CFF ", b"loca", b"hmtx"] {
        if let Some(data) = raw.table(ttf_parser::Tag::from_bytes(name)) {
            identity.push_str(&format!(
                "{}{:x}",
                std::str::from_utf8(name).ok()?,
                Sha256::digest(data)
            ));
        }
    }
    Some(identity)
}

struct Entry {
    path: PathBuf,
    revision: String,
    faces: Vec<Face>,
}
#[derive(Default)]
struct Index {
    initial: Option<Inventory>,
    entries: BTreeMap<String, Entry>,
    recent: HashSet<String>,
    listed: bool,
    serial: u32,
    #[cfg(target_os = "macos")]
    active: Vec<Face>,
    #[cfg(target_os = "macos")]
    registry: usize,
    #[cfg(target_os = "macos")]
    scanned: usize,
}
enum Refresh {
    Initial,
    NewFiles,
    All,
}
pub struct Fonts {
    dirs: Vec<PathBuf>,
    index: Mutex<Index>,
    installing: Mutex<()>,
    testing: bool,
    #[cfg(target_os = "linux")]
    configured: std::sync::OnceLock<Vec<PathBuf>>,
}
impl Fonts {
    fn extra(&self) -> &[PathBuf] {
        #[cfg(target_os = "linux")]
        return self
            .configured
            .get_or_init(|| fontconfig::configured(&self.dirs));
        #[cfg(not(target_os = "linux"))]
        &[]
    }
    pub fn new(profile: &Path, testing: bool) -> Arc<Self> {
        let mut dirs = font_dirs();
        if testing {
            let folder = profile.join("TestFonts");
            let _ = fs::create_dir_all(&folder);
            // Test installations must never touch a real font. Preserve
            // read-only discovery of activated user faces for benchmarks.
            #[cfg(target_os = "macos")]
            dirs.push(dirs[0].clone());
            dirs[0] = folder;
        }
        // Enumeration indexes canonical paths. Use the same root for
        // replacement even if the user's Fonts directory is a symlink.
        if let Ok(folder) = dirs[0].canonicalize() {
            dirs[0] = folder;
        }
        Arc::new(Self {
            dirs,
            index: Mutex::default(),
            installing: Mutex::default(),
            testing,
            #[cfg(target_os = "linux")]
            configured: std::sync::OnceLock::new(),
        })
    }
    pub fn watch(self: &Arc<Self>, proxy: EventLoopProxy<Message>) {
        let fonts = self.clone();
        let (send, recv) = crossbeam_channel::bounded(1);
        #[cfg(target_os = "macos")]
        active::listen(send.clone());
        thread::spawn(move || {
            let Ok(mut watcher) =
                notify::recommended_watcher(move |ev: notify::Result<notify::Event>| {
                    if ev.is_ok_and(|e| {
                        !e.kind.is_access()
                            && e.paths
                                .iter()
                                .any(|p| matches!(&*ext(p), "ttf" | "otf" | "ttc" | "otc" | ""))
                    }) {
                        let _ = send.try_send(());
                    }
                })
            else {
                return;
            };
            for dir in &fonts.dirs {
                let _ = watcher.watch(dir, RecursiveMode::Recursive);
            }
            for dir in fonts.extra() {
                let _ = watcher.watch(dir, RecursiveMode::NonRecursive);
            }
            drained(|| fonts.refresh(Refresh::Initial));
            settle();
            while recv.recv().is_ok() {
                while recv.recv_timeout(Duration::from_millis(450)).is_ok() {}
                drained(|| fonts.refresh(Refresh::All));
                settle();
                if proxy
                    .send_event(Message::Emit("fonts-changed", Value::Null))
                    .is_err()
                {
                    break;
                }
            }
        });
    }
    fn refresh(&self, kind: Refresh) {
        let mut index = self.index.lock().unwrap();
        if index.listed && matches!(kind, Refresh::Initial) {
            return;
        }
        let files = scan(&self.dirs, self.extra());
        #[cfg(windows)]
        let files = {
            let mut files = files;
            directwrite::available(&mut files, !matches!(kind, Refresh::Initial));
            files
        };
        #[cfg(target_os = "macos")]
        let (files, activated) = {
            if matches!(kind, Refresh::NewFiles)
                && files.len() == index.scanned
                && active::unchanged(&files, &index.entries, &index.active, index.registry)
            {
                return;
            }
            index.scanned = files.len();
            index.registry = active::generation();
            let mut files = files;
            let activated = active::available(&mut files);
            (files, activated)
        };
        if index.initial.is_none() {
            index.initial = Some(files.clone());
        }
        let mut changed = false;
        let mut next = BTreeMap::new();
        let mut recent = HashSet::new();
        for (path, revision) in files {
            let id = format!("{:x}", Sha256::digest(path.as_os_str().as_encoded_bytes()));
            if index
                .initial
                .as_ref()
                .and_then(|initial| initial.get(&path))
                != Some(&revision)
            {
                recent.insert(id.clone());
            }
            let entry = match index.entries.remove(&id) {
                Some(e) if e.revision == revision => e,
                _ => {
                    changed = true;
                    let Ok(faces) = enumerate(&path, &id, &revision) else {
                        continue;
                    };
                    if faces.is_empty() {
                        continue;
                    }
                    Entry {
                        path,
                        revision,
                        faces,
                    }
                }
            };
            next.insert(id, entry);
        }
        #[cfg(target_os = "macos")]
        {
            let active = active::resolve(activated, &next);
            changed |= index.active != active;
            index.active = active;
        }
        // A removed file leaves no entry in "recent". Publish the list
        // revision as well so an immediate scan can retire stale faces
        // before the debounced change notification arrives.
        if changed || !index.entries.is_empty() || index.recent != recent {
            index.serial = index.serial.wrapping_add(1);
        }
        index.entries = next;
        index.recent = recent;
        index.listed = true;
    }
    pub fn list(&self, mode: &str, full: bool) -> Value {
        if mode == "windows" && !cfg!(target_os = "windows") && !self.testing {
            return json!([]);
        }
        // A manual refresh can precede the directory notification or
        // the font cache service, notably right after installation.
        self.refresh(match mode {
            "recent" if full => Refresh::All,
            "recent" => Refresh::NewFiles,
            "windows" => Refresh::All,
            _ => Refresh::Initial,
        });
        let index = self.index.lock().unwrap();
        match mode {
            "windows" => Value::Array(
                index
                    .entries
                    .iter()
                    // Other platforms exercise the Windows recovery flow
                    // only against files in the isolated test profile.
                    .filter(|(_, e)| cfg!(windows) || e.path.starts_with(&self.dirs[0]))
                    .map(|(id, e)| json!({"id":id,"revision":e.revision}))
                    .collect(),
            ),
            "recent" => {
                let recent = index
                    .entries
                    .iter()
                    .filter(|(id, _)| index.recent.contains(*id))
                    .take(500)
                    .map(|(id, e)| json!({"file":id,"key":e.revision}))
                    .collect::<Vec<_>>();
                json!({"recent":recent,"serial":index.serial})
            }
            _ => {
                let mut unique = BTreeMap::<_, &Face>::new();
                #[cfg(target_os = "macos")]
                for f in &index.active {
                    unique.insert(&f.postscript_name, f);
                }
                for e in index.entries.values() {
                    for f in &e.faces {
                        #[cfg(target_os = "macos")]
                        if !index.active.is_empty()
                            && !index.recent.contains(&f.id)
                            && !(self.testing && e.path.starts_with(&self.dirs[0]))
                        {
                            continue;
                        }
                        if e.path.starts_with(&self.dirs[0]) {
                            unique.insert(&f.postscript_name, f);
                        } else {
                            unique.entry(&f.postscript_name).or_insert(f);
                        }
                    }
                }
                let list = unique.into_values().collect::<Vec<_>>();
                let serial = index.serial;
                #[cfg(target_os = "linux")]
                return json!({"list":list,"serial":serial,"columns":fontconfig::column_faces()});
                #[cfg(not(target_os = "linux"))]
                json!({"list":list,"serial":serial})
            }
        }
    }
    pub fn read(&self, args: &Value) -> Result<Vec<u8>> {
        let id = args["id"].as_str().context("NotFoundError")?;
        let (path, rev) = {
            let index = self.index.lock().unwrap();
            let entry = index.entries.get(id).context("NotFoundError")?;
            if args["recent"] == true {
                ensure!(index.recent.contains(id), "NotAllowedError");
            } else {
                ensure!(args["revision"] == entry.revision, "NotReadableError");
            }
            (entry.path.clone(), entry.revision.clone())
        };
        ensure!(path.canonicalize()? == path, "NotAllowedError");
        let mut f = File::open(&path)?;
        let meta = f.metadata()?;
        ensure!(revision(&meta) == Some(rev.clone()), "NotReadableError");
        let size = meta.len() as usize;
        let bytes = if let Some(index) = args["index"].as_u64()
            && read_at(&mut f, 0, 4)? == b"ttcf"
        {
            from_collection(&mut f, size, index.try_into()?)?
        } else {
            let bytes = read_at(&mut f, 0, size)?;
            ttf_parser::RawFace::parse(&bytes, 0)?;
            bytes
        };
        ensure!(revision(&f.metadata()?) == Some(rev), "NotReadableError");
        Ok(bytes)
    }
    pub fn install(&self, body: &[u8]) -> Result<usize> {
        let _lock = self.installing.lock().unwrap();
        ensure!(body.len() >= 4, "Invalid font batch");
        let cursor = number(body) + 4;
        let specs: Vec<Value> =
            serde_json::from_slice(body.get(4..cursor).context("Missing fonts")?)?;
        ensure!((1..=200).contains(&specs.len()), "Invalid font batch");
        let mut rest = &body[cursor..];
        let folder = &self.dirs[0];
        let mut fonts = Vec::new();
        for spec in &specs {
            let size = spec["length"].as_u64().unwrap_or_default() as usize;
            ensure!(
                (12..=LIMIT).contains(&size) && rest.len() >= size,
                "Not a font file"
            );
            let (bytes, tail) = rest.split_at(size);
            rest = tail;
            let ext = match &bytes[..4] {
                b"OTTO" => "otf",
                b"ttcf" => "ttc",
                b"true" | b"\0\x01\0\0" => "ttf",
                _ => bail!("Not a font file"),
            };
            let face = ttf_parser::Face::parse(bytes, 0)?;
            let raw_name = Path::new(spec["name"].as_str().unwrap_or("font"))
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("font");
            let name: String = raw_name
                .trim_matches([' ', '.'])
                .chars()
                .map(|c| {
                    if c.is_control() || r#"<>:"/\|?*"#.contains(c) {
                        '_'
                    } else {
                        c
                    }
                })
                .take(115)
                .collect();
            let file = format!("{}.{}", if name.is_empty() { "font" } else { &name }, ext);
            leaf(&file)?;
            let mut target = folder.join(&file);
            let mut exclusive = false;
            if spec["fixed"] == true {
                ensure!(&bytes[..4] == b"\0\x01\0\0", "Invalid TrueType font");
                let table = face
                    .raw_face()
                    .table(ttf_parser::Tag::from_bytes(b"name"))
                    .context("Missing name")?;
                let ps = labels(table, "", "", 0)
                    .context("Missing name")?
                    .postscript_name;
                self.refresh(Refresh::All);
                let mut candidates = self
                    .index
                    .lock()
                    .unwrap()
                    .entries
                    .values()
                    .filter(|e| {
                        e.path.starts_with(folder)
                            && matches!(&*crate::util::ext(&e.path), "ttf" | "otf")
                            && e.faces.iter().any(|f| f.postscript_name == ps)
                    })
                    .map(|e| e.path.clone())
                    .collect::<Vec<_>>();
                ensure!(
                    candidates.is_empty() || spec["replace"] == ps,
                    "Font already installed"
                );
                if candidates.len() > 1 {
                    candidates.retain(|p| {
                        spec["sourceId"].as_str().is_some_and(|id| {
                            fs::read(p).ok().and_then(|v| face_id(&v)).as_deref() == Some(id)
                        })
                    });
                    if candidates.len() != 1 {
                        continue;
                    }
                }
                if let Some(existing) = candidates.pop() {
                    target = existing;
                } else if spec["onlyExisting"] == true {
                    continue;
                } else {
                    exclusive = true;
                }
            }
            fonts.push((target, bytes, spec, exclusive));
        }
        ensure!(rest.is_empty(), "Unexpected data");
        fs::create_dir_all(folder)?;
        let mut count = 0;
        for (path, bytes, _spec, exclusive) in fonts {
            let dir = path.parent().context("Invalid folder")?;
            ensure!(
                dir.canonicalize()?.starts_with(folder.canonicalize()?),
                "NotAllowedError"
            );
            let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
            tmp.write_all(bytes)?;
            if exclusive {
                tmp.persist_noclobber(&path)?;
            } else {
                tmp.persist(&path)?;
            }
            #[cfg(windows)]
            if !self.testing {
                register_windows(&path, _spec)?;
            }
            count += 1;
        }
        #[cfg(target_os = "linux")]
        if count > 0 && !self.testing {
            let _ = std::process::Command::new("fc-cache")
                .arg("-f")
                .arg(folder)
                .status();
        }
        self.refresh(Refresh::All);
        Ok(count)
    }
}

#[cfg(windows)]
fn register_windows(path: &Path, spec: &Value) -> Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::{
        Graphics::Gdi::AddFontResourceW, System::Registry::*, UI::WindowsAndMessaging::*,
    };
    let wide = |s: &str| s.encode_utf16().chain([0]).collect::<Vec<_>>();
    let name = spec["displayName"]
        .as_str()
        .unwrap_or_else(|| path.file_stem().unwrap().to_str().unwrap_or("TypeR"));
    let label = wide(&format!(
        "{} ({})",
        name,
        if ext(path) == "otf" {
            "OpenType"
        } else {
            "TrueType"
        }
    ));
    let data: Vec<_> = path.as_os_str().encode_wide().chain([0]).collect();
    unsafe {
        let mut key = std::ptr::null_mut();
        let subkey = wide(r"Software\Microsoft\Windows NT\CurrentVersion\Fonts");
        ensure!(
            RegCreateKeyExW(
                HKEY_CURRENT_USER,
                subkey.as_ptr(),
                0,
                std::ptr::null(),
                0,
                KEY_SET_VALUE,
                std::ptr::null(),
                &mut key,
                std::ptr::null_mut()
            ) == 0,
            "Font registry unavailable"
        );
        let error = RegSetValueExW(
            key,
            label.as_ptr(),
            0,
            REG_SZ,
            data.as_ptr().cast(),
            (data.len() * 2) as u32,
        );
        RegCloseKey(key);
        ensure!(error == 0, "Unable to register font");
        AddFontResourceW(data.as_ptr());
        SendMessageTimeoutW(
            HWND_BROADCAST,
            WM_FONTCHANGE,
            0,
            0,
            SMTO_ABORTIFHUNG,
            1000,
            std::ptr::null_mut(),
        );
    }
    Ok(())
}
// Render a named variable face with identical metrics in the editor,
// the panel and OpenType variants. The installed font is never modified.
pub fn instance(bytes: &[u8], axes: &Value) -> Result<Vec<u8>> {
    use sigilbuzz_subset::{AxisLimit, UserInstanceInput, instance_user};
    ensure!(bytes.len() <= 64 * 1024 * 1024, "Font too large");
    let face =
        sigilbuzz::Face::parse_bytes(bytes, 0).map_err(|_| anyhow::anyhow!("Invalid font"))?;
    let axes = axes.as_object().context("Expected variation coordinates")?;
    ensure!((1..=64).contains(&axes.len()), "Invalid axes");
    let mut input = UserInstanceInput::new();
    for (name, coordinate) in axes {
        let tag = name.as_bytes().try_into().context("Invalid axis")?;
        let location = coordinate.as_f64().context("Invalid coordinate")?;
        ensure!(
            (-32768.0..32768.0).contains(&location),
            "Invalid coordinate"
        );
        input = input.with_axis(tag, AxisLimit::Pin(location as f32));
    }
    let out = instance_user(&face, &input).map_err(|_| anyhow::anyhow!("Unknown font instance"))?;
    ensure!(
        ttf_parser::Face::parse(&out.bytes, 0).is_ok(),
        "Invalid result"
    );
    Ok(out.bytes)
}
// Fill gaps in the bundled lettering faces using the computer's own
// sans-serif fallback. Send only the Latin subset to the local rasterizer.
// These font programs are assembled in memory and never bundled or saved.
#[cfg(not(windows))]
pub fn append_accents(output: &mut Vec<u8>) {
    fn append(out: &mut Vec<u8>, name: &str, bytes: &[u8], index: u32) -> Option<()> {
        use sigilbuzz_subset::{SubsetInput, subset};
        let font = ttf_parser::Face::parse(bytes, index).ok()?;
        let gids = (0x00a1..=0x017f)
            .filter_map(|c| font.glyph_index(char::from_u32(c)?).map(|id| id.0))
            .collect::<Vec<_>>();
        let face = sigilbuzz::Face::parse_bytes(bytes, index).ok()?;
        let data = subset(
            &face,
            &SubsetInput {
                gids,
                retain_layout: false,
                retain_variations: false,
                ..Default::default()
            },
        )
        .ok()?
        .bytes;
        if data.is_empty() || data.len() > 1024 * 1024 {
            return None;
        }
        out.extend_from_slice(&(name.len() as u16).to_le_bytes());
        out.extend_from_slice(&(data.len() as u32).to_le_bytes());
        out.extend_from_slice(name.as_bytes());
        out.extend_from_slice(&data);
        Some(())
    }
    #[cfg(target_os = "macos")]
    {
        active::column_axes(output);
        let path = Path::new("/System/Library/Fonts/Helvetica.ttc");
        if let Ok(faces) = enumerate(path, "", "")
            && let Ok(data) = fs::read(path)
        {
            for face in faces {
                let target = match face.postscript_name.as_str() {
                    "Helvetica" => "wildjess-normal",
                    "Helvetica-Oblique" => "wildjess-italic",
                    "Helvetica-BoldOblique" => "wildjess-bolditalic",
                    _ => continue,
                };
                append(output, &format!("{target}-accents"), &data, face.index);
            }
        }
    }
    #[cfg(target_os = "linux")]
    for (name, style) in [
        ("wildjess-normal", "Regular"),
        ("wildjess-italic", "Italic"),
        ("wildjess-bolditalic", "BoldItalic"),
    ] {
        let names = [
            format!("/usr/share/fonts/truetype/liberation2/LiberationSans-{style}.ttf"),
            format!("/usr/share/fonts/truetype/liberation/LiberationSans-{style}.ttf"),
            format!("/usr/share/fonts/liberation-sans/LiberationSans-{style}.ttf"),
            format!("/usr/share/fonts/truetype/noto/NotoSans-{style}.ttf"),
            format!("/usr/share/fonts/noto/NotoSans-{style}.ttf"),
        ];
        for file in names {
            if let Ok(bytes) = fs::read(&file)
                && bytes.len() <= 16 * 1024 * 1024
                && append(output, &format!("{name}-accents"), &bytes, 0).is_some()
            {
                break;
            }
        }
    }
}
// Resolve the same Latin sans-serif substitutes that Core Text uses for
// these scripts. Load only the requested system family. A custom typeface
// with its own outlines never enters this path.
#[cfg(target_os = "macos")]
pub(crate) fn substitute(name: &str) -> Result<Vec<u8>> {
    let path = active::fallback(name).context("NotFoundError")?;
    let face = enumerate(&path, "", "")?
        .into_iter()
        .find(|f| f.postscript_name == name)
        .context("NotFoundError")?;
    let mut f = File::open(&path)?;
    let size = f.metadata()?.len() as usize;
    ensure!(size <= 32 * 1024 * 1024, "Unexpected collection");
    let bytes = if read_at(&mut f, 0, 4)? == b"ttcf" {
        from_collection(&mut f, size, face.index as usize)?
    } else {
        read_at(&mut f, 0, size)?
    };
    ensure!(
        bytes.len() <= 3 * 1024 * 1024 && ttf_parser::Face::parse(&bytes, 0).is_ok(),
        "Unsupported fallback"
    );
    Ok(bytes)
}
#[cfg(test)]
mod collection_tests {
    use super::*;
    #[test]
    fn one_collection_member_needs_no_shared_payload() {
        let mut f = tempfile::tempfile().unwrap();
        let size = 147_000_008;
        f.set_len(size as u64).unwrap();
        let mut header = Vec::new();
        header.extend_from_slice(b"ttcf\0\x01\0\0\0\0\0\x01\0\0\0\x10");
        header.extend_from_slice(b"\0\x01\0\0\0\x02\0\x20\0\x01\0\0");
        header.extend_from_slice(b"head\0\0\0\0\0\0\0\x40\0\0\0\x0c");
        header.extend_from_slice(b"name\0\0\0\0");
        header.extend_from_slice(&((size - 8) as u32).to_be_bytes());
        header.extend_from_slice(&8u32.to_be_bytes());
        f.write_all(&header).unwrap();
        f.seek(SeekFrom::Start(size as u64 - 8)).unwrap();
        f.write_all(b"example!").unwrap();
        let out = from_collection(&mut f, size, 0).unwrap();
        assert_eq!(out.len(), 64);
        assert!(out.ends_with(b"example!"));
        let sum = out
            .as_chunks::<4>()
            .0
            .iter()
            .fold(0u32, |sum, w| sum.wrapping_add(u32::from_be_bytes(*w)));
        assert_eq!(sum, 0xb1b0afba);
        assert!(from_collection(&mut f, size, 1).is_err());
        assert!(from_collection(&mut f, size - 4, 0).is_err());
    }
    #[cfg(target_os = "macos")]
    #[test]
    fn complete_colour_face_without_loading_its_sibling() {
        let path = Path::new("/System/Library/Fonts/Apple Color Emoji.ttc");
        if !path.is_file() {
            return;
        }
        let mut file = File::open(path).unwrap();
        let size = file.metadata().unwrap().len() as usize;
        let first = from_collection(&mut file, size, 0).unwrap();
        let raw = ttf_parser::RawFace::parse(&first, 0).unwrap();
        assert!(raw.table(ttf_parser::Tag::from_bytes(b"sbix")).is_some());
    }
}
#[cfg(all(test, target_os = "macos"))]
#[test]
fn fallback_by_supported_family_only() {
    assert!(substitute("Other").is_err());
    assert!(substitute("../../Private").is_err());
    for name in [
        "GeezaPro",
        "LucidaGrande",
        "Thonburi",
        "KohinoorDevanagari-Regular",
        "Helvetica",
    ] {
        if active::fallback(name).is_some() {
            let bytes = substitute(name).unwrap();
            ttf_parser::Face::parse(&bytes, 0).unwrap();
        }
    }
}
