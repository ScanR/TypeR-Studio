"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { launch, workspace } = require("./driver.cjs");
const { PANEL } = require("../../../scripts/test-double-bubble.js");
const { checkWand } = require("../../../scripts/test-wand-marquee.js");

test("Magic Wand click and drag with and without Click paste", async (t) => {
  const work = workspace();
  const app = await launch({ ...work, options: { w: 1280, h: 800, lang: "fr" } });
  t.after(async () => { try { await app.close(); } finally { work.remove(); } });
  await require("./dom.cjs")(app);
  await app.evaluate((panel) => localStorage.setItem("typer.web.storage", panel), PANEL);
  await app.reload();
  await checkWand(app);
  await app.reload();
  assert.equal(await app.evaluate(() => TypeRPhotoshop.app.wandShape), "ellipse");
});
