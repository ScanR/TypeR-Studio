use std::{env, process::Command};

fn builtin_glyphs(out: &std::path::Path) {
    println!("cargo:rerun-if-changed=scripts/font-ink.cjs");
    let faces = [
        "wildjess-normal",
        "wildjess-italic",
        "wildjess-bolditalic",
        "bangers-400",
    ];
    let result = Command::new("node")
        .arg("scripts/font-ink.cjs")
        .arg(out)
        .arg(out.join("wasm/wasm32-unknown-unknown/production/typer_glyphs.wasm"))
        .args(faces)
        .status()
        .expect("Reading the bundled fonts");
    assert!(result.success(), "Converting builtin fonts");
}
// Bands of a JPEG page. The library and its headers come from mozjpeg-sys.
fn jpeg_reader() {
    println!("cargo:rerun-if-changed=src/picture/jpeg.c");
    let paths = env::var_os("DEP_JPEG_INCLUDE").expect("JPEG include paths");
    cc::Build::new()
        .includes(env::split_paths(&paths))
        .file("src/picture/jpeg.c")
        .compile("typer_jpeg");
}

fn main() {
    for name in [
        "../../web",
        "../../images",
        "../../i18n.js",
        "../../assets/brand",
        "../../assets/fonts",
        "../package.json",
        "../scripts/site-files.js",
        "scripts/notices.cjs",
        "resources/licenses",
        "scripts/pack.cjs",
        "scripts/pack-cache.cjs",
        "scripts/pack-locales.cjs",
        "scripts/editor.cjs",
        "../src/upscale-cuda.json",
        "../src/upscale-trt.json",
        "../src/provider-bytes.js",
        "../src/gemini-protocol.js",
        "../src/gemini-core.js",
        "../src/firefly-models.js",
        "../src/firefly-client.js",
        "../src/firefly-credits.js",
        "../src/firefly-session-context.js",
        "bridge",
    ] {
        println!("cargo:rerun-if-changed={name}");
    }
    jpeg_reader();
    if env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        println!("cargo:rerun-if-changed=resources/typer-studio.ico");
        println!("cargo:rerun-if-changed=resources/windows.manifest");
        let mut res = winresource::WindowsResource::new();
        if env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("gnu") && !cfg!(windows) {
            let triple = env::var("TARGET").unwrap();
            let prefix = match triple.as_str() {
                "x86_64-pc-windows-gnu" => "x86_64-w64-mingw32",
                "aarch64-pc-windows-gnullvm" => "aarch64-w64-mingw32",
                _ => panic!("Use a supported Windows target"),
            };
            res.set_windres_path(&format!("{prefix}-windres"))
                .set_ar_path(&format!("{prefix}-ar"));
        }
        res.set_icon("resources/typer-studio.ico")
            .set_manifest_file("resources/windows.manifest")
            .set("FileDescription", "TypeR Studio")
            .set("ProductName", "TypeR Studio Rust")
            .set("CompanyName", "ScanR")
            .set("OriginalFilename", "typer-studio.exe")
            .compile()
            .expect("Embedding the Windows icon and version");
    }
    println!("cargo:rerun-if-changed=layout/src");
    println!("cargo:rerun-if-changed=layout/Cargo.toml");
    println!("cargo:rerun-if-changed=glyphs/src");
    println!("cargo:rerun-if-changed=glyphs/build.rs");
    println!("cargo:rerun-if-changed=glyphs/Cargo.toml");
    println!("cargo:rerun-if-changed=channels/src");
    println!("cargo:rerun-if-changed=channels/Cargo.toml");
    println!("cargo:rerun-if-changed=raster/src");
    println!("cargo:rerun-if-changed=raster/Cargo.toml");
    let out = std::path::PathBuf::from(env::var_os("OUT_DIR").unwrap());
    println!("cargo:rerun-if-changed=Cargo.lock");
    println!("cargo:rerun-if-changed=Cargo.toml");
    // Build the synchronous raster library for the renderer with the same
    // locked workspace. A distinct output directory avoids the parent cargo
    // build lock. Never pass the native linker's flags to the wasm compiler.
    for (name, simd) in [("raster-scalar.wasm", false), ("raster.wasm", true)] {
        // cdylib files have a stable name. Alternating RUSTFLAGS in a
        // single target directory rebuilt both kernels on every UI edit.
        let target = out.join(if simd { "wasm-simd" } else { "wasm" });
        let mut cargo = Command::new(env::var_os("CARGO").unwrap());
        cargo.args(["build", "--lib", "--locked", "--package", "typer-raster"]);
        if !simd {
            cargo.args(["--package", "typer-glyphs", "--package", "typer-layout"]);
            if env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("linux") {
                cargo.args(["--features", "typer-glyphs/hinted"]);
            } else if env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
                cargo.args(["--features", "typer-glyphs/color"]);
            }
        }
        // Omit fixed-width padding for resolved WebAssembly relocations.
        // The production renderer modules have no debug offsets to keep.
        let stack = "-Clink-arg=-zstack-size=262144 -Clink-arg=--compress-relocations";
        let flags = if simd {
            format!("{stack} -Ctarget-feature=+simd128")
        } else {
            stack.to_owned()
        };
        // Share source path remapping with the packed renderer modules.
        // Never send the native codegen or linker flags to wasm.
        let native = env::var("CARGO_ENCODED_RUSTFLAGS").unwrap_or_default();
        let flags = flags
            .split_ascii_whitespace()
            .chain(
                native
                    .split('\x1f')
                    .filter(|arg| arg.starts_with("--remap-path-prefix=")),
            )
            .collect::<Vec<_>>()
            .join("\x1f");
        let result = cargo
            .args([
                "--profile",
                "production",
                "--target",
                "wasm32-unknown-unknown",
                "--target-dir",
            ])
            .arg(&target)
            .env("CARGO_ENCODED_RUSTFLAGS", flags)
            .env_remove("RUSTC_WORKSPACE_WRAPPER")
            .env_remove("CARGO_BUILD_BUILD_DIR")
            .env_remove("RUSTFLAGS")
            .status()
            .expect("Compiling the synchronous raster engine");
        assert!(
            result.success(),
            "Install the Rust target with rustup target add wasm32-unknown-unknown"
        );
        std::fs::copy(
            target.join("wasm32-unknown-unknown/production/typer_raster.wasm"),
            out.join(name),
        )
        .expect("Embedding the renderer kernels");
    }
    // A clean native build has not yet fetched the dependencies
    // exclusive to the renderer. Resolve offline after both builds.
    let licenses = Command::new("node")
        .arg("scripts/notices.cjs")
        .arg(&out)
        .status()
        .expect("Gathering dependency notices");
    assert!(licenses.success(), "Could not package dependency notices");
    println!("cargo:rerun-if-env-changed=SOURCE_DATE_EPOCH");
    let status = Command::new("node")
        .args([
            "scripts/pack.cjs",
            &env::var("OUT_DIR").unwrap(),
            env!("CARGO_PKG_VERSION"),
        ])
        .status()
        .expect("Building the offline edition requires Node.js");
    assert!(status.success(), "Could not package TypeR Studio");
    builtin_glyphs(&out);
}
