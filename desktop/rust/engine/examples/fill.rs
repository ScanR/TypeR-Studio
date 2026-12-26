//! File-free adapter for the repository's synchronous Node reference tests.
use std::io::{self, Read, Write};
use typer_engine::inpaint::{Settings, fill};
fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = std::env::args().skip(1);
    let mut arg = || args.next().ok_or("missing argument");
    let w: usize = arg()?.parse()?;
    let h: usize = arg()?.parse()?;
    let n = w
        .checked_mul(h)
        .filter(|&n| n > 0 && n <= 4 * 1024 * 1024)
        .ok_or("Bad dimensions")?;
    let settings = Settings {
        adapt: arg()? == "true",
        mirror: arg()? == "true",
        tone: arg()? == "true",
    };
    let mut raw = vec![0; 6 * n];
    io::stdin().read_exact(&mut raw)?;
    let (rgba, rest) = raw.split_at(n * 4);
    let (mask, source) = rest.split_at(n);
    let result =
        fill(w, h, rgba, mask, source, settings, &mut |_| {}).ok_or("Unsupported image")?;
    io::stdout().write_all(&result)?;
    Ok(())
}
