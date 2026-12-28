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
// COFF links the whole TurboJPEG object even though only its memory
// decoder is used. mozjpeg-sys 2.2.3 ships the four format adapters it
// references but does not compile them as part of turbojpeg_api.
fn jpeg_for_windows() {
    let paths = env::var_os("DEP_JPEG_INCLUDE").expect("JPEG include paths");
    let includes: Vec<_> = env::split_paths(&paths).collect();
    let vendor = includes
        .iter()
        .find(|dir| dir.join("turbojpeg.c").is_file())
        .expect("mozjpeg-sys source directory");
    let mut support = cc::Build::new();
    support
        .includes(&includes)
        .define("BMP_SUPPORTED", None)
        .define("PPM_SUPPORTED", None)
        .warnings(false);
    for f in ["rdppm.c", "wrppm.c", "rdbmp.c", "wrbmp.c"] {
        support.file(vendor.join(f));
    }
    support.cargo_metadata(false).compile("typer_jpeg_io");
    println!(
        "cargo:rustc-link-search=native={}",
        env::var("OUT_DIR").unwrap()
    );
    println!("cargo:rustc-link-lib=static:+whole-archive=typer_jpeg_io");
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
    if env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        jpeg_for_windows();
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
        let stack = "-Clink-arg=-zstack-size=262144";
        let flags = if simd {
            format!("{stack} -Ctarget-feature=+simd128")
        } else {
            stack.to_owned()
        };
        let result = cargo
            .args([
                "--profile",
                "production",
                "--target",
                "wasm32-unknown-unknown",
                "--target-dir",
            ])
            .arg(&target)
            .env_remove("CARGO_ENCODED_RUSTFLAGS")
            .env_remove("RUSTC_WORKSPACE_WRAPPER")
            .env_remove("CARGO_BUILD_BUILD_DIR")
            .env("RUSTFLAGS", flags)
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
