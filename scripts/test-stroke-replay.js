// Replaying a layer after a long undo or a reload must preserve its live
// coverage. Exercise both normal canvases and CPU-backed canvases.
const { boot } = require("./whats-new-demos/harness");

async function main() {
  process.env.PORT = "0";
  const { browser, server, page } = await boot({ temporary: true });
  const errors = [];
  page.on("pageerror", e => errors.push(e));
  try {
    await page.evaluate(async () => {
      const PS = TypeRPhotoshop, { ops } = PS;
      const w = 681, h = 893;
      const Canvas = HTMLCanvasElement.prototype;
      const original = Canvas.getContext;
      const compare = (a, b, label) => {
        for (let i = 0; i < a.length; i += 4) {
          const alpha = a[i + 3];
          if (alpha !== b[i + 3]) throw Error(label + " opacity changed at " + i / 4 + ": " + alpha + " to " + b[i + 3]);
          for (let c = i; c < i + 3; c++) {
            if (Math.round(a[c] * alpha / 255) !== Math.round(b[c] * alpha / 255)) {
              throw Error(label + " colour changed at " + i / 4);
            }
          }
        }
      };
      for (const cpu of [true, false]) {
        Canvas.getContext = function(type, opts) {
          return original.call(this, type, cpu && type === "2d" ? { ...opts, willReadFrequently: true } : opts);
        };
        try {
          for (const [hardness, clip] of [[100, "none"], [47, "none"], [100, "mask"], [32, "rect"]]) {
            const label = [cpu ? "CPU" : "default", hardness, clip].join(" ");
            const doc = ops.newDocument({ name: "Ink", width: w, height: h, resolution: 72 });
            const layer = PS.newRaster("Ink");
            ops.setLayers([layer], "Ink", { activeIds: [layer.id] });
            if (clip === "rect") ops.rectangle(13, 30, w - 24, h - 15);
            if (clip === "mask") {
              const mask = new Uint8Array(w * h);
              for (let y = 0; y < h; y++) mask.fill(1, y * w + 9 + y % 49, y * w + w - 31);
              ops.quietSelection(ops.maskSelection(mask, w, h, 0, 0), "Mask");
            }
            const read = row => {
              const v = PS.visualOf(row, doc);
              return v.canvas.getContext("2d").getImageData(-v.x, -v.y, w, h).data;
            };
            const points = [[24, 15], [w - 36, h - 25], [27, h - 65], [w - 86, 29], [245, 490], [494, 761]];
            const stroke = i => {
              const [x, y] = points[i % points.length];
              const color = { red: 185 - i % 115, green: i * 7 % 256, blue: 83 };
              if (!ops.beginStroke(layer.id, { color, size: 29, opacity: i % 5 ? .42 : 1, hardness, erase: i % 9 === 3 })) {
                throw Error("Stroke failed");
              }
              ops.extendStroke(x + i % 21 + .25, y + i % 9 + .5);
              ops.extendStroke(x + 38 - i % 7, y + 49 - i % 41);
              ops.endStroke();
            };
            for (let i = 0; i < 53; i++) stroke(i);
            const first = read(doc.state.layers[0]);
            for (let i = 53; i < 93; i++) stroke(i);
            const last = read(doc.state.layers[0]);
            const head = doc.historyIndex;
            if (!first.some((n, i) => n !== last[i])) throw Error("Missing strokes");
            ops.stepDoc(doc, head - 40);
            compare(first, read(doc.state.layers[0]), label + " undo");
            ops.stepDoc(doc, head);
            compare(last, read(doc.state.layers[0]), label + " redo");
            // A new layer ID forces a full replay even when an undo checkpoint survives.
            const copy = PS.newRaster("Replay", { paint: doc.state.layers[0].paint.slice() });
            compare(last, read(copy), label + " reload");
            ops.closeDoc(doc);
          }
        } finally { Canvas.getContext = original; }
      }
      // A pixel inspection between undo and redo must not switch the
      // antialiasing of the next solid stroke. Read the actual layer here,
      // as the retouch tools do, including on an accelerated page.
      for (const steps of [1, 13]) {
        const width = 2400, height = 3500;
        const doc = ops.newDocument({ name: "Quick undo", width, height, resolution: 72 });
        const layer = PS.newRaster("Retouch");
        ops.setLayers([layer], "Retouch", { activeIds: [layer.id] });
        const points = [[24, 15], [width - 36, height - 25], [27, height - 65], [width - 86, 29], [1020, 2040]];
        const ctx = () => PS.visualOf(doc.state.layers[0], doc).canvas.getContext("2d");
        for (let i = 0; i < 301; i++) {
          const [x, y] = points[i % points.length];
          const color = { red: 185 - i % 115, green: i * 7 % 256, blue: 83 };
          if (!ops.beginStroke(layer.id, { color, size: 29, opacity: i % 2 ? .42 : 1, hardness: 100, erase: i % 9 === 3 }))
            throw Error("The stroke did not start");
          ops.extendStroke(x + i % 21, y + i % 9);
          ops.extendStroke(x + 38 - i % 7, y + 49 - i % 41);
          ops.endStroke();
        }
        const original = ctx().getImageData(0, 0, width, height).data;
        const head = doc.historyIndex;
        ops.stepDoc(doc, head - steps);
        ctx().getImageData(0, 0, 120, 112);
        ops.stepDoc(doc, head);
        compare(original, ctx().getImageData(0, 0, width, height).data, "Redo after reading pixels, " + steps);
        ops.closeDoc(doc);
      }
    });
    if (errors.length) throw errors[0];
    console.log("Brush opacity, erasure and selection edges survive a long undo and full replay");
  } finally {
    await browser.close();
    server.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
