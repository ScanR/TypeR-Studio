//! Optional high-refresh rendering for the local editor. WKWebView can
//! prefer 60 Hz even on 120 Hz displays. Keep the system default on any
//! WebKit lacking the preference, or when requested by the user.
use objc2::{
    msg_send,
    rc::Retained,
    runtime::{AnyObject, Bool},
    sel,
};
use objc2_foundation::{NSArray, NSString};
use wry::{WebView, WebViewExtMacOS};

pub fn configure(view: &WebView) {
    if std::env::var_os("TYPER_SYSTEM_REFRESH").is_some() {
        return;
    }
    let _ = objc2::exception::catch(std::panic::AssertUnwindSafe(|| enable(view)));
}

fn enable(view: &WebView) {
    // SAFETY: this runs on the main thread with the live editor webview.
    // The feature API is a WebKit SPI. Query every selector before use and
    // change only this configuration's preferences, never NSUserDefaults.
    unsafe {
        let prefs = view.webview().configuration().preferences();
        let class = AnyObject::class(&prefs);
        if !class.metaclass().responds_to(sel!(_features))
            || !class.responds_to(sel!(_setEnabled:forFeature:))
        {
            return;
        }
        let Some(list): Option<Retained<NSArray<AnyObject>>> = msg_send![class, _features] else {
            return;
        };
        let target = NSString::from_str("PreferPageRenderingUpdatesNear60FPSEnabled");
        for feature in list.iter() {
            if !feature.class().responds_to(sel!(key)) {
                continue;
            }
            let key: Option<Retained<NSString>> = msg_send![&*feature, key];
            let Some(name) = key else {
                continue;
            };
            if name.isEqualToString(&target) {
                let _: () = msg_send![&*prefs, _setEnabled: Bool::NO, forFeature: &*feature];
                break;
            }
        }
    }
}
