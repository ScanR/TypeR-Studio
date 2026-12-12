// Run with desktop dependencies installed and CHROME pointing to Chrome.
const assert = require("node:assert/strict");
const { boot } = require("./whats-new-demos/harness");

(async () => {
  const { page, browser, server } = await boot({ profile: "library-" + process.pid, dpr: 1 });
  try {
    const formats = await page.evaluate(async () => {
      const { ops, newCanvas } = TypeRPhotoshop;
      ops.newDocument({ name: "test", width: 640, height: 480, resolution: 72, background: "transparent" });
      TypeRLibrary.show();
      const canvas = newCanvas(80, 60);
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "rgba(255,0,0,.5)";
      ctx.fillRect(0, 0, 80, 60);
      const files = [];
      for (const ext of ["jpeg", "webp", "png"]) {
        const blob = await new Promise((ok) => canvas.toBlob(ok, "image/" + ext));
        files.push(new File([blob], "mark." + ext, { type: blob.type }));
      }
      await TypeRLibrary.importFiles(files);
      return files.map((file) => TypeRLibrary.takes(file.name));
    });
    assert.deepEqual(formats, [false, false, false]);
    const tiles = page.locator(".library__tile");
    assert.equal(await tiles.count(), 3);
    await tiles.last().dblclick();
    await page.waitForFunction(() => TypeRPhotoshop.app.doc.state.layers.at(-1).name === "mark");
    await page.keyboard.press("Enter");
    const placed = await page.evaluate(() => {
      const { app, newCanvas, paintDoc } = TypeRPhotoshop;
      const ctx = newCanvas(640, 480).getContext("2d");
      paintDoc(app.doc, ctx);
      return [...ctx.getImageData(320, 240, 1, 1).data];
    });
    assert.deepEqual(placed, [255, 0, 0, 128]);
    await page.getByTitle("Add Layers or Selection to Library").click();
    await tiles.nth(3).waitFor();
    assert.match(await tiles.last().getAttribute("title"), /80 × 60/);
    await page.evaluate(() => TypeRPhotoshop.ops.selectMask(new Uint8Array(400).fill(1), 20, 20, 310, 230, "test"));
    await page.getByTitle("Add Layers or Selection to Library").click();
    await tiles.nth(4).waitFor();
    assert.match(await tiles.last().getAttribute("title"), /20 × 20/);
    await page.locator(".library__search").fill("selection");
    assert.equal(await tiles.count(), 1);
    await tiles.first().click({ button: "right" });
    await page.getByText("Rename", { exact: true }).last().click();
    await page.locator(".library__search:visible").fill("Watermark");
    await page.keyboard.press("Enter");
    await page.evaluate(() => TypeRPhotoshop.ops.newDocument({ name: "larger", width: 1280, height: 960, resolution: 72 }));
    await tiles.last().dblclick();
    await page.waitForFunction(() => TypeRPhotoshop.app.doc.state.layers.at(-1).name === "Watermark");
    await page.keyboard.press("Enter");
    assert.deepEqual(await page.evaluate(() => {
      const { app, newCanvas, paintDoc, alphaBounds } = TypeRPhotoshop;
      const canvas = newCanvas(1280, 960);
      paintDoc(app.doc, canvas.getContext("2d"));
      return alphaBounds(canvas);
    }), { left: 620, top: 460, right: 660, bottom: 500 });
    console.log("Library OK");
  } finally {
    await browser.close();
    server.close();
  }
})().catch((error) => { console.error(error); process.exit(1); });
