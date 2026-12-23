// node scripts/bench-brush.js. Compare runs on the same display and machine.
// Measures scheduling gaps in the editor and filter delay, not hardware latency.
const { steadier } = require("../web/brush-engine");
const { boot } = require("./whats-new-demos/harness");

function delayMs(amount, hz) {
  const filter = steadier(amount);
  let pen;
  // At one pixel per millisecond, distance behind the pointer is delay in ms.
  for (let i = 0; i <= 2 * hz; i++) {
    const time = i * 1000 / hz;
    filter.feed({ x: time, y: 0, pressure: 1, tilt: null, time }, point => { pen = point; });
  }
  return +(2000 - pen.x).toFixed(2);
}

async function measure(scenario) {
  const PS = TypeRPhotoshop;
  const { ops } = PS;
  const frame = () => new Promise(resolve => requestAnimationFrame(() => resolve(performance.now())));
  const doc = ops.newDocument({ name: "page", width: 2400, height: 3500, resolution: 72, background: "#ffffff" });
  const layer = PS.newRaster("Brush");
  PS.commitEdit(doc, "Paint", { layers: doc.state.layers.concat(layer), activeIds: [layer.id] });
  TypeRApp.setTool("brush");
  const preset = scenario === "preset";
  const color = { red: 57, green: 77, blue: 128 };
  const fields = { color, size: 73, hardness: 100, smoothing: 25 };
  if (preset) {
    const settings = { size: 160, hardness: 1, opacity: 1, flow: 1, thickness: 1, gap: 0.1, angle: 0, angleBy: {}, antialias: 1 };
    fields.preset = { brush: { settings }, size: 160, color: [57, 77, 128] };
  } else {
    // A long session, full history, and enough time drawing to trigger autosave.
    const paint = Array.from({ length: 750 }, (_, i) => ({
      t: "stroke", size: 3, hardness: 100, color,
      points: Array.from({ length: 140 }, (_, n) => [190 + i % 100 + n * 1.268, 200 + 0.822 * n]),
    }));
    PS.commitEdit(doc, "Drawing", { layers: doc.state.layers.map(l => l === layer ? { ...l, paint } : l) });
    for (let i = 0; i < 150; i++) {
      ops.beginStroke(layer.id, fields);
      ops.extendStroke(220 + i, 230);
      ops.endStroke();
    }
    if (doc.state.layers.at(-1).paint.length !== 900) throw Error("Incomplete history");
  }
  await frame();
  await new Promise(resolve => setTimeout(resolve, 1600));
  const gaps = [];
  const ends = [];
  const strokes = preset ? 96 : 400;
  const frames = preset ? 3 : 1;
  let samples = 0;
  let last = await frame();
  for (let i = 0; i < strokes; i++) {
    if (!ops.beginStroke(layer.id, fields)) throw Error("Stroke refused");
    for (let f = 0; f < frames; f++) {
      for (let j = 0; j < 8; j++) {
        const n = 8 * f + j;
        const x = preset ? 180 + (i * 409) % 1730 + n * 11 : 920 + n * 12;
        const y = preset ? 190 + (i * 683) % 3020 + n * 6 : 1460 + (i % 13) * 15 + n * 5;
        ops.extendStroke(x, y, { pressure: 0.72, more: j !== 7, time: 1000 + samples++ * 2, tilt: 0.1 });
      }
      if (f === frames - 1) {
        const start = performance.now();
        ops.endStroke();
        ends.push(performance.now() - start);
      }
      const now = await frame();
      gaps.push(now - last);
      last = now;
    }
  }
  ops.closeDoc(doc);
  const p95 = values => +values.sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1].toFixed(2);
  return { scenario, strokes, samples, frames: gaps.length, p95Ms: p95(gaps), maxMs: +gaps.at(-1).toFixed(2),
    over25ms: gaps.filter(gap => gap > 25).length, endP95Ms: p95(ends) };
}

async function main() {
  process.env.PORT = "0";
  const { page, browser, server } = await boot({ temporary: true, dpr: 1, w: 1440, h: 920 });
  try {
    for (const hz of [60, 120, 240]) console.log(JSON.stringify({ hz, smoothing50ms: delayMs(50, hz) }));
    for (const scenario of ["preset", "history"]) console.log(JSON.stringify(await page.evaluate(measure, scenario)));
  } finally {
    await browser.close();
    server.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
