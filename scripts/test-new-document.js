// The New Document window: sizes, units, background colour, saved and recent sizes, keyboard.
//
//   node scripts/test-new-document.js [folder for screenshots]
const assert = require("node:assert/strict");
const path = require("path");
const { boot } = require("./whats-new-demos/harness");

async function main() {
  process.env.PORT = "0";
  const shots = process.argv[2];
  const { browser, server, page } = await boot({ temporary: true, lang: "fr", w: 1280, h: 800 });
  try {
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    // No picture on the clipboard, until the test puts one
    await page.evaluate(() => {
      navigator.permissions.query = async () => ({ state: "granted" });
      navigator.clipboard.read = async () => window.testClipboard || [];
    });
    const shot = (name) => shots && page.screenshot({ path: path.join(shots, `new-document-${name}.png`) });
    const dialog = page.locator("#modal");
    const open = async () => {
      await page.evaluate(() => { TypeRApp.newDocument(); });
      await dialog.locator(".newdoc").waitFor();
      await page.waitForTimeout(250);
    };
    const gone = () => dialog.locator(".newdoc").waitFor({ state: "detached" });
    const field = (name) => dialog.getByLabel(name, { exact: true });
    const card = (text) => dialog.locator(".newdoc__card").filter({ hasText: text }).first();
    const tab = (name) => dialog.getByRole("tab", { name, exact: true });
    const checked = () => dialog.locator('.newdoc__card[aria-checked="true"]').innerText();
    const create = dialog.locator(".modal__foot .btn--main");
    const made = () => page.evaluate(() => {
      const { doc } = TypeRPhotoshop.app;
      const layer = doc.state.layers[0];
      const pixel = layer.bitmap ? Array.from(layer.bitmap.getContext("2d").getImageData(0, 0, 1, 1).data) : null;
      return { name: doc.name, size: [doc.width, doc.height, doc.resolution], pixel };
    });

    // As before on the first day: 2000 × 2800 at 300, white; Enter creates
    await open();
    assert.equal(await tab("Récent").count(), 0);
    assert.match(await checked(), /Planche/);
    await shot("manga");
    await page.keyboard.type("Chapitre 1");
    await page.keyboard.press("Enter");
    await gone();
    assert.deepEqual(await made(), { name: "Chapitre 1.psd", size: [2000, 2800, 300], pixel: [255, 255, 255, 255] });

    // A size in millimetres is made in pixels; X turns it round; the unit changes, not the page
    await open();
    assert.equal(await tab("Récent").getAttribute("aria-selected"), "true");
    await tab("Impression").click();
    await card("A4").click();
    assert.equal(await field("Unité").inputValue(), "mm");
    assert.match(await dialog.locator(".newdoc__summary").innerText(), /2480 × 3508 px/);
    await shot("print");
    await page.keyboard.press("x");
    assert.deepEqual([await field("Largeur").inputValue(), await field("Hauteur").inputValue()], ["297", "210"]);
    const swap = dialog.locator(".newdoc__swap");
    await swap.click();
    assert.deepEqual([await field("Largeur").inputValue(), await field("Hauteur").inputValue()], ["210", "297"]);
    await swap.click();
    await field("Unité").selectOption("px");
    assert.deepEqual([await field("Largeur").inputValue(), await field("Hauteur").inputValue()], ["3508", "2480"]);
    await field("Unité").selectOption("in");
    await field("Unité").selectOption("px");
    assert.deepEqual([await field("Largeur").inputValue(), await field("Hauteur").inputValue()], ["3508", "2480"]);
    await dialog.getByRole("button", { name: "Portrait (X)" }).click();
    assert.equal(await field("Largeur").inputValue(), "2480");

    // The background's own colour, from the Color Picker, over the window
    const color = dialog.locator(".newdoc__color");
    const picker = page.locator("dialog.modal--picker");
    await field("Arrière-plan").selectOption("transparent");
    await color.click();
    await picker.waitFor();
    await picker.locator(".picker__hex input").fill("336699");
    await shot("picker");
    await page.keyboard.press("Escape");
    await picker.waitFor({ state: "detached" });
    assert.equal(await field("Arrière-plan").inputValue(), "transparent");
    await shot("transparent");
    await field("Arrière-plan").selectOption("custom");
    await picker.locator(".picker__hex input").fill("336699");
    await page.waitForTimeout(60);
    await page.keyboard.press("Enter");
    await picker.waitFor({ state: "detached" });
    assert.equal(await field("Arrière-plan").inputValue(), "custom");
    assert.equal(await color.inputValue(), "#336699");
    await shot("custom");

    // Saved under a name; Escape closes the name first
    const keep = dialog.getByRole("button", { name: "Enregistrer le paramètre prédéfini" });
    await keep.click();
    await shot("keep");
    await page.keyboard.press("Escape");
    assert.ok(await dialog.locator(".newdoc").isVisible());
    await keep.click();
    await page.keyboard.type("Ma page");
    await page.keyboard.press("Enter");
    assert.equal(await tab("Enregistrés").getAttribute("aria-selected"), "true");
    assert.match(await checked(), /Ma page/);
    await create.click();
    await gone();
    const page2 = await made();
    assert.deepEqual([page2.size, page2.pixel], [[2480, 3508, 300], [51, 102, 153, 255]]);

    // Kept from one time to the next; a double-click creates; Delete takes away
    await page.reload();
    await page.waitForFunction(() => window.TypeRApp?.booted);
    await page.evaluate(() => {
      navigator.permissions.query = async () => ({ state: "granted" });
      navigator.clipboard.read = async () => window.testClipboard || [];
    });
    await open();
    assert.match(await checked(), /Ma page/);
    assert.equal(await field("Arrière-plan").inputValue(), "custom");
    await shot("recent");
    await tab("Enregistrés").click();
    await card("Ma page").focus();
    await page.keyboard.press("Delete");
    assert.equal(await dialog.locator(".newdoc__card").count(), 0);
    await shot("empty");
    await page.keyboard.press("PageDown");
    assert.equal(await tab("Manga").getAttribute("aria-selected"), "true");
    await card("Double page").focus();
    await page.keyboard.press("ArrowLeft");
    assert.match(await checked(), /Grande planche/);
    await tab("Webtoon").click();
    await shot("webtoon");
    await card("800 × 1280").dblclick();
    await gone();
    assert.deepEqual((await made()).size, [800, 1280, 72]);

    // A page too large is said in the window, which stays
    await open();
    await field("Largeur").fill("40000");
    assert.ok(await create.isDisabled());
    assert.match(await dialog.locator(".newdoc__summary").innerText(), /40000/);
    await shot("too-large");
    await field("Largeur").fill("");
    assert.ok(await create.isDisabled());
    await field("Largeur").fill("900");
    assert.ok(await create.isEnabled());
    await dialog.locator(".modal__foot .btn").first().click();
    await gone();

    // The picture on the clipboard gives its size, unless one was chosen meanwhile
    await page.evaluate(async () => {
      const canvas = document.createElement("canvas");
      canvas.width = 640;
      canvas.height = 360;
      const blob = await new Promise((done) => canvas.toBlob(done));
      window.testClipboard = [{ types: ["image/png"], getType: async () => { await window.testWait; return blob; } }];
    });
    await open();
    assert.match(await checked(), /Presse-papiers/);
    assert.equal(await field("Largeur").inputValue(), "640");
    await shot("clipboard");
    await page.keyboard.press("Escape");
    await gone();
    await page.evaluate(() => { window.testWait = new Promise((done) => { window.testGo = done; }); });
    await open();
    await field("Largeur").fill("1234");
    await page.evaluate(() => window.testGo());
    await card("Presse-papiers").waitFor();
    assert.equal(await field("Largeur").inputValue(), "1234");
    await page.setViewportSize({ width: 420, height: 760 });
    await page.waitForTimeout(100);
    await shot("narrow");
    await page.keyboard.press("Escape");
    await gone();

    assert.deepEqual(errors, []);
    console.log("New Document: sizes, units, background, saved, recent, clipboard and keyboard passed.");
  } finally {
    await browser.close();
    server.close();
  }
}
main().catch((error) => { console.error(error); process.exit(1); });
