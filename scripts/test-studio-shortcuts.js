// Exercise the shared script panel and the editor on a disposable Chrome profile.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { boot } = require("./whats-new-demos/harness");

async function main() {
  process.env.PORT = "0";
  const storage = {
    "typer.web.storage": JSON.stringify({ notFirstTime: false, whatsNewSeen: "3.0", checkUpdates: false }),
    "typer.web.settings": JSON.stringify({ openingZoom: 0.25, snapText: true }),
  };
  const { browser, server, page } = await boot({ temporary: true, storage });
  try {
    page.setDefaultTimeout(5000);
    const source = fs.readFileSync(path.join(__dirname, "../web/app.js"), "utf8")
      .replace("window.TypeRApp = {", "window.testTools = { settings, roomFor, snapBox, askImageSize, activeLayers, allShortcuts, fitView, pasteOnPage, pastePoint }; window.TypeRApp = {");
    await page.route("**/web/app.js", route => route.fulfill({ contentType: "application/javascript", body: source }));
    const engine = fs.readFileSync(path.join(__dirname, "../web/photoshop.js"), "utf8")
      .replace("const rasterEntry = (layer, doc) => {", "$& window.onRaster?.(layer);")
      .replace("getHotkeyPressed() {", "$& window.polls = (window.polls || 0) + 1;");
    await page.route("**/web/photoshop.js", route => route.fulfill({ contentType: "application/javascript", body: engine }));
    await page.reload();
    await page.waitForFunction(() => window.TypeRApp?.booted);
    const cmd = await page.evaluate(() => /Mac/.test(navigator.platform) ? "Meta" : "Control");
    const keys = await page.evaluate(() => {
      const { allShortcuts } = testTools;
      return allShortcuts().filter(item => ["Alt+Cmd+V", "Alt+Shift+V", "Shift+R", "Shift+Z", "Alt+Cmd+X", "Alt+Cmd+Y"].includes(item.keys)).map(item => item.label);
    });
    assert.equal(new Set(keys).size, 6, keys.join(", "));
    const panel = page.frames().find(f => f.url().includes("/panel/"));
    const field = panel.locator("textarea.text-area").first();
    await field.focus();
    await field.fill("HP");
    await field.press("End");
    await field.press("Shift+Enter");
    await field.press("Shift+Enter");
    await page.keyboard.insertText("MP");
    await field.press("Enter");
    await page.keyboard.insertText("Next");
    assert.equal(await field.inputValue(), "HP\n↳ \n↳ MP\nNext");
    assert.equal(await panel.locator(".text-line[data-line-index]").count(), 2);
    await field.press("Shift+Enter");
    await field.press(cmd + "+z");
    assert.equal(await field.inputValue(), "HP\n↳ \n↳ MP\nNext");
    console.log("Script grouping, internal blank line and undo OK");
    const zoom = () => page.evaluate(() => TypeRPhotoshop.app.doc.view.zoom);
    await page.evaluate(() => {
      window.makePage = name => TypeRPhotoshop.ops.newDocument({ name, width: 800, height: 600, resolution: 72, background: "#ffffff" });
      window.firstPage = makePage("a.psd");
      TypeRApp.setTool("move");
      document.getElementById("stage").focus();
    });
    assert.equal(await zoom(), 0.25);
    await page.evaluate(() => {
      const { ops, app } = TypeRPhotoshop;
      testTools.fitView();
      ops.resizeImage(400, 300, 72);
      if (!app.doc.view.fitted) throw Error("Resize reapplied opening zoom");
      ops.undo();
      if (!app.doc.view.fitted) throw Error("Undo reapplied opening zoom");
      TypeRApp.zoomTo(0.25);
    });
    await page.keyboard.press("Shift+z");
    await page.evaluate(() => { TypeRApp.zoomTo(0.75); window.secondPage = makePage("b.psd"); });
    assert.equal(await zoom(), 0.75);
    await page.evaluate(() => {
      testTools.fitView();
      TypeRPhotoshop.setActiveDoc(firstPage);
      TypeRPhotoshop.setActiveDoc(secondPage);
      if (!secondPage.view.fitted) throw Error("Sync lost fit on tab switch");
    });
    await page.evaluate(() => { TypeRApp.zoomTo(1); TypeRPhotoshop.setActiveDoc(firstPage); });
    assert.equal(await zoom(), 1);
    await page.keyboard.press("Shift+z");
    await page.evaluate(() => { TypeRApp.zoomTo(0.5); TypeRPhotoshop.setActiveDoc(secondPage); });
    assert.equal(await zoom(), 1);
    const snap = await page.evaluate(() => {
      const drag = {};
      const at = dx => testTools.snapBox({ left: 350 + dx, right: 450 + dx, top: 100, bottom: 150 }, { xs: [{ at: 405 }], ys: [] }, drag)[0];
      return [at(5), at(8), at(12)];
    });
    assert.deepEqual(snap, [-5, -8, 0]);
    console.log("Opening zoom, shared scale, independent tabs and centre snap OK");
    const cursor = await page.evaluate(() => {
      const { ops } = TypeRPhotoshop;
      const a = ops.newText(200, 150, "Title");
      const b = ops.newText(400, 250, "Next");
      ops.selectLayer(b.id);
      ops.selectLayer(a.id, true);
      ops.copyLayers();
      window.centres = () => testTools.activeLayers().map(layer => {
        const b = TypeRPhotoshop.boxOf(layer, TypeRPhotoshop.app.doc);
        return [b.xMid, b.yMid];
      });
      const stage = document.getElementById("stage").getBoundingClientRect();
      const [x, y] = TypeRApp.toScreen(420, 325);
      return [x + stage.left, y + stage.top];
    });
    await page.mouse.move(...cursor);
    const before = await page.evaluate(() => centres());
    await page.keyboard.press("Alt+" + cmd + "+v");
    const copied = await page.evaluate(() => centres());
    assert.equal(copied.length, 2);
    assert.ok(Math.abs(copied[0][0] - before[0][0]) > 50);
    for (let i = 0; i < 2; i++) assert.ok(Math.abs(copied[0][i] - copied[1][i] - before[0][i] + before[1][i]) < 0.001);
    for (const [axis, key] of ["x", "y"].entries()) {
      await page.keyboard.press("Alt+" + cmd + "+" + key);
      const points = await page.evaluate(() => centres());
      assert.ok(Math.abs(points[0][axis] - points[1][axis]) < 0.001);
      assert.equal(points[1][axis], copied[1][axis]);
      await page.evaluate(() => TypeRPhotoshop.ops.undo());
      assert.deepEqual(await page.evaluate(() => centres()), copied);
    }
    await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { value: { readText: async () => "HP\r\nMP" } }));
    // The toolbar and tabs can resize the stage after a switch. Aim again
    // using the current view, after the previous layer operation has rendered.
    const textCursor = await page.evaluate(async () => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const stage = document.getElementById("stage").getBoundingClientRect();
      const [x, y] = TypeRApp.toScreen(420, 325);
      return [x + stage.left, y + stage.top];
    });
    await page.mouse.move(...textCursor);
    await page.keyboard.press("Alt+Shift+v");
    const [point] = await page.evaluate(() => centres());
    assert.ok(Math.hypot(point[0] - 420, point[1] - 325) < 1, JSON.stringify(point));
    const history = await page.evaluate(() => {
      const { app, ops } = TypeRPhotoshop;
      ops.copyLayers();
      for (const p of [[-1, 200], [22, -4], [800, 200], [100, 601]]) {
        if (String(testTools.pasteOnPage(p)) !== String(testTools.pastePoint(app.doc))) throw Error("Off-page paste");
      }
      return app.doc.historyIndex;
    });
    const location = await page.evaluate(() => {
      const stage = document.getElementById("stage").getBoundingClientRect();
      const [x, y] = TypeRApp.toScreen(488, 406);
      return [x + stage.left, y + stage.top];
    });
    await page.mouse.move(...location);
    await page.keyboard.press("Alt+" + cmd + "+v", { delay: 60 });
    // Let the panel see the complete shortcut and its release before checking.
    const polls = await page.evaluate(() => window.polls || 0);
    await page.waitForFunction(n => window.polls >= n + 3, polls);
    const [single] = await page.evaluate(() => centres());
    assert.ok(Math.hypot(single[0] - 488, single[1] - 406) < 1.5, JSON.stringify(single));
    assert.equal(await page.evaluate(() => TypeRPhotoshop.app.doc.historyIndex), history + 1);
    await page.evaluate(() => { testTools.settings.bubbleRoom = false; });
    await page.keyboard.down("Shift");
    await page.keyboard.down("r");
    assert.ok(await page.evaluate(() => testTools.roomFor()?.id === TypeRApp.activeLayer().id));
    await page.keyboard.up("r");
    await page.keyboard.up("Shift");
    assert.equal(await page.evaluate(() => testTools.roomFor()), null);
    console.log("Paste at cursor, reference alignment and distance preview OK");
    await page.evaluate(() => TypeRApp.setTool("clean"));
    await page.getByText("Select TypeR Clean", { exact: true }).first().click();
    await page.evaluate(() => {
      const { ops } = TypeRPhotoshop;
      if (!testTools.settings.selectClean) throw Error("Cleaner option");
      const old = TypeRApp.activeLayer();
      ops.rectangle(25, 30, 80, 90);
      const type = "com.adobe.PhotoshopJSONCallbackcom.typer.web";
      let selected = 0;
      const onEvent = event => { if (JSON.parse(event.data.slice(5)).eventID === 1936483188) selected++; };
      TypeRPhotoshop.addPanelListener(type, onEvent);
      ops.cleanSelectedArea(255, testTools.settings.selectClean);
      TypeRPhotoshop.removePanelListener(type, onEvent);
      if (selected !== 1) throw Error("Clean layer selection event missing");
      if (!TypeRApp.activeLayer().clean) throw Error("Cleaner layer");
      ops.undo();
      if (TypeRApp.activeLayer().id !== old.id) throw Error("Clean undo");
      ops.cleanSelectedArea(255);
      if (TypeRApp.activeLayer().id !== old.id) throw Error("Opt-out");
    });
    console.log("Clean layer selection, undo and opt-out OK");
    await page.evaluate(() => {
      const { ops, app, visualOf } = TypeRPhotoshop;
      const original = app.doc.state.layers.find(layer => layer.clean);
      ops.selectLayer(original.id);
      visualOf(original, app.doc);
      ops.copyLayers();
      let replays = 0;
      window.onRaster = layer => {
        if (layer.id !== original.id && layer.paint === original.paint && !layer.dx && !layer.dy) replays++;
      };
      for (const [x, y] of [[420, 325], [200, 150]]) {
        ops.pasteLayers([x, y]);
        const pasted = TypeRApp.activeLayer();
        if (replays) throw Error("Paint replayed before positioning the copy");
        if (pasted.dx !== Math.round(x - 52.5) || pasted.dy !== y - 60) throw Error("Painted layer centre " + [pasted.dx, pasted.dy]);
        ops.undo();
      }
      delete window.onRaster;
    });
    console.log("Repeated paste of painted layers without premature rasterization OK");
    const fields = page.locator("dialog[open] input[type=number]");
    for (const [index, value] of ["400", "225", "96"].entries()) {
      await page.evaluate(() => { testTools.askImageSize(); });
      await fields.nth(index).fill("");
      await fields.nth(index).press("Enter");
      assert.equal(await fields.count(), 3);
      await fields.nth(index).fill(value);
      await fields.nth(index).press("Enter");
      await fields.first().waitFor({ state: "detached" });
      assert.equal(await page.evaluate(i => TypeRPhotoshop.app.doc[["width", "height", "resolution"][i]], index), +value);
    }
    await page.evaluate(() => { testTools.askImageSize(); });
    await fields.first().fill("1");
    await fields.first().press("Escape");
    assert.equal(await page.evaluate(() => TypeRPhotoshop.app.doc.width), 300);
    console.log("Image Size validation, Enter and Escape OK");
    await page.locator("#stage").focus();
    await page.keyboard.press(cmd + "+f");
    await page.locator(".search .font-menu__search").waitFor();
    await page.keyboard.press("Escape");
    for (const modifier of ["Control", "Meta"]) {
      await page.keyboard.press(modifier + "+Shift+f");
      const title = page.locator("dialog.modal--form[open] .modal__head");
      assert.equal(await title.innerText(), "Find and Replace");
      await page.keyboard.press("Escape");
      await title.waitFor({ state: "hidden" });
    }
    await page.keyboard.press(cmd + "+Shift+h");
    await page.getByRole("dialog", { name: "Font FixeR" }).waitFor();
    console.log("Search, Find and Replace and Font FixeR shortcuts OK");
  } finally {
    await browser.close();
    server.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
