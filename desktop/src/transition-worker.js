// Run off the main thread. The exporter is a separate, sandboxed Electron
// instance using only the private snapshot, with networking disabled.
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { migrate } = require("../rust/scripts/migrate.cjs");
const { verify, executable, install, target } = require("./transition-install");
process.parentPort.once("message", ({ data }) => {
  const { source, profile, root, folder, version, launcher } = data;
  try {
    if (fs.lstatSync(profile, { throwIfNoEntry: false }) &&
        (!fs.lstatSync(profile).isDirectory() || fs.readdirSync(profile).length))
      throw Error("Existing Rust profile");
    const file = verify(folder, target, version, fs.readFileSync(path.join(__dirname, "update-key.pub.pem")));
    install(file, root);
    const stores = ["IndexedDB", "Local Storage"].some(dir => fs.existsSync(path.join(source, dir)));
    // A clean install has no databases yet. Never treat a failed export as a clean install.
    const receipt = stores ? migrate({ from: source, to: profile, app: executable(root), launcher }) : { rows: 0, settings: 0 };
    fs.mkdirSync(profile, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(profile, "electron-import.json"),
      JSON.stringify({ source, version, rows: receipt.rows, settings: receipt.settings }), { flag: "wx", mode: 0o600 });
    process.parentPort.postMessage({ ok: true });
  } catch (error) {
    process.parentPort.postMessage({ error: error.message.slice(0, 400) });
  }
});
