use super::*;
use gtk::glib::translate::{IntoGlib, ToGlibPtr, ToGlibPtrMut, from_glib_full};

// Exercise a real message bus with an immediate response, an unrelated
// signal, and Escape. Never ask a user's desktop portal for a colour.
#[test]
fn portal_handles_early_response_and_cancellation() {
    if std::env::var_os("DBUS_SESSION_BUS_ADDRESS").is_none() {
        return;
    }
    let context = glib::MainContext::new();
    context.block_on(async {
        let bus = gio::bus_get_future(gio::BusType::Session).await.unwrap();
        let interface = gio::DBusNodeInfo::for_xml(
            r#"
          <node><interface name="org.freedesktop.portal.Screenshot">
            <method name="PickColor">
              <arg type="s" direction="in"/>
              <arg type="a{sv}" direction="in"/>
              <arg type="o" direction="out"/>
            </method>
          </interface></node>"#,
        )
        .unwrap()
        .lookup_interface("org.freedesktop.portal.Screenshot")
        .unwrap();
        let state = std::cell::Cell::new(0u32);
        let id = bus
            .register_object(OBJECT, &interface)
            .method_call(move |conn, sender, _, _, _, args, call| {
                let (_, options) = args.get::<(String, Options)>().unwrap();
                let token = options
                    .get("handle_token")
                    .unwrap()
                    .get::<String>()
                    .unwrap();
                let handle = format!("{OBJECT}/request/unit/{token}");
                let result = Options::from([("color".to_owned(), (1., 0.4, 0.2).to_variant())]);
                let wrong = (1u32, Options::new()).to_variant();
                conn.emit_signal(sender, "/another", REQUEST, "Response", Some(&wrong))
                    .unwrap();
                let answer = (state.replace(1), result).to_variant();
                conn.emit_signal(sender, &handle, REQUEST, "Response", Some(&answer))
                    .unwrap();
                call.return_value(Some(
                    &(glib::variant::ObjectPath::try_from(handle).unwrap(),).to_variant(),
                ));
            })
            .build()
            .unwrap();
        let name = bus.unique_name().unwrap();
        for expected in [Some([1., 0.4, 0.2]), None] {
            let reply = glib::future_with_timeout(Duration::from_secs(3), choose(&bus, &name))
                .await
                .unwrap();
            assert_eq!(reply, Ok(expected));
        }
        bus.unregister_object(id).unwrap();
    });
}

fn click(widget: &gtk::Widget, x: f64, y: f64, button: u32) {
    let surface = widget.window().unwrap();
    let pointer = surface.display().default_seat().unwrap().pointer().unwrap();
    let mut event: gdk::Event = unsafe {
        from_glib_full(gdk::ffi::gdk_event_new(
            gdk::EventType::ButtonPress.into_glib(),
        ))
    };
    event.set_device(Some(&pointer));
    // SAFETY: this is an owned button press. GDK releases the window
    // ref with the synthetic event. Deliver only to the grab widget.
    unsafe {
        let raw: *mut gdk::ffi::GdkEvent = event.to_glib_none_mut().0;
        (*raw).button.window = surface.to_glib_full();
        (*raw).button.button = button;
        (*raw).button.x_root = x;
        (*raw).button.y_root = y;
    }
    widget.event(&event);
}
// Only the virtual display in CI opts into this case. Paint a private
// swatch and check the whole X11 path without moving the system pointer.
#[test]
fn x11_user_clicks_one_pixel_and_can_cancel() {
    if std::env::var("TYPER_TEST_XVFB").as_deref() != Ok("1") {
        return;
    }
    gtk::init().unwrap();
    let ctx = glib::MainContext::default();
    ctx.block_on(async {
        let target = gtk::Window::new(gtk::WindowType::Popup);
        target.set_default_size(86, 61);
        target.move_(17, 21);
        target.connect_draw(|_, cr| {
            cr.set_source_rgb(1., 0.2, 0.4);
            cr.paint().unwrap();
            glib::Propagation::Stop
        });
        target.show();
        glib::timeout_future(Duration::from_millis(75)).await;
        let (_, x, y) = target.window().unwrap().origin();
        for (button, expected) in [(1, Some("#ff3366")), (3, None), (1, Some("#ff3366"))] {
            glib::idle_add_local_once(move || {
                if let Some(window) = gtk::Window::list_toplevels()
                    .into_iter()
                    .find(|w| w.is_visible() && w.width_request() <= 1 && w.allocated_width() == 1)
                {
                    click(&window, f64::from(x + 27), f64::from(y + 19), button);
                }
            });
            let value = glib::future_with_timeout(Duration::from_secs(3), x11())
                .await
                .unwrap();
            assert_eq!(value.and_then(super::super::hex).as_deref(), expected);
        }
        target.close();
    });
}
