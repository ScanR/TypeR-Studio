// Run with desktop's Playwright and CHROME as in test-panel-edits.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { boot } = require("./whats-new-demos/harness");

async function main() {
  process.env.PORT = "0";
  const storage = { "typer.web.storage": JSON.stringify({ notFirstTime: false, whatsNewSeen: "3.0", checkUpdates: false }) };
  const { browser, server, page } = await boot({ temporary: true, storage });
  try {
    const source = fs.readFileSync(path.join(__dirname, "../web/app.js"), "utf8")
      .replace("const openColorRange = ", "const openColorRange = window.testRange = ");
    await page.route("**/web/app.js", route => route.fulfill({ contentType: "application/javascript", body: source }));
    await page.reload();
    await page.waitForFunction(() => window.TypeRApp?.booted);
    await page.waitForFunction(() => Array.from(document.querySelectorAll("iframe")).some(f => f.contentWindow.cep?.fs));
    const profile = await page.evaluate(() => {
      const panel = Array.from(document.querySelectorAll("iframe")).find(f => f.contentWindow.cep?.fs);
      return JSON.parse(panel.contentWindow.cep.fs.readFile("/typer/storage").data);
    });
    assert.equal(profile.notFirstTime, true);
    assert.equal(profile.checkUpdates, false);
    const result = await page.evaluate(async () => {
      const { app, ops, host, boxOf } = TypeRPhotoshop;
      const active = TypeRApp.activeLayer;
      const doc = ops.newDocument({ name: "work.psd", width: 800, height: 600, resolution: 144, background: "#ffffff" });
      const text = ops.newText(200, 150, "FIRST");
      const style = { textProps: structuredClone(text.params) };
      style.textProps.typeUnit = "pixelsUnit";
      const fields = style.textProps.layerText.textStyleRange[0].textStyle;
      Object.assign(fields, { size: "52", impliedFontSize: 13, leading: "60", impliedLeading: 10, autoLeading: false, color: { red: 255, green: 255, blue: 255 } });
      TypeRApp.beginEdit(text);
      host.setActiveLayerText({ text: "NEW" });
      for (let i = 0; i < 6; i++) host.setActiveLayerText({ style });
      TypeRApp.endEdit();
      const first = active().params.layerText.textStyleRange[0].textStyle;
      const size = [first.size, first.impliedFontSize, first.leading, first.impliedLeading, first.color.red];
      const count = () => doc.state.layers.filter(l => l.kind === "text").length;
      if (count() !== 1 || active().params.layerText.textKey !== "NEW") throw Error("Style duplicated text");
      ops.startTextWarp(text.id);
      const corners = [[40, 100], [360, 70], [420, 270], [24, 240]];
      ops.setTextWarp(active(), { ...active().warp, corners });
      ops.duplicateLayers();
      const id = active().id;
      if (id === text.id) throw Error("Copy missing");
      ops.transformLayers([id], [1.5, 0, 0, 0.8, 24, 10], "Free Transform");
      ops.transformLayers([id], [1, 0, 0, 1, -8, 8], "Free Transform");
      const copy = active().warp.corners;
      const original = doc.state.layers.find(l => l.id === text.id).warp.corners;
      if (JSON.stringify(original) !== JSON.stringify(corners)) throw Error("Original changed");
      if (copy.some(([x, y], i) => Math.hypot(x - 1.5 * corners[i][0] - 16, y - 0.8 * corners[i][1] - 18) > 0.01)) throw Error("Copy lost perspective");
      const events = [];
      const channel = "com.adobe.PhotoshopJSONCallbackcom.typer.web";
      const listener = e => { if (JSON.parse(e.data.slice(5)).eventID === 1936028772) events.push(e); };
      TypeRPhotoshop.addPanelListener(channel, listener);
      app.pendingActions++;
      try {
        ops.rectangle(25, 30, 225, 180);
        const capture = JSON.parse(host.smartPasteCapture({ trigger: { source: "manual" } }));
        if (capture.error) throw Error(capture.error);
        const session = { plan: { autoClean: false, cleanupPolygon: [[25, 30], [225, 30], [225, 180], [25, 180]] },
          layerName: "NEW", pointText: true, text: { params: style.textProps, target: { x: 125, y: 105 } } };
        host.smartPasteCommit({ documentId: doc.id, sessions: [session] });
        host.setActiveLayerText({ style });
      } finally { app.pendingActions--; }
      await new Promise(resolve => setTimeout(resolve, 650));
      TypeRPhotoshop.removePanelListener(channel, listener);
      if (events.length || doc.state.selection || count() !== 3 || doc.state.layers.some(l => l.clean)) throw Error("Smart Paste repeated or painted");
      const width = [];
      for (const padding of [0, 40]) {
        ops.rectangle(150, 100, 650, 400);
        await host.createTextLayerInSelection({ text: "LINE", padding, style }, false);
        width.push(active().params.layerText.textShape[0].box.width);
      }
      return { size, width, x: boxOf(active(), doc).xMid };
    });
    assert.deepEqual(result.size, [26, 26, 30, 30, 255]);
    assert.deepEqual(result.width, [450, 370]);
    console.log("Profile, styles, perspective, Smart Paste and classic padding OK");
    await page.evaluate(() => {
      const { ops, app, host } = TypeRPhotoshop;
      const doc = ops.newDocument({ name: "open.psd", width: 800, height: 600, resolution: 72, background: "#ffffff" });
      const trigger = { source: "manual", lastSource: "wand", lastClick: { x: 400, y: 300 } };
      app.pendingActions++;
      try {
        ops.wandAt(400, 300, "new");
        if (!JSON.parse(host.smartPasteCapture({ trigger })).leak) throw Error("Expected an open bubble");
        const local = [[300, 200], [500, 200], [500, 400], [300, 400]];
        const second = JSON.parse(host.smartPasteCapture({ trigger, local }));
        if (second.error || !second.histograms.length) throw Error("Local selection failed");
        const text = ops.newText(200, 200, "NEW");
        host.smartPasteCommit({ documentId: doc.id, sessions: [{ plan: {}, layerName: "NEW", pointText: true, text: { params: text.params } }] });
        if (doc.state.selection) throw Error("Smart Paste left a pending click on a leaking selection");
      } finally { app.pendingActions--; }
    });
    const fringe = await page.evaluate(() => {
      const { ops } = TypeRPhotoshop;
      const doc = ops.newDocument({ name: "ink.psd", width: 400, height: 200, resolution: 72, background: "#ffffff" });
      const text = ops.newText(200, 120, "TEXT");
      ops.setTextStyle([text.id], { size: 60, color: { red: 0, green: 0, blue: 0 } });
      const source = ops.colorRangeSource(400, TypeRApp.activeLayer());
      let faint = 0;
      for (const invert of [false, true]) {
        ops.deselect();
        const settings = { mode: invert ? "highlights" : "shadows", fuzziness: 0, invert };
        const preview = ops.colorRangePreview(source, settings);
        if (!ops.colorRange(settings, source)) throw Error("Missing text selection");
        for (let i = 0; i < preview.length; i++) {
          const alpha = source.data[4 * i + 3];
          if (alpha && alpha < 128) faint++;
          const selected = ops.selectionContains(i % doc.width + 0.5, Math.floor(i / doc.width) + 0.5);
          if (preview[i] !== alpha || Boolean(selected) !== (alpha >= 128)) throw Error("Incorrect text edge at " + i);
        }
      }
      return faint;
    });
    assert.ok(fringe > 0);
    const range = await page.evaluate(() => {
      const { ops } = TypeRPhotoshop;
      ops.newDocument({ name: "colour.psd", width: 300, height: 100, resolution: 72, background: "#ffffff" });
      const bitmap = document.createElement("canvas");
      bitmap.width = 300;
      bitmap.height = 100;
      const ctx = bitmap.getContext("2d");
      ctx.fillStyle = "#191919";
      ctx.fillRect(0, 0, 100, 100);
      ctx.fillStyle = "#eee";
      ctx.fillRect(100, 0, 100, 100);
      ops.newLayer("Ink", undefined, { bitmap });
      const layer = TypeRApp.activeLayer();
      const source = ops.colorRangeSource(320, layer);
      const settings = { mode: "highlights", fuzziness: 0 };
      const preview = ops.colorRangePreview(source, settings);
      const transparent = ops.colorAt(250, 50, source);
      if (!ops.colorRange(settings, source)) throw Error("No highlights");
      const bounds = TypeRPhotoshop.app.doc.state.selection.bounds;
      ops.deselect();
      return [preview[50], preview[150], preview[250], transparent, bounds.left, bounds.right];
    });
    assert.deepEqual(range, [0, 255, 0, null, 100, 200]);
    await page.evaluate(() => { window.rangeDone = window.testRange(); });
    await page.locator(".crange__check").filter({ hasText: "Current Layer" }).click();
    const preview = page.locator(".crange__preview");
    const b = await preview.boundingBox();
    await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
    await page.locator("dialog[open] .modal__foot .btn--main").click();
    const area = await page.evaluate(async () => {
      await window.rangeDone;
      const { left, right } = TypeRPhotoshop.app.doc.state.selection.bounds;
      return [left, right];
    });
    assert.deepEqual(area, [100, 200]);
    // The page behind the dialog, with the original selection limiting the result.
    await page.evaluate(() => {
      const { ops, app } = TypeRPhotoshop;
      ops.rectangle(12, 0, 88, 100);
      Object.assign(app.doc.view, { x: 10, y: 40, zoom: 1 });
      window.rangeDone = window.testRange();
    });
    await page.locator(".crange__check").filter({ hasText: "Current Layer" }).click();
    const stage = await page.locator("#stage").boundingBox();
    await page.mouse.click(stage.x + 60, stage.y + 90);
    await page.locator("dialog[open] .modal__foot .btn--main").click();
    const sample = await page.evaluate(async () => {
      await window.rangeDone;
      const selection = TypeRPhotoshop.app.doc.state.selection;
      return [selection.bounds.left, selection.bounds.right, selection.source];
    });
    assert.deepEqual(sample, [12, 88, "colorRange"]);
    console.log("Colour Range highlights and eyedropper OK");
    const start = await page.evaluate(async () => {
      const { ops, boxOf } = TypeRPhotoshop;
      TypeRApp.setTool("move");
      const doc = ops.newDocument({ name: "keys.psd", width: 650, height: 480, resolution: 72, background: "#ffffff" });
      const text = ops.newText(310, 210, "MOVE");
      ops.setTextStyle([text.id], { size: 46 });
      ops.moveLayers([text.id], 10, 10);
      ops.undo();
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const box = boxOf(TypeRApp.activeLayer(), doc);
      const [x, y] = TypeRApp.toScreen(box.xMid, box.yMid);
      const stage = document.getElementById("stage").getBoundingClientRect();
      return { x: stage.left + x, y: stage.top + y, id: text.id, left: box.left, top: box.top };
    });
    const position = () => page.evaluate(() => {
      const { app, boxOf } = TypeRPhotoshop;
      const active = TypeRApp.activeLayer();
      const box = boxOf(active, app.doc);
      return [active.id, box.left, box.top, app.doc.state.layers.length];
    });
    for (const copy of [false, true]) {
      if (copy) await page.keyboard.down("Alt");
      await page.mouse.move(start.x, start.y);
      await page.mouse.down();
      await page.mouse.move(start.x + 54, start.y + 42, { steps: 4 });
      assert.ok(await page.evaluate(() => TypeRPhotoshop.app.doc.live?.dx > 0), "move started");
      if (copy) assert.equal((await position())[3], 3);
      await page.keyboard.press("Escape");
      await page.mouse.up();
      if (copy) await page.keyboard.up("Alt");
      assert.deepEqual(await position(), [start.id, start.left, start.top, 2]);
    }
    assert.ok(await page.evaluate(() => TypeRPhotoshop.ops.redo()), "cancelled copy must preserve Redo");
    assert.deepEqual(await position(), [start.id, start.left + 10, start.top + 10, 2]);
    await page.evaluate(() => TypeRPhotoshop.ops.undo());
    await page.locator(".layer.is-on .layer__thumb").first().dblclick();
    await page.waitForFunction(() => document.activeElement.id === "editor");
    await page.keyboard.press("Escape");
    assert.equal(await page.evaluate(() => document.activeElement.id), "stage");
    await page.keyboard.press("ArrowDown");
    assert.deepEqual(await position(), [start.id, start.left, start.top + 1, 2]);
    console.log("Escape, Alt-drag, layer thumbnail and keyboard focus OK");
    const upscale = fs.readFileSync(path.join(__dirname, "../web/upscale.js"), "utf8")
      .replace("dlg.showModal();", `return async file => {
        controller = new AbortController();
        await chooseOutput();
        const name = await save(output, file, file);
        dlg.onclose();
        return name;
      };`);
    await page.route("**/test-output.js", route => route.fulfill({ contentType: "application/javascript", body: upscale }));
    await page.addScriptTag({ url: new URL("/test-output.js", page.url()).href });
    const output = await page.evaluate(async () => {
      const calls = [];
      window.TypeRDesktop = { upscale: {
        onProgress: () => () => {},
        output: async () => ({ id: "chosen", name: "Downloads" }),
        savePng: async (id, name) => { calls.push(id, name); return name; },
        closeOutput: id => calls.push(id),
      } };
      const save = window.TypeRUpscale(label => label, "");
      await save(new File(["image"], "page 01:final.png"));
      return calls;
    });
    assert.deepEqual(output, ["chosen", "page 01_final ×2.png", "chosen"]);
    console.log("UpscaleR output name and folder OK");
  } finally {
    await browser.close();
    server.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
