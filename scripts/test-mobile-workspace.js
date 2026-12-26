// node mobile/scripts/build-content.js && node scripts/test-mobile-workspace.js [page.psd]
// Chrome, isolated storage. Native files and the output folder are in memory.
"use strict";
const assert = require("node:assert/strict");
const { boot, openFile, sleep } = require("./whats-new-demos/harness");
process.env.PORT ||= "0";

async function check() {
  const { page, browser, server, port } = await boot({ w: 390, h: 844, touch: true, dpr: 1, profile: "mobile-" + Date.now(), lang: "fr" });
  const errors = [];
  try {
    page.setDefaultTimeout(6000);
    const external = [];
    let installMoji = false;
    page.on("pageerror", (error) => errors.push(error.message));
    await browser.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.hostname === "127.0.0.1") return route.continue();
      if (installMoji && route.request().method() === "GET" && ["huggingface.co", "cdn.jsdelivr.net"].includes(url.hostname)) return route.continue();
      external.push(url.hostname);
      return route.abort();
    });
    await page.addInitScript(() => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 96;
      const source = canvas.toDataURL();
      window.reads = [];
      const files = {
        pickFiles: async () => ({ files: Array.from({ length: 24 }, (_, i) => ({ kind: "file", name: (i+1) + ".png", token: String(i+1) })) }),
        stat: async ({ token }) => ({ name: token + ".png", size: 96, modified: 1 }),
        same: async ({ a, b }) => ({ same: a === b }),
        access: async () => ({ granted: true }),
        read: async ({ token }) => { reads.push(token); return { path: source }; },
      };
      window.Capacitor = { Plugins: { TypeRFiles: files }, convertFileSrc: (path) => path,
        isPluginAvailable: (id) => id === "TypeRFiles", isNativePlatform: () => true, getPlatform: () => "android" };
    });
    await page.goto("http://127.0.0.1:" + port + "/mobile/www/web/index.html?lang=fr");
    await page.waitForFunction(() => window.TypeRApp?.booted);
    await page.evaluate(() => {
      const { ops } = TypeRPhotoshop;
      ops.newDocument({ name: "Cover.psd", width: 200, height: 300, resolution: 72, background: "#fff" });
      ops.newText(45, 50, "Bonjour !");
      TypeRApp.setTool("move");
    });
    for (const [width, height] of [[320,680],[360,800],[390,844],[430,932],[844,390],[768,1024],[1024,768],[1366,1024]]) {
      await page.setViewportSize({ width, height });
      await sleep(250);
      assert(await page.evaluate(() => {
        const bar = document.querySelector(".tctx__actions");
        return bar.clientWidth > 0 && bar.scrollWidth <= bar.clientWidth + 1 && bar.querySelectorAll(".tquick").length === 3;
      }), "Clipped text commands at " + width);
    }
    const sheet = (name) => page.evaluate((id) => TypeRTouch.openSheet(id), name);
    await sheet("script");
    assert(await page.locator("#dock-typer").isVisible());
    await page.evaluate(() => { TypeRTouch.closeSheet(); TypeRApp.showSettings("generative"); });
    const picker = page.locator(".settings__nav select");
    await picker.waitFor();
    assert.equal(await picker.evaluate(el => el === document.activeElement), false);
    for (const [width, height] of [[320,568],[402,874],[844,390],[768,1024]]) {
      await page.setViewportSize({ width, height });
      for (const section of ["general", "appearance", "generative"]) {
        await picker.selectOption(section);
        assert(await page.evaluate(() => [...document.querySelectorAll(".settings__pane:not([hidden]), .settings__nav, .set__card, .set__row")].every(el => el.scrollWidth <= el.clientWidth + 1)), "Settings overflow " + section + " at " + width);
      }
    }
    await page.locator("#modal .modal__foot button").first().click();
    await page.setViewportSize({ width: 390, height: 844 });
    // Keep the layout viewport tall while the iOS keyboard covers its lower half.
    await page.evaluate(() => {
      TypeRApp.setTool("lasso");
      TypeRPhotoshop.ops.lasso([[10,10],[40,10],[40,40],[10,40]], "new");
    });
    await page.locator(".tctx__actions .tact", { hasText: "Remplissage génératif" }).click();
    const prompt = page.locator(".modal--generate[open] input");
    await prompt.fill("Une forêt de nuit");
    await page.evaluate(() => {
      document.documentElement.classList.add("mobile-app--ios");
      Object.defineProperty(visualViewport, "height", { value: 420, configurable: true });
      visualViewport.dispatchEvent(new Event("resize"));
    });
    const aboveKeyboard = () => page.evaluate(async () => {
      // Wait until the opening scale animation no longer shrinks the 44px targets.
      await Promise.all(document.querySelector("#modal").getAnimations().map(anim => anim.finished));
      const buttons = [...document.querySelectorAll("#modal[open] .modal__foot button")];
      return buttons.length === 2 && buttons.every(button => {
        const r = button.getBoundingClientRect();
        return r.height >= 44 && r.top >= 0 && r.bottom <= visualViewport.height - 44 &&
          button.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      });
    });
    assert(await aboveKeyboard(), "Generate or Cancel covered by keyboard");
    await page.locator(".generate-settings").click();
    await picker.waitFor();
    await page.locator(".settings__pane:visible input[type=password]").last().focus();
    assert(await aboveKeyboard(), "Settings actions covered by keyboard");
    await page.locator("#modal .modal__foot button").first().click();
    assert.equal(await prompt.inputValue(), "Une forêt de nuit");
    await page.locator("#modal .modal__foot button").first().click();
    await page.evaluate(() => {
      delete visualViewport.height;
      document.documentElement.classList.remove("mobile-app--ios");
      visualViewport.dispatchEvent(new Event("resize"));
      TypeRPhotoshop.ops.deselect();
      TypeRApp.setTool("move");
    });
    await sheet("more");
    await page.locator("#t-view-more > .tsearch").fill("historique");
    await page.locator(".tcommand:visible .tpin").first().click();
    await sheet("pages");
    await sheet("more");
    assert.match(await page.locator(".tshortcuts").innerText(), /Historique/);
    await page.getByText("Mode immersif", { exact: true }).first().click();
    await page.locator(".tfocus").click();
    await page.evaluate(() => TypeRApp.importScript({ text: "Bonjour\nLa deuxième\nLa troisième" }));
    await sheet("script");
    await page.locator("#t-view-script .tsearch").fill("deuxieme");
    await page.locator(".tline:visible .tline__edit").first().click();
    await page.locator(".tline__area").fill("Correction");
    await page.locator(".tline--edit button").click();
    await page.locator(".tfind .tbtn:visible").first().click();
    await page.locator(".tline", { hasText: "Correction" }).waitFor({ state: "visible" });
    assert.match(await page.locator(".tline.is-current").innerText(), /Bonjour/);
    await page.evaluate(() => {
      TypeRTouch.closeSheet();
      TypeRApp.openPages();
    });
    await page.locator("dialog[open] .btn--main", { hasText: "Pages ou archive…" }).click();
    await page.waitForFunction(() => TypeRApp.chapter()?.at === 0);
    assert((await page.evaluate(() => reads.length)) < 5, "Opening read the whole chapter");
    await page.evaluate(async () => {
      await TypeRApp.goToPage(16);
      window.writes = [];
      let fail = true;
      window.showDirectoryPicker = async () => ({
        name: "Output", async *keys() { yield "1.png"; },
        async getFileHandle(name) {
          return { name, createWritable: async () => ({
            write: async (blob) => { if (!blob.size) throw Error("Empty"); },
            close: async () => {
              if (fail && name === "2.png") { fail = false; throw Error("Write refused"); }
              writes.push(name);
            },
          }) };
        },
      });
    });
    await sheet("export");
    await page.locator('[aria-label="Pages du chapitre · 24 · PNG"]').click();
    await page.locator("dialog[open] .btn--main", { hasText: "Remplacer" }).click();
    await page.locator("dialog[open] .btn--main", { hasText: "Réessayer" }).click({ timeout: 30000 });
    await page.waitForFunction(() => writes.length === 24);
    const written = await page.evaluate(() => writes);
    assert.equal(new Set(written).size, 24);
    assert(!written.includes("Cover.png"));
    await sheet("export");
    await page.locator('[aria-label="Pages du chapitre · 24 · PNG"]').click();
    await page.locator("dialog[open] .btn--main", { hasText: "Remplacer" }).click();
    await page.locator(".texport-progress button").click();
    await page.locator(".texport-progress").waitFor({ state: "detached" });
    assert((await page.evaluate(() => writes.length)) < 48);
    await sleep(500);
    await page.reload();
    await page.waitForFunction(() => window.TypeRApp?.booted && TypeRApp.chapter()?.pages.length === 24);
    assert((await page.evaluate(() => reads.length)) < 5, "Restoration read the whole chapter");
    // A failed save must leave the backup available. Acknowledge it only
    // after the native writer confirms that the picked destination is closed.
    await page.evaluate(() => {
      const files = Capacitor.Plugins.TypeRFiles;
      window.ack = [];
      Object.assign(files, {
        recoveries: async () => ({ entries: [{ id: "original", name: "Original.png", path: "data:image/png;base64,QUJD" }] }),
        recovered: async ({ id }) => ack.push(id),
      });
      window.showSaveFilePicker = async () => ({
        createWritable: async () => ({
          write: async (blob) => { if (blob.size !== 3) throw Error("Damaged"); },
          close: async () => { if (!window.canWrite) throw Error("Write refused"); },
        }),
      });
    });
    for (const canWrite of [false, true]) {
      await page.evaluate((ok) => { window.canWrite = ok; window.recovery = TypeRMobile.recover(); }, canWrite);
      await page.locator("dialog[open] .btn--main").click();
      await page.evaluate(() => window.recovery);
      assert.deepEqual(await page.evaluate(() => ack), canWrite ? ["original"] : []);
    }
    if (process.argv[2]) {
      await openFile(page, process.argv[2], "sample.psd");
      installMoji = true;
      await sheet("detection");
      await page.locator("#t-detection .trow").first().click();
      await page.waitForFunction(() => TypeRApp.touchDetection.selected(), null, { timeout: 90000 });
      installMoji = false;
      assert((await page.evaluate(async () => (await (await caches.open("typer-models-1")).keys()).length)) >= 3);
      await page.reload();
      await page.waitForFunction(() => window.TypeRApp?.booted);
      await openFile(page, process.argv[2], "offline.psd");
      external.length = 0;
      await sheet("detection");
      await page.locator("#t-detection .trow").first().click();
      await page.waitForFunction(() => TypeRApp.touchDetection.selected(), null, { timeout: 30000 });
      assert.deepEqual(external, []);
      await page.locator('.tctx__actions[data-mode="detected"] .tact').first().click();
      assert.equal(await page.locator("#t-detection .text-types input").count(), 4);
      assert.equal(await page.locator("#t-detection [title*='Alt+']").count(), 0);
      console.log(await page.locator("#t-detection .text-types").textContent());
    }
    assert.deepEqual(errors, []);
    console.log("Mobile workspace checks passed.");
  } catch (error) {
    console.error(await page.evaluate(() => [window.writes, document.querySelector("dialog[open]")?.innerText, document.getElementById("toast")?.innerText]), errors);
    throw error;
  } finally {
    await browser.close();
    server.close();
  }
}
check().catch((error) => { console.error(error); process.exit(1); });
