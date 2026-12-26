// Run with CDX Amraam Italic (crossbar in liga) as the first argument.
// The simulated font inventory exercises the two names of the same installed face.
const fs = require("node:fs");
const assert = require("node:assert/strict");
const { boot } = require("./whats-new-demos/harness");

async function main() {
  process.env.PORT = "0";
  const bytes = fs.readFileSync(process.argv[2]).toString("base64");
  const { browser, server, page } = await boot({ temporary: true });
  try {
    const variants = await page.evaluate(async () => {
      const fonts = TypeRFonts;
      await fonts.builtinsLoaded();
      const names = [];
      const ctx = document.createElement("canvas").getContext("2d");
      for (const face of fonts.BUILTIN.filter(font => font.family === "Wildjess")) {
        const font = fonts.resolve({ fontPostScriptName: face.postScriptName, fontName: face.family, fontStyleName: face.style });
        const twin = () => fonts.variantOf(font, false, true, false);
        let css = twin();
        for (let i = 0; i < 100 && !css; i++) {
          await new Promise(resolve => setTimeout(resolve, 15));
          css = twin();
        }
        if (!css) throw Error("No no-ligature variant for " + face.style);
        const box = family => {
          ctx.font = (font.italic ? "italic " : "") + font.weight + ' 96px "' + family + '"';
          const glyph = ctx.measureText("W");
          return [glyph.width, glyph.actualBoundingBoxLeft, glyph.actualBoundingBoxRight, glyph.actualBoundingBoxAscent];
        };
        names.push([face.style, css, box(font.css), box(css)]);
      }
      return names;
    });
    assert.equal(new Set(variants.map(row => row[1])).size, 3);
    for (const [style, , regular, noLigatures] of variants) assert.deepEqual(noLigatures, regular, style);
    const result = await page.evaluate(async data => {
      const F = TypeRFonts;
      const { ops } = TypeRPhotoshop;
      const doc = ops.newDocument({ name: "test.psd", width: 650, height: 480, resolution: 144, background: "#ffffff" });
      const system = "UEE-HomeEducation-Regular";
      const photoshop = "[UEE]-HomeEducation-Regular";
      const blob = new Blob([Uint8Array.from(atob(data), c => c.charCodeAt(0))]);
      let installed = [];
      window.queryLocalFonts = async () => installed;
      const text = ops.newText(200, 200, "I JUST");
      const style = { fontPostScriptName: photoshop, fontName: "[UEE] Home Education", fontStyleName: "Regular",
        size: 23, autoLeading: false, leading: 29, autoKern: "opticalKern", ligature: false, contextualLigatures: false, fontCaps: "allCaps" };
      ops.setTextStyle([text.id], style);
      await F.ready([photoshop]);
      const missing = F.isMissing(photoshop);
      installed = [{ postscriptName: system, fullName: "[UEE] Home Education Regular", family: style.fontName, style: "Regular", blob: async () => blob }];
      await F.useInstalled();
      await F.ready([photoshop]);
      const resolved = F.match(photoshop)?.postScriptName;
      const roundTrip = async () => {
        const bytes = await TypeRPSD.write(doc);
        const file = new File([bytes], "test.psd");
        const read = await TypeRPSD.read(await file.arrayBuffer(), file.name, file);
        const layer = read.layers.find(l => l.kind === "text");
        const s = layer.params.layerText.textStyleRange[0].textStyle;
        return [read.missingFonts, s.fontPostScriptName, F.psdNameOf(s.fontPostScriptName), s.size, s.leading, s.autoKern, s.ligature, s.contextualLigatures, s.fontCaps];
      };
      const first = await roundTrip();
      ops.setTextStyle([text.id], { fontPostScriptName: system });
      const second = await roundTrip();
      return { missing, resolved, first, second };
    }, bytes);
    console.log(result);
    assert.ok(result.missing);
    assert.equal(result.resolved, "UEE-HomeEducation-Regular");
    assert.deepEqual(result.first, [[], result.resolved, "[UEE]-HomeEducation-Regular", 23, 29, "opticalKern", false, false, "allCaps"]);
    assert.deepEqual(result.second, result.first);
    const metrics = await page.evaluate(async () => {
      const { ops, app, boxOf } = TypeRPhotoshop;
      const F = TypeRFonts;
      const font = F.match("[UEE]-HomeEducation-Regular");
      const canvas = document.createElement("canvas");
      canvas.width = 1100;
      canvas.height = 800;
      const g = canvas.getContext("2d", { willReadFrequently: true });
      // Measure just the first word of the reported phrase, before and after tracking.
      const glyph = async (on, spaced, liga = true) => {
        let css;
        for (let i = 0; i < 80; i++) {
          css = F.variantOf(font, liga, on, spaced);
          if (css || (liga && on && !spaced)) break;
          await new Promise(requestAnimationFrame);
        }
        g.clearRect(0, 0, canvas.width, canvas.height);
        g.font = '96px "' + (css || font.css) + '"';
        g.letterSpacing = spaced ? "2px" : "0px";
        g.fillStyle = "#000";
        g.fillText("I JUST", 12, 110);
        const data = g.getImageData(0, 0, 120, 132).data;
        let left = Infinity, right = 0;
        for (let x = 0; x < 120; x++) {
          let ink = false;
          for (let y = 0; y < 132; y++) if (data[4 * (y * 120 + x) + 3] > 127) ink = true;
          if (!ink && right) break;
          if (ink) { left = Math.min(left, x); right = x; }
        }
        return right - left + 1;
      };
      const widths = [];
      for (const on of [true, false]) widths.push([await glyph(on, false), await glyph(on, true)]);
      widths.push([await glyph(false, false, false), await glyph(false, true, false)]);
      const distances = {};
      for (const shape of ["rectangle", "ellipse", "spikes"]) {
        g.fillStyle = "#000";
        g.fillRect(0, 0, canvas.width, canvas.height);
        g.fillStyle = "#fff";
        g.beginPath();
        if (shape === "rectangle") g.rect(140, 130, 520, 340);
        else if (shape === "ellipse") g.ellipse(400, 300, 260, 170, 0, 0, 2 * Math.PI);
        else for (let i = 0; i < 40; i++) {
          const a = i * Math.PI / 20;
          const k = i % 2 ? 0.9 : 1;
          g.lineTo(400 + k * 260 * Math.cos(a), 300 + k * 170 * Math.sin(a));
        }
        g.fill();
        const blob = await new Promise(done => canvas.toBlob(done));
        await ops.openBlob(new File([blob], shape + ".png"), shape + ".png");
        const doc = app.doc;
        const layer = ops.newText(400, 320, "I JUST");
        const b = boxOf(layer, doc);
        const dx = Math.round(400 - b.xMid);
        const dy = Math.round(300 - b.yMid);
        for (const zoom of [0.5, 1, 2]) {
          doc.view.zoom = zoom;
          const rooms = ops.roomAround(layer.id, dx, dy);
          const gaps = Object.fromEntries(rooms.map(({ side, gap }) => [side, gap]));
          if (rooms.length !== 4 || Math.abs(gaps.top - gaps.bottom) > 2 || Math.abs(gaps.left - gaps.right) > 2) throw Error(shape + " " + JSON.stringify(rooms));
          if (distances[shape] && JSON.stringify(distances[shape]) !== JSON.stringify(gaps)) throw Error("Zoom changed gaps");
          distances[shape] = gaps;
        }
      }
      return { widths, distances };
    });
    console.log(metrics);
    assert.ok(metrics.widths[0][0] > metrics.widths[2][0], "This test needs a font with the crossbar in liga");
    for (const [normal, tracked] of metrics.widths) assert.ok(normal > 0 && Math.abs(normal - tracked) <= 1);
  } finally { await browser.close(); server.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
