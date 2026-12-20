// node scripts/test-gemini-parallel.js
const assert = require("node:assert/strict");
const { boot } = require("./whats-new-demos/harness");

async function main() {
  process.env.PORT = "0";
  const { browser, server, page } = await boot({ profile: "parallel-" + process.pid });
  try {
    page.setDefaultTimeout(8000);
    await page.addInitScript(() => {
      if (window !== window.top) return;
      localStorage.setItem("typer.web.textmask", JSON.stringify({ chosen: true, engine: "typer" }));
      localStorage.setItem("typer.web.generative", JSON.stringify({ service: "gemini", matchTones: false }));
      window.calls = [];
      window.TypeRDesktop = { gemini: {
        maxConcurrent: 2, status: async () => ({ connected: true }), onState() {},
        generate(id, { image }) {
          return new Promise(resolve => calls.push({ id, finish: () => resolve({ ok: true, value: image }), resolve }));
        },
        cancel(id) { calls.find(call => call.id === id).resolve({ ok: false, kind: "cancelled" }); },
      } };
    });
    await page.reload();
    await page.waitForFunction(() => window.TypeRApp?.booted);
    await page.evaluate(async () => {
      const canvas = Object.assign(document.createElement("canvas"), { width: 360, height: 480 });
      const ctx = canvas.getContext("2d");
      for (let x = 0; x < canvas.width; x++) {
        ctx.fillStyle = x % 2 ? "#111" : "#aaa";
        ctx.fillRect(x, 0, 1, canvas.height);
      }
      const blob = await new Promise(resolve => canvas.toBlob(resolve));
      await TypeRApp.openChapter([0,1,2,3].map(i => new File([blob], i + ".png", { type: blob.type })));
      TypeRTextMask.detect = async ({ width, height }) => {
        const mask = new Uint8Array(width * height);
        for (let y = 70; y < 150; y++) mask.fill(1, y * width + 70, y * width + 150);
        return { mask };
      };
      TypeRApp.startTextBatch();
    });
    const modal = page.locator("dialog.modal--tbatch");
    await modal.getByRole("button", { name: /Add the Chapter/ }).click();
    await modal.locator(".tbatch__page input").first().uncheck();
    await modal.getByRole("button", { name: "Start Now" }).click();
    await page.waitForFunction(() => calls.length === 2);
    const layers = () => page.evaluate(() => TypeRApp.chapter().pages.map(({doc}) =>
      doc ? doc.state.layers.filter(l => l.paint?.some(op => op.t === "patch")).length : null));
    assert.deepEqual(await layers(), [0, 0, 0, null]);
    await page.evaluate(() => calls[1].finish());
    await page.waitForFunction(() => calls.length === 3);
    assert.deepEqual(await layers(), [0, 0, 1, 0]);
    assert.equal(await page.evaluate(() => new Set(calls.map(c => c.id)).size), 3);
    await page.locator(".gentray__job.is-drawing").first().getByRole("button", { name: "Stop" }).click();
    await page.waitForFunction(() => document.querySelectorAll(".gentray__job.is-drawing").length === 1);
    await page.evaluate(() => calls[2].finish());
    await page.waitForFunction(() => document.querySelectorAll(".gentray__job.is-done").length === 2);
    const result = await layers();
    assert.deepEqual(result.slice(2), [1, 1]);
    assert.ok(!result[1]);
    assert.equal(await page.evaluate(() => TypeRApp.chapter().at), 0);
    console.log("Gemini parallel OK: two active, reverse completion, third starts, isolated cancellation");
  } finally {
    await browser.close();
    server.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
