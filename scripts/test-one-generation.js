// node scripts/test-one-generation.js
// Run the normal editor pipeline. Only the detector and image services are simulated.
const assert = require("node:assert/strict");
const { boot } = require("./whats-new-demos/harness");

async function main() {
  process.env.PORT = "0";
  const { browser, server, page } = await boot({ temporary: true });
  try {
    // The web build has no desktop Gemini bridge, but the shortcut must still work.
    await page.keyboard.press("Alt+Shift+g");
    await page.waitForFunction(() => !TypeRGenerative.load().oneGeneration, null, { timeout: 5000 });
    await page.addInitScript(() => {
      if (window !== window.top) return;
      localStorage.setItem("typer.web.textmask", JSON.stringify({ chosen: true, engine: "typer" }));
      localStorage.setItem("typer.web.generative", JSON.stringify({ service: "gemini", matchTones: false }));
      window.requests = [];
      window.bytes = async (canvas) => new Uint8Array(await (await new Promise(resolve => canvas.toBlob(resolve))).arrayBuffer());
      const bridge = (service) => ({
        status: async () => ({ connected: true }),
        onState(callback) { window[service + "State"] = callback; },
        async generate(id, { image, model, prompt, ratio, size }) {
          const input = await createImageBitmap(new Blob([image]));
          const { width, height } = input;
          const canvas = Object.assign(document.createElement("canvas"), { width, height });
          const ctx = canvas.getContext("2d", { willReadFrequently: true });
          ctx.drawImage(input, 0, 0);
          input.close();
          const sample = (x, y) => ctx.getImageData(x, y, 1, 1).data[0];
          requests.push({ service, width, height, model, prompt, ratio, size, corner: sample(2, 2), text: sample(80, 80) });
          // A different resolution, with every single pixel changed, even outside the mask.
          canvas.width = Math.ceil(width / 2);
          canvas.height = Math.ceil(height / 2);
          ctx.fillStyle = "#888";
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          return { ok: true, value: await bytes(canvas) };
        },
      });
      window.TypeRDesktop = { gemini: bridge("gemini"), firefly: bridge("adobe") };
      const fetchOriginal = window.fetch;
      window.fetch = async (url, options) => {
        if (String(url).startsWith("https://api.fal.ai/")) return Response.json({ prices: [] });
        const fal = String(url).startsWith("https://fal.run/");
        if (!fal && !String(url).startsWith("https://generativelanguage.googleapis.com/")) return fetchOriginal(url, options);
        const body = JSON.parse(options.body);
        const parts = body.contents?.[0].parts;
        const data = fal ? body.image_urls[0].split(",")[1] : parts[1].inline_data.data;
        const config = body.generationConfig?.imageConfig;
        const result = await bridge(fal ? "fal" : "google-api").generate(null, {
          image: Uint8Array.fromBase64(data),
          model: fal ? url.slice("https://fal.run/".length) : url.split("/models/")[1].split(":")[0],
          prompt: fal ? body.prompt : parts[0].text,
          ratio: fal ? body.aspect_ratio : config.aspectRatio,
          size: fal ? body.resolution : config.imageSize,
        });
        const png = result.value.toBase64();
        return Response.json(fal ? { images: [{ url: "data:image/png;base64," + png }] } : { inlineData: { data: png } });
      };
    });
    await page.reload();
    await page.waitForFunction(() => window.TypeRApp?.booted);
    page.setDefaultTimeout(15000);
    // On the batch scan Moji finds the ink, but misses the white outline.
    await page.route("**/textmask-worker.js", route => route.fulfill({
      contentType: "text/javascript",
      body: `self.onmessage = () => {
        const mask = new Uint8Array(16 * 16);
        for (let y = 0; y < 12; y++) mask.fill(1, y * 16, y * 16 + 12);
        self.postMessage({ blocks: [{ type: 2, left: 74, top: 74, right: 90, bottom: 90, mask }] });
      };`,
    }));
    await page.evaluate(async () => {
      const { ops, app } = TypeRPhotoshop;
      window.fixture = async (name, width = 620, height = 840, flat = false) => {
        const canvas = Object.assign(document.createElement("canvas"), { width, height });
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "#fff";
        ctx.fillRect(0, 0, width, height);
        ctx.fillStyle = "#222";
        ctx.fillRect(0, 0, 12, 12);
        // A white balloon plus a coloured caption or screentone. The scan has just one detection.
        ctx.fillStyle = "#dcb45a";
        ctx.fillRect(140, 150, 100, 110);
        if (!flat) {
          ctx.fillStyle = "#333";
          for (let x = 0; x < 100; x += 4) {
            ctx.fillRect(140 + x, 150, 2, 110);
            if (width === 1689) ctx.fillRect(30 + x, 30, 2, 100);
          }
        }
        if (width === 1689) {
          ctx.fillStyle = "#fff";
          ctx.fillRect(63, 63, 34, 34);
        }
        ctx.fillStyle = "#000";
        ctx.fillRect(74, 74, 12, 12);
        ctx.fillRect(184, 200, 16, 16);
        await ops.openBlob(new File([await bytes(canvas)], name), name);
        TypeRApp.setTool("lasso");
      };
      window.remember = () => {
        window.original = ops.reshapePage().data.slice();
        window.mask = ops.selectionFullMask(app.doc.state.selection);
      };
      window.verify = () => {
        const current = ops.reshapePage().data;
        let outside = 0, inside = 0;
        for (let i = 0; i < mask.length; i++) {
          const k = i * 4;
          if (mask[i]) inside += current[k] !== original[k];
          else for (let c = 0; c < 4; c++) outside += current[k + c] !== original[k + c];
        }
        if (outside || inside < 100) throw Error(JSON.stringify({ outside, inside }));
      };
      window.verifyFlat = () => {
        const { doc } = app;
        if (doc.state.layers.some(layer => layer.paint?.some(op => op.t === "patch"))) throw Error("Unexpected generated layer");
        const clean = doc.state.layers.find(layer => layer.clean);
        if (clean?.paint.length !== 2) throw Error("Expected both fills on TypeR Clean");
        const data = ops.reshapePage().data;
        const rgb = (x, y) => Array.from(data.slice((y * doc.width + x) * 4, (y * doc.width + x) * 4 + 3));
        return [rgb(80, 80), rgb(190, 208)];
      };
      const detect = TypeRTextMask.detect;
      TypeRTextMask.detect = async (page, options) => {
        const { width, height } = page;
        if (width === 1689) return detect(page, options);
        const mask = new Uint8Array(width * height);
        if (width !== 700) for (const [x, y] of [[74,74], [184,200]]) {
          for (let j = y; j < y + 16; j++) mask.fill(1, j * width + x, j * width + x + 16);
        }
        return { mask };
      };
      await fixture("manual.png");
      ops.lasso([[60,60],[100,60],[100,100],[60,100]], "new");
      ops.lasso([[75,75],[85,75],[85,85],[75,85]], "subtract");
      ops.lasso([[180,190],[210,190],[210,220],[180,220]], "add");
      remember();
    });
    const button = name => page.locator("#ctxbar").getByRole("button", { name, exact: true });
    const toggle = page.locator("#ctxbar .ctxbar__once input");
    const settings = page.locator("dialog.modal--settings");
    const advanced = settings.locator(".gensettings__advanced");
    const prompt = advanced.locator("textarea");
    const defaultPrompt = await page.evaluate(() => TypeRGenerative.GEMINI_DEFAULT_PROMPT);
    const custom = "Remove all lettering and sound effects.\nPreserve the original screentone.";
    const openSettings = async () => {
      await page.keyboard.press("ControlOrMeta+k");
      await settings.locator(".settings__nav").getByRole("button", { name: "Generative Fill" }).click();
    };
    const saveSettings = () => settings.locator(".modal__foot .btn--main").click();
    const done = () => page.waitForFunction(() => TypeRPhotoshop.app.doc.state.layers.some(layer => layer.paint?.some(op => op.t === "patch")));
    const ai = settings.getByRole("checkbox", { name: /Enable generative AI/ });
    await openSettings();
    assert.equal(await ai.isChecked(), true);
    await ai.uncheck();
    assert.equal(await settings.locator(".gensettings select").first().isVisible(), false);
    await saveSettings();
    await button("Generative Fill").waitFor({ state: "hidden" });
    await page.keyboard.press("Alt+Shift+g");
    assert.equal(await page.evaluate(async () => {
      const account = TypeRGenerative.load();
      if (account.enabled || !account.oneGeneration || TypeRGenerative.ready(account)) return false;
      try {
        await TypeRGenerative.generate({ settings: { ...account, enabled: true } });
      } catch (error) { return error.name === "AbortError"; }
      return false;
    }), true);
    await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
    assert.equal(await page.getByRole("menuitem", { name: /Generative Fill|One Generation/ }).count(), 0);
    await page.keyboard.press("Escape");
    await openSettings();
    assert.equal(await ai.isChecked(), false);
    await ai.check();
    await saveSettings();
    await button("Generative Fill").click();
    assert.equal(await toggle.isChecked(), true, "Gemini defaults to one generation per page");
    assert.match(await toggle.locator("..").getAttribute("title"), /Save credits/);
    assert.match(defaultPrompt, /sound effects \(SFX\).*outlined lettering/);
    assert.ok(defaultPrompt.split(/\s+/).length < 60);
    await button("Generate").click();
    await done();
    const [request] = await page.evaluate(() => { verify(); return requests; });
    assert.equal(await page.evaluate(() => requests.length), 1);
    assert.deepEqual([request.model, request.width, request.height, request.corner, request.text], ["nano-banana", 620, 840, 34, 0]);
    const edit = "Edit the attached image and send back the edited image, at the same size and framing. ";
    assert.equal(request.prompt, defaultPrompt);
    await openSettings();
    assert.equal(await prompt.isVisible(), false);
    await advanced.locator("summary").click();
    assert.equal(await prompt.getAttribute("placeholder"), defaultPrompt);
    await advanced.getByRole("button", { name: "Edit default prompt" }).click();
    assert.equal(await prompt.inputValue(), defaultPrompt);
    await prompt.fill(custom.split("\n")[0]);
    await prompt.press("Enter");
    await page.keyboard.insertText(custom.split("\n")[1]);
    await saveSettings();
    assert.equal(await page.evaluate(() => TypeRGenerative.load().oneGenerationPrompt), custom);
    await openSettings();
    assert.match(await advanced.locator("summary").innerText(), /Custom prompt/);
    await advanced.locator("summary").click();
    assert.equal(await prompt.inputValue(), custom);
    await advanced.getByRole("button", { name: "Reset to Default" }).click();
    assert.equal(await prompt.inputValue(), "");
    await settings.getByRole("button", { name: "Cancel", exact: true }).click();
    assert.equal(await page.evaluate(() => TypeRGenerative.load().oneGenerationPrompt), custom);
    await page.evaluate(async () => {
      TypeRPhotoshop.ops.undo();
      if (TypeRPhotoshop.ops.reshapePage().data.some((v, i) => original[i] !== v)) throw Error("Undo left changes");
      await fixture("detected.png", 640, 960);
    });
    await button("Detect Text").click();
    await button("Remove Text").waitFor();
    await openSettings();
    await ai.uncheck();
    await saveSettings();
    await toggle.waitFor({ state: "hidden" });
    assert.equal(await button("Remove Text").getAttribute("title"), "Only on Plain Backgrounds");
    await page.evaluate(() => { TypeRApp.startTextBatch(TypeRPhotoshop.app.docs.slice(-2)); });
    const plainBatch = page.locator("dialog.modal--tbatch");
    await plainBatch.waitFor();
    assert.deepEqual(await plainBatch.getByLabel("Text to remove").locator("option").allTextContents(), ["Only on Plain Backgrounds"]);
    await plainBatch.getByRole("button", { name: "Cancel", exact: true }).click();
    await openSettings();
    await ai.check();
    await saveSettings();
    assert.equal(await page.evaluate(() => TypeRGenerative.load().oneGenerationPrompt), custom);
    assert.equal(await toggle.isChecked(), true);
    const left = () => page.evaluate(() => TypeRPhotoshop.app.doc.state.selection.bounds.left);
    assert.equal(await left(), 68, "3 px detection margin plus 3 px for One Generation");
    await toggle.uncheck();
    assert.equal(await page.evaluate(() => TypeRGenerative.load().oneGeneration), false);
    assert.equal(await left(), 71);
    await toggle.check();
    assert.equal(await left(), 68, "toggling does not accumulate extra dilation");
    await page.evaluate(() => remember());
    await button("Remove Text").click();
    await done();
    assert.equal(await page.evaluate(() => { verify(); return requests.length; }), 2);
    assert.equal(await page.evaluate(() => TypeRPhotoshop.ops.reshapePage().data[(80 * 640 + 80) * 4]), 255,
      "Remove Text preserves white paper even if Gemini draws grey over the caption");
    await page.evaluate(async () => {
      await fixture("scan.png", 1689, 2400);
      await fixture("balloons.png", 660, 880, true);
      await fixture("empty.png", 700, 800);
      await fixture("long.png", 600, 4800);
      TypeRApp.startTextBatch(TypeRPhotoshop.app.docs.slice(-4));
    });
    const modal = page.locator("dialog.modal--tbatch");
    assert.equal(await modal.getByLabel("One Generation").isChecked(), true);
    await modal.getByRole("button", { name: "Start Now" }).click();
    await done();
    const batch = await page.evaluate(() => requests.slice(2).map(r => [r.width, r.height]));
    assert.deepEqual(batch, [[1689, 2400], [600, 666]], "one native-resolution crop for both selections on the long strip");
    assert.deepEqual(await page.evaluate(() => requests.slice(1).map(r => r.prompt)), Array(3).fill(edit + custom));
    assert.deepEqual(await page.evaluate(() => {
      const scan = TypeRPhotoshop.app.docs.find(doc => doc.width === 1689);
      const patch = scan.state.layers.find(layer => layer.paint?.some(op => op.t === "patch")).paint[0];
      return [patch.clip.x, TypeRPhotoshop.ops.reshapePage(null, scan).data[(80 * scan.width + 63) * 4]];
    }), [58, 136], "the white outline is fully replaced before the feather starts");
    assert.equal(await page.evaluate(() => TypeRPhotoshop.app.docs.find(doc => doc.width === 660).state.layers.find(layer => layer.clean)?.paint.length), 2);

    // Both colours are recovered locally even when Google is disconnected.
    const localDone = () => page.waitForFunction(() => TypeRPhotoshop.app.doc.state.layers.some(layer => layer.clean && layer.paint?.length));
    const checkLocal = async () => {
      await localDone();
      assert.deepEqual(await page.evaluate(() => verifyFlat()), [[255, 255, 255], [220, 180, 90]]);
      assert.equal(await page.evaluate(() => requests.length), 4);
    };
    await page.evaluate(async () => {
      geminiState({ connected: false });
      await fixture("flat-detected.png", 620, 840, true);
    });
    await button("Detect Text").click();
    await button("Remove Text").waitFor();
    await page.evaluate(() => remember());
    await button("Remove Text").click();
    await checkLocal();
    await page.evaluate(async () => {
      verify();
      const { ops } = TypeRPhotoshop;
      ops.undo();
      if (ops.reshapePage().data.some((v, i) => original[i] !== v)) throw Error("Undo left local fills");
      await fixture("flat-manual.png", 620, 840, true);
      ops.lasso([[60,60],[100,60],[100,100],[60,100]], "new");
      ops.lasso([[170,185],[210,185],[210,230],[170,230]], "add");
      remember();
    });
    await button("Generative Fill").click();
    await button("Generate").click();
    await checkLocal();
    await page.evaluate(async () => {
      verify();
      await fixture("flat-batch.png", 620, 840, true);
      TypeRApp.startTextBatch([TypeRPhotoshop.app.doc]);
    });
    await modal.getByRole("button", { name: "Start Now" }).click();
    await checkLocal();
    // A custom request still uses the model, even on an entirely plain page.
    await page.evaluate(async () => {
      geminiState({ connected: true });
      await fixture("flat-prompt.png", 620, 840, true);
      TypeRPhotoshop.ops.lasso([[60,60],[100,60],[100,100],[60,100]], "new");
    });
    await page.locator("#ctxbar .ctxbar__prompt").fill("Paint it blue");
    await button("Generate").click();
    await done();
    assert.equal(await page.evaluate(() => requests.length), 5);
    assert.match(await page.evaluate(() => requests[4].prompt), /Paint it blue/);
    assert.ok(!(await page.evaluate(() => requests[4].prompt)).includes(custom));
    // Turn the mode off. With an explicit prompt, both parts should get separate crops again.
    await page.evaluate(async () => {
      await fixture("normal.png");
      const { ops } = TypeRPhotoshop;
      ops.lasso([[60,60],[100,60],[100,100],[60,100]], "new");
      ops.lasso([[180,190],[210,190],[210,220],[180,220]], "add");
    });
    await page.keyboard.press("Alt+Shift+g");
    await page.waitForFunction(() => !TypeRGenerative.load().oneGeneration);
    await openSettings();
    assert.equal(await advanced.isVisible(), false);
    await saveSettings();
    await page.locator("#ctxbar .ctxbar__prompt").fill("Paint it blue");
    await button("Generate").click();
    await page.waitForFunction(() => TypeRPhotoshop.app.doc.state.layers.filter(l => l.paint?.some(op => op.t === "patch")).length === 2);
    assert.deepEqual(await page.evaluate(() => requests.slice(5).map(r => r.prompt.includes("Paint it blue") && r.height < 840)), [true, true]);
    // A disconnected batch can still clean a flat page following one that needs art.
    await page.keyboard.press("Alt+Shift+g");
    await page.waitForFunction(() => TypeRGenerative.load().oneGeneration);
    await page.evaluate(async () => {
      geminiState({ connected: false });
      await fixture("retry.png", 680, 840);
      await fixture("offline.png", 620, 840, true);
      TypeRApp.startTextBatch(TypeRPhotoshop.app.docs.slice(-2));
    });
    await modal.getByRole("button", { name: "Start Now" }).click();
    await localDone();
    assert.deepEqual(await page.evaluate(() => verifyFlat()), [[255, 255, 255], [220, 180, 90]]);
    assert.equal(await page.evaluate(() => requests.length), 7);
    const failed = page.locator(".gentray__job.is-failed");
    assert.match(await failed.innerText(), /Reconnect to Google/);
    await page.evaluate(() => geminiState({ connected: true }));
    await failed.getByRole("button", { name: "Try again" }).click();
    await page.waitForFunction(() => TypeRPhotoshop.app.docs.find(doc => doc.width === 680).state.layers.some(l => l.paint?.some(op => op.t === "patch")));
    assert.deepEqual(await page.evaluate(() => requests.slice(7).map(r => r.width)), [680]);
    assert.equal(await page.evaluate(() => requests[7].prompt), edit + custom);
    await openSettings();
    await advanced.locator("summary").click();
    await advanced.getByRole("button", { name: "Reset to Default" }).click();
    await saveSettings();
    assert.equal(await page.evaluate(() => TypeRGenerative.load().oneGenerationPrompt), "");
    // An empty prompt can explicitly bypass the local shortcut.
    await page.evaluate(async () => {
      await fixture("force.png", 620, 840, true);
      TypeRPhotoshop.ops.lasso([[60,60],[100,60],[100,100],[60,100]], "new");
    });
    if (await button("Generative Fill").isVisible()) await button("Generative Fill").click();
    await page.locator("#ctxbar .ctxbar__prompt").fill("");
    await button("Generate").click({ modifiers: ["Shift"] });
    await done();
    assert.equal(await page.evaluate(() => requests.length), 9);
    // Check every built-in model, including switches within Adobe and fal.ai.
    await openSettings();
    const pane = settings.locator(".gensettings");
    const serviceSelect = pane.getByText("Service", { exact: true }).locator("../select");
    const modelSelect = pane.getByText("Model", { exact: true }).locator("../select");
    const models = await page.evaluate(() => Object.entries(TypeRGenerative.SERVICES).map(([name, info]) => [name, info.models]));
    for (const [service, list] of models) {
      await serviceSelect.selectOption(service);
      for (const [id, label] of list) {
        await modelSelect.selectOption(id);
        const nano = label.includes("Nano Banana");
        assert.equal(await pane.getByRole("checkbox", { name: /One Generation/ }).isVisible(), nano, service + "/" + id);
        assert.equal(await advanced.isVisible(), nano, id);
      }
    }
    await serviceSelect.selectOption("fal");
    await modelSelect.selectOption("fal-ai/nano-banana-pro/edit");
    await advanced.locator("summary").click();
    await prompt.fill(custom);
    await pane.locator(".gensettings__key input").last().fill("test-fal");
    await saveSettings();
    await page.evaluate(() => fixture("fal.png"));
    await button("Detect Text").click();
    await button("Remove Text").waitFor();
    await toggle.waitFor();
    await page.evaluate(() => remember());
    await button("Remove Text").click();
    await done();
    const fal = await page.evaluate(() => { verify(); return requests.slice(9); });
    assert.equal(fal.length, 1);
    assert.deepEqual([fal[0].service, fal[0].model, fal[0].width, fal[0].height, fal[0].prompt, fal[0].ratio, fal[0].size],
      ["fal", "fal-ai/nano-banana-pro/edit", 620, 840, custom, "3:4", "2K"]);

    // The batch's model can differ from the editor's. Pricing follows its own switch.
    await page.evaluate(async () => {
      await fixture("adobe.png");
      TypeRApp.startTextBatch([TypeRPhotoshop.app.doc]);
    });
    const batchModel = modal.locator(".tbatch__generation select");
    const batchOnce = modal.getByLabel("One Generation");
    await batchModel.selectOption("fal|fal-ai/nano-banana-2/edit");
    assert.match(await modal.innerText(), /per picture/);
    await batchOnce.uncheck();
    assert.match(await modal.innerText(), /each text over the art/);
    await batchModel.selectOption("adobe|firefly-fill");
    assert.equal(await batchOnce.isVisible(), false);
    await batchModel.selectOption("adobe|gemini-3.1-flash-image");
    await batchOnce.check();
    await modal.getByRole("button", { name: "Start Now" }).click();
    await done();
    assert.deepEqual(await page.evaluate(() => requests.slice(10).map(r => [r.service, r.model, r.width, r.height, r.prompt])),
      [["adobe", "gemini-3.1-flash-image", 620, 840, custom]]);

    // A missing API key can be supplied later. Retry must still use the chosen Google
    // model, even though fal.ai remains selected in the editor.
    await page.evaluate(async () => {
      await fixture("google-api.png");
      TypeRApp.startTextBatch([TypeRPhotoshop.app.doc]);
    });
    await batchModel.selectOption("google|gemini-2.5-flash-image");
    await modal.getByRole("button", { name: "Start Now" }).click();
    assert.match(await failed.innerText(), /Google Gemini needs an API key/);
    await openSettings();
    await pane.locator(".gensettings__key input").first().fill("test-google");
    await saveSettings();
    await failed.getByRole("button", { name: "Try again" }).click();
    await done();
    assert.deepEqual(await page.evaluate(() => requests.slice(11).map(r => [r.service, r.model, r.width, r.height, r.prompt, r.ratio])),
      [["google-api", "gemini-2.5-flash-image", 620, 840, custom, "3:4"]]);
    // A Moji block and a mask from a different detector, both already clipped
    // to the lasso. Changing the extra margin cannot fill the hole or leak out.
    for (const engine of ["typer", "safink"]) {
      await page.evaluate(async (engine) => {
        await fixture(engine + "-lasso.png");
        TypeRTextMask.setEngine(engine);
        const { ops, app } = TypeRPhotoshop;
        ops.lasso([[71,65],[110,65],[110,115],[71,115]], "new");
        ops.rectangle(76,75,79,80,"subtract");
        window.limit = ops.selectionFullMask(app.doc.state.selection);
        TypeRTextMask.detect = async ({ width, height }, { scope }) => {
          if (!scope?.mask) throw Error("Missing lasso");
          const mask = new Uint8Array(width * height);
          for (let y = 74; y < 90; y++) mask.fill(1, y * width + 74, y * width + 90);
          mask.forEach((v, i) => { if (!limit[i]) mask[i] = 0; });
          if (engine === "safink") return { mask };
          return { blocks: [{ type: 0, left: 74, top: 74, right: 90, bottom: 90,
            x: 0, y: 0, w: width, h: height, mask }] };
        };
      }, engine);
      await page.keyboard.press("Alt+Shift+d");
      await button("Remove Text").waitFor();
      for (const once of [true, false, true]) {
        await toggle.setChecked(once);
        const inside = await page.evaluate(() => {
          const { ops, app } = TypeRPhotoshop;
          const selected = ops.selectionFullMask(app.doc.state.selection);
          return [selected[82 * app.doc.width + 84], selected.some((v, i) => v && !limit[i])];
        });
        assert.deepEqual(inside, [1, false], engine + " respects the lasso with One Generation " + once);
      }
    }
    console.log("One Generation OK: Gemini app, Google API, fal.ai, Adobe, local white and colour fills without Google, mixed pages, original pixels, manual mask with a hole, detection, undo, batch, custom prompt, shortcut and normal crops");
  } finally {
    await browser.close();
    server.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
