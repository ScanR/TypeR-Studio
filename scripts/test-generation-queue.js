// node scripts/test-generation-queue.js
const assert = require("node:assert/strict");
const { boot } = require("./whats-new-demos/harness");

async function main() {
  process.env.PORT = "0";
  const { browser, server, page } = await boot({ profile: "queue-" + process.pid,
    storage: { "typer.web.generative": JSON.stringify({ service: "google", oneGeneration: true, matchTones: false }) } });
  try {
    page.setDefaultTimeout(5000);
    await page.evaluate(async () => {
      const canvas = Object.assign(document.createElement("canvas"), { width: 360, height: 480 });
      const ctx = canvas.getContext("2d");
      for (let x = 0; x < canvas.width; x++) {
        ctx.fillStyle = x % 2 ? "#111" : "#aaa";
        ctx.fillRect(x, 0, 1, canvas.height);
      }
      const blob = await new Promise(resolve => canvas.toBlob(resolve));
      const png = name => new File([blob], name, { type: blob.type });
      const { ops, app } = TypeRPhotoshop;
      await ops.openBlob(png("source.png"), "source.png");
      const folder = await navigator.storage.getDirectory();
      const handle = await folder.getFileHandle("02.psd", { create: true });
      const writer = await handle.createWritable();
      await writer.write(await TypeRPSD.write(app.doc));
      await writer.close();
      ops.closeDoc(app.doc);
      await TypeRApp.openChapter([png("01.png"), { file: await handle.getFile(), handle }, png("03.png")]);
      window.calls = [];
      TypeRGenerative.ready = () => true;
      TypeRGenerative.generate = ({ canvas, signal }) => new Promise(resolve => {
        calls.push({ signal, finish: () => resolve(canvas) });
      });
      window.removeArea = async () => {
        TypeRPhotoshop.ops.rectangle(70, 70, 150, 150, "new");
        await TypeRApp.touchDetection.remove();
      };
      await removeArea();
    });
    await page.waitForFunction(() => calls.length === 1);
    await page.evaluate(async () => {
      await TypeRApp.goToPage(1);
      TypeRPhotoshop.ops.newText(200, 300, "Before generation");
      await removeArea();
      await TypeRApp.goToPage(2);
    });
    const pages = () => page.evaluate(() => TypeRApp.chapter().pages.map(({ doc }) =>
      doc ? doc.state.layers.filter(layer => layer.paint?.some(op => op.t === "patch")).length : null));
    assert.deepEqual(await pages(), [0, 0, 0]);
    assert.deepEqual(await page.evaluate(() => calls.map(call => call.signal.aborted)), [false]);
    await page.locator(".gentray__job.is-waiting").waitFor();
    await page.evaluate(() => calls[0].finish());
    await page.waitForFunction(() => calls.length === 2);
    assert.deepEqual(await pages(), [1, 0, 0]);
    await page.evaluate(() => calls[1].finish());
    await page.waitForFunction(() => document.querySelectorAll(".gentray__job.is-done").length === 2);
    await page.waitForFunction(() => !TypeRApp.chapter().pages[1].doc);
    assert.deepEqual(await pages(), [1, null, 0]);
    assert.equal(await page.evaluate(() => TypeRApp.chapter().at), 2);
    await page.evaluate(() => TypeRApp.goToPage(1));
    const layers = await page.evaluate(() => TypeRPhotoshop.app.doc.state.layers.map(layer => layer.name));
    assert.ok(layers.includes("Before generation") && layers.includes("Text removed"), layers.join(", "));
    console.log("Generation queue OK: third page stayed active, background PSD reopened with both changes");
  } finally {
    await browser.close();
    server.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
