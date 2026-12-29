// The same pointer gestures in Chromium and the Rust app, with the real TypeR panel.
const assert = require("node:assert/strict");
const { PANEL } = require("./test-double-bubble");

async function checkWand(page) {
  await page.waitForFunction(() => document.getElementById("panel-frame").contentDocument?.querySelector('[data-tour="mode-pasteOnClick"][aria-pressed="true"]'));
  await page.evaluate(() => {
    TypeRPhotoshop.ops.newDocument({ name: "Wand", width: 800, height: 600, resolution: 72, background: "#ffffff" });
    TypeRApp.setTool("wand");
    TypeRPhotoshop.app.marqueeStyle = "size";
  });
  const button = async (label) => '#options button[aria-label="' + await page.evaluate((s) => TypeRApp.T(s), label) + '"]';
  const rectangle = await button("Rectangular Marquee");
  const ellipse = await button("Elliptical Marquee");
  const pressed = (selector) => page.evaluate((s) => document.querySelector(s)?.getAttribute("aria-pressed"), selector);
  assert.equal(await pressed(rectangle), "true");
  const at = (x, y) => page.evaluate(([x, y]) => {
    const { view } = TypeRPhotoshop.app.doc;
    const rect = document.getElementById("stage").getBoundingClientRect();
    return [rect.left + view.x + x * view.zoom, rect.top + view.y + y * view.zoom];
  }, [x, y]);
  const draw = async (x, y, endX, endY) => {
    await page.mouse.move(...await at(x, y));
    await page.mouse.down();
    await page.mouse.move(...await at(endX, endY), { steps: 4 });
    return page.evaluate(() => document.getElementById("drag").getAttribute("d"));
  };
  const lines = () => page.evaluate(() => TypeRPhotoshop.app.doc.state.layers.filter((l) => l.kind === "text").map((l) => l.params.layerText.textKey).sort());
  const selection = () => page.evaluate(() => TypeRPhotoshop.app.doc.state.selection?.source || null);
  const deselect = () => page.evaluate(() => { TypeRPhotoshop.ops.deselect(); });

  assert.match(await draw(80, 80, 320, 220), /H.*V/);
  assert.deepEqual(await lines(), []);
  await page.mouse.up();
  await page.waitForFunction(() => TypeRPhotoshop.app.doc.state.layers.some((l) => l.kind === "text") && !TypeRPhotoshop.app.doc.state.selection);
  assert.deepEqual(await lines(), ["ONE"]);
  await page.click(ellipse);
  assert.equal(await pressed(ellipse), "true");
  assert.equal(await pressed(rectangle), "false");
  assert.match(await draw(700, 500, 400, 300), /A.*A/);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  assert.equal(await selection(), null);
  assert.deepEqual(await lines(), ["ONE"]);
  await draw(700, 500, 400, 300);
  await page.mouse.up();
  await page.waitForFunction(() => TypeRPhotoshop.app.doc.state.layers.filter((l) => l.kind === "text").length >= 2 && !TypeRPhotoshop.app.doc.state.selection);
  assert.deepEqual(await lines(), ["ONE", "TWO"]);

  await page.evaluate(() => document.getElementById("panel-frame").contentDocument.querySelector('[data-tour="mode-pasteOnClick"]').click());
  await page.waitForFunction(() => document.getElementById("panel-frame").contentDocument.querySelector('[data-tour="mode-pasteOnClick"]').getAttribute("aria-pressed") === "false");
  await draw(100, 100, 400, 300);
  await page.mouse.up();
  assert.equal(await selection(), "ellipse");
  const inside = (x, y) => page.evaluate(([x, y]) => !!TypeRPhotoshop.ops.selectionContains(x, y), [x, y]);
  assert.ok(await inside(250, 200));
  assert.ok(!await inside(110, 110));
  await page.click(rectangle);
  await page.keyboard.down("Shift");
  await draw(450, 200, 700, 350);
  await page.mouse.up();
  await page.keyboard.up("Shift");
  assert.ok(await inside(250, 200) && await inside(460, 210));
  await deselect();
  await draw(100, 100, 400, 300);
  await page.mouse.up();
  assert.equal(await selection(), "rectangle");
  assert.ok(await inside(110, 110) && await inside(390, 290));
  await deselect();
  await page.click(ellipse);
  await page.mouse.click(...await at(60, 60));
  assert.equal(await selection(), "wand");
  assert.deepEqual(await lines(), ["ONE", "TWO"]);
  assert.equal(await page.evaluate(() => TypeRPhotoshop.app.tool), "wand");
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("typer.web.wand")).wandShape), "ellipse");
}

async function main() {
  process.env.PORT = "0";
  const { boot } = require("./whats-new-demos/harness");
  const { browser, server, page } = await boot({ temporary: true, storage: { "typer.web.storage": PANEL } });
  try {
    page.setDefaultTimeout(6000);
    await checkWand(page);
    console.log("Magic Wand click, drag, cancellation and Click paste passed");
  } finally {
    await browser.close();
    server.close();
  }
}

module.exports = { checkWand };
if (require.main === module) main().catch((error) => { console.error(error); process.exitCode = 1; });
