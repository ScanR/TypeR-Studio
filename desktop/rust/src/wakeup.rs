//! Tao checks WaitUntil before GTK's blocking iteration, but without an
//! input event that iteration can outlive the deadline. Arm one GLib
//! source for the nearest deadline. No timer is active during idle editing.
use gtk::glib;
use std::time::{Duration, Instant};
use tao::event_loop::ControlFlow;

#[derive(Default)]
pub(crate) struct Wakeup(Option<(Instant, glib::Source)>);

impl Wakeup {
    pub fn schedule(&mut self, flow: &ControlFlow) {
        let at = match flow {
            ControlFlow::WaitUntil(t) => Some(*t),
            _ => None,
        };
        if let Some((previous, source)) = &self.0 {
            if Some(*previous) == at && !source.is_destroyed() {
                return;
            }
            source.destroy();
            self.0 = None;
        }
        let Some(deadline) = at else {
            return;
        };
        let wait = deadline.saturating_duration_since(Instant::now());
        let ms = wait
            .as_nanos()
            .div_ceil(1_000_000)
            .clamp(1, u128::from(u32::MAX));
        let source = glib::timeout_source_new(
            Duration::from_millis(ms as u64),
            Some("TypeR deadline"),
            glib::Priority::DEFAULT,
            || glib::ControlFlow::Break,
        );
        source.attach(None);
        self.0 = Some((deadline, source));
    }
}
impl Drop for Wakeup {
    fn drop(&mut self) {
        if let Some((_, source)) = self.0.take() {
            source.destroy();
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn unchanged_deadlines_do_not_allocate_more_sources() {
        let mut wake = Wakeup::default();
        let later = ControlFlow::WaitUntil(Instant::now() + Duration::from_secs(60));
        wake.schedule(&later);
        let source = wake.0.as_ref().unwrap().1.clone();
        wake.schedule(&later);
        assert!(!source.is_destroyed());
        wake.schedule(&ControlFlow::WaitUntil(
            Instant::now() + Duration::from_secs(5),
        ));
        assert!(source.is_destroyed());
        let other = wake.0.as_ref().unwrap().1.clone();
        wake.schedule(&ControlFlow::Wait);
        assert!(other.is_destroyed());
        assert!(wake.0.is_none());
    }
}
