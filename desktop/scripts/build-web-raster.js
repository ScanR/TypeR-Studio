// Rebuild the static files for the site without compiling the desktop app.
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const cwd = path.join(__dirname, "../wasm");
const target = "wasm32-unknown-unknown";
for (const simd of [true, false]) {
  const name = simd ? "raster" : "raster-scalar";
  const dir = path.join(cwd, "target", name);
  const flags = ["-Clink-arg=-zstack-size=262144", "-Clink-arg=--compress-relocations",
    "--remap-path-prefix=" + path.resolve(cwd, "../..") + "=studio",
    "--remap-path-prefix=" + (process.env.CARGO_HOME || path.join(require("os").homedir(), ".cargo")) + "=cargo"];
  if (simd) flags.push("-Ctarget-feature=+simd128");
  execFileSync("cargo", ["build", "--release", "--locked", "--target", target, "--target-dir", dir], {
    cwd, stdio: "inherit", env: { ...process.env, CARGO_ENCODED_RUSTFLAGS: flags.join("\x1f") }
  });
  const wasm = fs.readFileSync(path.join(dir, target, "release/typer_web_raster.wasm"));
  new WebAssembly.Instance(new WebAssembly.Module(wasm), { math: Math });
  fs.writeFileSync(path.resolve(cwd, "../../web/" + name + ".wasm"), wasm);
}
