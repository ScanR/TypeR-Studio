// A display language or font refresh invalidates every cached text
// layout. Reproduce a dense chapter without allocating hundreds of MiB.
const fs = require("node:fs");
const path = require("node:path");
const { boot } = require("./whats-new-demos/harness");

async function main() {
  process.env.PORT = "0";
  const { browser, server, page } = await boot({ temporary: true });
  const errors = [];
  page.on("pageerror", e => errors.push(e));
  try {
    const engine = fs.readFileSync(path.join(__dirname, "../web/photoshop.js"), "utf8")
      .replace("const TEXT_BUDGET =", "let TEXT_BUDGET =")
      .replace("textKept.add(item);", "$& if (!item.unblended) window.letterCount++;")
      .replace("let textBytes = 0;", `$&
        window.letterCache = {
          bytes: () => textBytes,
          room: bytes => { TEXT_BUDGET = Math.ceil(bytes / 2); trimTexts(); },
          refresh: () => Fonts.refresh()
        };`);
    await page.route("**/web/photoshop.js", route => route.fulfill({ contentType: "application/javascript", body: engine }));
    await page.reload();
    await page.waitForFunction(() => window.TypeRApp?.booted);
    await page.evaluate(async () => {
      const PS = TypeRPhotoshop, { ops } = PS;
      const width = 1200, height = 1200, count = 36;
      const doc = ops.newDocument({ name: "Captions", width, height, resolution: 72, background: "#ffffff" });
      const lines = Array.from({ length: count }, (_, i) =>
        ops.newText(180 + 400 * (i % 3), 80 + 92 * Math.floor(i / 3), "Case " + (i + 10) + " !"));
      await document.fonts.ready;
      const ctx = PS.newCanvas(width, height).getContext("2d", { willReadFrequently: true });
      const cache = window.letterCache;
      const frame = () => {
        window.letterCount = 0;
        PS.paintDoc(doc, ctx);
        return new Uint32Array(ctx.getImageData(0, 0, width, height).data.buffer);
      };
      const same = (name, left, right) => {
        for (let i = 0; i < left.length; i++) if (left[i] !== right[i]) throw Error(name + " differs at pixel " + i);
      };
      const original = frame();
      const demand = cache.bytes();
      if (!demand) throw Error("No caption surfaces");
      // A stale generation must not take up the allowance for visible letters.
      cache.room(demand * 1.15);
      cache.refresh();
      const refreshed = frame();
      same("refreshed", original, refreshed);
      same("repeat", refreshed, frame());
      if (window.letterCount) throw Error("Rasterized " + window.letterCount + " unchanged captions after a font refresh");
      // Even if only a fraction of the letters fit, the next full paint
      // must not evict each caption just before its turn.
      const limit = Math.ceil(demand * 0.30);
      cache.room(limit);
      for (let i = 0; i < 3; i++) {
        same("limited", original, frame());
        if (window.letterCount >= count) throw Error("Redrew every caption under pressure");
        if (cache.bytes() > limit + 1) throw Error("Caption cache exceeded its limit");
      }
      ops.setText(lines[10].id, "Revised");
      const changed = frame();
      if (changed.every((pixel, i) => original[i] === pixel)) throw Error("Caption did not change");
      ops.undo();
      same("undo", original, frame());
      ops.redo();
      same("redo", changed, frame());
    });
    if (errors.length) throw errors[0];
    console.log("Dense caption reuse, font refresh and undo under a tight bitmap budget OK");
  } finally {
    await browser.close();
    server.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
