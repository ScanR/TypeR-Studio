// Discord's local IPC. No connection or retry when the editor asks to hide activity.
use crate::util::now;
use anyhow::{Result, ensure};
use crossbeam_channel::{Receiver, Sender, after, never, select};
use serde_json::{Value, json};
#[cfg(windows)]
use std::fs::File as Socket;
#[cfg(unix)]
use std::os::unix::net::UnixStream as Socket;
use std::{
    io::{Read, Write},
    path::{Path, PathBuf},
    thread,
    time::{Duration, Instant},
};

const ID: &str = "1569214773931941968";
const RETRY: Duration = Duration::from_secs(30);
const GAP: Duration = Duration::from_secs(4);

fn line(text: &Value) -> Option<String> {
    let s = text
        .as_str()?
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    match s.chars().count() {
        0 => None,
        1 => Some(format!("{s} ")),
        2..=128 => Some(s),
        _ => Some(s.chars().take(127).chain(['…']).collect()),
    }
}
fn encode(op: u32, payload: &Value) -> Vec<u8> {
    let body = serde_json::to_vec(payload).unwrap();
    let mut packet = Vec::with_capacity(body.len() + 8);
    packet.extend(op.to_le_bytes());
    packet.extend((body.len() as u32).to_le_bytes());
    packet.extend(body);
    packet
}
fn decode(data: &mut impl Read) -> Result<(u32, Value)> {
    let mut word = [0; 4];
    data.read_exact(&mut word)?;
    let op = u32::from_le_bytes(word);
    data.read_exact(&mut word)?;
    let len = u32::from_le_bytes(word) as usize;
    ensure!(len <= 1024 * 1024, "Oversized local message");
    let mut buffer = vec![0; len];
    data.read_exact(&mut buffer)?;
    Ok((op, serde_json::from_slice(&buffer)?))
}
fn connect(folder: Option<&Path>) -> Option<Socket> {
    for index in 0..10 {
        #[cfg(unix)]
        let result = Socket::connect(folder?.join(format!("discord-ipc-{index}")));
        #[cfg(windows)]
        let result = {
            let _ = folder;
            Socket::options()
                .read(true)
                .write(true)
                .open(format!(r"\\.\pipe\discord-ipc-{index}"))
        };
        if let Ok(socket) = result {
            return Some(socket);
        }
    }
    None
}

fn serve(
    socket: &mut Socket,
    rx: &Receiver<Value>,
    wish: &mut Value,
    started: u64,
    id: &str,
) -> Result<()> {
    socket.write_all(&encode(0, &json!({"v":1,"client_id":id})))?;
    let mut input = socket.try_clone()?;
    let (tx, frames) = crossbeam_channel::bounded(8);
    let _reader = thread::spawn(move || {
        while let Ok(frame) = decode(&mut input) {
            if tx.send(frame).is_err() {
                break;
            }
        }
    });
    let mut sent = Value::Null;
    let mut nonce = 0_u64;
    let mut ready = false;
    let mut next = Instant::now();
    loop {
        let timer = if ready && *wish != sent {
            after(next.saturating_duration_since(Instant::now()))
        } else {
            never()
        };
        select! {
            recv(frames)->data=>match data?{
                (3,message)=>socket.write_all(&encode(4,&message))?,
                (2,_)=>break,
                (1,message) if message["evt"]=="READY"=>ready=true,
                _=>{}
            },
            recv(rx)->value=>{
                *wish=value?;
                if !wish.is_object(){break;}
            },
            recv(timer)->_=>{
                let mut activity=json!({"type":0,"instance":false,"timestamps":{"start":started},
                    "assets":{"large_image":"https://typer.hayasaku.fr/assets/brand/typer-studio-icon.png","large_text":"TypeR Studio"},
                    "buttons":[{"label":"typer.hayasaku.fr","url":"https://typer.hayasaku.fr"}]});
                for key in ["details","state"]{if let Some(value)=line(&wish[key]){activity[key]=json!(value);}}
                nonce+=1;
                socket.write_all(&encode(1,&json!({"cmd":"SET_ACTIVITY","args":{"pid":std::process::id(),"activity":activity},"nonce":nonce.to_string()})))?;
                sent=wish.clone();
                next=Instant::now()+GAP;
            }
        }
    }
    Ok(())
}

pub struct Discord(Option<Sender<Value>>);
impl Discord {
    pub fn new(profile: &Path, testing: bool) -> Self {
        let mut folder = ["XDG_RUNTIME_DIR", "TMPDIR", "TMP", "TEMP"]
            .into_iter()
            .find_map(std::env::var_os)
            .map(PathBuf::from)
            .unwrap_or_else(std::env::temp_dir);
        let mut id = std::env::var("TYPER_DISCORD_ID")
            .ok()
            .filter(|s| !s.is_empty() && s.len() <= 20 && s.bytes().all(|c| c.is_ascii_digit()))
            .unwrap_or_else(|| ID.to_owned());
        if testing {
            if cfg!(windows)
                || !cfg!(feature = "automation")
                || std::env::var_os("TYPER_TEST_DISCORD").is_none()
            {
                return Self(None);
            }
            folder = profile.join("Discord");
            id = "123".to_owned();
        }
        let (tx, rx) = crossbeam_channel::unbounded::<Value>();
        thread::spawn(move || {
            let started = now();
            let mut wish = Value::Null;
            loop {
                if !wish.is_object() {
                    let Ok(value) = rx.recv() else {
                        break;
                    };
                    wish = value;
                    if !wish.is_object() {
                        continue;
                    }
                }
                if let Some(mut socket) = connect(Some(&folder)) {
                    let _ = serve(&mut socket, &rx, &mut wish, started, &id);
                    #[cfg(unix)]
                    let _ = socket.shutdown(std::net::Shutdown::Both);
                    #[cfg(windows)]
                    {
                        use std::os::windows::io::AsRawHandle;
                        unsafe {
                            windows_sys::Win32::System::IO::CancelIoEx(
                                socket.as_raw_handle(),
                                std::ptr::null(),
                            );
                        }
                    }
                }
                if !wish.is_object() {
                    continue;
                }
                match rx.recv_timeout(RETRY) {
                    Ok(value) => wish = value,
                    Err(crossbeam_channel::RecvTimeoutError::Disconnected) => break,
                    _ => {}
                }
            }
        });
        Self(Some(tx))
    }
    pub fn available(&self) -> bool {
        self.0.is_some()
    }
    pub fn set(&self, wish: Value) {
        if let Some(tx) = &self.0 {
            let _ = tx.send(wish);
        }
    }
}
