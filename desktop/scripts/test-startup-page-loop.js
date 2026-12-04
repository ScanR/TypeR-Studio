// After building desktop content, run `node scripts/test-startup-page-loop.js` from desktop.
// The app starts in an isolated Electron profile with synthetic PSDs in origin-private storage.
// The script panel starts on stale page 01 while the editor restores dirty page 02.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { _electron } = require("playwright-core");

const DESKTOP = path.resolve(__dirname, "..");
const EXE = require("electron");
const ARGS = [
  "--host-resolver-rules=MAP * ~NOTFOUND",
  "--proxy-server=http://127.0.0.1:9",
  "--disable-background-networking",
  "--disable-renderer-backgrounding",
  "--disable-background-timer-throttling",
  "--disable-backgrounding-occluded-windows",
  "--disable-quic",
  DESKTOP,
];
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), "typer-startup-page-"));
const env = { ...process.env, TYPER_TEST: "1", TYPER_TEST_API: "1", TYPER_USER_DATA: path.join(WORK, "profile"), TYPER_NO_UPDATE: "1" };
delete env.ELECTRON_RUN_AS_NODE;

const SCRIPT = ["Page 1", "hello one", "hello two", "Page 2", "hello three", "hello four", "Page 3", "hello five"].join("\n");
const MARK_LAYER = "unsaved session layer";
const SETTLE_MS = 6000; // observation window after restart
const MAX_STARTUP_OPENS = 4;
const MAX_STARTUP_SHOWS = 4;

let app, page;

// Runs in the app page before its own scripts. Forces the saved panel state we planted to win
// over the IndexedDB copy, and records the page traffic that reveals a startup navigation loop.
const instrument = (savedStorage) => {
  if (savedStorage && window === window.top) {
    localStorage.setItem("typer.web.storage", savedStorage);
    // The panel keeps a second copy in IndexedDB and "newest time wins" at start.
    localStorage.setItem("typer.web.time:/typer/storage", String(Date.now() + 10000000));
  }
  const R = { opens: [], shows: [], modals: 0, autoAnswer: true };
  window.__startupProbe = R;
  const now = () => Math.round(performance.now());

  let ps;
  Object.defineProperty(window, "TypeRPhotoshop", {
    configurable: true,
    get() { return ps; },
    set(v) {
      ps = v;
      const orig = v.evalScript;
      v.evalScript = function (script) {
        const m = /^\s*openFile\(\s*["']?([^"',)]+)/.exec(String(script));
        if (m) R.opens.push({ path: m[1].trim(), t: now() });
        return orig.apply(this, arguments);
      };
    },
  });

  let modalWasOpen = false;
  const timer = setInterval(() => {
    const frame = document.querySelector("iframe");
    const web = frame && frame.contentWindow && frame.contentWindow.__typerWeb;
    if (web && typeof web.showPage === "function" && !web.__startupWrapped) {
      web.__startupWrapped = true;
      const orig = web.showPage;
      web.showPage = function (p) {
        R.shows.push({ path: String(p), t: now() });
        return orig.apply(this, arguments);
      };
    }
    const modal = document.querySelector("#modal[open]");
    if (modal && !modalWasOpen) {
      modalWasOpen = true;
      const strings = window.TYPER_WEB_STRINGS?.[window.TYPER_I18N.lang];
      const t = (text) => strings?.[text] || text;
      if (modal.textContent.includes(t("Save your changes before closing?"))) {
        R.modals++;
        if (R.autoAnswer) {
          const buttons = Array.from(modal.querySelectorAll(".modal__foot button"));
          const discard = buttons.find((button) => button.textContent === t("Don't save"));
          if (discard) discard.click();
        }
      }
    } else if (!modal) modalWasOpen = false;
  }, 50);
  setTimeout(() => clearInterval(timer), 60000);
};

const waitBoot = async (p) => {
  await p.waitForFunction(() => document.querySelector("dialog.onboard[open]") || window.TypeRApp?.booted, null, { timeout: 60000 });
  if (await p.$("dialog.onboard[open]")) await p.click("dialog.onboard .onboard__skip");
  await p.waitForFunction(() => window.TypeRApp?.booted, null, { timeout: 60000 });
};
const launch = async () => {
  app = await _electron.launch({ executablePath: EXE, args: ARGS, env });
  page = await app.firstWindow();
  await waitBoot(page);
};
const stop = async () => {
  if (app.process().exitCode === null) {
    const exited = new Promise((resolve) => app.process().once("exit", resolve));
    await app.evaluate(({ app }) => app.exit(0)).catch(() => app.process().kill());
    await exited;
  }
  app = null;
};
const probe = (p) => p.evaluate(() => ({
  opens: window.__startupProbe.opens.slice(),
  shows: window.__startupProbe.shows.slice(),
  modals: window.__startupProbe.modals,
}));
const state = (p) => p.evaluate(() => ({
  doc: window.TypeRPhotoshop.app.doc?.name || null,
  path: window.TypeRPhotoshop.app.doc?.path || null,
  dirty: window.TypeRPhotoshop.isDirty(window.TypeRPhotoshop.app.doc),
  marked: (window.TypeRPhotoshop.app.doc?.state.layers || []).some((layer) => layer.name === "unsaved session layer"),
}));

async function arrangeSession() {
  // A 3-page chapter, imported script markers, Auto close PSD on, and the panel's saved state
  // pointing at page 01 while the restored active document is a dirty page 02.
  const bytes = await page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 32;
    canvas.getContext("2d").fillRect(0, 0, 32, 32);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve));
    const { ops } = window.TypeRPhotoshop;
    const doc = await ops.openBlob(new File([blob], "fixture.png"), "fixture.png");
    const data = new Uint8Array(await window.TypeRPSD.write(doc, "01.psd"));
    ops.closeDoc(doc);
    return Array.from(data);
  });
  await page.evaluate(async (bytes) => {
    const root = await navigator.storage.getDirectory();
    const folder = await root.getDirectoryHandle("startupChapter", { create: true });
    const entries = [];
    for (const name of ["01.psd", "02.psd", "03.psd"]) {
      const handle = await folder.getFileHandle(name, { create: true });
      const stream = await handle.createWritable();
      await stream.write(new Uint8Array(bytes));
      await stream.close();
      entries.push({ file: await handle.getFile(), handle });
    }
    await window.TypeRApp.openChapter(entries);
  }, bytes);
  await page.waitForFunction(() => window.TypeRApp.chapter()?.pages.length === 3, null, { timeout: 20000 });
  await page.waitForFunction(() => window.TypeRPhotoshop.app.doc?.name === "01.psd", null, { timeout: 20000 });
  await page.evaluate((text) => window.TypeRApp.importScript({ name: "script", text }), SCRIPT);
  await page.waitForTimeout(1200);
  await page.evaluate(() => window.TypeRApp.linkPages());
  await page.waitForTimeout(1200);
  await page.evaluate(() => {
    const kit = window.TypeRKit;
    let s = {};
    try { s = JSON.parse(kit.read("/typer/storage") || "{}") || {}; } catch (e) {}
    s.autoClosePSD = true;
    kit.keep("/typer/storage", JSON.stringify(s));
  });

  const openPage = (name) => page.evaluate((n) => new Promise((resolve) =>
    window.TypeRPhotoshop.evalScript(`openFile("web-file://${n}", true)`, resolve)), name);
  const reply02 = await openPage("02.psd");
  assert.equal(JSON.parse(reply02).ok, true, reply02);
  await page.waitForTimeout(1000);
  await page.evaluate((mark) => window.TypeRPhotoshop.ops.newLayer(mark), MARK_LAYER);
  await page.waitForTimeout(600);
  assert.equal((await state(page)).doc, "02.psd");

  const saved = await page.evaluate(() => {
    const kit = window.TypeRKit;
    const s = JSON.parse(kit.read("/typer/storage") || "{}");
    s.autoClosePSD = true;
    s.lastOpenedImagePath = "web-file://01.psd"; // stale panel page
    s.currentLineIndex = 0; // the "Page 1" marker line
    if (s.tabs && s.tabs.length) s.images = s.tabs[0].images;
    (s.tabs || []).forEach((tab) => {
      tab.lastOpenedImagePath = "web-file://01.psd";
      tab.currentLineIndex = 0;
    });
    return JSON.stringify(s);
  });
  // Set the restored active page last; nothing after this may call keepChapter().
  await page.evaluate(() => { window.TypeRSession.chapterPage("02.psd"); window.TypeRSession.flush(); });
  await page.waitForTimeout(1800);
  await stop();
  return saved;
}

async function run() {
  await launch();
  const saved = await arrangeSession();

  // Fresh process: the panel wakes on the stale page 01, the session restores dirty page 02.
  app = await _electron.launch({ executablePath: EXE, args: ARGS, env });
  await app.context().addInitScript(instrument, saved);
  page = await app.firstWindow();
  await waitBoot(page);
  // Ensure the probe runs before any app scripts, even if the first window already loaded.
  await page.reload();
  await waitBoot(page);

  // The setup must actually engage: the panel has to ask for its stale page 01 at least once.
  // Without this, the bounded checks below could pass vacuously on a boot that never exercised
  // the stale request (for example, if the planted panel state failed to win at startup).
  await page.waitForFunction(() =>
    window.__startupProbe.opens.some((open) => open.path === "web-file://01.psd"),
  null, { timeout: 10000 });

  await page.waitForTimeout(SETTLE_MS);
  const traffic = await probe(page);
  const bootState = await state(page);
  console.log("startup:", JSON.stringify({
    state: bootState,
    opens: traffic.opens.length,
    shows: traffic.shows.length,
    modals: traffic.modals,
    openPaths: traffic.opens.slice(0, 8).map((o) => o.path),
  }));

  // No save prompt and no ping-pong of openFile/showPage between pages 01 and 02.
  assert.equal(traffic.modals, 0, `unexpected save prompt(s) during startup: ${traffic.modals}`);
  assert.ok(traffic.opens.length <= MAX_STARTUP_OPENS, `startup page churn: ${traffic.opens.length} openFile calls: ${JSON.stringify(traffic.opens.slice(0, 12))}`);
  assert.ok(traffic.shows.length <= MAX_STARTUP_SHOWS, `startup page churn: ${traffic.shows.length} showPage calls: ${JSON.stringify(traffic.shows.slice(0, 12))}`);
  // The settled app must be on the restored page, still dirty, with its unsaved layer intact.
  assert.equal(bootState.doc, "02.psd", `restored page was replaced during startup: ${JSON.stringify(bootState)}`);
  assert.equal(bootState.dirty, true, "restored unsaved edits were lost on startup");
  assert.equal(bootState.marked, true, "the restored page's unsaved layer was lost on startup");
  console.log(`ok restored dirty 02 stayed in front; startup traffic ${JSON.stringify({ opens: traffic.opens.length, shows: traffic.shows.length, modals: traffic.modals })}`);

  // A genuine navigation through the real panel must still work: drive its own showPage to the
  // "Page 3" marker. Leaving dirty 02 with Auto close on must raise the normal save prompt.
  const beforeSave = await page.evaluate(async () => {
    const directory = await (await navigator.storage.getDirectory()).getDirectoryHandle("startupChapter");
    const file = await (await directory.getFileHandle("02.psd")).getFile();
    return file.lastModified;
  });
  await page.evaluate(() => { window.__startupProbe.autoAnswer = false; });
  const frame = page.frames().find((f) => f.url().includes("panel/index.html"));
  assert.ok(frame, "panel frame not found");
  const modalsBefore = (await probe(page)).modals;
  await frame.evaluate(() => window.__typerWeb.showPage("web-file://03.psd"));
  await page.waitForFunction((n) => window.__startupProbe.modals > n, modalsBefore, { timeout: 10000 });
  assert.equal((await probe(page)).modals, modalsBefore + 1, "genuine page change did not raise one save prompt");
  // A script-driven close must not pull dirty 02 back into front just to ask the question: the
  // new page is already active while the prompt is up.
  console.log("navigation while prompt is open:", JSON.stringify(await state(page)));
  assert.equal((await state(page)).doc, "03.psd", "the save prompt for 02 displaced the new page");
  await page.click("#modal[open] .modal__foot .btn--main"); // Save
  // 03 was front before the prompt, so waiting on the active doc would race the file write. Wait
  // for 02 to actually leave the open documents: closeDoc resolves only after save() finishes.
  await page.waitForFunction(() => !window.TypeRPhotoshop.app.docs.some((d) => d.name === "02.psd"), null, { timeout: 10000 });
  assert.equal((await state(page)).path, "web-file://03.psd");
  const savedPage = await page.evaluate(async () => {
    const directory = await (await navigator.storage.getDirectory()).getDirectoryHandle("startupChapter");
    const file = await (await directory.getFileHandle("02.psd")).getFile();
    const read = await window.TypeRPSD.read(new Uint8Array(await file.arrayBuffer()), file.name, file);
    return { lastModified: file.lastModified, layers: read.layers.map((layer) => layer.name) };
  });
  assert.ok(savedPage.lastModified > beforeSave, "dirty edits on 02 were not saved");
  assert.ok(savedPage.layers.includes(MARK_LAYER), `distinctive layer missing from saved 02.psd: ${JSON.stringify(savedPage.layers)}`);
  console.log("ok real panel navigation to page 3 raised the save prompt and saved the dirty edits");
}

(async () => { await run(); })()
  .catch((error) => { console.error(error); process.exitCode = 1; })
  .finally(async () => {
    if (app) await stop();
    await fs.promises.rm(WORK, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });
