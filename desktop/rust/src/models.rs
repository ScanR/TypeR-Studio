//! Shared storage for the pinned runtimes and model files.
//! Only the built-in catalogs supply URLs, filenames and hashes.
use crate::util::*;
use anyhow::{Context, Result, bail, ensure};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};

pub const PLATFORM: &str = if cfg!(target_os = "macos") {
    "darwin"
} else if cfg!(windows) {
    "win32"
} else {
    "linux"
};

#[derive(Default, Clone)]
pub struct Cancel(Arc<AtomicBool>);
impl Cancel {
    pub fn signal(&self) {
        self.0.store(true, Ordering::Release);
    }
    pub fn cancelled(&self) -> bool {
        self.0.load(Ordering::Acquire)
    }
    pub fn check(&self) -> Result<()> {
        ensure!(!self.cancelled(), "AbortError");
        Ok(())
    }
}

#[derive(Deserialize, Clone)]
pub struct Resource {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub url: String,
    pub size: u64,
    pub sha256: String,
    #[serde(default)]
    pub server: String,
    #[serde(default)]
    pub installed: u64,
    #[serde(default)]
    pub models: Vec<String>,
}

pub fn suffix(path: &Path, ext: &str) -> PathBuf {
    let mut name = path.as_os_str().to_os_string();
    name.push(ext);
    PathBuf::from(name)
}
pub fn forget(path: &Path) -> Result<()> {
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.into()),
    }
}
pub fn remove_files(target: &Path) -> Result<()> {
    for ext in ["", ".ok", ".part"] {
        forget(&suffix(target, ext))?;
    }
    Ok(())
}
pub fn plain_file(path: &Path) -> Result<()> {
    match path.symlink_metadata() {
        Ok(meta) => {
            ensure!(meta.is_file(), "ELOOP");
            #[cfg(unix)]
            {
                use std::os::unix::fs::MetadataExt;
                ensure!(meta.nlink() == 1, "ELOOP");
            }
            Ok(())
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.into()),
    }
}
pub fn directory(path: &Path) -> Result<()> {
    fs::create_dir_all(path)?;
    ensure!(path.symlink_metadata()?.is_dir(), "ELOOP");
    Ok(())
}

pub fn hash_file(path: &Path, cancel: &Cancel) -> Result<String> {
    let mut hash = Sha256::new();
    update_hash(&mut hash, path, cancel)?;
    Ok(format!("{:x}", hash.finalize()))
}

fn update_hash(hash: &mut Sha256, path: &Path, cancel: &Cancel) -> Result<()> {
    let mut file = File::open(path)?;
    let mut buf = vec![0; 256 * 1024];
    loop {
        cancel.check()?;
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hash.update(&buf[..n]);
    }
    Ok(())
}

impl Resource {
    pub fn checked(&self, path: &Path) -> bool {
        path.symlink_metadata()
            .is_ok_and(|s| s.is_file() && s.len() == self.size)
            && self.marked(path)
    }
    pub fn marked(&self, path: &Path) -> bool {
        fs::read_to_string(suffix(path, ".ok")).is_ok_and(|s| s.trim() == self.sha256)
    }
    pub fn mark(&self, path: &Path) -> Result<()> {
        atomic_write(&suffix(path, ".ok"), self.sha256.as_bytes())
    }

    pub fn verified(&self, path: &Path) -> Result<Vec<u8>> {
        ensure!(
            path.symlink_metadata()?.is_file() && path.metadata()?.len() == self.size,
            "Model size"
        );
        let bytes = fs::read(path)?;
        if format!("{:x}", Sha256::digest(&bytes)) != self.sha256 {
            forget(&suffix(path, ".ok"))?;
            bail!("SHA-256 · {}", self.name);
        }
        Ok(bytes)
    }

    pub fn download(
        &self,
        target: &Path,
        cancel: &Cancel,
        mut report: impl FnMut(u64),
    ) -> Result<()> {
        cancel.check()?;
        directory(target.parent().context("Missing directory")?)?;
        let part = suffix(target, ".part");
        let ok = suffix(target, ".ok");
        for item in [target, &part, &ok] {
            plain_file(item)?;
        }
        if self.checked(target) {
            report(self.size);
            return Ok(());
        }
        if ok.exists() && !self.marked(target) {
            forget(target)?;
            forget(&ok)?;
        }
        if target.is_file() && target.metadata()?.len() <= self.size {
            forget(&part)?;
            fs::rename(target, &part)?;
        }
        if part.metadata().is_ok_and(|m| m.len() > self.size) {
            forget(&part)?;
        }
        let mut loaded = part.metadata().map_or(0, |m| m.len());
        let mut hash = Sha256::new();
        if loaded > 0 {
            update_hash(&mut hash, &part, cancel)?;
        }
        report(loaded);
        if loaded < self.size {
            let local = cfg!(any(test, feature = "automation"))
                && self.url.starts_with("http://127.0.0.1:");
            let agent = crate::net::agent(!local, None);
            let mut request = agent.get(&self.url).header("Accept-Encoding", "identity");
            if loaded > 0 {
                request = request.header("Range", format!("bytes={loaded}-"));
            }
            let mut reply = request.call()?;
            if reply.status() == 206 {
                let expected = format!("bytes {loaded}-");
                ensure!(
                    reply
                        .headers()
                        .get("content-range")
                        .is_some_and(|s| s.as_bytes().starts_with(expected.as_bytes())),
                    "Invalid Content-Range"
                );
            } else {
                ensure!(reply.status() == 200, "HTTP {}", reply.status());
                hash = Sha256::new();
                loaded = 0;
                report(0);
            }
            cancel.check()?;
            // Never reopen an existing file in place for truncation: model
            // folders can live on a shared drive and contain links.
            let mut output = if loaded == 0 {
                forget(&part)?;
                File::create_new(&part)?
            } else {
                let mut options = OpenOptions::new();
                options.append(true);
                #[cfg(unix)]
                {
                    use std::os::unix::fs::OpenOptionsExt;
                    options.custom_flags(libc::O_NOFOLLOW);
                }
                let file = options.open(&part)?;
                #[cfg(unix)]
                {
                    use std::os::unix::fs::MetadataExt;
                    ensure!(file.metadata()?.nlink() == 1, "ELOOP");
                }
                ensure!(file.metadata()?.len() == loaded, "Partial file changed");
                file
            };
            let mut reader = reply.body_mut().as_reader();
            let mut block = vec![0; 256 * 1024];
            loop {
                cancel.check()?;
                let count = reader.read(&mut block)?;
                if count == 0 {
                    break;
                }
                loaded += count as u64;
                ensure!(loaded <= self.size, "Download larger than expected");
                output.write_all(&block[..count])?;
                hash.update(&block[..count]);
                report(loaded);
            }
            output.sync_data()?;
        }
        cancel.check()?;
        ensure!(loaded == self.size, "Incomplete download");
        if format!("{:x}", hash.finalize()) != self.sha256 {
            forget(&part)?;
            bail!("SHA-256 · {}", self.name);
        }
        forget(target)?;
        fs::rename(part, target)?;
        self.mark(target)
    }
}

pub fn extract_zip(path: &Path, root: &Path, cancel: &Cancel) -> Result<()> {
    let mut archive = zip::ZipArchive::new(File::open(path)?)?;
    for index in 0..archive.len() {
        cancel.check()?;
        let mut entry = archive.by_index(index)?;
        let dest = root.join(entry.enclosed_name().context("Unsafe archive path")?);
        if entry.is_dir() {
            directory(&dest)?;
            continue;
        }
        directory(dest.parent().context("Invalid path")?)?;
        // Never create symlinks or follow a pre-existing entry.
        let mut output = File::create_new(dest)?;
        io::copy(&mut entry, &mut output)?;
    }
    Ok(())
}

pub fn wait(cancel: &Cancel, ms: u64) -> Result<()> {
    let mut remaining = ms;
    while remaining > 0 {
        cancel.check()?;
        let interval = remaining.min(50);
        std::thread::sleep(Duration::from_millis(interval));
        remaining -= interval;
    }
    cancel.check()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{net::TcpListener, thread};
    fn sample() -> Resource {
        Resource {
            name: "test".into(),
            url: String::new(),
            size: 6,
            sha256: format!("{:x}", Sha256::digest(b"abcdef")),
            server: String::new(),
            installed: 0,
            models: vec![],
        }
    }
    #[test]
    fn resume_and_ignored_range() -> Result<()> {
        for (status, data) in [("206 Partial Content", "def"), ("200 OK", "abcdef")] {
            let root = tempfile::tempdir()?;
            let target = root.path().join("model");
            fs::write(suffix(&target, ".part"), b"abc")?;
            let listener = TcpListener::bind("127.0.0.1:0")?;
            let mut f = sample();
            f.url = format!("http://{}/file", listener.local_addr()?);
            let server = thread::spawn(move || {
                let (mut client, _) = listener.accept().unwrap();
                let mut buf = [0; 4096];
                let n = client.read(&mut buf).unwrap();
                assert!(
                    String::from_utf8_lossy(&buf[..n])
                        .to_lowercase()
                        .contains("range: bytes=3-")
                );
                write!(client,"HTTP/1.1 {status}\r\nConnection: close\r\nContent-Range: bytes 3-5/6\r\nContent-Length: {}\r\n\r\n{data}",data.len()).unwrap();
            });
            f.download(&target, &Cancel::default(), |_| {})?;
            server.join().unwrap();
            assert!(f.checked(&target));
            assert_eq!(f.verified(&target)?, b"abcdef");
        }
        Ok(())
    }
    #[test]
    fn reject_corruption_and_cancelled_hash() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("weights");
        let file = sample();
        let cancel = Cancel::default();
        fs::write(&path, b"xxxxxx")?;
        assert!(file.download(&path, &cancel, |_| {}).is_err());
        assert!(!file.checked(&path));
        fs::write(&path, b"abcdef")?;
        cancel.signal();
        assert!(file.download(&path, &cancel, |_| {}).is_err());
        file.download(&path, &Cancel::default(), |_| {})?;
        assert!(file.checked(&path));
        Ok(())
    }
}
