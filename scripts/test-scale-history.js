// Resizing a page with shared bitmaps must preserve subpixel placement,
// the original pixels and independent edits to each layer.
const { boot } = require("./whats-new-demos/harness");

async function main() {
  process.env.PORT = "0";
  const { browser, server, page } = await boot({ temporary: true });
  const errors = [];
  page.on("pageerror", e => errors.push(e));
  try {
    await page.evaluate(async function measure() {
      const PS = TypeRPhotoshop, { ops } = PS;
      const source = PS.newCanvas(311, 467);
      const ctx = source.getContext("2d");
      const raw = ctx.createImageData(source.width, source.height);
      const pattern = new Uint32Array(raw.data.buffer);
      for (let i = 0; i < pattern.length; i++) pattern[i] = Math.imul(i, 2654435761);
      ctx.putImageData(raw, 0, 0);
      const width = 670, height = 1084;
      const doc = ops.newDocument({ name: "Scans", width, height, resolution: 300 });
      const a = PS.newRaster("Original", { bitmap: source, left: 7, top: -11 });
      const b = PS.newRaster("Copy", { bitmap: source, left: 29, top: 17 });
      const c = PS.newRaster("Half pixel", { bitmap: source, left: 12, top: -11 });
      const read = bitmap => bitmap.getContext("2d").getImageData(0, 0, bitmap.width, bitmap.height).data;
      // Chromium can change the unpremultiplication rounding after readback.
      // Compare all stored colours and alpha in the canvas's associated representation.
      const channel = (row, i) => (i & 3) === 3 ? row[i] : Math.round(row[i] * row[(i & ~3) + 3] / 255);
      const same = (left, right) => left.length === right.length && left.every((_, i) => channel(left, i) === channel(right, i));
      const check = (layer, sx, sy) => {
        const { left, top, bitmap } = layer;
        const px = Math.floor(left * sx + 1e-6), py = Math.floor(top * sy + 1e-6);
        const canvas = PS.newCanvas(Math.ceil((left + bitmap.width) * sx - 1e-6) - px, Math.ceil((top + bitmap.height) * sy - 1e-6) - py);
        const x = left * sx - px, y = top * sy - py, w = bitmap.width * sx, h = bitmap.height * sy;
        if (!window.TypeRDesktop?.scalePicture?.(bitmap, canvas, x, y, w, h)) {
          const out = canvas.getContext("2d");
          out.imageSmoothingQuality = "high";
          out.drawImage(bitmap, x, y, w, h);
        }
        const current = doc.state.layers.find(row => row.id === layer.id);
        if (current.left !== px || current.top !== py || current.bitmap.width !== canvas.width ||
            current.bitmap.height !== canvas.height || !same(read(canvas), read(current.bitmap))) {
          throw Error("Resize mismatch in " + layer.name + " at " + sx + " × " + sy);
        }
        return current.bitmap;
      };
      try {
        const originals = read(source);
        // Compare the same pixels at two integer offsets, then a different subpixel grid.
        ops.setLayers([a, b], "Scans", { activeIds: [a.id] });
        ops.resizeImage(width / 2, height / 2, 300);
        const first = check(a, .5, .5), duplicate = check(b, .5, .5);
        const saved = read(first);
        ops.undo();
        ops.resizeImage(width / 2, height / 2, 144);
        const again = check(a, .5, .5);
        if (doc.resolution !== 144 || !same(saved, read(again))) throw Error("Wrong resolution or pixels after undo");
        ops.undo();
        ops.setLayers([a, b, c], "Half pixel", { activeIds: [a.id] });
        ops.resizeImage(width / 2, height / 2, 300);
        const half = check(c, .5, .5);
        if (half === check(b, .5, .5)) throw Error("Different fractional positions must not share a picture");
        ops.undo();
        ops.resizeImage(607, 319, 95);
        for (const layer of [a, b, c]) check(layer, 607 / width, 319 / height);
        ops.undo();
        // The source can outlive a closed copy, whose resized bitmap is released.
        const other = ops.newDocument({ name: "Other", width, height, resolution: 300 });
        const share = PS.newRaster("Shared", { bitmap: source, left: 7, top: -11 });
        ops.setLayers([share], "Shared", { activeIds: [share.id] });
        ops.resizeImage(width / 2, height / 2, 300);
        const released = other.state.layers[0].bitmap;
        ops.closeDoc(other);
        PS.releaseCanvas(released);
        ops.resizeImage(width / 2, height / 2, 300);
        if (check(a, .5, .5) === released) throw Error("Reused a cleared canvas");
        const rows = doc.state.layers;
        const reference = read(rows[1].bitmap);
        const draw = layer => {
          const v = PS.visualOf(layer, doc);
          const surface = PS.newCanvas(doc.width, doc.height);
          surface.getContext("2d").drawImage(v.canvas, v.x, v.y);
          return read(surface);
        };
        const clean = draw(rows[0]);
        const paint = { size: 23, hardness: 100, smoothing: 0, color: { red: 7, green: 26, blue: 199 } };
        if (!ops.beginStroke(a.id, paint)) throw Error("Cannot paint");
        ops.extendStroke(54, 80);
        ops.endStroke();
        const painted = draw(doc.state.layers[0]);
        if (same(painted, clean) || !same(reference, read(doc.state.layers[1].bitmap))) throw Error("A stroke leaked to its copy");
        ops.resizeImage(413, 621, 300);
        if (doc.state.layers[0].bitmap === doc.state.layers[1].bitmap) throw Error("Lost paint");
        ops.undo();
        if (!same(painted, draw(doc.state.layers[0]))) throw Error("Undo lost paint");
        ops.undo();
        if (!same(clean, draw(doc.state.layers[0]))) throw Error("Undo did not restore the clean picture");
        ops.redo();
        if (!same(painted, draw(doc.state.layers[0]))) throw Error("Redo lost paint");
        if (!same(originals, read(source))) throw Error("Source changed during resizing");
        if (typeof WeakRef === "function" && duplicate !== first) throw Error("Resampled an identical duplicate");
        if (typeof WeakRef === "function" && first !== again) throw Error("Resampled the same image still held for redo");
        return { reused: duplicate === first, redo: first === again };
      } finally { ops.closeDoc(doc); }
    });
    if (errors.length) throw errors[0];
    console.log("Image Size reuse, fractional placement, painting and undo OK");
  } finally {
    await browser.close();
    server.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
