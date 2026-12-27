//! Prefer the user's desktop portal. A standalone X server can also
//! select one pixel using a temporary GDK pointer and keyboard grab.
use super::{Colour, Request};
use futures_channel::oneshot;
use futures_util::StreamExt;
use gtk::{gdk, gio, glib, prelude::*};
use std::{cell::RefCell, collections::HashMap, rc::Rc, time::Duration};

const SERVICE: &str = "org.freedesktop.portal.Desktop";
const OBJECT: &str = "/org/freedesktop/portal/desktop";
const REQUEST: &str = "org.freedesktop.portal.Request";
const LIMIT: Duration = Duration::from_secs(300);

pub(super) fn open(request: Request) {
    glib::MainContext::default().spawn_local(async move {
        let selected = match portal().await {
            Ok(result) => result,
            Err(()) => x11().await,
        };
        request.finish(selected);
    });
}

type Options = HashMap<String, glib::Variant>;
fn selection(value: &glib::Variant) -> Option<Colour> {
    let (result, options) = value.get::<(u32, Options)>()?;
    let (r, g, b) = options.get("color")?.get::<(f64, f64, f64)>()?;
    (result == 0).then_some([r, g, b])
}

async fn portal() -> Result<Option<Colour>, ()> {
    let bus = gio::bus_get_future(gio::BusType::Session)
        .await
        .map_err(|_| ())?;
    choose(&bus, SERVICE).await
}
async fn choose(bus: &gio::DBusConnection, name: &str) -> Result<Option<Colour>, ()> {
    // Subscribe before the call. A fast provider can send its response
    // before PickColor returns the object path. Ignore unrelated handles.
    let mut replies = bus.receive_signal(
        Some(name),
        Some(REQUEST),
        Some("Response"),
        None,
        None,
        gio::DBusSignalFlags::NONE,
        |reply| (reply.object_path.to_owned(), reply.parameters.clone()),
    );
    let token = format!("typer_{}", crate::util::token());
    let options = Options::from([("handle_token".to_owned(), token.to_variant())]);
    let result = bus
        .call_future(
            Some(name),
            OBJECT,
            "org.freedesktop.portal.Screenshot",
            "PickColor",
            Some(&("", options).to_variant()),
            None,
            gio::DBusCallFlags::NONE,
            15000,
        )
        .await
        .map_err(|_| ())?;
    let (path,) = result.get::<(glib::variant::ObjectPath,)>().ok_or(())?;
    let picked = glib::future_with_timeout(LIMIT, async {
        while let Some((id, body)) = replies.next().await {
            if id == path.as_str() {
                return selection(&body);
            }
        }
        None
    })
    .await;
    if let Ok(value) = picked {
        return Ok(value);
    }
    let _ = bus
        .call_future(
            Some(name),
            path.as_str(),
            REQUEST,
            "Close",
            None,
            None,
            gio::DBusCallFlags::NONE,
            1000,
        )
        .await;
    Ok(None)
}
fn pixel(x: f64, y: f64) -> Option<Colour> {
    let root = gdk::Display::default()?.default_screen().root_window()?;
    if !(0. ..root.width() as f64).contains(&x) || !(0. ..root.height() as f64).contains(&y) {
        return None;
    }
    // GDK uses logical pixels. Select the corresponding physical
    // sample even when the display scales each point by 2 or 3.
    let image = root.pixbuf(x as i32, y as i32, 1, 1)?;
    let col = (x.fract() * f64::from(image.width())) as usize;
    let row = (y.fract() * f64::from(image.height())) as usize;
    let offset = row * image.rowstride() as usize + col * image.n_channels() as usize;
    let bytes = image.read_pixel_bytes();
    let rgb = bytes.get(offset..offset + 3)?;
    Some([rgb[0], rgb[1], rgb[2]].map(|v| f64::from(v) / 255.))
}
async fn x11() -> Option<Colour> {
    let display = gdk::Display::default()?;
    if display.type_().name() != "GdkX11Display" {
        return None;
    }
    let seat = display.default_seat()?;
    let cursor = gdk::Cursor::from_name(&display, "crosshair")?;
    let popup = gtk::Window::new(gtk::WindowType::Popup);
    popup.set_default_size(1, 1);
    popup.move_(-30, -30);
    popup.add_events(gdk::EventMask::BUTTON_PRESS_MASK | gdk::EventMask::KEY_PRESS_MASK);
    let (tx, rx) = oneshot::channel();
    let finish = {
        let reply = Rc::new(RefCell::new(Some(tx)));
        move |value| {
            if let Some(tx) = reply.borrow_mut().take() {
                let _ = tx.send(value);
            }
            glib::Propagation::Stop
        }
    };
    let click = finish.clone();
    popup.connect_button_press_event(move |_, event| {
        let (x, y) = event.root();
        click(if event.button() == 1 {
            pixel(x, y)
        } else {
            None
        })
    });
    let key = finish.clone();
    popup.connect_key_press_event(move |_, event| {
        if event.keyval() == gdk::keys::constants::Escape {
            return key(None);
        }
        glib::Propagation::Stop
    });
    popup.connect_grab_broken_event(move |_, _| finish(None));
    popup.show();
    let acquired = popup.window().is_some_and(|window| {
        seat.grab(
            &window,
            gdk::SeatCapabilities::POINTER | gdk::SeatCapabilities::KEYBOARD,
            false,
            Some(&cursor),
            None,
            None,
        ) == gdk::GrabStatus::Success
    });
    let mut value = None;
    if acquired {
        value = glib::future_with_timeout(LIMIT, rx)
            .await
            .ok()
            .and_then(Result::ok)
            .flatten();
        seat.ungrab();
    }
    popup.close();
    value
}
#[cfg(feature = "automation")]
pub(super) fn check_colour([r, g, b]: Colour) -> Option<Colour> {
    let result = Options::from([("color".to_owned(), (r, g, b).to_variant())]);
    selection(&(0u32, result).to_variant())
}
#[cfg(test)]
mod tests;
