// node scripts/test-paint-bucket.js
const assert = require("node:assert/strict");
const { boot } = require("./whats-new-demos/harness");

async function main() {
  process.env.PORT = "0";
  const { browser, server, page } = await boot({ lang: "fr", w: 1600, profile: "bucket-" + process.pid });
  try {
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    const point = await page.evaluate(async () => {
      const { app, ops, visualOf } = TypeRPhotoshop;
      const canvas = Object.assign(document.createElement("canvas"), { width: 200, height: 160 });
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "white";
      ctx.fillRect(0, 0, 200, 160);
      ctx.fillStyle = "#eee";
      ctx.fillRect(60, 0, 30, 160);
      ctx.fillStyle = "black";
      ctx.fillRect(90, 0, 20, 160);
      await ops.openBlob(new File([await new Promise(r => canvas.toBlob(r))], "bucket.png"), "bucket.png");
      TypeRApp.setTool("move");
      app.fg = { r: 255, g: 0, b: 0 };
      window.readBucket = (x) => {
        const doc = app.doc;
        const layer = doc.state.layers.find(l => l.id === doc.state.activeIds.at(-1));
        const v = visualOf(layer, doc);
        return v ? Array.from(v.canvas.getContext("2d").getImageData(x - v.x, 50 - v.y, 1, 1).data) : [0, 0, 0, 0];
      };
      const rect = document.getElementById("stage").getBoundingClientRect();
      const [x, y] = TypeRApp.toScreen(40, 50);
      return [rect.left + x, rect.top + y];
    });
    const tool = () => page.evaluate(() => TypeRPhotoshop.app.tool);
    await page.keyboard.press("g");
    assert.equal(await tool(), "gradient");
    await page.keyboard.press("g");
    assert.equal(await tool(), "paintBucket");
    await page.mouse.click(...point);
    const red = [255, 0, 0, 255], white = [255, 255, 255, 255], empty = [0, 0, 0, 0];
    assert.deepEqual(errors, []);
    assert.deepEqual(await page.evaluate(() => [40, 70, 100, 140].map(readBucket)), [red, red, [0, 0, 0, 255], white]);
    const checks = await page.evaluate(() => {
      const { app, ops, patternPresets } = TypeRPhotoshop;
      const fill = (...args) => ops.paintBucket(40, 50, { red: 255, green: 0, blue: 0 }, ...args);
      ops.undo();
      const undo = readBucket(40);
      ops.redo();
      const redo = readBucket(40);
      ops.undo();
      app.bucketAntiAlias = false;
      app.bucketTolerance = 0;
      app.bucketContiguous = false;
      fill();
      const separate = [70, 140].map(readBucket);
      ops.undo();
      app.bucketTolerance = 32;
      fill(1, "multiply");
      app.bucketTolerance = 0;
      const multiply = readBucket(70);
      ops.undo();
      app.bucketContiguous = true;
      app.bucketSampleAll = true;
      ops.newLayer("Ink", undefined, { dx: 5, dy: -3 });
      fill(0.5);
      const sampled = [40, 70, 140].map(readBucket);
      ops.undo();
      app.bucketSampleAll = false;
      ops.userSelection(ops.maskSelection(new Uint8Array(35 * 60).fill(255), 35, 60, 20, 20), "Rectangle", "new");
      fill();
      const selected = [10, 40, 70].map(readBucket);
      ops.deselect();
      ops.newLayer("Pattern");
      fill(1, "normal", patternPresets[1]);
      const pattern = new Set(Array.from({ length: 12 }, (_, x) => readBucket(x)[0])).size;
      ops.newLayer("Alpha locked", undefined, { locks: { transparency: true } });
      fill();
      const transparent = readBucket(40);
      ops.newLayer("Locked", undefined, { locks: { pixels: true } });
      return { undo, redo, multiply, transparent, separate, sampled, selected, pattern, locked: fill() };
    });
    assert.deepEqual(checks, { undo: white, redo: red, multiply: [238, 0, 0, 255], transparent: empty, separate: [[238, 238, 238, 255], red],
      sampled: [[255, 0, 0, 128], empty, empty], selected: [empty, red, empty], pattern: 2, locked: false });
    assert.deepEqual(errors, []);
    console.log("Paint Bucket OK");
  } finally {
    await browser.close();
    server.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
