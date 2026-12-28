// As many strokes around a stroke as wanted: drawn in order on every kind of layer, added, changed
// and removed in the Character panel, Layer Style and the SFX, kept by PSD and .asl files.
//
//   node scripts/test-strokes-around.js [folder for screenshots]
const assert = require("node:assert/strict");
const path = require("path");
const { boot, sleep } = require("./whats-new-demos/harness");

const COLOURS = [[255, 0, 0], [0, 0, 255], [0, 160, 0], [255, 0, 255], [0, 200, 255]];

async function main() {
  process.env.PORT = "0";
  const shots = process.argv[2];
  const { page, browser, server } = await boot({ temporary: true, storage: {
    "typer.web.storage": JSON.stringify({ notFirstTime: false, whatsNewSeen: "3.0", checkUpdates: false }),
  } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const shoot = async (name) => { if (shots) await page.screenshot({ path: path.join(shots, name + ".png") }); };
  try {
    // From the ink outwards, along a row: each stroke's colour, about as wide as its size
    const drawn = await page.evaluate(async (colours) => {
      const PS = TypeRPhotoshop, { ops } = PS;
      const rgb = ([r, g, b]) => ({ r, g, b });
      const stroke = (opacity) => ({ enabled: true, size: 6, position: "outer", opacity: 100, color: rgb(colours[0]),
        outer: { size: 6, color: rgb(colours[1]) }, more: colours.slice(2).map((c) => ({ size: 6, color: rgb(c), ...(opacity ? { opacity } : {}) })) });
      const out = {};
      const bands = (doc) => {
        const canvas = PS.newCanvas(doc.width, doc.height);
        PS.paintDoc(doc, canvas.getContext("2d"));
        const row = canvas.getContext("2d").getImageData(0, 150, doc.width, 1).data;
        const seen = [];
        for (let x = 0; x < doc.width; x++) {
          const at = colours.findIndex((c) => c.every((v, i) => Math.abs(v - row[x * 4 + i]) < 12));
          if (at < 0) continue;
          if (seen.length && seen[seen.length - 1][0] === at) seen[seen.length - 1][1]++;
          else seen.push([at, 1]);
          if (at === 0) break;
        }
        return seen.map(([at, n]) => [at, at ? n : 0]);
      };
      for (const kind of ["text", "turned", "warped", "raster", "group"]) {
        const doc = ops.newDocument({ name: kind, width: 500, height: 300, resolution: 72, background: "#ffffff" });
        let layer;
        if (kind === "raster") {
          const bitmap = PS.newCanvas(200, 100);
          bitmap.getContext("2d").fillRect(20, 20, 160, 60);
          layer = PS.newRaster("Shape", { bitmap, left: 150, top: 100 });
          PS.commitEdit(doc, "Shape", { layers: [...doc.state.layers, layer] });
        } else {
          layer = ops.newText(250, 200, "I");
          ops.setTextStyle([layer.id], { size: 160 });
          if (kind === "group") {
            ops.selectLayer(layer.id);
            ops.groupLayers("Folder");
            layer = doc.state.layers.find((item) => item.kind === "group");
          }
          if (kind === "turned" || kind === "warped") {
            const change = kind === "turned" ? { rotated: true, spin: [1, 0.0001, -0.0001, 1] } : { envelope: { style: "arc", bend: 1, horizontal: 0, vertical: 0, rotate: "horizontal" } };
            ops.setLayers(doc.state.layers.map((item) => (item.id === layer.id ? Object.assign({}, item, change, { raster: null }) : item)), "Turn");
          }
        }
        ops.setTextStroke([layer.id], stroke());
        out[kind] = bands(doc);
        ops.setTextStroke([layer.id], stroke(99));
        out[kind + " faded"] = bands(doc);
      }
      return out;
    }, COLOURS);
    for (const [kind, seen] of Object.entries(drawn)) {
      assert.deepEqual(seen.map(([at]) => at), [4, 3, 2, 1, 0], `${kind}: ${JSON.stringify(seen)}`);
      for (const [at, width] of seen) if (at) assert.ok(Math.abs(width - 6) <= 2, `${kind}: stroke ${at + 1} is ${width} px wide`);
    }
    console.log("Five strokes drawn in order on every kind of layer OK");

    // The strokes kept before there could be more than three
    const kept = await page.evaluate(() => {
      const PS = TypeRPhotoshop;
      const old = { enabled: true, size: 3, position: "outer", color: { r: 0, g: 0, b: 0 }, outer: { size: 2, color: { r: 255, g: 255, b: 255 } }, third: { size: 9, color: { r: 9, g: 9, b: 9 }, opacity: 100 } };
      const more = PS.addAround(old);
      return { reach: PS.strokeReach(old), sizes: PS.aroundOf(old).map((ring) => ring.size), more: PS.aroundOf(more).map((ring) => ring.size), third: "third" in more,
        less: PS.changeAround(old, 0, null) };
    });
    assert.deepEqual([kept.reach, kept.sizes, kept.more, kept.third], [9, [2, 4], [2, 4, 3], false]);
    assert.equal(kept.less.outer.size, 4);
    assert.ok(!("more" in kept.less) && !("third" in kept.less));
    console.log("Third strokes already kept OK");

    // The Character panel
    await page.evaluate(() => {
      const { ops } = TypeRPhotoshop;
      const doc = ops.newDocument({ name: "Page", width: 900, height: 500, resolution: 72, background: "#ffffff" });
      const layer = ops.newText(450, 290, "BOOM!");
      ops.setTextStyle([layer.id], { size: 170 });
      ops.setTextStroke([layer.id], { enabled: true, size: 6, position: "outer", opacity: 100, color: { r: 255, g: 255, b: 255 } });
      ops.selectLayer(layer.id);
      window.strokeNow = () => JSON.parse(JSON.stringify(doc.state.layers.find((item) => item.id === layer.id).stroke));
    });
    const now = () => page.evaluate(() => strokeNow());
    const add = page.getByRole("button", { name: "Add a stroke around the stroke" });
    for (let i = 0; i < 4; i++) await add.first().click();
    let stroke = await now();
    assert.deepEqual([stroke.outer, ...stroke.more].map((ring) => ring.color.r), [0, 255, 0, 255], "black and white in turn");
    await page.getByLabel("Stroke 4: Size").fill("8");
    await page.getByLabel("Stroke 4: Size").press("Enter");
    await page.getByLabel("Stroke 3: Colour").fill("#ff2050");
    await page.getByLabel("Stroke 5: Colour").fill("#2060ff");
    stroke = await now();
    assert.deepEqual(stroke.more, [{ size: 3, color: { r: 255, g: 32, b: 80 } }, { size: 8, color: { r: 0, g: 0, b: 0 } }, { size: 3, color: { r: 32, g: 96, b: 255 } }]);
    await sleep(400);
    await shoot("character");
    await page.getByRole("button", { name: "Remove the stroke around the stroke" }).first().click();
    stroke = await now();
    assert.deepEqual([stroke.outer.size, stroke.outer.color.g, stroke.more.map((ring) => ring.size)], [3, 32, [8, 3]]);
    await page.evaluate(() => TypeRPhotoshop.ops.undo());
    assert.equal((await now()).more.length, 3);
    console.log("Character panel OK");

    // Files
    const files = await page.evaluate(async () => {
      const before = strokeNow();
      const read = await TypeRPSD.read(await TypeRPSD.write(TypeRPhotoshop.app.doc), "strokes.psd");
      const style = { id: "five", name: "Five", stroke: before };
      TypeRStyles.styles.push(style);
      const asl = TypeRStyles.fromAsl(TypeRStyles.aslOf([style]));
      TypeRStyles.styles.pop();
      return { before, psd: read.layers.find((layer) => layer.kind === "text").stroke, asl: asl.styles[0].stroke, leftOut: asl.leftOut };
    });
    assert.deepEqual(files.psd, files.before);
    assert.deepEqual(files.asl, files.before);
    assert.deepEqual(files.leftOut, {});
    console.log("PSD and .asl files OK");

    // Layer Style
    await page.evaluate(() => {
      const styles = TypeRApp.MENUS.flatMap(([, items]) => items).find((item) => item && item.label === "Layer Style").submenu;
      styles.find((item) => item && item.label === "Stroke…").action();
    });
    const dialog = page.locator("dialog[open]");
    await dialog.waitFor();
    const more = dialog.getByRole("button", { name: "Add", exact: true });
    await more.click();
    assert.equal((await now()).more.length, 4);
    await sleep(400);
    await shoot("layer-style");
    await dialog.getByRole("button", { name: "Remove the stroke around the stroke" }).last().click();
    assert.equal((await now()).more.length, 3);
    await page.keyboard.press("Escape");
    console.log("Layer Style OK");

    // A text made an SFX keeps them all, and takes more there
    await page.evaluate(() => {
      localStorage.setItem("typer.web.sfx.open", JSON.stringify({ look: true, "outer-more": true }));
      return TypeRSFX.convert();
    });
    const sfx = () => page.evaluate(() => {
      const layers = TypeRPhotoshop.app.doc.state.layers;
      return { recipe: layers.find((layer) => layer.sfx).sfx.stroke, letter: TypeRPhotoshop.aroundOf(layers.find((layer) => layer.sfxPart).stroke).map((ring) => ring.size) };
    });
    assert.deepEqual((await sfx()).letter, [3, 3, 8, 3]);
    const pane = page.locator("#pane-sfx");
    await pane.getByRole("button", { name: "+ Add", exact: true }).click();
    assert.deepEqual((await sfx()).letter, [3, 3, 8, 3, 3]);
    // The SFX guide, offered the first time
    await page.getByRole("button", { name: "Not now" }).click();
    await pane.evaluate((node) => [...node.querySelectorAll("button")].find((button) => button.textContent === "+ Add").scrollIntoView({ block: "center" }));
    await shoot("sfx");
    await pane.getByRole("button", { name: "Remove the stroke around the stroke" }).first().click();
    const last = await sfx();
    assert.deepEqual([last.letter, last.recipe.more.length], [[3, 8, 3, 3], 3]);
    console.log("SFX OK");
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
