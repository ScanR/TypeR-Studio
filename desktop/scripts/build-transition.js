"use strict";
// Build the one-time Electron update on the matching host. No upload or
// notarization. Both the builder and the installed launcher check the payload.
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { verify } = require("../src/transition-install");
const { filenames } = require("../rust/scripts/manifest.cjs");
const pkg = require("../package.json");
const cwd = path.resolve(__dirname, "..");
const [folder, arch = process.arch, mode] = process.argv.slice(2);
if (!folder || (mode && mode !== "--dir" && !(mode === "--zip" && process.platform === "darwin")))
  throw Error("Pass the signed Rust output directory, architecture and optional --dir or --zip (Mac)");
const platform = { darwin: "mac", linux: "linux", win32: "win" }[process.platform];
const target = platform + "-" + arch;
const src = path.resolve(folder);
verify(src, target, pkg.version, fs.readFileSync(path.join(cwd, "src/update-key.pub.pem")));
const config = {
  ...pkg.build,
  extends: null,
  directories: { ...pkg.build.directories, output: "dist/transition-" + target },
  extraMetadata: { main: "src/transition.js" },
  extraResources: [{ from: src, to: "transition", filter: Object.values(filenames(target)) }],
  files: [...pkg.build.files, "rust/scripts/{electron-export,migrate,manifest}.cjs"],
  mac: { ...pkg.build.mac, notarize: false, ...(mode === "--zip" ? { target: ["zip"] } : {}) },
  ...(platform === "linux" ? { productName: "TypeR-Studio" } : {})
};
const tmp = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "typer-bridge-"));
try {
  const name = path.join(tmp, "electron-builder.json");
  fs.writeFileSync(name, JSON.stringify(config));
  const run = args => execFileSync(process.execPath, args, { cwd, stdio: "inherit" });
  run(["scripts/build-content.js"]);
  run([require.resolve("electron-builder/cli.js"), "--config", name, "--" + platform, "--" + arch,
    "--publish", "never", ...(mode === "--dir" ? [mode] : [])]);
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
