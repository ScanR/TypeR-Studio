use super::{Colour, Request};
use block2::RcBlock;
use objc2_app_kit::{NSColor, NSColorSampler, NSColorSpace};
use std::cell::Cell;

fn srgb(color: &NSColor) -> Option<Colour> {
    let c = color.colorUsingColorSpace(&NSColorSpace::sRGBColorSpace())?;
    Some([c.redComponent(), c.greenComponent(), c.blueComponent()])
}

pub(super) fn open(request: Request) {
    // AppKit retains the sampler through completion and invokes
    // this block on the main thread. A nil colour means Escape.
    let pending = Cell::new(Some(request));
    let completed = RcBlock::new(move |picked: *mut NSColor| {
        if let Some(request) = pending.take() {
            // The borrowed NSColor remains valid during the callback.
            request.finish(unsafe { picked.as_ref() }.and_then(srgb));
        }
    });
    unsafe {
        NSColorSampler::new().showSamplerWithSelectionHandler(&completed);
    }
}

#[cfg(feature = "automation")]
pub(super) fn check_colour([r, g, b]: Colour) -> Option<Colour> {
    srgb(&NSColor::colorWithSRGBRed_green_blue_alpha(r, g, b, 1.))
}
