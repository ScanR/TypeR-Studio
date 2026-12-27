//! Screen colour is always a single user-selected sRGB triplet.
//! The editor has no API for reading a screen or providing coordinates.
use anyhow::{Context, Result, ensure};
use crossbeam_channel::Sender;
use std::sync::atomic::{AtomicBool, Ordering};
use tao::event_loop::EventLoopProxy;
#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "macos")]
mod mac;

type Colour = [f64; 3];
static PICKING: AtomicBool = AtomicBool::new(false);

fn hex(value: Colour) -> Option<String> {
    let [r, g, b] = value;
    if !value.iter().all(|v| v.is_finite()) {
        return None;
    }
    let channel = |v: f64| (v.clamp(0., 1.) * 255.).round() as u8;
    Some(format!(
        "#{:02x}{:02x}{:02x}",
        channel(r),
        channel(g),
        channel(b)
    ))
}

pub fn pick(proxy: &EventLoopProxy<crate::Message>) -> Result<String> {
    ensure!(!PICKING.swap(true, Ordering::AcqRel), "InvalidStateError");
    let (tx, rx) = crossbeam_channel::bounded(1);
    proxy
        .send_event(crate::Message::Sample(Request(Some(tx))))
        .map_err(|_| anyhow::anyhow!("AbortError"))?;
    rx.recv().ok().flatten().context("AbortError")
}

// Keep the lock across native callbacks. If the main loop, window
// or selector goes away without a response, the caller is cancelled.
pub struct Request(Option<Sender<Option<String>>>);
impl Drop for Request {
    fn drop(&mut self) {
        if self.0.is_some() {
            PICKING.store(false, Ordering::Release);
        }
    }
}
impl Request {
    fn finish(mut self, rgb: Option<Colour>) {
        if let Some(tx) = self.0.take() {
            PICKING.store(false, Ordering::Release);
            let _ = tx.send(rgb.and_then(hex));
        }
    }
    pub fn open(self) {
        #[cfg(target_os = "macos")]
        mac::open(self);
        #[cfg(target_os = "linux")]
        linux::open(self);
    }
    #[cfg(feature = "automation")]
    pub fn simulate(self, mut colour: Option<Colour>) {
        #[cfg(target_os = "macos")]
        {
            colour = colour.and_then(mac::check_colour);
        }
        #[cfg(target_os = "linux")]
        {
            colour = colour.and_then(linux::check_colour);
        }
        self.finish(colour);
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn converts_srgb_and_clips_extended_colours() {
        assert_eq!(hex([0., 0.5, 1.]).as_deref(), Some("#0080ff"));
        assert_eq!(hex([-0.5, 1.3, 1. / 255.]).as_deref(), Some("#00ff01"));
        assert!(hex([0., f64::NAN, 0.]).is_none());
    }
}
