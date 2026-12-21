// node scripts/test-flux-queue.js
// A silent local engine must not block Gemini or keep the tray busy after Stop.
const assert = require("node:assert/strict");
const { boot } = require("./whats-new-demos/harness");

async function main() {
  process.env.PORT = "0";
  const { browser, server, page } = await boot({ profile: "flux-queue-" + process.pid });
  try {
    page.setDefaultTimeout(10000);
    await page.addInitScript(() => {
      if (window !== window.top) return;
      localStorage.setItem("typer.web.generative", JSON.stringify({ service: "local", models: { local: "flux3-klein" } }));
      window.localCalls = [];
      window.stopped = [];
      window.TypeRDesktop = {
        localAI: {
          onProgress(fn) { window.progress = fn; },
          status: async () => ({ available: true, models: { "flux3-klein": { installed: true } } }),
          generate(id) {
            localCalls.push(id);
            progress({ id, phase: "start" });
            progress({ id, phase: "step", step: 4, total: 8 });
            return new Promise(() => {});
          },
          cancel(id) { stopped.push(id); },
        },
        gemini: {
          onState() {}, status: async () => ({ connected: true }),
          generate: async (id, { image, model }) => {
            (window.modelsAsked ||= []).push(model);
            return model === "nano-banana-pro" ? { ok: false, kind: "promodel" } : { ok: true, reduced: true, value: image };
          },
        },
      };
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
      for (let i = 0; i < 4; i++) {
        if (i) await TypeRApp.goToPage(i);
        if (i === 3) TypeRGenerative.save({ ...TypeRGenerative.load(), service: "gemini" });
        TypeRPhotoshop.ops.rectangle(70, 70, 150, 150, "new");
        await TypeRApp.touchDetection.remove();
      }
    });
    await page.waitForFunction(() => document.querySelector(".gentray__job.is-done")?.innerText.includes("lower-resolution"));
    const active = page.locator(".gentray__job.is-drawing");
    assert.equal(await active.count(), 1);
    assert.equal(await page.locator(".gentray__job.is-waiting").count(), 2);
    assert.match(await active.innerText(), /4\/8/);
    assert.equal(await active.locator(".gentray__bar i").evaluate(i => i.style.width), "45%");
    assert.deepEqual(await page.evaluate(() => localCalls), ["flux-1"]);
    await active.getByRole("button", { name: "Stop" }).click();
    await page.waitForFunction(() => localCalls.length === 2);
    assert.deepEqual(await page.evaluate(() => stopped), ["flux-1"]);
    assert.equal(await page.locator(".gentray__job.is-waiting").count(), 1);
    // Cancel a returned image while another action keeps the layer from landing.
    const layers = await page.evaluate(async () => {
      const { app, ops } = TypeRPhotoshop;
      const before = app.doc.state.layers.length;
      ops.rectangle(180, 80, 260, 160, "new");
      await TypeRApp.touchDetection.remove();
      document.getElementById("modal").show();
      return before;
    });
    const settling = page.locator(".gentray__job.is-settling");
    await settling.getByRole("button", { name: "Stop" }).click();
    await settling.waitFor({ state: "detached" });
    assert.equal(await page.evaluate(() => {
      document.getElementById("modal").close();
      return TypeRPhotoshop.app.doc.state.layers.length;
    }), layers);
    const selectGemini = model => page.evaluate(model => {
      const settings = TypeRGenerative.load();
      settings.models.gemini = model;
      TypeRGenerative.save(settings);
    }, model);
    await selectGemini("nano-banana-pro");
    await page.evaluate(async () => {
      TypeRPhotoshop.ops.rectangle(180, 80, 260, 160, "new");
      await TypeRApp.touchDetection.remove();
    });
    const failed = page.locator(".gentray__job.is-failed");
    await failed.getByRole("button", { name: "Generative Fill settings" }).waitFor();
    await selectGemini("nano-banana");
    await failed.getByRole("button", { name: "Try again" }).click();
    await page.waitForFunction(() => modelsAsked.length === 4);
    assert.deepEqual(await page.evaluate(() => modelsAsked.slice(-2)), ["nano-banana-pro", "nano-banana"]);
    await page.waitForFunction(count => TypeRPhotoshop.app.doc.state.layers.length > count, layers);
    console.log("FLUX queue OK: live progress, concurrent Gemini, Stop without acknowledgement and before placement, Pro retry");
  } finally {
    await browser.close();
    server.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
