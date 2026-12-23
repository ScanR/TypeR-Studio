const assert = require("node:assert/strict");
const { boot } = require("./whats-new-demos/harness");

async function main() {
  process.env.PORT = "0";
  const { browser, server, page } = await boot({ temporary: true });
  try {
    const result = await page.evaluate(async () => {
      const { ops } = TypeRPhotoshop;
      const hyp = TypeRHyphenation;
      await hyp.load("tr");
      const lang = hyp.resolve("İLGİLENMEMESİNE");
      const cuts = ["İLGİLENMEMESİNE", "ilgilenmemesine"].map(word => hyp.patternCuts(word, "tr"));
      ops.newDocument({ name: "test.psd", width: 500, height: 500, resolution: 72 });
      const value = () => TypeRApp.activeLayer().params.layerText.textKey;
      const shapes = ["...", "……", "… …"].map(text => {
        ops.newText(200, 200, text);
        TypeRBreaks.more();
        const lines = value().split("\r");
        TypeRBreaks.fewer();
        return [lines, value()];
      });
      const dialogue = ["WAIT... WHAT?", "NO... NO WAY...", "OH...\r...I SEE.", "OH…\r…I SEE."].map((text, index) => {
        ops.newText(200, 200, text);
        if (index < 2) {
          TypeRBreaks.more();
          TypeRBreaks.more();
        } else TypeRBreaks.fewer();
        return value();
      });
      const manual = ops.newText(200, 200, "OH... YES");
      ops.setLineBreaks(manual.id, TypeRPhotoshop.lineModel(manual, TypeRPhotoshop.app.doc), [3]);
      const cut = value();
      TypeRBreaks.fewer();
      const joined = value();
      ops.newText(200, 200, "RYOU-\rCHAN");
      TypeRBreaks.fewer();
      return { dialogue, cut, joined, shapes, name: value(), lang, cuts };
    });
    assert.equal(result.lang, "tr");
    assert.ok(result.cuts[0].length);
    assert.deepEqual(result.cuts[0], result.cuts[1]);
    for (const [parts, text] of result.shapes) {
      assert.equal(parts.length, 2);
      assert.equal(parts.join(""), text.replace(" ", ""));
    }
    assert.deepEqual(result.shapes.map(pair => pair[1]), ["...", "……", "… …"]);
    assert.deepEqual(result.dialogue, ["WAIT...\rWHAT?", "NO...\rNO\rWAY...", "OH... ...I SEE.", "OH… …I SEE."]);
    assert.equal(result.cut, "OH.\r.. YES");
    assert.equal(result.joined, "OH... YES");
    assert.equal(result.name, "RYOU-CHAN");
    console.log("OK Line Breaks: Turkish, ellipses, spaces and compound hyphens");
  } finally {
    await browser.close();
    server.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
