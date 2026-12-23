// node scripts/test-brush-performance.js. Deterministic input, no machine speed thresholds.
const assert = require("node:assert/strict");
const { steadier } = require("../web/brush-engine");
const { boot } = require("./whats-new-demos/harness");

function smoothing() {
  for (const hz of [60, 120, 240, 500]) {
    let previousDelay = -1;
    for (const amount of [0, 10, 25, 50, 100]) {
      const filter = steadier(amount);
      let last, raw;
      for (let i = 0; i < hz * 2; i++) {
        const time = i * 1000 / hz;
        raw = { x: time / 2, y: i % 2 ? 1 : -1, pressure: i % 2, tilt: i % 3 / 2, time };
        filter.feed(raw, point => {
          if (!i || !amount) assert.deepEqual(point, raw);
          else assert(point.x > last.x && point.x <= raw.x);
          assert(point.pressure >= 0 && point.pressure <= 1);
          assert.equal(point.tilt, raw.tilt);
          last = point;
        });
      }
      const delay = 2 * (raw.x - last.x);
      assert(delay > previousDelay && delay <= amount * 0.55 + 0.01);
      if (amount >= 50) assert(Math.abs(last.y) < 0.2, "Unfiltered jitter");
      previousDelay = delay;
      filter.end(point => { last = point; });
      assert.deepEqual(last, raw);
      filter.end(() => assert.fail("Repeated endpoint"));
    }
  }
}

async function main() {
  smoothing();
  process.env.PORT = "0";
  const { browser, server, page } = await boot({ temporary: true, dpr: 1, storage: {
    "typer.web.paint": JSON.stringify({ smoothing: { brush: 25 } }),
  } });
  const errors = [];
  page.on("pageerror", e => errors.push(e));
  try {
    await page.evaluate(() => {
      const { ops, app } = TypeRPhotoshop;
      const doc = ops.newDocument({ name: "brush.psd", width: 800, height: 600, resolution: 72, background: "#ffffff" });
      ops.newLayer("Paint");
      TypeRApp.setTool("brush");
      app.brush.size = 9;
      Object.assign(doc.view, { zoom: 1, x: 0, y: 0, fitted: false });
      TypeRApp.viewChanged();
    });
    const stage = await page.locator("#stage").boundingBox();
    await page.mouse.move(stage.x + 121, stage.y + 120);
    await page.mouse.down();
    await page.mouse.move(stage.x + 122, stage.y + 120);
    assert(await page.evaluate(() => {
      const points = TypeRPhotoshop.app.doc.liveStroke?.op.points;
      return points?.length > 1 && points.at(-1)[0] > points[0][0];
    }), "The first pixel of movement was lost");
    await page.mouse.up();
    assert.equal(await page.evaluate(() => TypeRPhotoshop.app.doc.state.layers.at(-1).paint.at(-1).points.at(-1)[0]), 122);

    await page.evaluate(() => {
      const PS = TypeRPhotoshop;
      const { ops, app } = PS;
      const doc = app.doc;
      const check = (v, msg) => { if (!v) throw Error(msg); };
      const layer = () => doc.state.layers.at(-1);
      const paint = (batch, taper) => {
        ops.newLayer("Preset");
        const settings = { size: 37, hardness: 0.6, opacity: 0.85, flow: 0.8, thickness: 1, gap: 0.08, angle: 0,
          angleBy: {}, antialias: 1, dyn: { size: { pressure: { min: 0.4 } }, flow: { tilt: { min: 0.5 } } } };
        if (taper) settings.taper = { type: 1, targets: { size: 0.05 }, inRatio: 0.12, outRatio: 0.18 };
        const preset = { brush: { settings }, size: 37, color: [205, 56, 83] };
        check(ops.beginStroke(layer().id, { smoothing: 40, preset }), "Preset refused");
        for (let i = 0; i < 128; i++) {
          ops.extendStroke(290 + i * 1.4, 321 + Math.sin(i / 10) * 34,
            { time: i * 4, tilt: i % 10 / 10, pressure: 0.2 + i / 160, more: batch && i % 8 !== 7 });
        }
        ops.endStroke();
        const visual = PS.visualOf(layer(), doc);
        const snapshot = ops.paintForFile(layer(), doc);
        check(snapshot.canvas.width < doc.width && snapshot.x > 0, "Lost paint bounds");
        const data = visual.canvas.getContext("2d").getImageData(0, 0, doc.width, doc.height).data;
        check(data.some(Boolean), "Empty stroke");
        return data;
      };
      for (const taper of [false, true]) {
        const a = paint(false, taper);
        const b = paint(true, taper);
        const at = a.findIndex((v, i) => v !== b[i]);
        check(at === -1, "Coalescing changed the stroke at byte " + at);
      }

      ops.newLayer("History");
      const color = { red: 12, green: 58, blue: 174 };
      for (let i = 0; i < 34; i++) {
        ops.beginStroke(layer().id, { color, size: 19, hardness: 55, smoothing: 45, opacity: 0.6 });
        // Cover both inline coordinates and a stroke beyond the external array threshold.
        const n = i === 6 ? 4300 : 26;
        for (let j = 0; j < n; j++) ops.extendStroke(21.3 + j * 155 / n, 205 + i * 9.1, { time: 4 * j });
        ops.endStroke();
      }
      ops.undo();
      ops.undo();
      TypeRSession.flush();
    });
    const snapshot = () => page.evaluate(() => {
      const { app, ops } = TypeRPhotoshop;
      const { doc } = app;
      const result = [];
      for (let i = 0; i < 3; i++) {
        if (i) ops.redo();
        const paint = doc.state.layers.at(-1).paint;
        result.push([paint.length, paint[6].points, paint.at(-1).points, paint[6] === doc.history[doc.historyIndex - 1].state.layers.at(-1).paint[6]]);
      }
      ops.undo();
      ops.undo();
      return result;
    });
    await page.waitForFunction(() => TypeRSession.isKept(TypeRPhotoshop.app.doc));
    const before = await snapshot();
    assert.deepEqual(before.map(row => row[0]), [32, 33, 34]);
    assert(before.every(row => row[3]));
    await page.reload();
    await page.waitForFunction(() => window.TypeRApp?.booted && !TypeRSession.restoring());
    assert.deepEqual(await snapshot(), before);
    if (errors.length) throw errors[0];
    console.log("Brush response, jitter, pressure, taper, grouped samples and exact session restore with redo OK");
  } finally {
    await browser.close();
    server.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
