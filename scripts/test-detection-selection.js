// node scripts/test-detection-selection.js
const assert = require("node:assert/strict");
const { boot } = require("./whats-new-demos/harness");

async function main() {
  process.env.PORT = "0";
  const { browser, server, page } = await boot({ lang: "fr", w: 1680, profile: "selection-" + process.pid,
    storage: { "typer.web.textmask": JSON.stringify({ chosen: true, engine: "typer" }) } });
  try {
    await page.evaluate(async () => {
      const canvas = Object.assign(document.createElement("canvas"), { width: 640, height: 800 });
      await TypeRPhotoshop.ops.openBlob(new File([await new Promise(r => canvas.toBlob(r))], "test.png"), "test.png");
      TypeRApp.setTool("rectangle");
      TypeRTextMask.detect = async ({ width, height }) => {
        const mask = new Uint8Array(width * height);
        for (let y = 60; y < 100; y++) mask.fill(1, y * width + 60, y * width + 100);
        return { blocks: [{ type: 0, left: 60, top: 60, right: 100, bottom: 100, x: 0, y: 0, w: width, h: height, mask }] };
      };
    });
    await page.keyboard.press("Alt+Shift+d");
    const filters = page.locator("#ctxbar .text-types");
    await filters.waitFor({ timeout: 5000 });
    const width = await page.locator("#ctxbar").evaluate(el => el.offsetWidth);
    assert.ok(width < 750, "Moji bar width " + width);
    await page.evaluate(() => {
      window.pastes = 0;
      const listeners = TypeRPhotoshop.app.panelListeners["com.adobe.PhotoshopJSONCallbackcom.typer.web"];
      listeners.push({ listener(event) {
        if (JSON.parse(event.data.slice(5)).eventID === 1936028772) pastes++;
      } });
    });
    const point = (x, y) => page.evaluate(([x, y]) => {
      const rect = document.getElementById("stage").getBoundingClientRect();
      const [a, b] = TypeRApp.toScreen(x, y);
      return [rect.left + a, rect.top + b];
    }, [x, y]);
    const drag = async (x, y) => {
      await page.mouse.move(...await point(x, y));
      await page.mouse.down();
      await page.mouse.move(...await point(x + 50, y + 50), { steps: 4 });
      await page.mouse.up();
    };
    const selected = () => page.evaluate(() => [80, 325, 525].map(x => TypeRPhotoshop.ops.selectionContains(x, x)));
    await drag(300, 300);
    assert.deepEqual(await selected(), [true, true, false]);
    await page.evaluate(() => TypeRApp.setTool("ellipse"));
    await drag(500, 500);
    assert.deepEqual(await selected(), [true, true, true]);
    const bubbles = filters.locator("input").first();
    await bubbles.uncheck({ timeout: 3000 });
    assert.deepEqual(await selected(), [false, true, true]);
    await bubbles.check();
    await page.keyboard.down("Alt");
    await drag(500, 500);
    await page.keyboard.up("Alt");
    assert.deepEqual(await selected(), [true, true, false]);
    await page.evaluate(() => {
      const { app, ops } = TypeRPhotoshop;
      const part = { left: 500, top: 500, width: 50, height: 50, mask: new Uint8Array(2500).fill(1) };
      const base = app.doc.state.selection;
      ops.quickSelection(null, "add", base, "gesture:quick:test", false);
      ops.quickSelection(part, "add", base, "gesture:quick:test", true);
    });
    await bubbles.uncheck();
    assert.deepEqual(await selected(), [false, true, true]);
    assert.equal(await page.evaluate(() => pastes), 0);
    await page.mouse.click(...await point(510, 735));
    assert.equal(await page.evaluate(() => TypeRPhotoshop.app.doc.state.selection), null);
    await drag(300, 300);
    assert.equal(await page.evaluate(() => TypeRPhotoshop.app.doc.state.selection.source), "ellipse");
    await page.waitForFunction(() => pastes === 1, null, { timeout: 2000 });
    console.log("Moji selection OK, bar width", width);
  } finally {
    await browser.close();
    server.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
