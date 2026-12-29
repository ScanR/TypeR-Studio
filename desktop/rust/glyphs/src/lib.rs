//! Text shaping and direct coverage of font contours at page resolution.
//! This is an independent Wasm module. Its entire state can be discarded
//! when the editor stops lettering or when the last font is released.
mod atlas;
#[cfg(feature = "color")]
mod color;
mod directions;
mod han;
#[cfg(feature = "hinted")]
mod hinted;
mod metadata;
mod outline;
mod overlay;
mod programs;
mod runs;
mod shaping;
mod spans;
mod stems;
mod system;
mod weight;
use std::cell::RefCell;
use std::collections::BTreeMap;
use tiny_skia_path::Path;
mod mask;
mod path;
use mask::Mask;

#[derive(Default)]
struct Workspace {
    shape: shaping::Plans,
    spans: spans::Spans,
    programs: programs::Programs,
    alternate: programs::Program,
    regional_shape: shaping::Plans,
    data: Vec<u8>,
    metrics: [f64; 10],
    face_metrics: Vec<f64>,
    changes: Vec<u32>,
    // The paths stay in font units. Only the coverage calculation depends
    // on where the text landed on the page.
    paths: BTreeMap<u32, Path>,
    strokes: BTreeMap<(u32, u32, u32, bool, bool), Path>,
    ink: Mask,
    join: Mask,
    copies: weight::Copies,
    oversample: usize,
    edge: Mask,
    borders: [outline::Outline; 2],
    border_style: outline::Style,
    colours: overlay::Colours,
    pixels: Vec<u8>,
    atlas: atlas::Atlas,
    runs: runs::Runs,
    width: usize,
    height: usize,
    drawn: usize,
    edged: bool,
}
thread_local! {static GLYPHS:RefCell<Workspace>=RefCell::default();}

#[unsafe(no_mangle)]
pub extern "C" fn font_bytes(id: u32, n: usize) -> usize {
    GLYPHS.with_borrow_mut(|s| {
        s.paths.clear();
        s.strokes.clear();
        s.alternate.allocate(0);
        s.regional_shape.invalidate();
        s.spans.reset();
        s.shape.invalidate();
        s.programs.activate(id, n, false)
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn text_bytes(n: usize) -> *mut u8 {
    if !(1..=16384).contains(&n) {
        return std::ptr::null_mut();
    }
    GLYPHS.with_borrow_mut(|s| {
        s.data.resize(n, 0);
        s.data.as_mut_ptr()
    })
}
// Check the selected file before loading a multi-megabyte fallback face.
// Latin punctuation and spaces in a mixed dialogue have their own route.
#[unsafe(no_mangle)]
pub extern "C" fn own_ideographs() -> u32 {
    GLYPHS.with_borrow(|s| {
        let Some(face) = s.programs.primary().face() else {
            return 0;
        };
        let Ok(text) = std::str::from_utf8(&s.data) else {
            return 0;
        };
        u32::from(text.chars().all(|c| {
            !matches!(c as u32,
            0x2e80..=0x312f|0x3190..=0x9fff|0xac00..=0xd7af|0xf900..=0xfaff|
            0xfe30..=0xfe6f|0xff01..=0xffef|0x20000..=0x3ffff)
                || face.glyph_index(c).is_some()
        }))
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn begin_text(w: usize, h: usize, thicken: bool, mode: u32, alpha: u32) -> u32 {
    if w == 0 || h == 0 || w > 16384 || h > 4096 || w.saturating_mul(h) > 2 * 1024 * 1024 {
        return 0;
    }
    GLYPHS.with_borrow_mut(|s| {
        if s.paths.len() > 512 || s.strokes.len() > 768 {
            s.paths.clear();
            s.strokes.clear();
        }
        let n = if thicken && w * h <= 48 * 1024 {
            4
        } else if thicken && w * h <= 150 * 1024 {
            2
        } else {
            1
        };
        s.oversample = n;
        s.width = w * n;
        s.height = h * n;
        s.drawn = 0;
        s.edged = false;
        s.border_style = outline::Style::new(mode, alpha);
        s.colours.begin(mode & 16 != 0);
        for border in &mut s.borders {
            border.reset(w * n, h * n);
        }
        s.ink.reset(w * n, h * n);
        s.copies.reset(w * n, h * n);
    });
    1
}

#[unsafe(no_mangle)]
pub extern "C" fn fallback_bytes(n: usize) -> *mut u8 {
    if n > 24 * 1024 * 1024 {
        return std::ptr::null_mut();
    }
    GLYPHS.with_borrow_mut(|s| {
        // The same glyph index in different fallback faces is unrelated.
        s.paths.retain(|key, _| *key < 0x1_0000);
        s.strokes.clear();

        s.shape.invalidate();
        s.alternate.allocate(n)
    })
}

// A fallback CJK face can represent several MiB. Keep a separate slot so
// adjacent Latin and kana letters do not copy it back and forth every time.
#[unsafe(no_mangle)]
pub extern "C" fn regional_bytes(id: u32, n: usize, index: usize) -> usize {
    GLYPHS.with_borrow_mut(|s| {
        s.paths.retain(|key, _| *key & 0x4_0000 == 0);
        s.strokes.retain(|key, _| key.0 & 0x4_0000 == 0);
        s.regional_shape.invalidate();
        if index == 0 {
            s.programs.activate(id, n, true)
        } else {
            s.programs.extend(index, id, n)
        }
    })
}

// Keep all distances in ems to share layout between sizes (e.g. a line
// tried at a dozen different sizes by Harmonize). FreeType-backed canvas
// measurements round every glyph to the nearest pixel on some systems.
#[unsafe(no_mangle)]
pub extern "C" fn measure_text(tracking: f64, options: u32, small: f64, size: f64) -> *const f64 {
    GLYPHS
        .with_borrow_mut(|s| {
            if !(-1.0..=4.0).contains(&tracking) {
                return None;
            }
            let font = s.programs.primary().face()?;
            let text = std::str::from_utf8(&s.data).ok()?;
            let em = f64::from(font.units_per_em());
            let mut left = f64::INFINITY;
            let mut right = f64::NEG_INFINITY;
            let mut top = f64::NEG_INFINITY;
            let mut bottom = f64::INFINITY;
            let mut steps = 0.;
            let mut end_step = 0.;
            let (shape, secondary) = if options & 512 != 0 {
                (&mut s.regional_shape, s.programs.ordered())
            } else {
                (&mut s.shape, programs::Alternatives::Base(&s.alternate))
            };
            shape.size = size;
            let advance = shaping::walk(
                shape,
                &font,
                text,
                options,
                secondary,
                [tracking, small],
                |g| {
                    #[cfg(feature = "color")]
                    if g.key == u32::MAX {
                        let b = color::strike(size, options & color::SKEW != 0)?.bounds;
                        left = left.min(g.x + b.min_x / g.em);
                        let end = g.x + b.max_x / g.em;
                        if end > right {
                            right = end;
                            end_step = steps;
                        }
                        top = top.max(b.max_y / g.em);
                        bottom = bottom.min(b.min_y / g.em);
                        if g.step {
                            steps += 1.;
                        }
                        return Some(());
                    }
                    let slant = (options & shaping::OBLIQUE != 0 && !g.face.is_italic())
                        || options & 1024 != 0 && g.key >= 0x1_0000;
                    #[cfg(feature = "hinted")]
                    let hinted = g.face.hinted_box(g.id, size, g.em, slant);
                    #[cfg(not(feature = "hinted"))]
                    let hinted = None;
                    if let Some(b) = hinted.or_else(|| g.face.ink_box(g.id)) {
                        let (lo, hi) = if slant && hinted.is_none() {
                            path::slanted(g.face, g.id)?
                        } else {
                            (b.min_x, b.max_x)
                        };
                        left = left.min(g.x + lo / g.em);
                        let end = g.x + hi / g.em;
                        if end > right {
                            end_step = steps;
                            right = end;
                        }
                        top = top.max(g.y + b.max_y / g.em);
                        bottom = bottom.min(g.y + b.min_y / g.em);
                    }
                    if g.step {
                        steps += 1.;
                    }
                    Some(())
                },
            )?;
            let visible = |v: f64| if v.is_finite() { v } else { 0. };
            s.metrics = [
                advance,
                visible(-left),
                visible(right),
                visible(top),
                visible(-bottom),
                f64::from(font.ascender()) / em,
                -f64::from(font.descender()) / em,
                em,
                steps,
                end_step,
            ];
            Some(s.metrics.as_ptr())
        })
        .unwrap_or(std::ptr::null())
}

#[unsafe(no_mangle)]
pub extern "C" fn add_text(
    x: f64,
    y: f64,
    size: f64,
    zoom: f64,
    expected: f64,
    spacing: f64,
    edge: f64,
    stroke: f64,
    options: u32,
    small: f64,
    scale_x: f64,
    scale_y: f64,
    right: f64,
    down: f64,
    page: f64,
) -> u32 {
    GLYPHS
        .with_borrow_mut(|s| {
            if !(4.0..=512.0).contains(&size)
                || x.abs() > 1e5
                || y.abs() > 1e5
                || !x.is_finite()
                || !y.is_finite()
                || !(1.0..=64.0).contains(&zoom)
                || !(0.0..=40.0).contains(&stroke)
                || !(0.0..=20.0).contains(&edge)
                || !(-size..=size * 4.).contains(&spacing)
                || !(0.01..=100.).contains(&scale_x)
                || !(0.01..=100.).contains(&scale_y)
                || !(0.0..=50.).contains(&right)
                || !(0.0..=50.).contains(&down)
                || !(0.0..=20.).contains(&page)
                || s.width == 0
            {
                return None;
            }
            let font = s.programs.primary().face()?;
            let text = std::str::from_utf8(&s.data).ok()?;
            let regional = options & 512 != 0;
            let cursive = options & directions::MIXED != 0
                && text.chars().any(|c| matches!(c as u32, 0x600..=0x8ff));
            let turn = options & 2048 != 0;
            let oversample = s.oversample as f64;
            let spread = weight::Spread::new(
                page * oversample,
                right * oversample,
                down * oversample,
                options & (1 << 17) != 0,
            );
            let widths = s.border_style.widths(stroke, edge);
            let origin = if spread.len() > 0 { page * 0.5 } else { 0. };
            let (x, y) = (x - origin, y - origin);
            let [kx, ky] = if turn {
                [scale_y, scale_x]
            } else {
                [scale_x, scale_y]
            };
            let (shape, secondary) = if regional {
                (&mut s.regional_shape, s.programs.ordered())
            } else {
                (&mut s.shape, programs::Alternatives::Base(&s.alternate))
            };
            shape.size = size;
            let advance = shaping::walk(
                shape,
                &font,
                text,
                options,
                secondary,
                [spacing / size, small],
                |g| {
                    let (font, id) = (g.face, g.id);
                    let k = size / g.em;
                    let Some(b) = font.ink_box(id) else {
                        return Some(());
                    };
                    let along = (size * g.x + k * b.offset) * scale_x;
                    let above = size * g.y * scale_y;
                    let scale = [kx * k * oversample, ky * k * oversample];
                    let (dx, dy) = if turn {
                        (x + above, y + along)
                    } else {
                        (x + along, y - above)
                    };
                    let (dx, dy) = (dx * oversample, dy * oversample);
                    let substitute = regional && g.key >= 0x1_0000;
                    let slant = (options & shaping::OBLIQUE != 0 && !font.is_italic())
                        || substitute && options & 1024 != 0;
                    let key = g.key
                        | (u32::from(turn) << 17)
                        | (u32::from(substitute) << 18)
                        | (u32::from(slant) << 19);
                    if let std::collections::btree_map::Entry::Vacant(slot) = s.paths.entry(key) {
                        let p = font.path(id)?;
                        slot.insert(if turn || slant {
                            // Font units point upward. Turn only the sideways
                            // pieces of a column and keep numeral pairs upright.
                            let skew = if slant { 0.25 } else { 0. };
                            let transform = if turn {
                                tiny_skia_path::Transform::from_row(0., -1., 1., -skew, 0., 0.)
                            } else {
                                tiny_skia_path::Transform::from_row(1., 0., skew, 1., 0., 0.)
                            };
                            p.transform(transform)?
                        } else {
                            p
                        });
                    }
                    let p = &s.paths[&key];
                    s.drawn += p.len() * (spread.len() + 1);
                    if s.drawn > 500_000 {
                        return None;
                    }
                    if cursive {
                        s.ink.joined(&mut s.join, p, dx, dy, scale)?;
                    } else {
                        s.ink.paint(p, dx, dy, scale)?;
                    }
                    s.copies
                        .body(p, dx, dy, scale, spread, cursive.then_some(&mut s.join))?;
                    let dots = widths != [0., 0.]
                        && text.contains(['.', '…', ':', ';', '!', '?', '·', '。']);
                    for (plane, radius) in [edge, widths[0], widths[1]].into_iter().enumerate() {
                        if radius <= 0. {
                            continue;
                        }
                        let band = plane != 0;
                        let steps = if dots && band {
                            ((radius / (size * 0.075)).ceil() as usize).clamp(1, 20)
                        } else {
                            1
                        };
                        // Wide punctuation outlines can fold back into rings.
                        // Union the same intermediate radii as the editor.
                        let join = !band && options & 4096 != 0;
                        let res = (zoom * k * kx.max(ky)) as f32;
                        for step in 1..=steps {
                            let width = (radius * step as f64 / steps as f64 / k) as f32;
                            let id = (key, width.to_bits(), res.to_bits(), join, band);
                            if let std::collections::btree_map::Entry::Vacant(slot) =
                                s.strokes.entry(id)
                            {
                                let path = path::expand(p, width, res, join, band)?;
                                if path.len() > 65536 {
                                    return None;
                                }
                                slot.insert(path);
                            }
                            let path = &s.strokes[&id];
                            s.drawn += path.len();
                            if s.drawn > 500_000 {
                                return None;
                            }
                            if band {
                                s.borders[plane - 1].paint(
                                    path,
                                    [dx, dy],
                                    scale,
                                    spread,
                                    step < steps,
                                    cursive.then_some(&mut s.join),
                                )?;
                            } else {
                                if !s.edged {
                                    s.edge.reset(s.width, s.height);
                                    s.edged = true;
                                }
                                if cursive {
                                    s.edge.joined(&mut s.join, path, dx, dy, scale)?;
                                } else {
                                    s.edge.paint(path, dx, dy, scale)?;
                                }
                            }
                        }
                    }
                    Some(())
                },
            )?;
            if expected > 0.0 && (advance * size - expected).abs() > 0.03 {
                if options & 1 << 28 != 0 {
                    // A combined upright cell uses an em-sized reference
                    // for its anchor. Core Text tracking within the cell
                    // must still correspond to the final pixel size.
                    shape.size = 1024.;
                } else if options & directions::RTL == 0 {
                    return None;
                }
                // Validate the logical run in the layout's coordinate space.
                let layout = shaping::walk(
                    shape,
                    &font,
                    text,
                    options & !directions::RTL,
                    secondary,
                    [spacing / size, small],
                    |_| Some(()),
                )?;
                if (layout * size - expected).abs() > 0.03 {
                    return None;
                }
            }
            Some(1)
        })
        .unwrap_or(0)
}

#[unsafe(no_mangle)]
pub extern "C" fn finish_text(
    pad: f64,
    fill: u32,
    outline: u32,
    part: u32,
    blend: u32,
) -> *const u8 {
    GLYPHS.with_borrow_mut(|s| {
        let n = s.oversample;
        if n == 0 || s.width == 0 {
            return std::ptr::null();
        }
        let area = (s.width / n) * (s.height / n);
        if part != 0 && !s.runs.prepare(area, part == 1) {
            return std::ptr::null();
        }
        // Once the last run is shaped the input buffer can hold a table
        // of straight RGBA pixels for a single ink. Only the final pass
        // applies it, after any neighbouring runs have been composited.
        let palette = if blend != 0 {
            let (pixels, []) = s.data.as_chunks::<4>() else {
                return std::ptr::null();
            };
            let Ok(table) = pixels.try_into() else {
                return std::ptr::null();
            };
            Some(table)
        } else {
            None
        };
        s.pixels.resize(area * 4, 0);
        s.copies.merge(&mut s.ink);
        for plane in &mut s.borders {
            plane.reduce(n);
        }
        if n > 1 {
            s.ink.reduce(n);
            if s.edged {
                s.edge.reduce(n);
            }
        }
        s.width = 0;
        let edge = s.edged.then_some(&s.edge);
        let planes = s.borders.each_ref().map(|b| b.masks());
        // A whole outer stroke in one ink has no overlay records, colour
        // changes or interior contours to carry to a later pass.
        if blend == 2
            && let (0, [[Some(main), sweep], [None, None]], Some(table)) = (part, planes, palette)
        {
            s.ink.on_stroke(
                &mut s.pixels,
                pad,
                [fill, outline],
                edge,
                (main, sweep),
                table,
            );
            return s.pixels.as_ptr();
        }
        s.ink.compose(
            &mut s.pixels,
            pad,
            [fill, outline],
            (part != 0).then_some((&mut s.runs, part == 3)),
            edge,
            (
                s.border_style,
                planes,
                Some(&mut s.colours),
                palette.filter(|_| blend == 1),
            ),
        );
        s.pixels.as_ptr()
    })
}
