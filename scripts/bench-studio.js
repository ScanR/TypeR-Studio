// Run with node scripts/bench-studio.js [number of text layers].
// Wall time for commands including synchronous listeners and forced layout, excluding
// the following animation frame. Each sample averages a short batch to reduce
// clock quantization. Compare the same count, browser, viewport and machine.
const { boot } = require("./whats-new-demos/harness");
process.env.PORT ||= "0";
async function main() {
  const count = Number(process.argv[2] || 400);
  if (!Number.isInteger(count) || count < 2) throw Error("Expected at least two text layers");
  const { browser, server, page } = await boot({ temporary: true, dpr: 1, w: 1600, h: 960 });
  try {
    const results = await page.evaluate(async count => {
      const { ops, newId } = TypeRPhotoshop;
      const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
      const list = document.getElementById("layers");
      const doc = ops.newDocument({ name: "test.psd", width: 1800, height: 2600, resolution: 72, background: "#ffffff" });
      const base = ops.newText(200, 200, "LINE 001");
      const lines = Array.from({ length: count }, (_, i) => {
        const layer = structuredClone(base);
        layer.id = newId();
        layer.params.layerText.textKey = layer.name = "LINE " + String(i).padStart(3, "0");
        layer.params.layerText.textClickPoint = { horizontal: 5 + (i % 10) * 10, vertical: 3 + Math.floor(i / 10) * 94 / Math.ceil(count / 10) };
        return layer;
      });
      const one = lines[count - 1].id;
      const two = lines[count - 2].id;
      ops.setLayers([doc.state.layers[0], ...lines], "Build", { activeIds: [one] });
      TypeRApp.setTool("move");
      await document.fonts.ready;
      await frame();
      await frame();
      const results = { textLayers: count };
      const measure = async (label, run, n = 20, batch = 4, syncLayout = true) => {
        const times = [];
        for (let i = 0; i < n + 6; i++) {
          const start = performance.now();
          for (let j = 0; j < batch; j++) {
            run(i * batch + j);
            if (syncLayout) void list.offsetHeight;
            await Promise.resolve();
          }
          if (i >= 6) times.push((performance.now() - start) / batch);
        }
        times.sort((a, b) => a - b);
        const ms = q => Number(times[Math.ceil(times.length * q) - 1].toFixed(4));
        results[label] = { medianMs: ms(0.5), p95Ms: ms(0.95) };
        await frame();
        await frame();
      };
      const select = i => ops.selectLayer(i % 2 ? one : two);
      await measure("select", select, 20, 8);
      await measure("visibility", () => ops.toggleLayer(two));
      await measure("nudge", i => ops.moveLayers([one], i % 2 ? -1 : 1, 0));
      await measure("type", i => ops.setText(one, "Words " + i, "typing"));
      await measure("undoRedo", i => i % 2 ? ops.redo() : ops.undo());
      await measure("hitTest", i => ops.hitLayer(i % 120, 2540), 24, 50, false);
      await measure("selectRegion", i => ops.rectangle(25 + i, 60, 120 + i, 170));
      await measure("readPixels", () => ops.quickSelectSource(true), 20, 100, false);
      if (doc.state.activeIds[0] !== one || list.children.length !== count + 1) throw Error("Unexpected active layer or list size");
      return results;
    }, count);
    console.log(JSON.stringify(results, null, 2));
  } finally { await browser.close(); server.close(); }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
