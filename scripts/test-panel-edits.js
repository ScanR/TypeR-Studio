// A TypeR paste into an open Type tool and a batch interrupted by closing
// the tab. Run with desktop's Playwright and CHROME as in test-hidden-export.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { boot } = require("./whats-new-demos/harness");

async function main() {
  process.env.PORT = "0";
  const { browser, server, page } = await boot({ temporary: true });
  try {
    const source = fs.readFileSync(path.join(__dirname, "../web/app.js"), "utf8")
      .replace("const choice = await askBatchSave();", "const choice = { ...window.batch, items: openForBatch() };");
    await page.route("**/web/app.js", (route) => route.fulfill({ contentType: "application/javascript", body: source }));
    await page.reload();
    await page.waitForFunction(() => window.TypeRApp?.booted);
    const text = await page.evaluate(async () => {
      const { app, ops, host } = TypeRPhotoshop;
      const canvas = (width, color) => {
        const c = document.createElement("canvas");
        c.width = width;
        c.height = 64;
        c.getContext("2d").fillStyle = color;
        c.getContext("2d").fillRect(0, 0, width, 64);
        return c;
      };
      const blob = await new Promise((done) => canvas(64, "red").toBlob(done));
      await ops.openBlob(new File([blob], "page.png"), "page.png");
      ops.newLayer("TypeR Clean", undefined, { clean: true, bitmap: canvas(32, "white") });
      const layer = ops.newText(32, 32, "");
      TypeRApp.beginEdit(layer, true);
      host.setActiveLayerText({ text: "One\rTwo" });
      const value = document.getElementById("editor").value;
      TypeRApp.endEdit();
      const texts = app.doc.state.layers.filter((l) => l.kind === "text");
      if (texts.length) ops.deleteLayers();
      TypeRApp.beginEdit(ops.newText(32, 32, ""), true);
      TypeRApp.endEdit();
      return [value, texts.map((l) => l.params.layerText.textKey), app.doc.state.layers.length];
    });
    const pixels = await page.evaluate(async () => {
      const { app, ops } = TypeRPhotoshop;
      const doc = app.doc;
      const clean = doc.state.layers.find((l) => l.clean);
      ops.beginStroke(clean.id, { size: 5, hardness: 1, color: { r: 255, g: 255, b: 255 } });
      ops.extendStroke(8, 8);
      ops.endStroke();
      const rendered = TypeRPhotoshop.visualOf(doc.state.layers.find((l) => l.clean), doc).canvas;
      let whileClosed;
      const folder = await navigator.storage.getDirectory();
      const root = await folder.getDirectoryHandle(crypto.randomUUID(), { create: true });
      window.batch = { root, settings: { formats: { jpeg: true, png: true }, fit: {}, quality: 95 } };
      const afterEncode = (blob, type) => {
        if (type === "image/jpeg" && blob && whileClosed === undefined) {
          ops.closeDoc(doc);
          whileClosed = rendered.width;
        }
        return blob;
      };
      // The desktop encoder can finish without going through canvas.toBlob.
      // Close the tab at the same point in both export paths.
      const desktop = window.TypeRDesktop;
      const encode = desktop?.encodeImage;
      if (encode) desktop.encodeImage = async (canvas, type, quality) => afterEncode(await encode(canvas, type, quality), type);
      const toBlob = HTMLCanvasElement.prototype.toBlob;
      HTMLCanvasElement.prototype.toBlob = function (callback, type, ...args) {
        return toBlob.call(this, (blob) => callback(afterEncode(blob, type)), type, ...args);
      };
      try {
        await TypeRApp.batchSave();
      } finally {
        HTMLCanvasElement.prototype.toBlob = toBlob;
        if (encode) desktop.encodeImage = encode;
      }
      const file = await (await root.getFileHandle("page.png")).getFile();
      const ctx = document.createElement("canvas").getContext("2d");
      ctx.drawImage(await createImageBitmap(file), 0, 0);
      const pixel = (x) => [...ctx.getImageData(x, 32, 1, 1).data];
      return [app.docs.length, pixel(16), pixel(48), whileClosed, rendered.width, doc.state.layers[0].bitmap.width];
    });
    console.log({ text, pixels });
    assert.deepEqual(text, ["One\nTwo", ["One\rTwo"], 2]);
    assert.deepEqual(pixels, [0, [255, 255, 255, 255], [255, 0, 0, 255], 64, 0, 0]);
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
