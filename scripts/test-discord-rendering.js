// Run with desktop's Playwright and CHROME as in test-hidden-export.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { boot } = require("./whats-new-demos/harness");

async function main() {
  process.env.PORT = "0";
  const { browser, server, page } = await boot({ temporary: true });
  try {
    const source = fs.readFileSync(path.join(__dirname, "../web/app.js"), "utf8")
      .replace("const openForBatch = () => {", "const openForBatch = window.testBatch = () => {");
    await page.route("**/web/app.js", (route) => route.fulfill({ contentType: "application/javascript", body: source }));
    await page.reload();
    await page.waitForFunction(() => window.TypeRApp?.booted);
    const results = await page.evaluate(async () => {
      const { app, ops, host, boxOf, layoutLayer, visualOf } = TypeRPhotoshop;
      const active = TypeRApp.activeLayer;
      const doc = ops.newDocument({ name: "work.psd", width: 800, height: 600, resolution: 72, background: "#ffffff" });
      app.textDefaults.size = 26;
      const distances = [];
      const centered = () => {
        const b = boxOf(active(), doc);
        distances.push(Math.hypot(b.xMid - 400, b.yMid - 300));
      };
      const widths = [];
      for (const vertical of [false, true]) {
        const layer = ops.newText(200, 150, "ONE TWO THREE FOUR FIVE SIX SEVEN EIGHT", { width: 115, height: 100 }, vertical ? "vertical" : "horizontal");
        ops.rectangle(180, 100, 620, 500);
        for (const [resizeTextBox, padding] of [[false, 40], [true, 0], [true, 40]]) {
          const error = host.alignTextLayerToSelection({ resizeTextBox, padding });
          if (error) throw Error(error);
          widths.push(active().params.layerText.textShape[0].box[vertical ? "height" : "width"]);
          if (resizeTextBox && layoutLayer(active(), doc).relative.overflow) throw Error("Lost a line");
          centered();
        }
        ops.undo();
        widths.push(active().params.layerText.textShape[0].box[vertical ? "height" : "width"]);
        if (vertical) continue;
        ops.startTextWarp(layer.id);
        const old = active();
        ops.setTextWarp(old, { ...old.warp, corners: [[40, 100], [360, 70], [420, 270], [24, 240]] });
        const before = active();
        host.alignTextLayerToSelection({ resizeTextBox: true, padding: 40 });
        centered();
        const deltas = active().warp.corners.map(([x, y], i) => [x - before.warp.corners[i][0], y - before.warp.corners[i][1]]);
        for (const d of deltas) if (Math.hypot(d[0] - deltas[0][0], d[1] - deltas[0][1]) > 1e-6) throw Error("Changed perspective");
      }
      const rotatedId = ops.newText(200, 125, "Test rotation").id;
      ops.transformLayers([rotatedId], [0.8, 0.6, -0.6, 0.8, 180, 0], "Free Transform");
      ops.addMask("revealSelection", [rotatedId]);
      const origin = () => [active().mask.left, active().mask.top];
      const mask = origin();
      const b = boxOf(active(), doc);
      host.changeActiveLayerTextSize(12);
      const drift = origin().map((v, i) => v - mask[i]);
      const c = boxOf(active(), doc);
      distances.push(Math.hypot(c.xMid - b.xMid, c.yMid - b.yMid));
      const ids = [250, 550].map(x => ops.newText(x, 300, "TXT", { width: 90, height: 110 }, "horizontal").id);
      ops.chooseLayers(ids);
      ops.rectangle(125, 175, 675, 425);
      const double = [];
      for (const padding of [0, 40]) {
        const error = host.alignTextLayersToDoubleBubble({ resizeTextBox: true, padding });
        if (error) throw Error(error);
        double.push(ids.map(id => doc.state.layers.find(l => l.id === id).params.layerText.textShape[0].box.width));
        ops.undo();
      }
      const text = ops.newText(210, 170, "Aword");
      ops.setTextStyle([text.id], { size: 44, color: { red: 255, green: 255, blue: 255 } }, null, null, [1, 5]);
      ops.setText(text.id, "Anew");
      const style = active().params.layerText.textStyleRange.at(-1).textStyle;
      const same = ops.newText(200, 125, "AA");
      ops.setTextStyle([same.id], { size: 44 }, null, null, [0, 1]);
      TypeRApp.beginEdit(active());
      const editor = document.getElementById("editor");
      editor.setSelectionRange(0, 1);
      editor.dispatchEvent(new InputEvent("beforeinput"));
      editor.setRangeText("AB", 0, 1, "end");
      editor.dispatchEvent(new InputEvent("input"));
      TypeRApp.endEdit();
      const sizes = active().params.layerText.textStyleRange.map(r => [r.to, r.textStyle.size]);
      const tested = [];
      for (const name of ["CourierNewPSMT", "AvenirNext-UltraLight", "WildjessNormal"]) {
        if (!await TypeRFonts.ensure(name)) continue;
        for (const value of ["Ah... I", "…"]) {
          const layer = ops.newText(300, 240, value);
          ops.setTextStyle([layer.id], { size: 40, fontPostScriptName: name });
          const ink = visualOf(active(), doc);
          const stroke = { enabled: true, position: "outer", size: 8, color: { r: 255, g: 255, b: 255 } };
          const outlined = visualOf({ ...active(), stroke }, doc);
          const { width, height } = outlined.canvas;
          const c = document.createElement("canvas");
          c.width = width;
          c.height = height;
          const g = c.getContext("2d");
          g.drawImage(ink.canvas, ink.x - outlined.x, ink.y - outlined.y);
          const a = g.getImageData(0, 0, width, height).data;
          const b = outlined.canvas.getContext("2d").getImageData(0, 0, width, height).data;
          let count = 0;
          for (let i = 3; i < a.length; i += 4) {
            if (a[i] < 145) continue;
            count++;
            for (let y = -7; y <= 7; y++) for (let x = -7; x <= 7; x++) {
              if (x * x + y * y <= 49 && b[i + 4 * (y * width + x)] < 120) throw Error(name + " hole near " + value);
            }
          }
          if (count) tested.push(name);
        }
      }
      // Postpone Click Paste and the font load independently.
      const events = [];
      const channel = "com.adobe.PhotoshopJSONCallbackcom.typer.web";
      const listener = (e) => {
        if (JSON.parse(e.data.slice(5)).eventID === 1936028772) events.push(e);
      };
      TypeRPhotoshop.addPanelListener(channel, listener);
      app.pendingActions++;
      ops.rectangle(25, 30, 225, 180);
      host.createTextLayerInSelection({ text: "manual" }, true);
      app.pendingActions--;
      await new Promise(resolve => setTimeout(resolve, 600));
      if (events.length) throw Error("Manual paste left a duplicate click");
      let release;
      const ready = TypeRFonts.ready;
      TypeRFonts.ready = () => new Promise(resolve => { release = resolve; });
      const data = { text: "first", style: { textProps: structuredClone(active().params) } };
      data.style.textProps.layerText.textStyleRange[0].textStyle.fontPostScriptName = "DeferredTest";
      app.pendingActions++;
      const first = host.createTextLayerInSelection(data, true);
      ops.rectangle(525, 30, 725, 180);
      release();
      await first;
      TypeRFonts.ready = ready;
      app.pendingActions--;
      const x = boxOf(active(), doc).xMid;
      await new Promise(resolve => setTimeout(resolve, 650));
      if (Math.abs(x - 125) > 1 || events.length !== 1) throw Error("Wrong target " + x + " or click count " + events.length);
      TypeRPhotoshop.removePanelListener(channel, listener);
      const batch = () => window.testBatch().map((item) => item.name);
      const practice = await Promise.all([1, 2, 3].map(n => TypeRGuide.practiceFile("web-file://typer-practice-0" + n + ".png")));
      await TypeRApp.openChapter(practice);
      const mixed = batch();
      const closed = TypeRApp.chapter().pages[1].ref;
      closed.handle = { kind: "file", name: closed.file.name };
      const withSavedPage = batch();
      closed.handle = null;
      ops.closeDoc(doc);
      const alone = batch();
      const saved = app.docs.find(d => d.practicePage);
      saved.name = "saved.psd";
      if (batch().join() !== "saved.psd") throw Error("Lost saved work");
      await TypeRGuide.closePractice();
      if (!app.docs.includes(saved)) throw Error("Closed saved work");
      ops.closeDoc(saved);
      const real = new File([practice[0]], practice[0].name, { lastModified: 1 });
      await TypeRApp.openChapter([real, new File([practice[1]], "real.png")]);
      await TypeRGuide.closePractice();
      return { drift, withSavedPage, widths, double, distances, sizes, style: [style.size, style.color.red], tested, mixed, alone, real: batch() };
    });
    // A resumed chapter gets newly generated files. Its restored lettering
    // must remain on the page used by the lesson.
    await page.evaluate(async () => {
      const { ops } = TypeRPhotoshop;
      ops.closeAll();
      await TypeRApp.openChapter(await Promise.all([1, 2].map(n => TypeRGuide.practiceFile("web-file://typer-practice-0" + n + ".png"))));
      ops.newText(200, 200, "Keep this practice text");
      TypeRSession.flush();
    });
    await page.waitForFunction(() => TypeRSession.isKept(TypeRPhotoshop.app.doc));
    await page.reload();
    await page.waitForFunction(() => window.TypeRApp?.booted);
    const resumed = await page.evaluate(async () => {
      const { app } = TypeRPhotoshop;
      const restored = app.docs.find(d => d.practicePage === 1);
      if (!restored) throw Error("Session did not restore the exercise");
      await TypeRApp.openChapter(await Promise.all([1, 2].map(n => TypeRGuide.practiceFile("web-file://typer-practice-0" + n + ".png"))));
      return [app.docs.filter(d => d.practicePage === 1).length, app.doc === restored,
        app.doc.state.layers.some(layer => layer.params?.layerText?.textKey === "Keep this practice text")];
    });
    console.log({ ...results, resumed });
    assert.deepEqual(resumed, [1, true, true]);
    assert.deepEqual(results.drift, [0, 0]);
    assert.deepEqual(results.withSavedPage, ["typer-practice-02.png", "work.psd"]);
    assert.deepEqual(results.widths, [115, 396, 316, 396, 100, 360, 280, 360]);
    assert.ok(results.double[0].every((width, i) => Math.abs(width - results.double[1][i] - 80) < 0.01));
    assert.ok(results.distances.every((d) => d < 0.01));
    assert.deepEqual(results.sizes, [[2, 44], [3, 26]]);
    assert.deepEqual(results.style, [44, 255]);
    assert.ok(results.tested.length >= 2);
    assert.deepEqual(results.mixed, ["work.psd"]);
    assert.equal(results.alone.length, 3);
    assert.deepEqual(results.real, ["real.png", "typer-practice-01.png"]);
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
