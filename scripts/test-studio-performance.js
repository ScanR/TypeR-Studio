// Regression checks for incremental rendering. No timing thresholds in CI.
const { boot } = require("./whats-new-demos/harness");

async function main() {
  process.env.PORT = "0";
  const { browser, server, page } = await boot({ temporary: true });
  const errors = [];
  page.on("pageerror", e => errors.push(e));
  try {
    await page.evaluate(async () => {
      const PS = TypeRPhotoshop;
      const { ops } = PS;
      const check = (ok, message) => { if (!ok) throw Error(message); };
      const doc = ops.newDocument({ name: "test.psd", width: 800, height: 600, resolution: 72, background: "#ffffff" });
      const row = layer => document.getElementById("layer-row-" + layer.id);
      const current = layer => PS.layerIndex(doc).get(layer.id);
      const a = ops.newText(180, 110, "One");
      const b = ops.newText(430, 280, "Two");
      TypeRApp.setTool("move");
      await document.fonts.ready;
      const first = row(a), second = row(b);
      const x = document.querySelector('#options input[type="number"]');
      const family = document.querySelector("#character input");
      ops.selectLayer(a.id);
      check(first === row(a) && second === row(b), "Recreated unchanged rows");
      check(first.matches('.is-on[aria-selected="true"]') && second.matches('[aria-selected="false"]'), "Active row");
      check(x.isConnected && family.isConnected && x.valueAsNumber === Math.round(PS.frameOf(a, doc).left), "Move tool readout");
      ops.moveLayers([a.id], 13, 14);
      check(x.valueAsNumber === Math.round(PS.frameOf(current(a), doc).left), "Readout after moving");
      ops.setText(a.id, "Changed");
      check(second === row(b) && row(a).querySelector(".layer__name").textContent === current(a).name, "Updated layer name");
      ops.selectLayer(b.id, true);
      check(document.querySelectorAll("#layers .layer.is-on").length === 2, "Multiple selection");
      const group = ops.groupLayers("Folder");
      row(group).querySelector(".layer__twist").click();
      check(!row(a) && !row(b), "Folded folder");
      ops.selectLayer(a.id);
      check(row(a) && row(b), "Selecting a child opens the folder");
      ops.toggleLayer(group.id);
      check(row(a).classList.contains("is-dimmed"), "Hidden parent");
      ops.undo();
      check(!row(a).classList.contains("is-dimmed"), "Restored parent");
      ops.setLayerProps(b.id, { clipping: true }, "Clip");
      check(row(b).classList.contains("is-clipped") && row(a).querySelector(".is-base"), "Clipping base");
      ops.undo();
      check(!row(a).querySelector(".is-base"), "Clipping base after undo");
      ops.addMask("revealAll", [a.id]);
      check(row(a).querySelector(".layer__mask.is-target"), "Mask target");
      ops.setMaskTarget(a.id, null);
      check(row(a).querySelector(".layer__thumb.is-target"), "Layer target");
      ops.selectLayer(b.id, true);
      check(!row(a).querySelector(".is-target"), "No mask target on multiple selection");
      ops.selectLayer(a.id);
      ops.setLayerProps(a.id, { stroke: { enabled: true, size: 2, color: { r: 0, g: 0, b: 0 } } }, "Stroke");
      row(a).querySelector(".layer__fx").click();
      check(row(a).nextElementSibling.matches(".layer-fx.is-on"), "Selected effect");
      ops.selectLayer(b.id);
      check(row(a).nextElementSibling.matches(".layer-fx:not(.is-on)"), "Deselected effect");
    });
    console.log("Layer reuse, selection, text controls, folders, clipping, masks and effects OK");

    await page.evaluate(() => {
      const PS = TypeRPhotoshop;
      const { ops } = PS;
      const width = 780, height = 550;
      const doc = ops.newDocument({ name: "render.psd", width, height, resolution: 72, background: "#ffffff" });
      const canvas = () => PS.newCanvas(width, height).getContext("2d", { willReadFrequently: true });
      const pixels = c => new Uint32Array(c.getImageData(0, 0, width, height).data.buffer);
      const same = (left, right, name) => {
        for (let i = 0; i < left.length; i++) if (left[i] !== right[i]) throw Error(name + " differs at pixel " + i);
      };
      const partial = canvas(), full = canvas();
      const draw = (c, rect) => PS.paintDoc(doc, c, { screen: true, rect });
      let dirty;
      PS.on((type, part) => { if (type === "render") dirty = part; });
      const compare = (name, action, bounded = true) => {
        dirty = null;
        action();
        if (Boolean(dirty) !== bounded) throw Error("Unexpected redraw area for " + name);
        draw(partial, dirty);
        draw(full);
        same(pixels(partial), pixels(full), name);
      };
      draw(partial);
      // An empty layer has no pixels to add, delete or move through
      // history. A painted layer, even just pasted, still changes the page.
      const unchanged = (name, action) => {
        dirty = null;
        action();
        if (!dirty || dirty.left !== dirty.right || dirty.top !== dirty.bottom) throw Error("Redrew the page for " + name);
        draw(full);
        same(pixels(partial), pixels(full), name);
      };
      unchanged("new empty layer", () => ops.newLayer("Retouch"));
      unchanged("undo empty layer", () => ops.undo());
      unchanged("redo empty layer", () => ops.redo());
      unchanged("delete empty layer", () => ops.deleteLayers());
      const mark = PS.newCanvas(32, 24);
      mark.getContext("2d").fillRect(0, 0, 32, 24);
      compare("paste pixels", () => ops.newLayer("Paste", undefined, { bitmap: mark, left: 44, top: 87 }, true), false);
      compare("delete pasted pixels", () => ops.deleteLayers(), false);
      let text;
      compare("insert", () => { text = ops.newText(360, 250, "Letters"); });
      compare("undo insertion", () => ops.undo());
      compare("redo insertion", () => ops.redo());
      ops.setLayerEffects([text.id], () => ({ dropShadow: { ...PS.fxDefault("dropShadow"), enabled: true, distance: 23 } }));
      draw(partial);
      compare("delete with shadow", () => ops.deleteLayers());
      compare("undo deletion", () => ops.undo());
      const clipped = ops.newText(370, 255, "Clip");
      ops.setLayerProps(clipped.id, { clipping: true }, "Clip");
      draw(partial);
      const layers = doc.state.layers.slice();
      layers.splice(layers.indexOf(PS.layerIndex(doc).get(text.id)), 1);
      compare("remove clipping base", () => ops.setLayers(layers, "Remove"), false);

      // Start away from the top left. Go past the undo tile window so a
      // checkpoint must be restored, then check every intermediate picture.
      const brush = PS.newRaster("Clean");
      PS.commitEdit(doc, "Paint", { layers: doc.state.layers.concat(brush), activeIds: [brush.id] });
      draw(full);
      const before = [pixels(full)];
      for (let i = 0; i < 40; i++) {
        ops.beginStroke(brush.id, { size: 20, hardness: 100, color: { r: 20, g: 40, b: 80 } });
        ops.extendStroke(340, 310 + i * 4);
        ops.extendStroke(410 + i * 2, 310 + i * 4);
        ops.endStroke();
        draw(full);
        before.push(pixels(full));
      }
      for (let i = 39; i >= 0; i--) {
        ops.undo();
        draw(full);
        same(pixels(full), before[i], "Undo " + i);
      }
      for (let i = 1; i <= 40; i++) {
        ops.redo();
        draw(full);
        same(pixels(full), before[i], "Redo " + i);
      }
    });
    console.log("Pixel comparison for incremental rendering, 40 brush undos and 40 redos OK");

    await page.evaluate(async () => {
      const PS = TypeRPhotoshop;
      const flow = TypeRFlow.create({ PS, app: PS.app, ops: PS.ops });
      const tile = PS.newCanvas(4, 4);
      // A single off-centre dot disappears when downsampled directly.
      tile.getContext("2d").fillRect(0, 0, 1, 1);
      const canvas = PS.newCanvas(600, 800);
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "white";
      ctx.fillRect(0, 0, 600, 800);
      for (const expected of [false, true]) {
        if (expected) {
          ctx.fillStyle = ctx.createPattern(tile, "repeat");
          ctx.fillRect(0, 0, 600, 800);
        }
        if (PS.toned(canvas) !== expected || await flow.detectTones(canvas) !== expected) {
          throw Error("Screentone detection on " + (expected ? "a dot pattern" : "a blank page"));
        }
      }
      if (!TypeRWorkspace.isVisible("styles")) TypeRWorkspace.toggle("styles");
    });
    await page.waitForFunction(() => {
      const canvas = document.querySelector("#styles .styles__thumb canvas");
      return canvas?.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data.some(Boolean);
    }, null, { timeout: 5000 });
    if (errors.length) throw errors[0];
    console.log("Worker screentones and on-demand style previews OK");
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
