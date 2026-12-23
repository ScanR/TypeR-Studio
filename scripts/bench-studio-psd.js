// node scripts/bench-studio-psd.js [runs]. Use the same Chrome and hardware
// on each revision. Times end when PSD bytes are ready, before disk I/O.
const { boot } = require("./whats-new-demos/harness");
process.env.PORT = "0";

async function sample() {
  const { browser, page, server } = await boot({ temporary: true, w: 1600, h: 960, dpr: 1 });
  try {
    return await page.evaluate(async () => {
      const PS = TypeRPhotoshop;
      const { ops } = PS;
      const width = 2400, height = 3500;
      const doc = ops.newDocument({ name: "page.psd", width, height, resolution: 72, background: "#ffffff" });
      const scan = PS.newCanvas(width, height);
      const ctx = scan.getContext("2d");
      const image = ctx.createImageData(width, height);
      const pixels = new Uint32Array(image.data.buffer);
      for (let i = 0; i < pixels.length; i++) {
        const v = (((i % width) >> 3) * 7 + ((i / width) >> 4) * 13) & 255;
        pixels[i] = 0xff000000 | v << 16 | v << 8 | v;
      }
      ctx.putImageData(image, 0, 0);
      const background = doc.state.layers[0];
      const base = ops.newText(200, 200, "HELLO THERE\nBUBBLE 00");
      const texts = Array.from({ length: 60 }, (_, i) => {
        const layer = structuredClone(base);
        layer.id = PS.newId();
        layer.params.layerText.textKey = layer.name = "HELLO THERE\nBUBBLE " + String(i).padStart(2, "0");
        layer.params.layerText.textClickPoint = { horizontal: 12 + i % 5 * 18, vertical: 5 + Math.floor(i / 5) * 8 };
        return layer;
      });
      ops.setLayers([background, PS.newRaster("Scan", { bitmap: scan }), ...texts], "Build", { activeIds: [texts[0].id] });
      const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
      await document.fonts.ready;
      await frame();
      await frame();
      await new Promise(resolve => setTimeout(resolve, 900));
      const save = async () => {
        await frame();
        let longest = 0;
        const start = performance.now();
        let last = start, active = true;
        const tick = () => {
          const now = performance.now();
          longest = Math.max(longest, now - last);
          last = now;
          if (active) requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
        const data = await TypeRPSD.write(doc);
        const elapsed = performance.now() - start;
        active = false;
        await frame();
        return { ms: Math.round(elapsed), frameGapMs: Math.round(longest), bytes: data.byteLength };
      };
      const first = await save();
      ops.setText(texts[1].id, "REVISED\nBUBBLE 01");
      await frame();
      await frame();
      const second = await save();
      const values = [];
      for (let i = 1; i <= 42; i++) {
        const start = performance.now();
        const visual = PS.visualOf({ ...texts[0], opacity: 1 - i / 50 }, doc);
        if (!visual.canvas.width) throw Error("Missing text");
        values.push(performance.now() - start);
      }
      values.sort((a, b) => a - b);
      return { first, second, opacityVisualMs: Number(values[20].toFixed(2)) };
    });
  } finally {
    await browser.close();
    server.close();
  }
}

async function main() {
  const count = Number(process.argv[2] || 3);
  if (!Number.isInteger(count) || count < 1) throw Error("Expected a positive run count");
  for (let i = 0; i < count; i++) console.log(JSON.stringify(await sample()));
}

main().catch(error => { console.error(error); process.exitCode = 1; });
