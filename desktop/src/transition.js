// Entry point only for the final Electron update. Regular builds still
// start main.js. Keep the original application usable after a failed import.
"use strict";
const { app, BrowserWindow, utilityProcess } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { location, executable } = require("./transition-install");
const fallback = "--typer-electron";
if (process.argv[1] === "--typer-export-copy" && process.env.TYPER_TRANSFER_STAGE) {
  require("../rust/scripts/electron-export.cjs");
} else if (process.argv.includes(fallback) || !app.isPackaged || (process.env.TYPER_USER_DATA && process.platform === "win32")) {
  require("./main");
} else {
  if (process.env.TYPER_USER_DATA) app.setPath("userData", path.resolve(process.env.TYPER_USER_DATA));
  start();
}

function start() {
  const source = fs.realpathSync.native(pathForProfile());
  // A portable profile must never touch the machine's default installation
  // or WebView store. Windows NSIS has a fixed target, so stays on Electron.
  const portable = !!process.env.TYPER_USER_DATA;
  const profile = path.join(portable ? source : app.getPath("appData"), "TypeR Studio Rust");
  const root = location(portable ? source : app.getPath("home"));
  const env = { ...process.env };
  if (portable) env.TYPER_USER_DATA = profile;
  const file = executable(root);
  const forwarded = [];
  const add = args => forwarded.push(...args.filter(arg => path.isAbsolute(arg) || /^typer-studio:|^file:/i.test(arg)));
  add(process.argv.slice(1));
  for (const event of ["open-file", "open-url"]) app.on(event, (e, item) => { e.preventDefault(); add([item]); });
  app.on("second-instance", (_, args) => add(args.slice(1)));
  // Leave Chromium's original databases closed, including while copying.
  app.setPath("sessionData", path.join(source, "TransitionCache"));
  if (!app.requestSingleInstanceLock()) return app.exit(0);
  app.on("window-all-closed", () => {});
  app.whenReady().then(async () => {
    const marker = path.join(profile, "electron-import.json");
    if (fs.existsSync(marker)) {
      if (JSON.parse(fs.readFileSync(marker)).source !== source) throw Error("Different source profile");
    } else {
      const win = new BrowserWindow({ width: 380, height: 110, frame: false, resizable: false,
        closable: false, webPreferences: { sandbox: true, nodeIntegration: false } });
      await win.loadFile(path.join(__dirname, "updater.html"), { query: { title: "TypeR Studio", detail: "Electron → Rust" } });
      await new Promise((resolve, reject) => {
        const child = utilityProcess.fork(path.join(__dirname, "transition-worker.js"));
        child.once("exit", code => reject(Error("Transfer exited " + code)));
        child.once("message", result => {
          child.kill();
          if (result.ok) resolve();
          else reject(Error(result.error));
        });
        child.postMessage({ source, profile, root, launcher: process.execPath, version: app.getVersion(),
          folder: path.join(process.resourcesPath, "transition") });
      });
    }
    const initial = forwarded.length;
    const rust = spawn(file, forwarded.slice(), { detached: true, stdio: "ignore", env });
    await new Promise((resolve, reject) => {
      rust.once("error", reject);
      rust.once("exit", code => code === 0 ? resolve() : reject(Error("Rust exited " + code)));
      rust.once("spawn", () => {
        const timer = setInterval(() => {
          if (fs.existsSync(path.join(profile, "electron-ready"))) { clearInterval(timer); resolve(); }
        }, 200);
        setTimeout(() => { clearInterval(timer); resolve(); }, 60000);
      });
    });
    rust.unref();
    if (forwarded.length > initial) spawn(file, forwarded.slice(initial), { detached: true, stdio: "ignore", env }).unref();
    app.exit(0);
  }).catch(error => {
    try { fs.writeFileSync(path.join(source, "transition.log"), error.message); } catch {}
    app.relaunch({ args: [fallback, ...forwarded] });
    app.exit(0);
  });
}
function pathForProfile() {
  const source = app.getPath("userData");
  fs.mkdirSync(path.join(source, "TransitionCache"), { recursive: true });
  return source;
}
