// The "star on GitHub" note (web/feedback.js): when it comes, when it doesn't, and what its
// buttons keep. Opens nothing outside.
//
//   node scripts/test-star-note.js [screenshot.png]
const assert = require("node:assert/strict");
const { boot } = require("./whats-new-demos/harness");

const DAY = 86400000;
const STORE = "typer.web.feedback";

async function run(state, check, lang) {
  process.env.PORT = "0";
  const { page, server, browser } = await boot({ temporary: true, dpr: 1, lang });
  try {
    await page.clock.install();
    await page.evaluate(([key, value]) => localStorage.setItem(key, JSON.stringify(value)), [STORE, { first: 1, asks: 0, welcome: "skip", last: "x", ...state }]);
    await page.reload();
    await page.waitForFunction(() => window.TypeRApp && window.TypeRApp.booted);
    await page.evaluate(() => {
      window.opened = [];
      window.open = (url) => { window.opened.push(url); return null; };
    });
    const note = page.locator("#star-note");
    await page.clock.runFor(60 * 1000);
    assert.equal(await note.count(), 0, "not before the session has lasted");
    await page.clock.runFor(60 * 1000);
    await check({ page, note, kept: () => page.evaluate((key) => JSON.parse(localStorage.getItem(key)), STORE) });
  } finally {
    await browser.close();
    server.close();
  }
}
const never = (why) => async ({ note }) => assert.equal(await note.count(), 0, why);

(async () => {
  await run({ days: 2 }, async ({ page, note, kept }) => {
    assert.equal(await note.count(), 1, "the third day");
    if (process.argv[2]) await page.screenshot({ path: process.argv[2] });
    // An update's note takes its place, then gives it back
    await page.evaluate(() => { const update = document.createElement("div"); update.id = "update-note"; document.body.append(update); });
    assert.equal(await note.isVisible(), false);
    await page.evaluate(() => document.getElementById("update-note").remove());
    assert.equal(await note.isVisible(), true);
    await note.locator(".btn--main").click();
    assert.equal(await note.count(), 0);
    assert.deepEqual(await page.evaluate(() => window.opened), ["https://github.com/ScanR/TypeR-Studio"]);
    assert.ok((await kept()).starred);
  });
  await run({ days: 9, sent: 1, starAsks: 1, starAskedAt: Date.now() - 31 * DAY }, async ({ note, kept }) => {
    assert.equal(await note.count(), 1, "once more a month later");
    await note.locator(".btn:not(.btn--main)").click();
    assert.equal(await note.count(), 0);
    const state = await kept();
    assert.equal(state.starAsks, 2);
    assert.ok(!state.starred);
  }, "ar");
  await run({ days: 1 }, never("the second day"));
  await run({ days: 9, sent: 1, starAsks: 1, starAskedAt: Date.now() - 5 * DAY }, never("soon after Not Now"));
  await run({ days: 9, sent: 1, starAsks: 2, starAskedAt: 1 }, never("a third time"));
  await run({ days: 9, sent: 1, starred: 1 }, never("GitHub already opened"));
  await run({ days: 9, sent: 1, rating: 2 }, never("a low rating"));
  await run({ days: 9 }, never("a session with the feedback question"));
  await run({ days: 0 }, async ({ page, kept }) => {
    const label = await page.evaluate(() => {
      const item = window.TypeRApp.MENUS.find(([name]) => name === "Help")[1].find((entry) => entry && entry.label === "Star on GitHub");
      item.action();
      return window.opened[0];
    });
    assert.equal(label, "https://github.com/ScanR/TypeR-Studio");
    assert.ok((await kept()).starred, "Help counts too");
  });
  console.log("star note: ok");
})().catch((error) => { console.error(error); process.exitCode = 1; });
