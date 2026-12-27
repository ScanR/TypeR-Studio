//! Deliver test events straight to this GTK widget. A test must never move
//! the system pointer or type into another application's focused window.
use gtk::{
    gdk::{self, EventType as Kind, Keymap, ModifierType as Mod, keys::Key},
    glib::translate::{IntoGlib, ToGlibPtr, ToGlibPtrMut, from_glib_full},
    prelude::*,
};
use serde_json::Value;
use wry::WebViewExtUnix;

fn modifiers(cmd: &Value) -> Mod {
    let flags = cmd["flags"].as_u64().unwrap_or_default();
    let mut result = Mod::empty();
    for (bit, mask) in [
        (17, Mod::SHIFT_MASK),
        (18, Mod::CONTROL_MASK),
        (19, Mod::MOD1_MASK),
        (20, Mod::META_MASK),
    ] {
        if flags & (1 << bit) != 0 {
            result |= mask;
        }
    }
    result
}
fn key(cmd: &Value) -> Option<Key> {
    let name = match cmd["key"].as_str()? {
        "Enter" => "Return",
        "Backspace" => "BackSpace",
        "ArrowLeft" => "Left",
        "ArrowRight" => "Right",
        "ArrowUp" => "Up",
        "ArrowDown" => "Down",
        "PageDown" => "Page_Down",
        "PageUp" => "Page_Up",
        "Shift" => "Shift_L",
        "Control" => "Control_L",
        "Alt" => "Alt_L",
        "Meta" => "Super_L",
        "Escape" => "Escape",
        "Tab" => "Tab",
        "Delete" => "Delete",
        "End" => "End",
        "Home" => "Home",
        _ => return cmd["char"].as_str()?.chars().next().map(Key::from_unicode),
    };
    Some(Key::from_name(name))
}
pub(crate) fn input(view: &wry::WebView, cmd: &Value) -> bool {
    let web = view.webview();
    let Some(window) = web.window() else {
        return false;
    };
    let display = web.display();
    let Some(seat) = display.default_seat() else {
        return false;
    };
    let name = cmd["event"].as_str().unwrap_or_default();
    let kind = match name {
        "down" => Kind::KeyPress,
        "up" => Kind::KeyRelease,
        "move" | "drag" | "right-drag" => Kind::MotionNotify,
        "side-down" => Kind::ButtonPress,
        "press" | "right-press" => match cmd["clicks"].as_u64() {
            Some(2) => Kind::DoubleButtonPress,
            Some(3) => Kind::TripleButtonPress,
            _ => Kind::ButtonPress,
        },
        "release" | "right-release" | "side-up" => Kind::ButtonRelease,
        _ => return false,
    };
    let keyboard = matches!(kind, Kind::KeyPress | Kind::KeyRelease);
    let Some(device) = (if keyboard {
        seat.keyboard()
    } else {
        seat.pointer()
    }) else {
        return false;
    };
    let mut state = modifiers(cmd);
    match name {
        "drag" | "release" => state |= Mod::BUTTON1_MASK,
        "right-drag" | "right-release" => state |= Mod::BUTTON3_MASK,
        _ => (),
    }
    let time = (cmd["time"].as_f64().unwrap_or_default() * 1000.) as u64 as u32;
    let (x, y) = (
        cmd["x"].as_f64().unwrap_or_default(),
        cmd["y"].as_f64().unwrap_or_default(),
    );
    let (_, left, top) = window.origin();
    let (root_x, root_y) = (x + f64::from(left), y + f64::from(top));
    // SAFETY: gdk_event_new returns a newly owned, zero-filled event for
    // this exact variant. Its destructor releases the strong window ref.
    let mut event: gdk::Event =
        unsafe { from_glib_full(gdk::ffi::gdk_event_new(kind.into_glib())) };
    event.set_device(Some(&device));
    event.set_source_device(Some(&device));
    // SAFETY: Only write the variant corresponding to the tag above.
    // The device and window outlive synchronous propagation to the WebView.
    unsafe {
        let raw: *mut gdk::ffi::GdkEvent = event.to_glib_none_mut().0;
        let ev = &mut *raw;
        ev.any.window = window.to_glib_full();
        match kind {
            Kind::KeyPress | Kind::KeyRelease => {
                let Some(val) = key(cmd) else {
                    return false;
                };
                let ev = &mut ev.key;
                ev.time = time;
                ev.state = state.bits();
                ev.keyval = *val;
                if let Some(entry) = Keymap::for_display(&display)
                    .and_then(|k| k.entries_for_keyval(*val).into_iter().next())
                {
                    ev.hardware_keycode = entry.keycode() as u16;
                    ev.group = entry.group() as u8;
                }
            }
            Kind::MotionNotify => {
                let ev = &mut ev.motion;
                ev.time = time;
                ev.state = state.bits();
                ev.x = x;
                ev.y = y;
                ev.x_root = root_x;
                ev.y_root = root_y;
            }
            _ => {
                let ev = &mut ev.button;
                ev.time = time;
                ev.state = state.bits();
                ev.button = match name {
                    "right-press" | "right-release" => 3,
                    "side-down" | "side-up" => match cmd["button"].as_u64() {
                        Some(3) => 8,
                        Some(4) => 9,
                        _ => return false,
                    },
                    _ => 1,
                };
                ev.x = x;
                ev.y = y;
                ev.x_root = root_x;
                ev.y_root = root_y;
            }
        }
    }
    web.event(&event);
    true
}
