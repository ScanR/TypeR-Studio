// Exercise the script host and the pager against real files in a private Chrome profile.
const assert = require("node:assert/strict");
const { boot } = require("./whats-new-demos/harness");
process.env.PORT ||= "0";

async function test() {
  const { browser, server, page } = await boot({ profile: "chapter-" + Date.now(), dpr: 1 });
  try {
    const result = await page.evaluate(async () => {
      const { app, ops, host } = TypeRPhotoshop;
      const folder = await navigator.storage.getDirectory();
      const entries = [];
      for (const name of ["01.psd", "02.psd"]) {
        ops.newDocument({ name, width: 300, height: 240, resolution: 72, background: "#ffffff" });
        const handle = await folder.getFileHandle(name, { create: true });
        const writer = await handle.createWritable();
        await writer.write(await TypeRPSD.write(app.doc));
        await writer.close();
        ops.closeDoc(app.doc);
        entries.push({ file: await handle.getFile(), handle });
      }
      TypeRApp.setPages(entries);
      const open = async (name) => {
        const reply = JSON.parse(await host.openFile("web-file://" + name));
        if (!reply.ok) throw new Error(reply.error);
        return app.doc;
      };
      const second = await open("02.psd");
      const firstOpen = await entries[1].handle.isSameEntry(second.handle).catch(() => false);
      await TypeRApp.goToPage(0);
      const first = app.doc;
      ops.newText(150, 100, "Saved");
      if (!await TypeRApp.save(first)) throw new Error("Save failed");
      await TypeRApp.goToPage(1);
      const closed = !app.docs.includes(first);
      // The script still has its original File objects after the save.
      ops.registerFile(entries[0].file);
      const scan = JSON.parse(await host.scanPsdFonts("web-file://01.psd"));
      const reopened = await open("01.psd");
      const text = reopened.state.layers.find(layer => layer.kind === "text")?.params.layerText.textKey;
      ops.newText(150, 140, "Not saved yet");
      const training = JSON.parse(await host.scanTextShapeRTraining("web-file://01.psd"));
      return {
        firstOpen, closed, text, scanned: scan.layers?.length, live: training.entries?.length,
        same: await entries[0].handle.isSameEntry(reopened.handle).catch(() => false),
      };
    });
    assert.deepEqual(result, { firstOpen: true, closed: true, scanned: 1, live: 2, same: true, text: "Saved" });
    // Two chapters can have identically named pages of equal size and
    // date. Scan the closed page once per chapter even then.
    assert.deepEqual(await page.evaluate(async () => {
      const first = TypeRApp.chapterPage("web-file://01.psd");
      const second = TypeRApp.chapterPage("web-file://02.psd");
      const bytes = await (await second.handle.getFile()).arrayBuffer();
      const H = window.TypeRHarmonize, digest = H.digest;
      const reads = [];
      H.digest = async doc => {
        reads.push(doc.name);
        return digest(doc);
      };
      try {
        for (let i = 0; i < 2; i++) {
          const file = new File([bytes], "03.psd", { lastModified: 1700000000000 });
          TypeRApp.setPages([first, { file }], true, true, true);
          await TypeRApp.panelQuickAction("page");
          await TypeRApp.panelQuickAction("page");
        }
      } finally {
        H.digest = digest;
        TypeRApp.setPages([first, second], true, true, true);
      }
      return reads;
    }), ["03.psd", "03.psd"]);
    // Let the debounced chapter write finish before reloading. Pause the
    // restored file read to unlink the chapter while it is still pending.
    await page.evaluate(async () => {
      const db = await new Promise(resolve => {
        const request = indexedDB.open("typer-web-folders");
        request.onsuccess = () => resolve(request.result);
      });
      for (let i = 0; i < 50; i++) {
        const request = db.transaction("folders").objectStore("folders").get("chapter");
        const saved = await new Promise(resolve => { request.onsuccess = () => resolve(request.result); });
        if (saved?.pages.length === 2) return db.close();
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      throw new Error("Missing chapter");
    });
    await page.addInitScript(() => {
      const pause = async handle => {
        if (handle.name === "01.psd" && window.TypeRApp?.pagesComing() && !window.resumeRead) {
          await new Promise(resolve => { window.resumeRead = resolve; });
        }
      };
      // The desktop restores native files from their metadata without
      // reading the whole PSD. Browser handles still go through getFile().
      const desktop = window.TypeRDesktop;
      if (desktop?.fileInfo) {
        const info = desktop.fileInfo;
        desktop.fileInfo = (handle, listed) => handle?.typerRustHandle
          ? pause(handle).then(() => info(handle, listed)) : info(handle, listed);
      }
      const get = FileSystemFileHandle.prototype.getFile;
      FileSystemFileHandle.prototype.getFile = async function () {
        await pause(this);
        return get.call(this);
      };
    });
    // A native WebView can display the unsaved-changes prompt during
    // reload, even in a test. Give the dirty page time to reach recovery.
    await page.evaluate(() => TypeRSession.flush());
    await page.waitForFunction(() => TypeRPhotoshop.app.docs.every(d => !TypeRPhotoshop.isDirty(d) || TypeRSession.isKept(d)));
    await page.reload();
    await page.waitForFunction(() => window.resumeRead, null, { timeout: 6000 });
    assert.equal(await page.evaluate(async () => {
      TypeRApp.setPages(null, true);
      resumeRead();
      await TypeRApp.pagesComing();
      return TypeRApp.chapter();
    }), null, "startup must not relink an explicitly unlinked chapter");
    console.log("Chapter PSD targets and saved contents survive script navigation.");
  } finally {
    await browser.close();
    server.close();
  }
}
test().catch(error => { console.error(error); process.exitCode = 1; });
