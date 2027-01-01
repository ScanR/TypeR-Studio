// Leaving Free Transform should give the same pixels and history as pressing Apply first.
const assert = require("node:assert/strict");
const { boot } = require("./whats-new-demos/harness");

async function main() {
  process.env.PORT = "0";
  const { browser, server, page } = await boot({ temporary: true, dpr: 1 });
  try {
    page.setDefaultTimeout(5000);
    const cmd = await page.evaluate(() => /Mac/.test(navigator.platform) ? "Meta" : "Control");
    const place = async () => {
      await page.evaluate(() => {
        const { ops, newCanvas } = TypeRPhotoshop;
        ops.newDocument({ name: "test.psd", width: 320, height: 240, resolution: 72, background: "#ffffff" });
        const bitmap = newCanvas(80, 40);
        bitmap.getContext("2d").fillRect(0, 0, 80, 40);
        TypeRApp.beginPlace(bitmap, "sample", "sample.png");
      });
      const width = page.locator('#options input[type="number"]').nth(2);
      await width.fill("50");
      await width.press("Enter");
      await page.locator("#stage").focus();
      await page.keyboard.press("Shift+ArrowRight");
    };
    const read = () => page.evaluate(() => {
      const { app: { doc }, ops } = TypeRPhotoshop;
      const layer = doc.state.layers.find(l => l.name === "sample");
      const box = layer && ops.pixelBox(layer);
      return {
        live: Boolean(doc.liveTransform),
        bounds: box && [box.left, box.top, box.width, box.height],
        opacity: layer?.opacity,
        visible: layer?.visible,
        count: doc.state.layers.length,
        background: doc.state.activeIds[0] === doc.state.layers[0].id,
        history: doc.history.slice(1, doc.historyIndex + 1).map(h => h.name),
      };
    });
    await place();
    await page.keyboard.press("Enter");
    const applied = await read();
    assert.deepEqual(applied.bounds, [150, 110, 40, 20]);
    assert.deepEqual(applied.history, ["Place Embedded"]);

    for (const change of [
      async () => {
        await page.fill("#layer-opacity", "60");
        await page.press("#layer-opacity", "Enter");
      },
      () => page.keyboard.press("6"),
    ]) {
      await place();
      await change();
      assert.deepEqual(await read(), { ...applied, opacity: 0.6, history: ["Place Embedded", "Opacity Change"] });
      await page.keyboard.press(cmd + "+z");
      assert.deepEqual(await read(), applied);
      await page.keyboard.press(cmd + "+z");
      assert.equal((await read()).count, 1);
    }
    for (const button of ["left", "right"]) {
      await place();
      await page.locator(".layer:not(.is-on) .layer__name").click({ button });
      assert.deepEqual(await read(), { ...applied, background: true });
      if (button === "right") await page.keyboard.press("Escape");
    }
    await place();
    await page.locator(".layer.is-on .layer__eye").click();
    assert.deepEqual(await read(), { ...applied, visible: false, history: ["Place Embedded", "Hide Layer"] });

    await place();
    await page.keyboard.press("Alt+[");
    assert.deepEqual(await read(), { ...applied, background: true });

    await place();
    await page.keyboard.press("b");
    assert.deepEqual(await read(), applied);
    await page.keyboard.press("Alt+" + cmd + "+t");
    await page.keyboard.press("ArrowDown");
    await page.fill("#layer-fill", "45");
    await page.press("#layer-fill", "Enter");
    assert.deepEqual(await read(), { ...applied, bounds: [150, 111, 40, 20], history: ["Place Embedded", "Free Transform", "Fill Opacity Change"] });

    await place();
    await page.evaluate(async () => {
      const image = TypeRPhotoshop.newCanvas(16, 16);
      image.getContext("2d").fillRect(0, 0, 16, 16);
      const blob = await new Promise(resolve => image.toBlob(resolve));
      const data = new DataTransfer();
      data.items.add(new File([blob], "next.png", { type: blob.type }));
      document.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data }));
    });
    await page.waitForFunction(() => TypeRPhotoshop.app.doc.state.layers.length === 3);
    assert.deepEqual(await read(), { ...applied, count: 3, live: true, history: ["Place Embedded", "Paste"] });

    await place();
    await page.evaluate(() => TypeRStyles.apply({ name: "test", effects: {}, blending: { blend: "normal", opacity: 60, fill: 100 } }));
    assert.deepEqual(await read(), { ...applied, opacity: 0.6, history: ["Place Embedded", "Apply Style"] });

    await place();
    const recorded = await page.evaluate(() => {
      const action = { name: "test", items: [] };
      TypeRActions.startRecording(action);
      const { app, ops } = TypeRPhotoshop;
      ops.setLayerProps(app.doc.state.activeIds[0], { opacity: 0.6 }, "Opacity Change");
      TypeRActions.stopRecording();
      return action.items.map(step => TypeRActions.stepTitle(step));
    });
    assert.equal(recorded.length, 2, recorded.join(", "));
    assert.deepEqual((await read()).bounds, applied.bounds);

    await place();
    const played = await page.evaluate(async () => {
      const action = { name: "test", items: [TypeRATN.make.setLayer({ opacity: 60 })] };
      return (await TypeRActions.playAction(action)).played;
    });
    assert.equal(played, 1);
    const afterAction = await read();
    assert.deepEqual(afterAction.bounds, applied.bounds);
    assert.equal(afterAction.opacity, 0.6);

    // Rejected edits must leave the oversized frame available for correction.
    await place();
    const width = page.locator('#options input[type="number"]').nth(2);
    await width.fill("40000");
    await width.press("Enter");
    await page.locator("#stage").focus();
    await page.keyboard.press("5");
    assert.equal((await read()).live, true);
    assert.equal((await read()).opacity, 1);
    await page.keyboard.press("Escape");

    for (const cancel of [() => page.keyboard.press("Escape"), () => page.click('#options [aria-label="Cancel"]')]) {
      await place();
      await cancel();
      const state = await read();
      assert.equal(state.count, 1);
      assert.deepEqual(state.history, []);
      assert.equal(state.live, false);
    }
    console.log("Place, Free Transform, layer controls, shortcuts, paste, undo and cancel passed.");
  } finally {
    await browser.close();
    server.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
