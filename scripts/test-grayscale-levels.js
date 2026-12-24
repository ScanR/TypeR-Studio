// Levels and Curves layers in a greyscale PSD: Photoshop keeps the grey channel in the second
// record, which is Red in RGB. The page must stay grey, and go back to the file the same way.
//   node scripts/test-grayscale-levels.js [file.psd]
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { boot } = require("./whats-new-demos/harness");

async function main() {
  process.env.PORT = "0";
  const { page, server, browser } = await boot({
    temporary: true,
    storage: { "typer.web.storage": JSON.stringify({ notFirstTime: false, whatsNewSeen: "3.0", checkUpdates: false }) },
  });
  try {
    const file = process.argv[2] ? fs.readFileSync(process.argv[2]).toString("base64") : null;
    const out = await page.evaluate(async (file) => {
      const ag = await TypeRPSD.library();
      const PS = TypeRPhotoshop;
      const grey = (value) => {
        const canvas = PS.newCanvas(32, 32);
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = `rgb(${value},${value},${value})`;
        ctx.fillRect(0, 0, 32, 32);
        return canvas;
      };
      const drawn = (doc) => {
        const canvas = PS.newCanvas(doc.width, doc.height);
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        PS.paintDoc(doc, ctx);
        return ctx.getImageData(0, 0, doc.width, doc.height).data;
      };
      const chroma = (data) => {
        let most = 0;
        for (let i = 0; i < data.length; i += 4) most = Math.max(most, Math.abs(data[i] - data[i + 1]), Math.abs(data[i] - data[i + 2]));
        return most;
      };
      const plain = { shadowInput: 0, highlightInput: 255, shadowOutput: 0, highlightOutput: 255, midtoneInput: 1 };
      const dark = { ...plain, shadowInput: 80 };
      const reverse = [{ input: 0, output: 255 }, { input: 255, output: 0 }];
      const pencil = Array.from({ length: 256 }, (_, i) => 255 - i);
      const open = async (data, name) => PS.ops.openBlob(new File([data], name), name);
      const levelsOf = (psd) => {
        const found = [];
        const walk = (nodes) => nodes.forEach((node) => {
          if (node.adjustment) found.push(node.adjustment);
          if (node.children) walk(node.children);
        });
        walk(psd.children);
        return found;
      };
      const cases = {
        levels: { type: "levels", channels: [plain, dark] },
        curves: { type: "curves", channels: [[], reverse] },
        pencil: { type: "curves", values: [[], pencil] },
        older: { type: "levels", channels: [dark] },
        rgb: { type: "levels", channels: [plain, dark] },
      };
      const results = {};
      for (const [name, adjustment] of Object.entries(cases)) {
        const data = ag.writePsdUint8Array({
          width: 32, height: 32, colorMode: name === "rgb" ? 3 : 1, canvas: grey(64),
          children: [{ name: "Background", canvas: grey(64) }, { name: "Folder", children: [{ name: "Adjustment", adjustment }] }],
        });
        const doc = await open(data, name + ".psd");
        const pixel = Array.from(drawn(doc).slice(0, 3));
        const saved = ag.readPsd(await TypeRPSD.write(doc));
        const again = await TypeRPSD.write(doc);
        const reopened = await open(again, name + "-2.psd");
        results[name] = {
          pixel, mode: saved.colorMode, adjustment: levelsOf(saved)[0],
          reopened: Array.from(drawn(reopened).slice(0, 3)),
        };
      }
      let real = null;
      if (file) {
        const doc = await open(Uint8Array.from(atob(file), (c) => c.charCodeAt(0)), "real.psd");
        const original = ag.readPsd(Uint8Array.from(atob(file), (c) => c.charCodeAt(0)), { skipLayerImageData: true });
        const before = levelsOf(original);
        const pixels = drawn(doc);
        const saved = ag.readPsd(await TypeRPSD.write(doc));
        const composite = original.canvas && original.canvas.getContext("2d").getImageData(0, 0, doc.width, doc.height).data;
        let off = 0;
        if (composite) for (let i = 0; i < pixels.length; i += 4) off += Math.abs(pixels[i] - composite[i]);
        real = { chroma: chroma(pixels), mode: saved.colorMode, before, after: levelsOf(saved), offFromPhotoshop: composite ? off / (pixels.length / 4) : null };
      }
      return { results, real };
    }, file);
    const { levels, curves, pencil, older, rgb } = out.results;
    assert.deepEqual(levels.pixel, [0, 0, 0]);
    assert.deepEqual(curves.pixel, [191, 191, 191]);
    assert.deepEqual(pencil.pixel, [191, 191, 191]);
    assert.deepEqual(older.pixel, [0, 0, 0]);
    assert.deepEqual(rgb.pixel, [0, 64, 64]);
    for (const result of [levels, curves, pencil, older]) {
      assert.equal(result.mode, 1);
      assert.deepEqual(result.reopened, result.pixel);
    }
    assert.equal(levels.adjustment.channels[0].shadowInput, 0);
    assert.equal(levels.adjustment.channels[1].shadowInput, 80);
    assert.equal(older.adjustment.channels[1].shadowInput, 80);
    assert.equal(curves.adjustment.channels[0].length, 0);
    assert.equal(curves.adjustment.channels[1][0].output, 255);
    assert.equal(rgb.adjustment.channels[1].shadowInput, 80);
    if (out.real) {
      console.log(JSON.stringify(out.real));
      assert.equal(out.real.chroma, 0);
      assert.deepEqual(out.real.after, out.real.before);
    }

    // The dialog: no choice of channel on a greyscale page (the other list is the pages it is for)
    for (const [type, colorMode, channels] of [["levels", 1, 1], ["curves", 1, 1], ["levels", 3, 2], ["curves", 3, 2]]) {
      const seen = await page.evaluate(async ([type, colorMode]) => {
        const PS = TypeRPhotoshop;
        const doc = PS.ops.newDocument({ name: "dialog", width: 32, height: 32, resolution: 72, background: "#404040" });
        if (colorMode === 1) PS.ops.convertColorMode(PS.GRAYSCALE);
        TypeRApp.MENUS.flatMap(([, items]) => items).filter(Boolean).flatMap((i) => i.submenu || [i])
          .find((i) => i && i.id === "adjustment:" + type).action();
        await new Promise((resolve) => setTimeout(resolve, 300));
        const dialog = document.querySelector("dialog[open]");
        const found = { channels: dialog.querySelectorAll("select").length, curve: dialog.querySelectorAll(".studio-curve").length };
        const black = dialog.querySelector('input[type="number"]');
        if (type === "levels") { black.value = "80"; black.dispatchEvent(new Event("input", { bubbles: true })); }
        dialog.querySelector("form").requestSubmit();
        await new Promise((resolve) => setTimeout(resolve, 300));
        const layer = PS.app.doc.state.layers.at(-1);
        return { ...found, adjustment: layer.raw && layer.raw.adjustment };
      }, [type, colorMode]);
      console.log(type, colorMode, JSON.stringify(seen));
      assert.equal(seen.curve, type === "curves" ? 1 : 0);
      assert.equal(seen.channels, channels);
      if (type === "levels") assert.equal(seen.adjustment.channels[0].shadowInput, 80);
    }
    console.log("Greyscale Levels and Curves OK");
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
