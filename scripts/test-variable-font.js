// node scripts/test-variable-font.js /path/to/Oswald[wght].ttf
// Simulate Windows listing named instances backed by the same variable file.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { boot } = require("./whats-new-demos/harness");

async function main() {
  const bytes = fs.readFileSync(process.argv[2]).toString("base64");
  process.env.PORT = "0";
  const { browser, server, page } = await boot({ temporary: true });
  try {
    const results = await page.evaluate(async (base64) => {
      const file = new Blob([Uint8Array.from(atob(base64), (ch) => ch.charCodeAt(0))]);
      const styles = ["ExtraLight", "Regular", "Bold"];
      const fonts = styles.map((style) => ({
        family: "TestOswald", style, fullName: "TestOswald " + style,
        postscriptName: "TestOswald-" + style, blob: async () => file,
      }));
      window.queryLocalFonts = async () => fonts;
      const F = TypeRFonts;
      const { ops, cssFont, app } = TypeRPhotoshop;
      await F.useInstalled();
      const c = document.createElement("canvas");
      c.width = 900;
      c.height = 600;
      const g = c.getContext("2d");
      g.fillStyle = "black";
      g.fillRect(0, 0, c.width, c.height);
      g.fillStyle = "white";
      g.fillRect(150, 180, 600, 240);
      const blob = await new Promise((done) => c.toBlob(done));
      await ops.openBlob(new File([blob], "page.png"), "page.png");
      const layer = ops.newText(450, 315, "Oswald");
      const rows = [];
      for (const { postscriptName: ps, style } of fonts) {
        const patch = { fontPostScriptName: ps, fontName: "TestOswald", fontStyleName: style, size: 80, impliedFontSize: 80 };
        ops.setTextStyle([layer.id], patch);
        // Query while the font is loading, then again with the same layer.
        const rightGap = () => ops.roomAround(layer.id, 0, 0).find((side) => side.side === "right")?.gap;
        const initial = rightGap();
        if (!await F.ensure(ps)) throw Error("Font missing: " + ps);
        const gap = rightGap();
        const edge = TypeRPhotoshop.boxOf(app.doc.state.layers.find((l) => l.id === layer.id), app.doc).right;
        if (gap !== 750 - Math.round(edge)) throw Error(JSON.stringify({ initial, gap, edge }));
        const width = () => {
          g.font = cssFont(patch, 80);
          return g.measureText("Oswald").width;
        };
        const plain = width();
        patch.ligature = false;
        width();
        for (let frame = 0; frame < 60 && !F.variantOf(F.get(ps), false, true, false); frame++) {
          await new Promise(requestAnimationFrame);
        }
        if (!F.variantOf(F.get(ps), false, true, false)) throw Error("Missing OpenType variant");
        const twin = width();
        const canvas = TypeRApp.flattened(app.doc);
        const pixels = canvas.getContext("2d").getImageData(150, 180, 600, 240).data;
        let ink = 0;
        for (let i = 0; i < pixels.length; i += 4) ink += 255 - pixels[i];
        rows.push({ style, plain, twin, ink, initial, gap, saved: F.psdNameOf(ps) });
      }
      return rows;
    }, bytes);
    console.log(results);
    for (const key of ["plain", "twin", "ink"]) {
      assert.ok(results[0][key] < results[1][key] && results[1][key] < results[2][key], key);
    }
    for (const row of results) assert.equal(row.saved, "TestOswald-" + row.style);
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
