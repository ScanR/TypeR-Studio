// Observe scroll gestures locally, returning each event unchanged. The native
// phase distinguishes a wheel from trackpad inertia even at identical deltas.
use block2::RcBlock;
use objc2::{rc::Retained, runtime::AnyObject};
use objc2_app_kit::{NSEvent, NSEventMask, NSRunningApplication};
use objc2_core_graphics::{CGEvent, CGEventField};
use std::{ptr::NonNull, rc::Rc};
use wry::{WebView, WebViewExtMacOS};

pub struct Monitor(Retained<AnyObject>);
impl Drop for Monitor {
    fn drop(&mut self) {
        unsafe {
            NSEvent::removeMonitor(&self.0);
        }
    }
}

fn mouse(event: &NSEvent) -> bool {
    if event.phase().is_empty() && event.momentumPhase().is_empty() {
        return true;
    }
    let Some(cg) = event.CGEvent() else {
        return false;
    };
    let pid =
        CGEvent::integer_value_field(Some(&cg), CGEventField::EventSourceUnixProcessID) as i32;
    pid > 0
        && NSRunningApplication::runningApplicationWithProcessIdentifier(pid)
            .and_then(|app| app.bundleIdentifier())
            .is_some_and(|id| id.to_string() == "com.nuebling.mac-mouse-fix.helper")
}

pub fn side_button(
    view: &WebView,
    button: isize,
    down: bool,
    x: f64,
    y: f64,
    flags: usize,
) -> bool {
    if !matches!(button, 3 | 4) {
        return false;
    }
    crate::window::emit(
        view,
        "side-button",
        &serde_json::json!({"button":button,"down":down,"x":x,"y":y,"flags":flags}),
    );
    true
}

pub fn monitor(view: &Rc<WebView>) -> Option<Monitor> {
    let weak = Rc::downgrade(view);
    let handle = RcBlock::new(move |event: NonNull<NSEvent>| {
        if let Some(view) = weak.upgrade() {
            // AppKit owns the event during the local callback.
            let ev = unsafe { event.as_ref() };
            use objc2_app_kit::NSEventType;
            if ev.windowNumber() == view.ns_window().windowNumber() {
                if ev.r#type() == NSEventType::ScrollWheel {
                    crate::window::emit(&view, "wheel", &mouse(ev).into());
                } else {
                    // AppKit labels extra mouse buttons as Other. WebKit
                    // folds them into the middle button on some systems.
                    let pt = ev.locationInWindow();
                    if side_button(
                        &view,
                        ev.buttonNumber(),
                        ev.r#type() == NSEventType::OtherMouseDown,
                        pt.x,
                        view.ns_window().frame().size.height - pt.y,
                        ev.modifierFlags().bits(),
                    ) {
                        return std::ptr::null_mut();
                    }
                }
            }
        }
        event.as_ptr()
    });
    let mask = NSEventMask::ScrollWheel | NSEventMask::OtherMouseDown | NSEventMask::OtherMouseUp;
    // The local handler runs on the main thread. Events consumed above
    // are sent exactly once, with the original button and modifiers.
    unsafe { NSEvent::addLocalMonitorForEventsMatchingMask_handler(mask, &handle) }.map(Monitor)
}
