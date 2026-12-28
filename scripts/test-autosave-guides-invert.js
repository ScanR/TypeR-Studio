// Automatic saving, guides pulled out of the rulers, and Invert on pixels and placed pictures.
const assert = require("node:assert/strict");
const { boot, sleep } = require("./whats-new-demos/harness");
process.env.PORT ||= "0";

async function main() {
  const { page, server, browser } = await boot({ temporary: true, dpr: 1, storage: {
    "typer.web.storage": JSON.stringify({ notFirstTime: false, whatsNewSeen: "3.0", checkUpdates: false }),
    // 1.2 seconds
    "typer.web.settings": JSON.stringify({ autoSave: 0.02 }),
  } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    const saved = await page.evaluate(async () => {
      const { app, ops, isDirty } = TypeRPhotoshop;
      const wait = async (test) => { for (let i = 0; i < 100 && !test(); i++) await new Promise((done) => setTimeout(done, 100)); return Boolean(test()); };
      const folder = await navigator.storage.getDirectory();
      const handle = await folder.getFileHandle("auto.psd", { create: true });
      ops.newDocument({ name: "auto.psd", width: 300, height: 240, resolution: 72, background: "#ffffff" });
      const doc = app.doc;
      const writer = await handle.createWritable();
      await writer.write(await TypeRPSD.write(doc));
      await writer.close();
      doc.handle = handle;
      ops.fileWritten(doc, await handle.getFile());
      ops.newText(150, 100, "Kept");
      const dirty = isDirty(doc);
      const clean = await wait(() => !isDirty(doc));
      const read = await TypeRPSD.read(await (await handle.getFile()).arrayBuffer(), "auto.psd");
      // Changed by another app meanwhile: left alone, without a question
      const other = await handle.createWritable();
      await other.write("someone else's");
      await other.close();
      ops.newText(150, 160, "Mine");
      await new Promise((done) => setTimeout(done, 3000));
      const theirs = await (await handle.getFile()).text();
      return { dirty, clean, text: read.layers.at(-1).params.layerText.textKey, theirs, stillDirty: isDirty(doc), asked: Boolean(document.querySelector("dialog[open]")) };
    });
    assert.deepEqual(saved, { dirty: true, clean: true, text: "Kept", theirs: "someone else's", stillDirty: true, asked: false });
    console.log("Automatic saving OK");

    await page.evaluate(() => {
      TypeRPhotoshop.ops.newDocument({ name: "guides", width: 600, height: 600, resolution: 72, background: "#204060" });
      window.item = (label) => TypeRApp.MENUS.flatMap(([, items]) => items).filter(Boolean).find((one) => one.label === label);
      window.guides = () => (TypeRPhotoshop.app.doc.state.guides?.guides || []).map((g) => [g.direction, g.location]);
      item("Rulers").action();
    });
    await sleep(300);
    const at = await page.evaluate(() => {
      const r = document.getElementById("stage").getBoundingClientRect();
      const v = TypeRPhotoshop.app.doc.view;
      return { left: r.left, top: r.top, x: v.x, y: v.y, zoom: v.zoom };
    });
    const X = (x) => at.left + at.x + x * at.zoom;
    const Y = (y) => at.top + at.y + y * at.zoom;
    const drag = async (from, to, before) => {
      await page.mouse.move(...from);
      await page.mouse.down();
      await page.mouse.move((from[0] + to[0]) / 2, (from[1] + to[1]) / 2);
      await page.mouse.move(...to);
      if (before) await before();
      await page.mouse.up();
      return page.evaluate(() => guides());
    };
    const near = (list, wanted) => {
      assert.equal(list.length, wanted.length, JSON.stringify(list));
      list.forEach(([direction, location], i) => {
        assert.equal(direction, wanted[i][0]);
        assert.ok(Math.abs(location - wanted[i][1]) <= 2, JSON.stringify(list));
      });
    };
    // With a painting tool in hand: the ruler still gives its guide, and nothing is painted
    await page.keyboard.press("b");
    const layers = await page.evaluate(() => TypeRPhotoshop.app.doc.state.layers.length);
    near(await drag([at.left + 8, Y(300)], [X(200), Y(300)], () => (process.env.SHOT ? page.screenshot({ path: process.env.SHOT }) : null)), [["vertical", 200]]);
    near(await drag([X(300), at.top + 8], [X(300), Y(150)]), [["vertical", 200], ["horizontal", 150]]);
    near(await drag([at.left + 8, Y(300)], [X(400), Y(300)], () => page.keyboard.press("Escape")), [["vertical", 200], ["horizontal", 150]]);
    assert.equal(await page.evaluate(() => TypeRPhotoshop.app.doc.state.layers.length), layers);
    await page.keyboard.press("v");
    near(await drag([X(200), Y(400)], [X(320), Y(400)]), [["horizontal", 150], ["vertical", 320]]);
    near(await drag([X(320), Y(400)], [at.left + 8, Y(400)]), [["horizontal", 150]]);
    assert.equal(await page.evaluate(() => { TypeRPhotoshop.ops.undo(); return guides().length; }), 2);
    console.log("Guides OK");

    const inverted = await page.evaluate(async () => {
      const PS = TypeRPhotoshop, { ops, app } = PS;
      const doc = ops.newDocument({ name: "invert", width: 60, height: 60, resolution: 72, background: "#204060" }) || app.doc;
      const pixel = (x, y) => Array.from(PS.pagePixels(app.doc).slice((y * 60 + x) * 4, (y * 60 + x) * 4 + 3));
      item("Invert").action();
      const background = pixel(5, 5);
      const canvas = PS.newCanvas(20, 20);
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#ff0000";
      ctx.fillRect(0, 0, 20, 20);
      const layer = PS.newRaster("Title", { bitmap: canvas, left: 20, top: 20, embedded: new Uint8Array([1]) });
      PS.commitEdit(app.doc, "Place", { layers: [...app.doc.state.layers, layer], activeIds: [layer.id] });
      item("Invert").action();
      const placed = pixel(30, 30), around = pixel(5, 5), count = app.doc.state.layers.length;
      item("Invert").action();
      return { background, placed, around, count, back: pixel(30, 30), after: app.doc.state.layers.length, active: app.doc.state.activeIds[0] === layer.id };
    });
    assert.deepEqual(inverted, { background: [223, 191, 159], placed: [0, 255, 255], around: [223, 191, 159], count: 3, back: [255, 0, 0], after: 2, active: true });
    console.log("Invert OK");
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    server.close();
  }
}
main().catch((error) => { console.error(error); process.exit(1); });
