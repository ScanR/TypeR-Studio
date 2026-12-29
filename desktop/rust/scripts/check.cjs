"use strict";
// Cross-platform entry point. Never run these tests in a normal user
// profile. The driver also rejects missing or relative profile paths.
const path = require("node:path");
const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
const cwd = path.resolve(__dirname, "..");
const flags = process.argv.slice(2);
if (flags.some(flag => !["--large","--kernels","--app","--no-build"].includes(flag))) {
  throw Error("Supported options are --large, --kernels, --app and --no-build");
}
const run = (binary, args) => execFileSync(binary, args, { cwd, stdio: "inherit", env: process.env });
const cargo = (...args) => run("cargo", args);
const node = (...args) => run(process.execPath, args);
const features = process.platform === "linux" ? "automation,typer-glyphs/hinted" :
  process.platform === "darwin" ? "automation,typer-glyphs/color" : "automation";
if (!flags.includes("--app")) {
  if (!flags.includes("--no-build")) {
    cargo("fmt", "--all", "--check");
    cargo("clippy", "--locked", "--workspace", "--all-targets", "--features", features, "--", "-D", "warnings");
  }
  cargo("test", "--workspace", "--locked", "--features", features);
}
if (!flags.includes("--kernels")) {
  if (!flags.includes("--no-build")) cargo("build", "--locked", "--bin", "typer-studio", "--features", "automation");
  if (flags.includes("--large")) process.env.TYPER_LARGE_TESTS = "1";
  if (!process.env.TYPER_RUST_BIN && process.env.CARGO_TARGET_DIR) {
    process.env.TYPER_RUST_BIN = path.resolve(cwd, process.env.CARGO_TARGET_DIR, "debug",
      process.platform === "win32" ? "typer-studio.exe" : "typer-studio");
  }
  // Copying a checkout from macOS can leave AppleDouble sidecars next to
  // the source. Check the header so a test named ._something still runs.
  const tests = fs.readdirSync(path.join(cwd,"tests")).filter(file => {
    if (!file.endsWith(".test.cjs")) return false;
    return !file.startsWith("._") ||
      fs.readFileSync(path.join(cwd,"tests",file)).subarray(0,8).toString("hex") !== "0005160700020000";
  }).sort();
  if (!tests.length) throw Error("No application tests found");
  node("--test", "--test-concurrency=1", ...tests.map(file => path.join("tests", file)));
  node("--test", "--test-concurrency=1", ...[
    "local-ai", "upscale-output", "firefly", "firefly-credits", "gemini",
  ].map(name => path.join("../scripts", "test-" + name + ".js")));
}
