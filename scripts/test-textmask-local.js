// Run with node scripts/test-textmask-local.js. No network or model required.
"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const source = (name) => fs.readFileSync(path.join(__dirname, "../web", name + ".js"), "utf8");

const worker = vm.createContext({ self: {}, importScripts() {} });
vm.runInContext(source("textmask-worker") + "\nthis.api = { paint, blocksOf, tiles, mergeBlocks, pageSpan, screened };", worker);
const { blocksOf, tiles, mergeBlocks } = worker.api;
// The model's output, as the worker draws it
const paint = (mask, width, tile, boxes, proto, confidence, blocks) => worker.api.paint(mask, width, tile, blocksOf(boxes, proto, confidence, blocks ? 4 : 1, tile.inputW, tile.inputH), blocks);
const strips = [...tiles(800, 9000)];
assert.equal(strips[0].y, 0);
assert.equal(strips.at(-1).y + strips.at(-1).height, 9000);
for (let i = 1; i < strips.length; i++) assert.ok(strips[i].y < strips[i - 1].y + strips[i - 1].height);

// Duplicate box, separate box, below threshold. Only the first prototype is positive.
const boxes = { dims: [1, 6, 4], data: [
  2, 2, 6, 4,  4, 4, 4, 4,  4, 4, 4, 8,  4, 4, 4, 8,
  0.9, 0.8, 0.7, 0.1,  1, 1, -1, 1,
] };
const proto = { dims: [1, 1, 2, 2], data: [1, 1, 1, 1] };
const mask = new Uint8Array(16);
const tile = { x: 0, y: 1, width: 4, height: 2, sx: 2, sy: 2, padX: 0, padY: 2, inputW: 8, inputH: 8 };
assert.equal(paint(mask, 4, tile, boxes, proto, 0.2), 2);
assert.deepEqual([...mask], [0,0,0,0, 1,1,0,0, 1,1,0,0, 0,0,0,0]);

// One bubble, a lower-scoring SFX at the same place, a faint prediction
// and a sign. Undo padding, scaling and the strip's origin.
const output = { dims: [1, 40, 4], data: [
  10, 10, 30, 50,  14, 14, 14, 14,  8, 8, 8, 8,  8, 8, 8, 8,
  .9, .1, .1, .1,  .1, .1, .34, .1,  .1, .8, .1, .1,  .1, .1, .1, .6,
] };
output.data.push(...new Array(31 * 4).fill(0), 1, 0, 0, -1);
const planes = { dims: [1, 32, 11, 20], data: new Float32Array(32 * 11 * 20) };
for (let i = 0; i < 11 * 20; i++) planes.data[31 * 11 * 20 + i] = i < 3 * 20 ? 1 : -1;
const boxes4 = [];
paint(null, 40, { ...tile, width: 40, height: 20, y: 100, inputW: 80, inputH: 44 }, output, planes, .35, boxes4);
assert.deepEqual([...boxes4[0].mask], [1,1,1,1, 0,0,0,0, 0,0,0,0, 0,0,0,0]);
assert.deepEqual([...boxes4[1].mask], [0,0,0,0, 1,1,1,1, 1,1,1,1, 1,1,1,1]);
assert.deepEqual(Array.from(boxes4, b => [b.left, b.top, b.right, b.bottom, b.type]), [[3,104,7,108,0], [23,104,27,108,3]]);
const whole = { ...boxes4[0], top: 80, bottom: 115, clipped: false };
const fragment = { ...whole, tile: {}, type: 1, top: 105, score: .99, clipped: true };
assert.deepEqual(Array.from(mergeBlocks([fragment, whole, boxes4[1]]), b => b.type), [0,3]);
// Two different frames around the same lettering, even across categories.
// Matching rectangles alone cannot tell these from neighbouring letters.
const wide = { tile, type: 0, score: .95, left: 10, top: 20, right: 20, bottom: 30, mask: new Uint8Array(100) };
const tight = { ...wide, type: 2, score: .7, left: 12, top: 23, right: 17, bottom: 27, mask: new Uint8Array(20) };
assert.equal(mergeBlocks([tight, wide]).length, 2);
tight.mask.fill(1);
for (let y = 3; y < 7; y++) wide.mask.fill(1, y * 10 + 2, y * 10 + 7);
assert.deepEqual(Array.from(mergeBlocks([tight, wide]), b => b.type), [0]);
assert.equal(mergeBlocks([{ ...tight, type: 0 }, wide]).length, 1);
wide.mask.fill(0).fill(1, 0, 20);
assert.equal(mergeBlocks([tight, wide]).length, 2);
assert.ok([...tiles(1400, 9800, 2048)].every(t => t.height <= 2048));

// The same manga page at different resolutions, including the former 2048 px cut.
// A long strip still needs overlapping crops in either orientation.
const regions = (w, h) => [...tiles(w, h, worker.api.pageSpan(w, h))];
for (const [w, h] of [[1406, 2000], [1440, 2049], [2812, 4000], [6000, 4218]]) {
  assert.equal(regions(w, h).length, 1);
}
for (const [w, h] of [[2400, 15000], [15000, 2400]]) {
  const axis = w > h ? "x" : "y", size = w > h ? "width" : "height";
  const parts = regions(w, h);
  assert.ok(parts.length > 1);
  assert.equal(parts[0][axis], 0);
  assert.equal(parts.at(-1)[axis] + parts.at(-1)[size], 15000);
  for (let i = 1; i < parts.length; i++) assert.ok(parts[i][axis] < parts[i - 1][axis] + parts[i - 1][size]);
}

// A grey fill alone isn't a screen. Sample only the current strip, including its offset.
const stripe = { x: 0, y: 1300, width: 80, height: 1300 };
const paper = new Uint8ClampedArray(80 * 2600 * 4).fill(180);
assert.equal(worker.api.screened(paper, 80, stripe), false);
for (let i = paper.length / 2; i < paper.length; i += 4) {
  paper[i] = paper[i + 1] = paper[i + 2] = i % 8 ? 155 : 205;
  paper[i + 3] = 255;
}
assert.equal(worker.api.screened(paper, 80, stripe), true);
assert.equal(worker.api.screened(paper, 80, { ...stripe, y: 0 }), false);
assert.equal(worker.api.screened(paper, 80, { ...stripe, height: 900 }), false);

// An enhanced pass can split a bubble and give it a higher score. Keep the
// original mask and type, but accept a previously missed neighbouring line.
const detail = { detail: true };
const splitLine = { ...whole, tile: detail, type: 2, score: .99, bottom: 93 };
const adjacent = { ...splitLine, left: whole.right, right: whole.right + 4 };
const combined = mergeBlocks([splitLine, adjacent, whole]);
assert.deepEqual(Array.from(combined, b => b.type), [0, 2]);
assert.equal(combined[0].mask, whole.mask);
assert.equal(combined[1].left, whole.right);

// The same worker sends both sizes. A quota error on the extra view must
// preserve the first detection, while a failed primary request still propagates.
async function checkExtraPass() {
  const calls = [];
  class Canvas {
    constructor(width, height) { this.width = width; this.height = height; }
    async convertToBlob() { return this; }
    getContext() {
      return {
        canvas: this, filter: "none", fillRect() {}, drawImage() {}, putImageData() {},
        getImageData: () => ({ data: new Uint8ClampedArray(this.width * this.height * 4) }),
      };
    }
  }
  const online = vm.createContext({ self: { name: "typer-online" }, importScripts() {},
    ImageData: class {}, OffscreenCanvas: Canvas, performance, AbortSignal, atob });
  vm.runInContext(source("textmask-worker") + "\nthis.run = run;", online);
  online.fetch = async (_, { body: canvas }) => {
    calls.push(canvas.height);
    if (calls.length > 1) return { status: 429, headers: { get: () => "60" }, json: async () => ({ detail: "quota" }) };
    const blocks = [{ left: 16, top: 100, right: 48, bottom: 200, type: 0, score: .9, x: 0, y: 0, w: 1, h: 1, cells: "AAE=" }];
    return { ok: true, json: async () => ({ blocks }) };
  };
  const data = new Uint8ClampedArray(800 * 1300 * 4);
  for (let i = 0; i < data.length; i += 4) data.fill(i % 8 ? 155 : 205, i, i + 4);
  const page = { data, width: 800, height: 1300, confidence: .35 };
  const result = await online.run(page);
  assert.deepEqual(calls, [1280, 864]);
  assert.equal(result.blocks.length, 1);
  assert.equal(result.blocks[0].top, Math.round(100 * 1300 / 1280));
  await assert.rejects(online.run(page), /quota/);
}

// A narrow crop on a long webtoon. An excluded prediction must not grow
// back into the selection, even when its bounding box crosses the hole.
async function checkScopedMasks() {
  const page = { width: 80, height: 2000, data: new Uint8ClampedArray(80 * 2000 * 4).fill(255) };
  const scope = { left: 12, top: 1490, width: 24, height: 16, mask: new Uint8Array(24 * 16).fill(1) };
  const index = (x, y) => (scope.top + y) * page.width + scope.left + x;
  scope.mask[8 * 24 + 6] = scope.mask[8 * 24 + 18] = 0;
  page.data[4 * index(18, 8)] = 0;
  class Worker {
    constructor(url, options) { this.name = options.name; }
    terminate() {}
    postMessage({ data, width, height, referenceSize }) {
      assert.deepEqual([width, height, referenceSize], [24, 16, 116]);
      assert.equal(data[4 * (8 * 24 + 18)], 255);
      const mask = new Uint8Array(24 * 16);
      mask[8 * 24 + 18] = 1;
      if (this.name === "typer") {
        this.onmessage({ data: { blocks: [{ type: 0, left: 0, top: 0, right: 24, bottom: 16, mask }] } });
      } else {
        mask[8 * 24 + 5] = 1;
        this.onmessage({ data: { mask } });
      }
    }
  }
  const window = {};
  vm.runInNewContext(source("textmask"), { window, Worker, clearTimeout, setTimeout: () => 0 });
  const api = window.TypeRTextMask;
  const opts = { scope, grow: 3, link: 1 };
  const typed = await api.detect(page, { ...opts, engine: "typer" });
  assert.equal(typed.blocks.length, 0);
  const { mask, grown, summary } = await api.detect(page, { ...opts, engine: "safink" });
  assert.equal(summary.count, 1);
  assert.equal(mask[index(5, 8)], 1);
  assert.equal(mask[index(18, 8)], 0);
  assert.equal(grown[index(4, 8)], 1);
  assert.equal(grown[index(6, 8)], 0);
  assert.equal(grown[index(17, 8)], 0);
  assert.equal(page.data[4 * index(18, 8)], 0);
}

async function checkChoice() {
  let prefs = '{"confidence":0.4}';
  let calls = 0, terminated = 0;
  const window = {
    localStorage: { getItem: () => prefs, setItem: (_, value) => { prefs = value; } },
    addEventListener() {},
  };
  const model = Uint8Array.of(1,0,0,0,0,0,0,0,0);
  const box = { left: 0, top: 0, right: 3, bottom: 3, type: 0, mask: model };
  class Worker {
    constructor(url, options) { this.name = options.name; }
    postMessage({ confidence }) {
      if (this.name === "typer") {
        assert.equal(confidence, .35);
        this.onmessage({ data: { blocks: [{ ...box }] } });
        return;
      }
      assert.equal(confidence, 0.4);
      this.onmessage({ data: { error: "model unavailable" } });
    }
    terminate() { terminated++; }
  }
  vm.runInNewContext(source("textmask"), {
    window, Worker, document: { addEventListener() {} }, clearTimeout, setTimeout,
    fetch() { calls++; throw Error("unexpected request"); },
  });
  const api = window.TypeRTextMask;
  assert.equal(api.load().engine, "typer");
  assert.equal(api.load().confidence, .35);
  assert.deepEqual([...api.load().types], [true,true,true,false]);
  prefs = '{"local":false}';
  assert.equal(api.load().engine, "typer");
  prefs = '{"local":true,"confidence":0.4}';
  assert.equal(api.load().engine, "safink");
  api.setEngine("typer");
  api.watch();
  const data = new Uint8ClampedArray(36).fill(255);
  data.fill(0, 16, 19);
  const page = { data, width: 3, height: 3 };
  const { blocks } = await api.detect(page);
  const types = api.load().types;
  assert.deepEqual([...api.combineBlocks(page, blocks, types)], [0,0,0,0,1,0,0,0,0]);
  const changed = api.correctBlock(blocks, blocks[0], 3);
  assert.equal(changed[0].mask, blocks[0].mask);
  assert.equal(blocks[0].type, 0);
  assert.ok(!api.combineBlocks(page, changed, types).some(Boolean));
  types[3] = true;
  api.setTypes(types);
  assert.equal(api.combineBlocks(page, changed, api.load().types)[4], 1);
  assert.equal(api.correctBlock(changed, changed[0], -1).length, 0);
  for (box.type of [1, 2, 3]) {
    const found = await api.detect(page);
    assert.deepEqual([...found.blocks[0].mask], [...model]);
  }
  const grown = await api.detect(page, { grow: 1 });
  assert.deepEqual([...grown.blocks[0].mask], [1,1,0,1,1,0,0,0,0]);
  for (box.mask of [new Uint8Array(9), new Uint8Array(9).fill(1), new Uint8Array(2)]) {
    assert.deepEqual([...(await api.detect(page)).blocks[0].mask], [...blocks[0].mask]);
  }
  // A bubble on paper with art in its box
  box.type = 0;
  box.mask = new Uint8Array([0,0,0,0,1,0,0,0,0]);
  data.fill(0, 20, 23);
  assert.deepEqual([...(await api.detect(page)).blocks[0].mask], [0,0,0,0,1,0,0,0,0]);
  box.mask = model;
  for (let i = 0; i < 9; i++) data[i * 4] = i * 28;
  assert.deepEqual([...(await api.detect(page)).blocks[0].mask], [...model]);
  box.mask = new Uint8Array(9);
  assert.ok((await api.detect(page)).blocks[0].mask.some(Boolean));
  api.setEngine("safink");
  assert.equal(JSON.parse(prefs).engine, "safink");
  assert.equal(JSON.parse(prefs).local, undefined);
  assert.deepEqual(JSON.parse(prefs).types, [true,true,true,true]);
  await assert.rejects(api.detect(page), /model unavailable/);
  assert.equal(terminated, 2);
  assert.equal(calls, 0);
  vm.runInNewContext(source("textmask"), { window });
  assert.equal(window.TypeRTextMask.load().engine, "safink");
  assert.deepEqual([...window.TypeRTextMask.load().types], [true,true,true,true]);
}

// TypeR's server: what it answers, then this device when it's full, without asking again at once
async function checkOnline() {
  let refuse = null, now = 1e9;
  const asked = [], storage = {};
  class Worker {
    constructor(file, { name }) { this.name = name; }
    postMessage({ api, install, confidence }) {
      assert.equal(confidence, .35);
      asked.push([this.name, api, install]);
      const online = this.name === "typer-online";
      this.onmessage({ data: online && refuse ? refuse : { blocks: [], device: online ? "online" : "wasm" } });
    }
    terminate() {}
  }
  const window = { crypto: globalThis.crypto, addEventListener() {}, localStorage: { getItem: (key) => storage[key] ?? null, setItem(key, value) { storage[key] = value; } } };
  vm.runInNewContext(source("textmask"), { window, Worker, document: {}, clearTimeout, setTimeout: (...args) => setTimeout(...args).unref(), console: { warn() {} }, Date: { now: () => now } });
  const api = window.TypeRTextMask;
  const page = { data: new Uint8ClampedArray(4), width: 1, height: 1 };
  api.setEngine("typer-online");
  assert.ok(api.typed(api.load().engine));
  assert.equal((await api.detect(page)).device, "online");
  assert.match(asked[0][1], /^https:/);
  assert.match(asked[0][2], /^[0-9a-f-]{36}$/);
  refuse = { error: "Too many pages for now.", kind: "quota", retry: 600 };
  let found = await api.detect(page);
  assert.deepEqual([found.device, found.fellBack], ["wasm", true]);
  now += 599e3;
  found = await api.detect(page);
  assert.equal(found.fellBack, false, "said once");
  assert.deepEqual(asked.map(([name]) => name), ["typer-online", "typer-online", "typer", "typer"]);
  assert.equal(asked[2][2], undefined, "nothing about the install without the server");
  now += 2e3;
  refuse = null;
  assert.equal((await api.detect(page)).device, "online");
  assert.equal(asked.at(-1)[2], asked[0][2], "the same install");
  // Suggested once, and only where the model ran without a graphics card
  assert.ok(!api.suggestsOnline({ device: "webgpu" }, "typer") && !api.suggestsOnline({ device: "wasm" }, "typer-online"));
  assert.ok(api.suggestsOnline({ device: "wasm" }, "typer") && !api.suggestsOnline({ device: "wasm" }, "typer"));
}
Promise.all([checkChoice(), checkOnline(), checkExtraPass(), checkScopedMasks()]).then(() => console.log("Local text detection checks passed."));

// Optional integration check with the same headless Chrome as the demos.
// node scripts/test-textmask-local.js --ui
// Only the model's output is synthetic. The selection, masks, history,
// worker lifetime, menus and storage all go through the editor.
async function checkEditor() {
  const { boot } = require("./whats-new-demos/harness");
  process.env.PORT = "0";
  const { browser, page, server, context } = await boot({ temporary: true, dpr: 1 });
  try {
    await context.route("**/textmask-worker.js", (route) => route.fulfill({
      contentType: "text/javascript",
      body: `self.onmessage = ({ data: { data, width, height, referenceSize } }) => {
        if (referenceSize) {
          if (width === 50) return self.postMessage({ blocks: [] });
          if (width === 100) return setTimeout(() => self.postMessage({ blocks: [
            { type: 0, left: 10, top: 10, right: 40, bottom: 40 }
          ] }), 250);
          if (width !== 120 || height !== 55 || referenceSize !== 300 ||
              data[(30*width+30)*4] !== 0 || data[(30*width+31)*4] !== 255) {
            return self.postMessage({ error: "Unexpected crop" });
          }
          return self.postMessage({ blocks: [
            { type: 0, left: 5, top: 5, right: 50, bottom: 50 },
            { type: 2, left: 55, top: 10, right: 85, bottom: 40 }
          ] });
        }
        self.postMessage({ blocks: [
          { type: 0, left: 50, top: 50, right: 100, bottom: 100 },
          { type: 2, left: 120, top: 140, right: 170, bottom: 200, mask: new Uint8Array(3000).fill(1, 1250, 1300).fill(1, 1850, 1900) },
          { type: 3, left: 200, top: 200, right: 250, bottom: 240 }
        ] });
      };`,
    }));
    await page.evaluate(async () => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 300;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "white";
      ctx.fillRect(0, 0, 300, 300);
      // The SFX has an 8 px white outline on the right, with a grey
      // background beyond it. On the left the white paper continues.
      ctx.fillStyle = "#888";
      ctx.fillRect(178, 145, 20, 40);
      // A thicker stroke fading into the artwork below the previous row.
      ctx.fillStyle = "#fff";
      ctx.fillRect(178, 176, 1, 4);
      ctx.fillStyle = "#ccc";
      ctx.fillRect(179, 176, 1, 4);
      ctx.fillStyle = "black";
      for (const [x, y] of [[70, 70], [140, 160], [220, 220]]) ctx.fillRect(x, y, 10, 10);
      const blob = await new Promise(resolve => canvas.toBlob(resolve));
      await TypeRPhotoshop.ops.openBlob(new File([blob], "types.png"), "types.png");
      TypeRApp.setTool("lasso");
    });
    const detect = async () => {
      await page.locator("#ctxbar .ctxbar__gen").filter({ hasText: "Detect Text" }).click();
      await page.waitForSelector(".text-block");
    };
    // The first time, whoever updates is asked where Moji works; never again after the answer
    const button = page.locator("#ctxbar .ctxbar__gen").filter({ hasText: "Detect Text" });
    const choice = page.locator(".engine-choice");
    await button.click();
    await choice.waitFor();
    await page.keyboard.press("Escape");
    await choice.waitFor({ state: "hidden" });
    assert.equal(await page.evaluate(() => TypeRTextMask.load().chosen), false, "closed: asked again");
    assert.equal(await page.locator(".text-block").count(), 0, "closed: no detection");
    await page.route("https://detect.hayasaku.fr/**", (route) => route.fulfill({ status: 503, headers: { "access-control-allow-origin": "*" }, body: "{}" }));
    await button.click();
    await choice.locator("label").nth(1).click();
    await page.locator(".modal .btn--main").click();
    await page.waitForSelector(".text-block");
    assert.deepEqual(await page.evaluate(() => { const { engine, chosen } = TypeRTextMask.load(); return [engine, chosen]; }), ["typer-online", true]);
    await page.evaluate(() => TypeRPhotoshop.ops.deselect());
    // The settings button changes it, without starting anything
    await page.locator("#ctxbar").getByRole("button", { name: /^Detect Text options/ }).click();
    await page.locator(".menu__list--context .menu__item").first().click();
    assert.equal(await page.evaluate(() => TypeRTextMask.load().engine), "typer");
    assert.equal(await page.locator(".text-block").count(), 0);
    const pixels = () => page.evaluate(() => {
      const { ops, app } = TypeRPhotoshop;
      const full = ops.selectionFullMask(app.doc.state.selection);
      return [[10,10],[75,75],[145,165],[225,225]].map(([x,y]) => full?.[y * 300 + x] || 0);
    });
    await detect();
    assert.deepEqual(await pixels(), [0,1,1,0]);
    // Moji's SFX mask starts at x=120. Even without One Generation the
    // selection must reach past a 3 px outline and the 2 px inward feather.
    const sfxEdges = () => page.evaluate(() => {
      const { ops, app } = TypeRPhotoshop;
      const row = ops.selectionFullMask(app.doc.state.selection).subarray(165 * 300, 166 * 300);
      return [row.indexOf(1), row.lastIndexOf(1)];
    });
    const once = page.locator("#ctxbar .ctxbar__once input");
    await once.uncheck();
    assert.deepEqual(await sfxEdges(), [115, 179]);
    assert.equal(await page.evaluate(() => {
      const { ops, app } = TypeRPhotoshop;
      return ops.selectionFullMask(app.doc.state.selection).subarray(177 * 300, 178 * 300).lastIndexOf(1);
    }), 181);
    await once.check();
    assert.deepEqual(await sfxEdges(), [112, 182]);
    // The bar stays under the pointer when a type is ticked
    const place = () => page.evaluate(() => { const b = document.getElementById("ctxbar"); return [b.style.left, b.style.top]; });
    const before = await place();
    await page.locator("#ctxbar .text-types input").nth(2).click();
    assert.deepEqual(await pixels(), [0,1,0,0]);
    await page.waitForTimeout(100);
    assert.deepEqual(await place(), before);
    await page.locator('.text-block[data-kind="2"]').click();
    await page.keyboard.press("2");
    assert.deepEqual(await pixels(), [0,1,1,0]);
    await page.evaluate(() => TypeRPhotoshop.ops.lasso([[2,2],[22,2],[22,22],[2,22]], "add"));
    await page.keyboard.press("Alt+1");
    assert.deepEqual(await pixels(), [1,0,1,0]);
    await page.evaluate(() => TypeRPhotoshop.ops.undo());
    assert.deepEqual(await pixels(), [1,1,1,0]);
    await page.evaluate(() => TypeRPhotoshop.ops.redo());
    assert.deepEqual(await pixels(), [1,0,1,0]);
    await page.evaluate(() => TypeRPhotoshop.ops.deselect());
    await detect();
    assert.deepEqual(await pixels(), [0,0,1,0]);
    await page.locator('.text-block[data-kind="1"]').click();
    await page.keyboard.press("Delete");
    assert.deepEqual(await pixels(), [0,0,0,0]);
    await page.locator("#ctxbar .text-types input").nth(3).click();
    assert.deepEqual(await pixels(), [0,0,0,1]);
    await page.keyboard.press("Alt+1");
    await page.keyboard.press("Alt+3");
    // New lasso, hole through the lettering and another block wholly in a hole.
    // The full-page result above is cached, including its manual corrections.
    await page.evaluate(() => {
      const { ops, app } = TypeRPhotoshop;
      ops.lasso([[45,45],[165,45],[165,100],[45,100]], "new");
      ops.rectangle(76,60,81,90,"subtract");
      ops.rectangle(95,50,135,90,"subtract");
      window.limit = ops.selectionFullMask(app.doc.state.selection);
    });
    await detect();
    const scoped = () => page.evaluate(() => {
      const { ops, app } = TypeRPhotoshop;
      const full = ops.selectionFullMask(app.doc.state.selection);
      return [document.querySelectorAll(".text-block").length, full?.[75*300+75], full?.[75*300+76],
        full?.some((v,i) => v && !window.limit[i])];
    });
    assert.deepEqual(await scoped(), [1,1,0,false]);
    await page.keyboard.press("Alt+1");
    assert.equal(await page.evaluate(() => TypeRPhotoshop.app.doc.state.selection), null);
    await page.keyboard.press("Alt+1");
    assert.deepEqual(await scoped(), [1,1,0,false]);
    await page.evaluate(() => TypeRPhotoshop.ops.lasso([[2,2],[22,2],[22,22],[2,22]], "add"));
    await page.keyboard.press("Alt+1");
    assert.deepEqual(await pixels(), [1,0,0,0]);
    await page.keyboard.press("Alt+1");
    assert.deepEqual(await pixels(), [1,1,0,0]);
    await page.evaluate(() => TypeRPhotoshop.ops.deselect());
    await detect();
    assert.deepEqual(await pixels(), [0,1,0,1], "the cropped result did not replace the corrected page");
    // No detection leaves the original selection intact, including its history.
    await page.evaluate(() => {
      const { ops, app } = TypeRPhotoshop;
      ops.rectangle(5,5,55,55,"new");
      window.previous = app.doc.state.selection;
    });
    await page.keyboard.press("Alt+Shift+d");
    await page.getByText("No text found in the selection.", { exact: true }).waitFor({ timeout: 5000 });
    assert.ok(await page.evaluate(() => TypeRPhotoshop.app.doc.state.selection === window.previous));
    // Changing the selection while a worker is still running supersedes its answer.
    await page.evaluate(() => TypeRPhotoshop.ops.rectangle(50,50,150,150,"new"));
    await button.click();
    await page.evaluate(() => {
      const { ops, app } = TypeRPhotoshop;
      ops.rectangle(20,20,40,40,"new");
      window.previous = app.doc.state.selection;
    });
    await button.waitFor();
    await page.waitForTimeout(100);
    assert.ok(await page.evaluate(() => TypeRPhotoshop.app.doc.state.selection === window.previous));
    await page.evaluate(() => TypeRPhotoshop.ops.deselect());
    await detect();
    await page.keyboard.press("Alt+1");
    await page.keyboard.press("Alt+3");
    await page.reload();
    assert.deepEqual(await page.evaluate(() => TypeRTextMask.load().types), [false,true,false,true]);
    console.log("Text selection and history checks passed.");
  } finally {
    await browser.close();
    server.close();
  }
}
if (process.argv.includes("--ui")) checkEditor();
