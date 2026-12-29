"use strict";
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { filenames, manifest } = require("../rust/scripts/manifest.cjs");

const target = { darwin: "mac", win32: "win", linux: "linux" }[process.platform] + "-" + process.arch;
function verify(folder, platform, version, key) {
  const names = filenames(platform);
  const signed = JSON.parse(fs.readFileSync(path.join(folder, names.index), "utf8"));
  if (!crypto.verify(null, Buffer.from(signed.payload), key, Buffer.from(signed.signature, "base64")))
    throw Error("Invalid installer signature");
  const file = path.join(folder, names.payload);
  const expected = manifest(platform, fs.readFileSync(file), version);
  if (signed.payload !== JSON.stringify(expected)) throw Error("Incorrect installer, architecture or version");
  return file;
}
function location(home) {
  if (process.platform === "darwin") return path.join(home, "Applications", "TypeR Studio Rust.app");
  if (process.platform === "win32") return path.join(process.env.LOCALAPPDATA, "Programs", "TypeR Studio Rust");
  return path.join(home, ".local", "opt", "typer-studio-rust");
}
function executable(root) {
  if (process.platform === "darwin") return path.join(root, "Contents/MacOS/typer-studio");
  return path.join(root, process.platform === "win32" ? "typer-studio.exe" : "typer-studio");
}
function install(file, root) {
  if (fs.lstatSync(root, { throwIfNoEntry: false })) throw Error("Existing Rust installation");
  const run = (exe, args) => execFileSync(exe, args, { timeout: 300000, windowsHide: true, stdio: "ignore" });
  if (process.platform === "win32") {
    run(file, ["/S"]);
  } else {
    fs.mkdirSync(path.dirname(root), { recursive: true });
    const temp = fs.mkdtempSync(path.join(path.dirname(root), ".typer-install-"));
    try {
      const next = path.join(temp, path.basename(root));
      if (process.platform === "darwin") {
        run("/usr/bin/ditto", ["-x", "-k", file, temp]);
        run("/usr/bin/codesign", ["--verify", "--deep", "--strict", next]);
      } else {
        fs.mkdirSync(next);
        fs.copyFileSync(file, executable(next));
        fs.chmodSync(executable(next), 0o755);
        fs.writeFileSync(path.join(next, ".typer-studio-portable"), "1\n");
      }
      run(executable(next), ["--licenses"]);
      fs.renameSync(next, root);
    } finally { fs.rmSync(temp, { recursive: true, force: true }); }
  }
  if (!fs.statSync(executable(root)).isFile()) throw Error("Installation failed");
}
module.exports = { verify, location, executable, install, target };
