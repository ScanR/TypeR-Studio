"use strict";
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const platform = { darwin: "mac", linux: "linux", win32: "windows" }[process.platform];
if (!platform) throw Error("Use a macOS, Linux or Windows host");
const args = process.argv.slice(2);
if (args.includes("--bench")) throw Error("Use bundle-mac.cjs directly for local benchmarks");
execFileSync(process.execPath, [
  path.join(__dirname, "bundle-" + platform + ".cjs"), "--production",
  ...(platform === "mac" ? ["--dmg", "--zip"] : []), ...args,
], { cwd: path.join(__dirname, ".."), stdio: "inherit" });
