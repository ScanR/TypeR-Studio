// A Colour Overlay leaves the stroke its own colour, whatever the layer and the stroke's Position;
// letters selected in a text take a stroke colour of their own; Rasterize Layer Style keeps the look
const assert = require("node:assert/strict");
const { boot } = require("./whats-new-demos/harness");

async function main() {
  process.env.PORT = "0";
  const { page, browser, server } = await boot({ temporary: true, dpr: 1, storage: {
    "typer.web.storage": JSON.stringify({ notFirstTime: false, whatsNewSeen: "3.0", checkUpdates: false }),
  } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    const seen = await page.evaluate(() => {
      const PS = TypeRPhotoshop;
      const { ops } = PS;
      const out = {};
      const count = (doc) => {
        const canvas = PS.newCanvas(doc.width, doc.height);
        PS.paintDoc(doc, canvas.getContext("2d"));
        const px = canvas.getContext("2d").getImageData(0, 0, doc.width, doc.height).data;
        const n = { red: 0, blue: 0, green: 0 };
        for (let i = 0; i < px.length; i += 4) {
          if (px[i] > 230 && px[i + 1] < 25 && px[i + 2] < 25) n.red++;
          if (px[i] < 25 && px[i + 1] < 25 && px[i + 2] > 230) n.blue++;
          if (px[i] < 25 && px[i + 1] > 230 && px[i + 2] < 25) n.green++;
        }
        return n;
      };
      for (const kind of ["text", "raster", "group"]) {
        for (const position of ["outer", "center", "inner"]) {
          const doc = ops.newDocument({ name: `${kind} ${position}`, width: 500, height: 300, resolution: 72, background: "#ffffff" });
          let layer;
          if (kind === "raster") {
            const bitmap = PS.newCanvas(200, 100);
            bitmap.getContext("2d").fillRect(20, 20, 160, 60);
            layer = PS.newRaster("Shape", { bitmap, left: 150, top: 100 });
            PS.commitEdit(doc, "Shape", { layers: [...doc.state.layers, layer] });
          } else {
            layer = ops.newText(250, 150, "MOI");
            ops.setTextStyle([layer.id], { size: 120 });
            if (kind === "group") {
              ops.selectLayer(layer.id);
              ops.groupLayers("Folder");
              layer = doc.state.layers.find((item) => item.kind === "group");
            }
          }
          ops.setTextStroke([layer.id], { enabled: true, size: 8, position, opacity: 100, color: { r: 0, g: 0, b: 255 } });
          const before = count(doc);
          ops.setLayerEffects([layer.id], { colorOverlay: { enabled: true, blend: "normal", color: { r: 255, g: 0, b: 0 }, opacity: 100 } });
          out[`${kind} ${position}`] = [before, count(doc)];
        }
      }
      return out;
    });
    console.log(JSON.stringify(seen, null, 1));
    for (const [name, [before, after]] of Object.entries(seen)) {
      assert.ok(before.blue > 500, `${name}: no stroke`);
      assert.ok(after.blue > before.blue * 0.95, `${name}: the overlay covers the stroke (${before.blue} then ${after.blue})`);
      assert.ok(after.red > 100, `${name}: no overlay`);
    }
    console.log("Colour Overlay and stroke OK");

    // Painted on, such a layer is only drawn again around the paint: as if drawn whole
    const painted = await page.evaluate(() => {
      const PS = TypeRPhotoshop;
      const { ops } = PS;
      const out = {};
      for (const position of ["outer", "center", "inner"]) {
        const doc = PS.app.docs.find((item) => item.name === `raster ${position}`);
        PS.setActiveDoc(doc);
        const layer = doc.state.layers.find((item) => item.effects);
        ops.selectLayer(layer.id);
        const draw = () => {
          const canvas = PS.newCanvas(doc.width, doc.height);
          PS.paintDoc(doc, canvas.getContext("2d"));
          return canvas.getContext("2d").getImageData(0, 0, doc.width, doc.height).data;
        };
        const plain = draw();
        ops.beginStroke(layer.id, { tool: "brush", size: 20, hardness: 100, opacity: 1, color: { r: 0, g: 0, b: 0 } });
        for (const x of [330, 345, 360, 380]) {
          ops.extendStroke(x, 130);
          draw();
        }
        ops.endStroke();
        const kept = draw();
        // The same settings as other objects, written another way: nothing kept is used
        const top = doc.state.layers.find((item) => item.id === layer.id);
        PS.commitEdit(doc, "Fresh", { layers: doc.state.layers.map((item) => (item === top ? Object.assign({}, top, { stroke: Object.assign({ fresh: 1 }, top.stroke) }) : item)) });
        const fresh = draw();
        let far = 0;
        let changed = 0;
        for (let i = 0; i < kept.length; i++) {
          far = Math.max(far, Math.abs(kept[i] - fresh[i]));
          if (kept[i] !== plain[i]) changed++;
        }
        out[position] = { far, changed };
        ops.undo();
        ops.undo();
      }
      return out;
    });
    for (const [name, item] of Object.entries(painted)) assert.ok(item.changed > 300 && item.far <= 3, `${name}: ${JSON.stringify(item)}`);
    console.log("Painting on a stroked layer with an overlay OK");

    // Rasterize Layer Style: the same page, in pixels
    const flat = await page.evaluate(() => {
      const PS = TypeRPhotoshop;
      const { ops } = PS;
      const draw = (doc) => {
        const canvas = PS.newCanvas(doc.width, doc.height);
        PS.paintDoc(doc, canvas.getContext("2d"));
        return canvas.getContext("2d").getImageData(0, 0, doc.width, doc.height).data;
      };
      return PS.app.docs.filter((doc) => /^(text|raster|group) /.test(doc.name)).map((doc) => {
        PS.setActiveDoc(doc);
        const head = doc.state.layers.find((layer) => layer.effects);
        ops.setLayerProps(head.id, { opacity: 0.6 });
        const before = draw(doc);
        const count = ops.rasterizeLayerStyle([head.id]);
        const after = draw(doc);
        let far = 0;
        for (let i = 0; i < before.length; i++) far = Math.max(far, Math.abs(before[i] - after[i]));
        const top = doc.state.layers[doc.state.layers.length - 1];
        return { name: doc.name, count, far, kinds: doc.state.layers.map((layer) => layer.kind), opacity: top.opacity, bare: !top.stroke && !top.effects };
      });
    });
    assert.equal(flat.length, 9);
    flat.forEach((item) => {
      assert.ok(item.count === 1 && item.far <= 3 && item.bare && item.opacity === 0.6, JSON.stringify(item));
      assert.deepEqual(item.kinds, ["raster", "raster"], item.name);
    });
    console.log("Rasterize Layer Style OK");

    // Letters selected in the text being edited, a colour picked for the stroke
    const pick = (label, value) => page.evaluate(([label, value]) => {
      const input = document.querySelector(`.character__row input[aria-label="${label}"]`);
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }, [label, value]);
    const at = await page.evaluate(() => {
      const PS = TypeRPhotoshop;
      const { ops } = PS;
      window.tinted = ops.newDocument({ name: "Tints", width: 600, height: 300, resolution: 72, background: "#ffffff" });
      const layer = ops.newText(300, 150, "HOI");
      window.tintedId = layer.id;
      ops.setTextStyle([layer.id], { size: 120, tracking: 200 });
      ops.setTextStroke([layer.id], { enabled: true, size: 8, position: "outer", opacity: 100, color: { r: 0, g: 0, b: 255 } });
      window.tintedText = () => tinted.state.layers.find((item) => item.id === tintedId);
      window.tintedCount = (doc = tinted) => {
        const canvas = PS.newCanvas(doc.width, doc.height);
        PS.paintDoc(doc, canvas.getContext("2d"));
        const px = canvas.getContext("2d").getImageData(0, 0, doc.width, doc.height).data;
        const n = { red: 0, blue: 0, green: 0 };
        for (let i = 0; i < px.length; i += 4) {
          if (px[i] > 200 && px[i + 1] < 60 && px[i + 2] < 60) n.red++;
          if (px[i] < 60 && px[i + 1] < 60 && px[i + 2] > 200) n.blue++;
          if (px[i] < 60 && px[i + 1] > 200 && px[i + 2] < 60) n.green++;
        }
        return n;
      };
      TypeRApp.setTool("text");
      return layer.id;
    });
    await page.evaluate((id) => TypeRApp.beginEdit(TypeRPhotoshop.app.doc.state.layers.find((layer) => layer.id === id)), at);
    await page.evaluate(() => {
      const editor = document.querySelector("#editor");
      editor.focus();
      editor.setSelectionRange(1, 2);
      editor.dispatchEvent(new Event("select"));
    });
    await pick("Stroke colour", "#ff0000");
    const runs = await page.evaluate(() => tintedText().params.layerText.textStyleRange.map(({ from, to, textStyle }) => [from, to, textStyle.strokeTint || null]));
    assert.deepEqual(runs, [[0, 1, null], [1, 2, { r: 255, g: 0, b: 0 }], [2, 3, null]]);
    const looks = await page.evaluate(() => {
      const { ops } = TypeRPhotoshop;
      TypeRApp.endEdit();
      const out = { plain: tintedCount() };
      const base = tintedText().stroke;
      const spin = { rotated: true, spin: [1, 0.1, 0.3, 1] };
      const show = (name, change) => {
        TypeRPhotoshop.commitEdit(tinted, name, { layers: tinted.state.layers.map((layer) => (layer.id === tintedId ? Object.assign({}, layer, change) : layer)) });
        out[name] = tintedCount();
        ops.undo();
      };
      show("skewed", spin);
      show("inner", { stroke: Object.assign({}, base, { position: "inner" }) });
      show("faded", { stroke: Object.assign({}, base, { opacity: 90 }) });
      show("overlay", { stroke: Object.assign({}, base, { position: "center" }), effects: { colorOverlay: { enabled: true, blend: "normal", color: { r: 0, g: 255, b: 0 }, opacity: 100 } } });
      show("envelope", { envelope: { style: "arc", bend: 30, horizontal: 0, vertical: 0, rotate: "horizontal" } });
      return out;
    });
    console.log(JSON.stringify(looks));
    for (const [name, n] of Object.entries(looks)) assert.ok(n.red > 500 && n.blue > 500, `${name}: ${JSON.stringify(n)}`);
    if (process.env.SHOT) {
      await page.evaluate(() => TypeRPhotoshop.ops.setLayerEffects([tintedId], { colorOverlay: { enabled: true, blend: "normal", color: { r: 0, g: 200, b: 0 }, opacity: 100 } }));
      await page.evaluate(() => TypeRPhotoshop.ops.setTextStroke([tintedId], (layer) => Object.assign({}, layer.stroke, { position: "center" })));
      await page.screenshot({ path: process.env.SHOT });
      await page.evaluate(() => { TypeRPhotoshop.ops.undo(); TypeRPhotoshop.ops.undo(); });
    }

    // Kept by the PSD
    const again = await page.evaluate(async () => {
      const file = await TypeRPSD.write(tinted);
      const read = await TypeRPSD.read(file instanceof Blob ? await file.arrayBuffer() : file.buffer || file);
      const layer = read.layers.find((item) => item.kind === "text");
      return layer.params.layerText.textStyleRange.map(({ from, to, textStyle }) => [from, to, textStyle.strokeTint || null]);
    });
    assert.deepEqual(again, runs);

    // With no letters selected, the colour is the whole text's
    await page.evaluate((id) => { TypeRPhotoshop.ops.selectLayer(id); TypeRApp.setTool("text"); }, at);
    await pick("Stroke colour", "#00ff00");
    const whole = await page.evaluate(() => tintedCount());
    assert.ok(whole.green > 1000 && whole.red === 0 && whole.blue === 0, JSON.stringify(whole));
    console.log("Stroke colours by letter OK");
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    server.close();
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
