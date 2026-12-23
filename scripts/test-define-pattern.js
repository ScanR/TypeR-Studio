// node scripts/test-define-pattern.js
const assert = require("node:assert/strict");
const { boot } = require("./whats-new-demos/harness");

async function main() {
  process.env.PORT = "0";
  const { browser, server, page } = await boot({ temporary: true, lang: "fr", dpr: 1, w: 1600 });
  try {
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    const cmd = await page.evaluate(() => /Mac/.test(navigator.platform) ? "Meta" : "Control");
    const define = () => page.keyboard.press(cmd + "+Alt+Shift+KeyP");
    const name = page.locator("dialog[open] .modal__body input[type=text]");
    const tiles = page.locator(".library__tile.is-pattern");
    const original = await page.evaluate(() => {
      const { app, ops, newCanvas } = TypeRPhotoshop;
      ops.newDocument({ name: "test.psd", width: 120, height: 100, resolution: 72 });
      for (const [left, color] of [[21, "#f00"], [22, "#00f"]]) {
        const bitmap = newCanvas(1, 4);
        const ctx = bitmap.getContext("2d");
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, 1, 4);
        ops.newLayer(color, undefined, { bitmap, left, top: 30 });
      }
      ops.rectangle(20, 30, 26, 34);
      return app.doc.historyIndex;
    });
    await page.locator(".menu__button").filter({ hasText: /^Édition$/ }).click();
    await page.getByText("Utiliser comme motif…", { exact: true }).filter({ visible: true }).first().click();
    await page.getByText("Nom du motif", { exact: true }).waitFor();
    assert.equal(await page.locator(".pattern-preview").textContent(), "6 × 4 px");
    await page.keyboard.press("Escape");
    await name.waitFor({ state: "hidden" });
    assert.equal(await page.evaluate(async () => (await TypeRLibrary.patterns()).length), 0);
    await define();
    await name.fill("   ");
    await name.press("Enter");
    assert.ok(await name.isVisible());
    await name.fill(" Rayures ");
    await name.press("Enter");
    await tiles.first().waitFor();
    assert.equal(await tiles.first().getAttribute("title"), "Rayures (6 × 4 px)");
    assert.deepEqual(await page.evaluate(() => {
      const { doc } = TypeRPhotoshop.app;
      return [doc.historyIndex, doc.state.selection.bounds.left, doc.state.layers.length];
    }), [original, 20, 3]);

    // A hole in a selection becomes a transparent pixel within the repeat.
    await page.evaluate(() => {
      const mask = new Uint8Array(24).fill(1);
      mask[1] = 0;
      TypeRPhotoshop.ops.selectMask(mask, 6, 4, 20, 30);
    });
    await define();
    await name.fill("Masque");
    await name.press("Enter");
    await tiles.nth(1).waitFor();
    assert.deepEqual(await page.evaluate(async () => {
      const tile = (await TypeRLibrary.patterns()).find(item => item.name === "Masque");
      const image = await createImageBitmap(await tile.png());
      const ctx = TypeRPhotoshop.newCanvas(6, 4).getContext("2d");
      ctx.drawImage(image, 0, 0);
      image.close();
      return [...ctx.getImageData(1, 0, 1, 2).data];
    }), [0, 0, 0, 0, 255, 0, 0, 255]);

    await page.reload();
    await page.waitForFunction(() => window.TypeRApp?.booted);
    const point = await page.evaluate(() => {
      const { ops } = TypeRPhotoshop;
      ops.newDocument({ name: "target.psd", width: 300, height: 200, resolution: 72, background: "#ffffff" });
      TypeRApp.setTool("paintBucket");
      const rect = document.querySelector("#stage").getBoundingClientRect();
      const [x, y] = TypeRApp.toScreen(80, 80);
      return [rect.left + x, rect.top + y];
    });
    const source = page.locator("#options select").filter({ has: page.locator("option", { hasText: "Rayures" }) });
    await source.selectOption({ label: "Rayures" });
    await page.locator("#options i[style*='background']:visible").first().waitFor();
    await page.mouse.click(...point);
    const row = await page.evaluate(() => {
      const { app, paintDoc, newCanvas } = TypeRPhotoshop;
      const ctx = newCanvas(300, 200).getContext("2d");
      paintDoc(app.doc, ctx);
      return [0, 1, 2, 6, 7, 8].map(x => [...ctx.getImageData(x, 20, 1, 1).data]);
    });
    const stripe = [[255, 255, 255, 255], [255, 0, 0, 255], [0, 0, 255, 255]];
    assert.deepEqual(row, stripe.concat(stripe));

    await page.evaluate(() => TypeRPhotoshop.ops.newText(150, 100, "TEST"));
    await page.keyboard.press("Alt+Shift+KeyP");
    const dlg = page.locator(".fxdlg");
    await dlg.getByTitle("Rayures", { exact: true }).click();
    await dlg.getByText("OK", { exact: true }).click();
    await page.evaluate(() => TypeRLibrary.show());
    await tiles.filter({ has: page.locator('img[alt="Rayures"]') }).click();
    await page.locator('#pane-library button[title="Supprimer"]').click();
    await page.waitForFunction(async () => (await TypeRLibrary.patterns()).length === 1);
    const saved = await page.evaluate(async () => {
      const bytes = await TypeRPSD.write(TypeRPhotoshop.app.doc);
      const lib = await TypeRPSD.library();
      const psd = lib.readPsd(bytes, { useImageData: true });
      const tile = psd.patterns[0];
      return [tile.name, tile.bounds.w, tile.bounds.h, [...tile.data.slice(0, 12)]];
    });
    assert.deepEqual(saved, ["Rayures", 6, 4, [0, 0, 0, 0, ...stripe[1], ...stripe[2]]]);
    // Without a selection the repeat covers the full page, including its margins.
    await page.evaluate(() => {
      const { ops } = TypeRPhotoshop;
      ops.newDocument({ name: "page.psd", width: 42, height: 24, resolution: 72, background: "#ffffff" });
      TypeRApp.setTool("move");
    });
    await define();
    assert.equal(await page.locator(".pattern-preview").textContent(), "42 × 24 px");
    await page.keyboard.press("Escape");
    await name.waitFor({ state: "hidden" });
    await page.evaluate(async () => {
      const { ops } = TypeRPhotoshop;
      ops.newDocument({ name: "empty.psd", width: 2200, height: 2200, resolution: 72 });
      await TypeRLibrary.definePattern();
      ops.rectangle(25, 30, 50, 60);
      await TypeRLibrary.definePattern();
    });
    assert.equal(await name.count(), 0);
    assert.deepEqual(errors, []);
    console.log("Define Pattern: menu, shortcut, cancel, mask, reload, bucket, overlay and PSD passed.");
  } finally {
    await browser.close();
    server.close();
  }
}
main().catch(error => { console.error(error); process.exit(1); });
