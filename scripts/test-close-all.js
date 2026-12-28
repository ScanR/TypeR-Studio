// Close All in Flow, with the real script panel and a private browser profile.
const assert = require("node:assert/strict");
const { boot } = require("./whats-new-demos/harness");
process.env.PORT ||= "0";

async function test() {
  const { browser, server, page } = await boot({ temporary: true, dpr: 1, lang: "fr", storage: { "typer.web.flow.guide": "done" } });
  try {
    page.setDefaultTimeout(6000);
    const closeAll = () => page.evaluate(() => {
      const item = TypeRApp.MENUS.find(([name]) => name === "File")[1].find(item => item?.label === "Close All");
      if (!item.enabled()) throw Error("Close All is disabled");
      window.closing = item.action();
    });
    const answer = async name => {
      await page.locator("#modal[open]").getByRole("button", { name, exact: true }).click();
      await page.evaluate(() => window.closing);
    };
    await page.evaluate(async () => {
      TypeRApp.setWorkspace("flow", true);
      const { app, ops } = TypeRPhotoshop;
      ops.newDocument({ name: "test.psd", width: 120, height: 160, resolution: 72, background: "#ffffff" });
      const bytes = await TypeRPSD.write(app.doc);
      ops.closeDoc(app.doc);
      window.psd = name => new File([bytes], name);
      await TypeRApp.openChapter([psd("01.psd"), psd("02.psd")]);
    });
    await closeAll();
    await page.waitForFunction(() => !TypeRPhotoshop.app.docs.length && !TypeRApp.chapter());
    await page.evaluate(() => TypeRApp.importScript({ name: "Chapitre 33", text: "Page 1\nBonjour\n\nPage 2\nSalut" }));
    await page.waitForFunction(() => document.getElementById("panel-frame").contentWindow.__typerWeb?.txtSync);
    await page.evaluate(() => TypeRApp.openChapter([psd("01.psd"), psd("02.psd")]));
    await page.waitForFunction(() => document.getElementById("panel-frame").contentWindow.__typerWeb.linkedScript()?.name === "Chapitre 33");
    await page.evaluate(() => { TypeRPhotoshop.ops.newLayer("À garder"); });
    await closeAll();
    await answer("Annuler");
    assert.ok(await page.evaluate(() => TypeRPhotoshop.isDirty(TypeRPhotoshop.app.doc) && TypeRApp.chapter()?.pages.length === 2));
    await page.evaluate(() => TypeRPhotoshop.ops.markSaved(TypeRPhotoshop.app.doc));
    await closeAll();
    const question = page.locator("#modal[open] .modal__body");
    assert.match(await question.innerText(), /Désynchroniser les PSD du script « Chapitre 33 »/);
    await answer("Garder le lien");
    assert.deepEqual(await page.evaluate(() => [TypeRPhotoshop.app.docs.length, TypeRApp.chapter()?.pages.length]), [0, 2]);
    await closeAll();
    await answer("Désynchroniser");
    await page.waitForFunction(() => !document.getElementById("panel-frame").contentWindow.__typerWeb.linkedScript());
    assert.ok(await page.evaluate(() => !TypeRApp.chapter() && document.getElementById("pager").hidden));
    await page.evaluate(() => TypeRApp.openFiles([psd("03.psd"), psd("04.psd")]));
    await page.waitForFunction(() => TypeRApp.flow().state().pages.some(p => p.name === "04.psd"));
    assert.deepEqual(await page.evaluate(() => TypeRApp.flow().state().pages.map(p => p.name)), ["03.psd", "04.psd"]);
    // A folder picked from the panel is saved per script, independently of the chapter.
    await page.evaluate(async () => {
      const root = await navigator.storage.getDirectory();
      const folder = await root.getDirectoryHandle("work", { create: true });
      for (const name of ["05.psd", "06.psd"]) {
        const handle = await folder.getFileHandle(name, { create: true });
        const writer = await handle.createWritable();
        await writer.write(await psd(name).arrayBuffer());
        await writer.close();
      }
      const open = TypeRApp.openPages;
      let pick;
      try {
        TypeRApp.openPages = callback => { pick = callback; };
        document.getElementById("panel-frame").contentDocument.querySelector('[data-tour="import-pages"]').click();
      } finally {
        TypeRApp.openPages = open;
      }
      await pick(folder);
    });
    await page.waitForFunction(() => {
      const bridge = document.getElementById("panel-frame").contentWindow.__typerWeb;
      return TypeRApp.workFolderOpen() && !bridge.switchingPages() && bridge.linkedScript();
    });
    await closeAll();
    await answer("Désynchroniser");
    await page.waitForFunction(() => {
      const bridge = document.getElementById("panel-frame").contentWindow.__typerWeb;
      const data = JSON.parse(bridge.getFile(TypeRKit.activeStoragePath()) || "null");
      const tab = data?.tabs.find(t => t.id === data.currentTabId);
      return !bridge.switchingPages() && !bridge.linkedScript() && !tab?.images.length && tab?.text.includes("Bonjour");
    });
    assert.ok(await page.evaluate(() => !TypeRApp.workFolderOpen() && !TypeRApp.chapter() && !TypeRPhotoshop.app.docs.length));
    await page.evaluate(() => TypeRSession.flush());
    await page.reload();
    await page.waitForFunction(() => window.TypeRApp?.booted && !TypeRApp.pagesComing() &&
      document.getElementById("panel-frame").contentWindow.__typerWeb?.txtSync);
    assert.ok(await page.evaluate(() => !TypeRApp.workFolderOpen() && !TypeRApp.chapter() && !TypeRPhotoshop.app.docs.length));
    console.log("Close All respects cancellation, keeps or unlinks pages, and clears Flow and the saved work folder.");
  } finally {
    await browser.close();
    server.close();
  }
}
test().catch(error => { console.error(error); process.exitCode = 1; });
