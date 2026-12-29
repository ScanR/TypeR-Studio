// At a fractional zoom the nearest source pixel can be exactly on a
// boundary. The brush preview and undo must sample the same side as the
// rest of the page, including on a transparent backdrop.
const { boot } = require("./whats-new-demos/harness");

async function check(dpr) {
  const { browser, server, page } = await boot({ temporary: true, dpr });
  const errors = [];
  page.on("pageerror", e => errors.push(e));
  try {
    await page.evaluate(async () => {
      const PS = TypeRPhotoshop, { ops } = PS;
      const frame = () => new Promise(requestAnimationFrame);
      const screen = document.getElementById("canvas");
      const w = 2177, h = 2939;
      const doc = ops.newDocument({ name: "Zoom", width: w, height: h, resolution: 72 });
      const base = PS.newCanvas(w, h);
      const ctx = base.getContext("2d", { willReadFrequently: true });
      const image = ctx.createImageData(w, h);
      const px = image.data;
      // Every neighbour differs, even along a single row or column.
      for (let i = 0, y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const channel = ((x * 419 + y * 781) >> 2) & 255;
        px[i++] = channel;
        px[i++] = 255 - channel;
        px[i++] = (x + y * 87) & 255;
        px[i++] = 64 + (x * 7 + y * 13) % 191;
      }
      ctx.putImageData(image, 0, 0);
      const layer = PS.newRaster("Ink");
      ops.setLayers([PS.newRaster("Base", { bitmap: base }), layer], "Load", { activeIds: [layer.id] });
      await frame();
      await frame();
      const probe = PS.newCanvas(screen.width, screen.height).getContext("2d", { willReadFrequently: true });
      const read = async () => {
        await frame();
        await frame();
        probe.globalCompositeOperation = "copy";
        probe.drawImage(screen, 0, 0);
        return new Uint32Array(probe.getImageData(0, 0, screen.width, screen.height).data.buffer);
      };
      try {
        for (const zoom of [2, 2.05, 2.1, 2.125, 2.25, 2.4, 2.5, 2.75, 3.125, 3.5, 4, 4.25, 5.75]) {
          TypeRApp.zoomTo(zoom);
          const before = await read();
          if (!ops.beginStroke(layer.id, { color: { red: 185, green: 61, blue: 122 }, size: 37, opacity: .37, hardness: 51 }))
            throw Error("The stroke did not start");
          for (let i = 0; i < 18; i++) ops.extendStroke(w / 2 - 36 + i * 4, h / 2 + Math.sin(i) * 17);
          ops.endStroke();
          const painted = await read();
          if (!painted.some((v, i) => v !== before[i])) throw Error("No visible stroke at " + zoom);
          ops.undo();
          const restored = await read();
          const changed = before.findIndex((v, i) => v !== restored[i]);
          if (changed >= 0) throw Error("Undo shifted the pixel grid at " + zoom + " near pixel " + changed);
        }
      } finally {
        ops.closeDoc(doc);
      }
    });
    if (errors.length) throw errors[0];
    console.log("Stroke and undo at 13 magnifications, requested device scale", dpr);
  } finally {
    await browser.close();
    server.close();
  }
}
async function main() {
  process.env.PORT = "0";
  for (const dpr of [1, 1.25, 2]) await check(dpr);
}
main().catch(error => { console.error(error); process.exitCode = 1; });
