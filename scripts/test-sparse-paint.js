// Sparse paint checkpoints on a blank layer must leave distant corners
// transparent and avoid a page-sized copy between them.
const { boot } = require("./whats-new-demos/harness");

async function main() {
  process.env.PORT = "0";
  const { browser, server, page } = await boot({ temporary: true });
  const errors = [];
  page.on("pageerror", e => errors.push(e));
  try {
    await page.evaluate(() => {
      const PS = TypeRPhotoshop, { ops } = PS;
      const w = 2033, h = 1745;
      const doc = ops.newDocument({ name: "Distant marks", width: w, height: h, resolution: 72 });
      const layer = PS.newRaster("Ink");
      ops.setLayers([layer], "Ink", { activeIds: [layer.id] });
      const context = CanvasRenderingContext2D.prototype, draw = context.drawImage;
      const source = () => PS.visualOf(doc.state.layers[0], doc).canvas;
      // Keep reading the samples from a separate canvas. Reading the
      // drawing surface itself repeatedly can switch Chromium to software.
      const probe = PS.newCanvas(w, h).getContext("2d", { willReadFrequently: true });
      const sample = (canvas = source()) => {
        probe.globalCompositeOperation = "copy";
        probe.drawImage(canvas, 0, 0);
        const image = probe.getImageData(0, 0, w, h);
        if (!image.data.some(Boolean)) throw Error("No ink");
        const rgba = image.data;
        for (let i = 0; i < rgba.length; i += 4) {
          const alpha = rgba[i + 3];
          for (let c = i; c < i + 3; c++) rgba[c] = Math.round(rgba[c] * alpha / 255);
        }
        return new Uint32Array(rgba.buffer);
      };
      const same = (pixels, canvas) => {
        const actual = sample(canvas);
        return actual.every((value, i) => value === pixels[i]);
      };
      const mark = n => {
        const [x, y] = [[15, 20], [w - 17, 40], [16, h - 29], [w - 28, h - 40]][n % 4];
        const color = { red: 15 + n % 192, green: 74, blue: 213 };
        if (!ops.beginStroke(layer.id, { size: 15, hardness: 100, color })) throw Error("Stroke failed");
        ops.extendStroke(x + n % 7, y + n % 5);
        ops.extendStroke(x + 24, y + 27);
        ops.endStroke();
      };
      let copies = 0;
      context.drawImage = function(from, ...args) {
        if (this !== probe && from.width === w && from.height === h && this.canvas.width * this.canvas.height > w * h / 2) copies++;
        return draw.call(this, from, ...args);
      };
      try {
        for (let i = 0; i < 96; i++) mark(i);
        const first = sample();
        for (let i = 96; i < 136; i++) mark(i);
        const last = sample(), head = doc.historyIndex;
        if (same(first)) throw Error("Missing edits");
        ops.stepDoc(doc, head - 40);
        if (!same(first)) throw Error("Wrong undo");
        ops.stepDoc(doc, head);
        if (!same(last)) throw Error("Wrong redo");
        ops.stepDoc(doc, head - 40);
        if (!same(first)) throw Error("Wrong second undo");
        mark(257);
        const branch = sample();
        ops.undo();
        if (!same(first)) throw Error("Wrong undo after replacing a branch");
        ops.redo();
        if (!same(branch) || same(first)) throw Error("Wrong branch");
        const copy = PS.newRaster("Rebuilt", { paint: doc.state.layers[0].paint.slice() });
        if (!same(branch, PS.visualOf(copy, doc).canvas)) throw Error("Wrong rebuild");
        if (copies) throw Error("Made " + copies + " large copies for four small areas");
        // The PSD writer needs the original bounds, never the compact checkpoint.
        const saved = ops.paintForFile(doc.state.layers[0], doc);
        const out = PS.newCanvas(w, h);
        out.getContext("2d").drawImage(saved.canvas, saved.x, saved.y);
        if (!same(branch, out)) throw Error("Wrong saved paint");
      } finally {
        context.drawImage = draw;
        ops.closeDoc(doc);
      }
    });
    if (errors.length) throw errors[0];
    console.log("Distant paint, partial tiles, history branches and saved artwork OK");
  } finally {
    await browser.close();
    server.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
