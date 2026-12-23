// Pass Skia.ttf and optionally an italic comic font with contextual alternates.
// The latter is registered through the desktop hot-install path.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { boot } = require("./whats-new-demos/harness");

async function main() {
  process.env.PORT = "0";
  const { browser, server, page } = await boot({ temporary: true });
  try {
    const results = await page.evaluate(async ([skia, italic]) => {
      const file = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
      const F = TypeRFonts;
      const blob = new Blob([file(skia)]);
      const styles = ["Light Condensed", "Regular", "Black Extended", "Bold"];
      window.queryLocalFonts = async () => styles.map((style) => ({
        style, family: "TestSkia", fullName: "TestSkia " + style,
        postscriptName: "TestSkia-" + style.replace(" ", ""), blob: async () => blob,
      }));
      await F.useInstalled();
      const g = document.createElement("canvas").getContext("2d");
      const width = (css) => {
        g.font = '72px "' + css + '"';
        return g.measureText("Hamburgefonstiv").width;
      };
      const variant = async (font, ...args) => {
        for (let frame = 0; frame < 60; frame++) {
          const css = F.variantOf(font, ...args);
          if (css) return css;
          await new Promise(requestAnimationFrame);
        }
        throw Error("Missing OpenType variant " + font.postScriptName);
      };
      const rows = [];
      for (const style of styles) {
        const ps = "TestSkia-" + style.replace(" ", "");
        if (!await F.ensure(ps)) throw Error(ps);
        const font = F.get(ps);
        rows.push([style, width(font.css), width(await variant(font, false, true, false)), font.descriptors.variationSettings]);
      }
      if (italic) {
        window.TypeRDesktop = { newFonts: async () => [{ file: "italic.ttf", key: 1 }], readFont: async () => file(italic) };
        const before = new Set(F.list().map((font) => font.postScriptName));
        await F.refreshInstalled();
        const font = F.list().find((font) => !before.has(font.postScriptName));
        if (!font) throw Error("Missing newly installed font");
        await variant(font, true, false, false);
        await variant(font, true, true, true);
      }
      return rows;
    }, process.argv.slice(2).map((path) => fs.readFileSync(path).toString("base64")));
    console.log(results);
    for (const [, plain, twin] of results) assert.equal(plain, twin);
    assert.ok(results[0][1] < results[1][1] && results[1][1] < results[2][1]);
    assert.match(results[3][3], /"wght" 1\.9\d+/);
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
