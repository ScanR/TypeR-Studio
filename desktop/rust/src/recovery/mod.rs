//! Process-owned, crash-tolerant storage for the editor's open documents.
//! A .page file is the commit point. It is replaced atomically only after
//! all referenced chunks have been written and synced. A failed operation
//! cannot invalidate the previous page. The next open reclaims orphans.
mod codec;
use crate::{
    files::{file_stamp, path_version, saved_version},
    protocol::Output,
    util::{read_bytes, token},
};
use anyhow::{Context, Result, bail, ensure};
use codec::{CHUNK, MAX_RECORD, digest, pack, unpack};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::Mutex,
};

const EXTERNAL: usize = 8 * 1024 * 1024;
const STAMP: &[u8] = b"TypeR.P1";

#[derive(Serialize, Deserialize, Clone, Debug)]
struct Head {
    uid: String,
    rev: String,
    name: String,
    at: u32,
    blocks: Vec<String>,
}

// Sync every staged file. macOS additionally drains the drive's cache
// once for the whole set of blocks and once for the published page, via
// the directory barriers in replace(). Avoid a full drive flush per strip.
fn stage(path: &Path, bytes: &[u8]) -> Result<fs::File> {
    let dir = path.parent().context("Missing recovery folder")?;
    fs::create_dir_all(dir)?;
    ensure!(
        dir.symlink_metadata()?.is_dir(),
        "Invalid recovery directory"
    );
    let mut tmp = tempfile::Builder::new()
        .prefix(".staging-")
        .tempfile_in(dir)?;
    tmp.write_all(bytes)?;
    #[cfg(target_os = "macos")]
    {
        use std::os::fd::AsRawFd;
        // SAFETY: the temporary file owns this descriptor until persist.
        if unsafe { libc::fsync(tmp.as_raw_fd()) } != 0 {
            return Err(std::io::Error::last_os_error().into());
        }
    }
    #[cfg(not(target_os = "macos"))]
    tmp.as_file().sync_data()?;
    Ok(tmp.persist(path)?)
}

fn valid_uid(uid: &str) -> bool {
    (3..=128).contains(&uid.len())
        && uid
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
        && uid.contains('-')
}
fn valid_hash(id: &str) -> bool {
    id.len() == 64
        && id
            .bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
}
fn load_file(path: &Path, limit: usize) -> Result<(Vec<u8>, fs::File, fs::Metadata)> {
    let mut options = fs::File::options();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT;
        options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    }
    #[cfg(not(any(windows, unix)))]
    ensure!(path.symlink_metadata()?.is_file(), "Invalid recovery file");
    let file = options.open(path)?;
    let meta = file.metadata()?;
    ensure!(
        meta.is_file() && meta.len() <= limit as u64,
        "Invalid recovery file"
    );
    // Bound the read and bind the cached revision to this handle even if
    // the path is replaced while a recovery page is being loaded.
    Ok((read_bytes(&file, meta.len() as usize)?, file, meta))
}
fn load(path: &Path, limit: usize) -> Result<Vec<u8>> {
    load_file(path, limit).map(|(bytes, _, _)| bytes)
}
fn decode_block(path: &Path) -> Result<(Vec<u8>, String)> {
    let (bytes, file, meta) = load_file(path, CHUNK + 5)?;
    Ok((unpack(&bytes, CHUNK)?, file_stamp(&file, &meta)))
}
fn wrap(head: &Head, bytes: &[u8]) -> Result<Vec<u8>> {
    let json = serde_json::to_vec(head)?;
    ensure!(json.len() <= EXTERNAL, "Too many references");
    let mut out = Vec::with_capacity(STAMP.len() + 4 + json.len() + bytes.len() + 32);
    out.extend_from_slice(STAMP);
    out.extend((json.len() as u32).to_le_bytes());
    out.extend(json);
    out.extend_from_slice(bytes);
    let sum = Sha256::digest(&out);
    out.extend_from_slice(&sum);
    Ok(out)
}

fn parse<'a>(uid: &str, data: &'a [u8]) -> Result<(Head, &'a [u8])> {
    ensure!(
        data.starts_with(STAMP) && data.len() >= 49,
        "Invalid page format"
    );
    let (page, expected) = data.split_at(data.len() - 32);
    ensure!(
        &Sha256::digest(page)[..] == expected,
        "Damaged recovery page"
    );
    let len = u32::from_le_bytes(page[8..12].try_into().unwrap()) as usize;
    ensure!(
        len <= EXTERNAL && page.len() >= 12 + len + 5,
        "Invalid recovery header"
    );
    let header: Head = serde_json::from_slice(&page[12..12 + len])?;
    ensure!(
        header.uid == uid && valid_uid(uid) && header.blocks.iter().all(|id| valid_hash(id)),
        "Invalid recovery references"
    );
    Ok((header, &page[12 + len..]))
}

#[derive(Default)]
struct State {
    epoch: String,
    heads: HashMap<String, Head>,
    lost: HashSet<String>,
    counts: HashMap<String, usize>,
    // Only the revision actually written or checked against the key.
    verified: HashMap<String, String>,
    new: HashSet<String>,
}

pub struct Store {
    root: PathBuf,
    state: Mutex<State>,
}
impl Store {
    pub fn new(profile: &Path) -> Self {
        Self {
            root: profile.join("Recovery-v1"),
            state: Mutex::default(),
        }
    }
    pub fn reset(&self) {
        *self.state.lock().unwrap() = State::default();
    }
    fn block(&self, key: &str) -> PathBuf {
        self.root.join(format!("{key}.bin"))
    }
    fn page(&self, uid: &str) -> PathBuf {
        self.root.join(format!("{uid}.page"))
    }
    fn open(&self) -> Result<Value> {
        let mut state = self.state.lock().unwrap();
        if state.epoch.is_empty() {
            let mut s = State::default();
            let mut candidates = Vec::new();
            if self.root.try_exists()? {
                ensure!(
                    self.root.symlink_metadata()?.is_dir(),
                    "Invalid recovery directory"
                );
                for entry in fs::read_dir(&self.root)? {
                    let entry = entry?;
                    let Some(name) = entry.file_name().to_str().map(str::to_owned) else {
                        continue;
                    };
                    if name.starts_with(".staging-") && entry.file_type()?.is_file() {
                        let _ = fs::remove_file(entry.path());
                    } else if let Some(uid) = name.strip_suffix(".page") {
                        let file = load(&entry.path(), EXTERNAL + MAX_RECORD + 64);
                        let head = file
                            .as_deref()
                            .ok()
                            .and_then(|bytes| parse(uid, bytes).ok())
                            .map(|pair| pair.0);
                        if let Some(head) = head {
                            for key in &head.blocks {
                                *s.counts.entry(key.clone()).or_default() += 1;
                            }
                            s.heads.insert(uid.to_owned(), head);
                        } else {
                            s.lost.insert(uid.to_owned());
                        }
                    } else if let Some(key) = name.strip_suffix(".bin")
                        && valid_hash(key)
                        && entry.file_type()?.is_file()
                    {
                        candidates.push(key.to_owned());
                    }
                }
            }
            // Damaged pages can still be recovered by hand; never delete
            // any chunk whose owner may be one of those pages.
            if s.lost.is_empty() {
                for key in candidates {
                    if !s.counts.contains_key(&key) {
                        let _ = fs::remove_file(self.block(&key));
                    }
                }
            }
            s.epoch = token();
            *state = s;
        }
        let records: Vec<_> = state
            .heads
            .values()
            .map(|h| json!({"uid":h.uid,"at":h.at,"rev":h.rev,"name":h.name}))
            .collect();
        Ok(json!({"epoch":state.epoch,"records":records,"lost":state.lost}))
    }
    fn put(&self, epoch: &str, bytes: &[u8], rgba: bool) -> Result<Value> {
        ensure!(
            !bytes.is_empty() && bytes.len() <= CHUNK,
            "Oversized recovery block"
        );
        let key = digest(bytes);
        let file = self.block(&key);
        let exists = file.try_exists()?;
        // Compare every decoded byte against the data we just hashed.
        // An ordinary read still verifies the digest independently.
        let hit = if exists {
            decode_block(&file)
                .ok()
                .filter(|(original, _)| original == bytes)
                .map(|(_, version)| version)
        } else {
            None
        };
        let encoded = hit.is_none().then(|| pack(bytes, rgba));
        let mut s = self.state.lock().unwrap();
        s.check(epoch)?;
        let version = if let Some(encoded) = encoded {
            saved_version(&file, stage(&file, &encoded)?)?.1
        } else {
            hit.context("Missing block revision")?
        };
        s.verified.insert(key.clone(), version);
        s.new.insert(key.clone());
        Ok(json!(key))
    }
    fn checked_block(&self, key: &str) -> Result<(Vec<u8>, String)> {
        ensure!(valid_hash(key), "Invalid recovery key");
        let (out, version) = decode_block(&self.block(key))?;
        ensure!(digest(&out) == key, "Damaged recovery data");
        Ok((out, version))
    }
    fn read_block(&self, key: &str) -> Result<Vec<u8>> {
        let (out, version) = self.checked_block(key)?;
        let mut s = self.state.lock().unwrap();
        if s.counts.contains_key(key) {
            s.verified.insert(key.to_owned(), version);
        }
        Ok(out)
    }
    // Never replace a readable page with a known-bad reference. A full
    // decode is needed only for a changed file or a block not read since
    // launch. Normal autosaves keep their single metadata lookup.
    fn check_block(&self, s: &mut State, key: &str) -> Result<()> {
        if let Some(expected) = s.verified.get(key) {
            let (meta, current) = path_version(&self.block(key))?;
            if meta.is_file() && current == *expected {
                return Ok(());
            }
        }
        let (_, version) = self.checked_block(key)?;
        s.verified.insert(key.to_owned(), version);
        Ok(())
    }
    fn record(uid: &str, input: &[u8]) -> Result<(Head, Vec<u8>)> {
        ensure!(
            input.len() > 4 && input.len() <= EXTERNAL + MAX_RECORD + 4,
            "Invalid record size"
        );
        let len = u32::from_le_bytes(input[..4].try_into().unwrap()) as usize;
        ensure!(
            len < EXTERNAL && len + 4 < input.len() && input.len() - 4 - len <= MAX_RECORD,
            "Invalid document header"
        );
        let mut head: Head = serde_json::from_slice(&input[4..4 + len])?;
        ensure!(
            head.uid == uid && head.name.len() <= 65536,
            "Invalid document identity"
        );
        head.blocks.sort_unstable();
        head.blocks.dedup();
        head.rev = token();
        let encoded = pack(&input[4 + len..], false);
        Ok((head, encoded))
    }

    // All block renames precede this barrier. The state lock then keeps
    // other writers out until every dependent page has been published.
    fn sync_blocks<'a>(&self, s: &State, mut heads: impl Iterator<Item = &'a Head>) -> Result<()> {
        if cfg!(unix) && heads.any(|head| head.blocks.iter().any(|key| s.new.contains(key))) {
            fs::File::open(&self.root)?.sync_all()?;
        }
        Ok(())
    }

    fn commit_many(&self, epoch: &str, pages: &[Value], input: &[u8]) -> Result<Value> {
        ensure!(
            (1..=16).contains(&pages.len()) && input.len() <= 4 * 1024 * 1024,
            "Invalid recovery batch"
        );
        // Validate every boundary and identity before publishing any page.
        // A truncated request must not be mistaken for a shorter batch.
        let mut tail = input;
        let mut seen = HashSet::new();
        let mut records = Vec::with_capacity(pages.len());
        for item in pages {
            let uid = item["uid"].as_str().context("Missing recovery id")?;
            ensure!(
                valid_uid(uid) && seen.insert(uid),
                "Invalid document identity"
            );
            let size = usize::try_from(item["bytes"].as_u64().context("Missing record size")?)?;
            let (page, rest) = tail.split_at_checked(size).context("Invalid record size")?;
            records.push((uid, item["rev"].as_str(), Self::record(uid, page)?));
            tail = rest;
        }
        ensure!(tail.is_empty(), "Trailing record data");
        let mut s = self.state.lock().unwrap();
        s.check(epoch)?;
        self.sync_blocks(&s, records.iter().map(|(_, _, (head, _))| head))?;
        let mut result = Vec::with_capacity(records.len());
        let mut previous = Vec::with_capacity(records.len());
        for (uid, expected, next) in records {
            match self.change(&mut s, uid, expected, Some(next)) {
                Ok((rev, old)) => {
                    previous.extend(old);
                    result.push(rev);
                }
                // Retry just this page through the ordinary commit path,
                // including block repair and the original revision check.
                Err(_) => result.push(Value::Null),
            }
        }
        if result.iter().any(Value::is_string) {
            self.release(&mut s, previous);
        }
        Ok(Value::Array(result))
    }

    fn replace(
        &self,
        epoch: &str,
        uid: &str,
        expected: Option<&str>,
        next: Option<(Head, Vec<u8>)>,
    ) -> Result<Value> {
        let mut s = self.state.lock().unwrap();
        s.check(epoch)?;
        if let Some((head, _)) = &next {
            self.sync_blocks(&s, std::iter::once(head))?;
        }
        let (reply, previous) = self.change(&mut s, uid, expected, next)?;
        self.release(&mut s, previous);
        Ok(reply)
    }

    // One directory barrier suffices for all page deletions in the same
    // batch. A stale revision must not affect its neighbours. Keep every
    // removed head until that barrier, including when a later unlink fails.
    fn forget_many(&self, epoch: &str, pages: &[Value]) -> Result<Value> {
        ensure!((1..=64).contains(&pages.len()), "Invalid recovery batch");
        let mut s = self.state.lock().unwrap();
        s.check(epoch)?;
        let mut removed = Vec::with_capacity(pages.len());
        let mut closed = Vec::with_capacity(pages.len());
        for item in pages {
            let uid = item["uid"].as_str().unwrap_or("");
            let rev = item["rev"].as_str();
            match self.change(&mut s, uid, rev, None) {
                Ok((_, Some(head))) => {
                    removed.push(head);
                    closed.push(true);
                }
                _ => closed.push(false),
            }
        }
        if !removed.is_empty() {
            self.release(&mut s, removed);
        }
        Ok(json!(closed))
    }

    fn change(
        &self,
        s: &mut State,
        uid: &str,
        expected: Option<&str>,
        next: Option<(Head, Vec<u8>)>,
    ) -> Result<(Value, Option<Head>)> {
        ensure!(valid_uid(uid), "Invalid document id");
        ensure!(!s.lost.contains(uid), "Unrecoverable document");
        let old = s.heads.get(uid);
        ensure!(
            old.map(|h| h.rev.as_str()) == expected,
            "InvalidModificationError"
        );
        if let Some((head, encoded)) = next {
            for key in &head.blocks {
                ensure!(
                    valid_hash(key) && (s.counts.contains_key(key) || s.new.contains(key)),
                    "Missing recovery block"
                );
                self.check_block(s, key).context("RecoveryBlockError")?;
            }
            let bytes = wrap(&head, &encoded)?;
            stage(&self.page(uid), &bytes)?;
            for key in &head.blocks {
                s.new.remove(key);
                *s.counts.entry(key.clone()).or_default() += 1;
            }
            let rev = head.rev.clone();
            Ok((json!(rev), s.heads.insert(uid.to_owned(), head)))
        } else {
            ensure!(old.is_some(), "NotFoundError");
            fs::remove_file(self.page(uid))?;
            Ok((Value::Null, s.heads.remove(uid)))
        }
    }

    fn release(&self, s: &mut State, previous: impl IntoIterator<Item = Head>) {
        // If the filesystem cannot confirm the directory rename, leave
        // older blocks in place until the next successful open.
        #[cfg(unix)]
        let durable = fs::File::open(&self.root)
            .and_then(|f| f.sync_all())
            .is_ok();
        #[cfg(not(unix))]
        let durable = true;
        for prev in previous {
            for key in &prev.blocks {
                if let Some(count) = s.counts.get_mut(key) {
                    *count -= 1;
                    if *count == 0 {
                        s.counts.remove(key);
                        if !s.new.contains(key) {
                            s.verified.remove(key);
                        }
                        if durable && s.lost.is_empty() && !s.new.contains(key) {
                            let _ = fs::remove_file(self.block(key));
                        }
                    }
                }
            }
        }
    }
    pub fn request(&self, op: &str, args: &Value, input: &[u8]) -> Result<Output> {
        if op == "open" {
            return Ok(Output::Json(self.open()?));
        }
        let epoch = args["epoch"].as_str().context("Invalid editor")?;
        let uid = args["uid"].as_str().unwrap_or("");
        let prior = args["rev"].as_str();
        let value = match op {
            "put" => self.put(epoch, input, args["rgba"] == true)?,
            "space" => {
                self.state.lock().unwrap().check(epoch)?;
                let dir = self.root.parent().context("Missing recovery folder")?;
                let available = fs4::available_space(dir)?;
                json!({"low":available<512*1024*1024})
            }
            "read" => {
                let key = args["key"].as_str().context("Invalid recovery id")?;
                {
                    let s = self.state.lock().unwrap();
                    s.check(epoch)?;
                    ensure!(s.counts.contains_key(key), "NotFoundError");
                }
                return self.read_block(key).map(Output::Bytes);
            }
            "get" => {
                let data = {
                    let s = self.state.lock().unwrap();
                    s.check(epoch)?;
                    let head = s.heads.get(uid).context("NotFoundError")?;
                    ensure!(Some(head.rev.as_str()) == prior, "InvalidModificationError");
                    load(&self.page(uid), EXTERNAL + MAX_RECORD + 64)?
                };
                let (head, payload) = parse(uid, &data)?;
                ensure!(Some(head.rev.as_str()) == prior, "InvalidModificationError");
                return unpack(payload, MAX_RECORD).map(Output::Bytes);
            }
            "commit" => self.replace(epoch, uid, prior, Some(Self::record(uid, input)?))?,
            "commit-many" => self.commit_many(
                epoch,
                args["pages"].as_array().context("Invalid recovery batch")?,
                input,
            )?,
            "forget" => self.replace(epoch, uid, prior, None)?,
            "forget-many" => self.forget_many(
                epoch,
                args["pages"].as_array().context("Invalid recovery batch")?,
            )?,
            _ => bail!("NotSupportedError"),
        };
        Ok(Output::Json(value))
    }
}
impl State {
    fn check(&self, epoch: &str) -> Result<()> {
        ensure!(!self.epoch.is_empty() && self.epoch == epoch, "AbortError");
        Ok(())
    }
}
#[cfg(test)]
mod tests;
