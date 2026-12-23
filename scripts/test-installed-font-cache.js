// Run from the repository root with node --test scripts/test-installed-font-cache.js.
// Each VM stands in for a fresh renderer. A manually released Chromium query
// tests the ordering without timing the OS or opening Electron.
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "..", "web", "fonts.js"), "utf8");
const cacheName = "typer-web-installed-v1";
const id = "0/file.ttf";
const bytes = new Uint8Array([0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 11]);
const otherBytes = new Uint8Array([...bytes.slice(0, -1), 22]);
const revision = bytes.length + "/1/2";
const name = "Sample-Regular";
const removed = "Transient-Regular";
const added = "NewFace-Regular";

const nextTurn = () => new Promise((resolve) => setImmediate(resolve));
const eventually = async (condition, message) => {
  for (let turn = 0; turn < 1000; turn++) {
    if (condition()) return;
    await nextTurn();
  }
  assert.fail(message);
};
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
};
const track = (promise) => {
  const state = { done: false, promise };
  promise.then(() => { state.done = true; }, () => { state.done = true; });
  return state;
};

const database = (stores, blocked) => ({
  open(name) {
    const request = {};
    queueMicrotask(() => {
      if (name !== cacheName || blocked) {
        request.error = new Error("Storage unavailable");
        request.onerror?.();
        return;
      }
      const upgrade = !stores.has(name);
      if (upgrade) stores.set(name, new Map());
      const values = stores.get(name);
      request.result = {
        createObjectStore() {},
        close() {},
        transaction() {
          const tx = {
            objectStore() {
              const run = (action) => {
                const operation = {};
                queueMicrotask(() => {
                  operation.result = action();
                  operation.onsuccess?.();
                  queueMicrotask(() => tx.oncomplete?.());
                });
                return operation;
              };
              return {
                get: (key) => run(() => structuredClone(values.get(key))),
                put: (value, key) => run(() => values.set(key, structuredClone(value))),
                clear: () => run(() => values.clear()),
                delete: (key) => run(() => values.delete(key)),
              };
            },
          };
          return tx;
        },
      };
      if (upgrade) request.onupgradeneeded?.();
      request.onsuccess?.();
    });
    return request;
  },
});

const start = (stores, options = {}) => {
  const liveReady = deferred();
  const counts = { query: 0, nativeReads: 0, fileReads: 0, localLoads: 0 };
  const loaded = new Map();
  const document = { visibilityState: options.hidden ? "hidden" : "visible", fonts: { add: (face) => loaded.set(face.family, face.source), delete: (face) => loaded.delete(face.family) } };
  const navigator = { permissions: { query: async () => ({ state: options.permission || "granted" }) } };
  const list = options.names || [name, removed];
  const window = {
    document,
    navigator,
    TypeRDesktop: {
      platform: options.platform || "windows",
      windowsFontFiles: async () => [{ id, revision: options.revision || revision }],
      async readWindowsFont(file, current) {
        counts.fileReads++;
        return file === id && current === (options.revision || revision)
          ? (options.disk || bytes).slice() : null;
      },
    },
    async queryLocalFonts() {
      const query = ++counts.query;
      if (options.held) await liveReady.promise;
      if (options.rejectFirst && query === 1) throw new Error("Chromium font scan failed");
      return list.map((ps) => ({
        postscriptName: ps,
        fullName: ps.replace("-", " "),
        family: ps.split("-")[0],
        style: "Regular",
        async blob() {
          counts.nativeReads++;
          return new Blob([(ps === name ? bytes : otherBytes).slice()]);
        },
      }));
    },
  };
  class FontFace {
    constructor(family, source) {
      this.family = family;
      this.source = source;
    }
    async load() {
      if (typeof this.source !== "string") return this;
      counts.localLoads++;
      if (!options.css) throw new Error("Name lookup failed");
      return this;
    }
  }
  // Use the real digest with deterministic scheduling inside the VM.
  const crypto = { subtle: { async digest(algorithm, input) {
    assert.equal(algorithm, "SHA-256");
    const data = input instanceof ArrayBuffer ? new Uint8Array(input) : input;
    return Uint8Array.from(createHash("sha256").update(data).digest()).buffer;
  } } };
  const context = {
    window, document, navigator, FontFace, Blob, DataView, ArrayBuffer, Uint8Array,
    crypto, TextEncoder, setTimeout, clearTimeout, queueMicrotask,
    console: { warn() {}, log() {} },
    indexedDB: database(stores, options.blocked),
  };
  Object.assign(window, { crypto: context.crypto, indexedDB: context.indexedDB });
  vm.runInNewContext(source, context, { filename: "web/fonts.js" });
  const fonts = window.TypeRFonts;
  return { counts, fonts, loaded, releaseNative: liveReady.resolve, restore: track(fonts.restore()) };
};

const train = async () => {
  const stores = new Map();
  const cold = start(stores, { held: true });
  await eventually(() => cold.counts.query > 0, "cold native query never started");
  await nextTurn();
  assert.equal(cold.restore.done, false, "cold startup must wait for the native catalog");
  cold.releaseNative();
  await cold.restore.promise;
  assert.deepEqual(new Uint8Array(await cold.fonts.editingBuffer(name)), bytes);
  assert.equal(cold.counts.nativeReads, 1);
  // Wait for the catalog and browser-provided digest to reach the test database.
  await eventually(() => stores.get(cacheName)?.has("catalog") && stores.get(cacheName).has("font/" + name),
    "cache snapshot and font digest were not saved");
  return stores;
};

test("a local face shares one file read across instances, metrics, alternates and editing", async () => {
  const local = start(new Map(), { css: true });
  await local.restore.promise;
  const F = local.fonts;
  assert.equal(await F.ensure(name), true);
  const font = F.get(name);
  F.measuresOf(font);
  F.variantOf(font, true, false, false);
  const copy = await F.editingBuffer(name);
  structuredClone(copy, { transfer: [copy] });
  assert.deepEqual(new Uint8Array(await F.editingBuffer(name)), bytes);
  assert.equal(local.counts.nativeReads, 1);
});

test("a warm startup keeps names and recovered bytes available while Chromium is pending", async () => {
  const warm = start(await train(), { held: true, names: [name] });
  try {
    await eventually(() => warm.restore.done, "warm startup waited for the native catalog");
    await warm.restore.promise;
    assert.equal(warm.counts.query, 1, "one native query refreshes the cached catalog");
    assert.equal(warm.fonts.get(name).family, "Sample");
    assert.equal(warm.fonts.get(removed).family, "Transient");
    const recovery = track(warm.fonts.ensure(name));
    await eventually(() => recovery.done, "verified file recovery waited for Chromium");
    assert.equal(await recovery.promise, true);
    assert.deepEqual(new Uint8Array(warm.loaded.get("TR-Sample-Regular")), bytes);
    assert.equal(warm.counts.nativeReads, 0);
    assert.equal(warm.fonts.isMissing(name), false);
  } finally {
    warm.releaseNative();
  }
  await eventually(() => !warm.fonts.get(removed), "cache-only unloaded face survived the native refresh");
  assert.equal(warm.fonts.get(name).ready, true);
});

test("different bytes of the same size fall back to the live font without false missing state", async () => {
  const warm = start(await train(), { held: true, disk: otherBytes });
  try {
    await eventually(() => warm.restore.done, "warm metadata could not be restored");
    const recovery = track(warm.fonts.ensure(name));
    await eventually(() => warm.counts.fileReads > 0, "cached file was never read");
    await nextTurn();
    assert.equal(recovery.done, false);
    assert.equal(warm.counts.nativeReads, 0);
    assert.equal(warm.fonts.isMissing(name), false);
    warm.releaseNative();
    assert.equal(await recovery.promise, true);
    assert.deepEqual(new Uint8Array(warm.loaded.get("TR-Sample-Regular")), bytes);
    assert.equal(warm.counts.nativeReads, 1);
  } finally {
    warm.releaseNative();
  }
});

test("a font outside the warm catalog is recovered from the native result", async () => {
  const warm = start(await train(), { held: true, names: [name, added] });
  try {
    await eventually(() => warm.restore.done, "warm metadata could not be restored");
    assert.equal(warm.fonts.get(added), undefined);
    const recovery = track(warm.fonts.ensure(added));
    await eventually(() => warm.counts.localLoads > 0, "normal name lookup did not run");
    await nextTurn();
    assert.equal(recovery.done, false);
    assert.equal(warm.fonts.isMissing(added), false);
    warm.releaseNative();
    assert.equal(await recovery.promise, true);
    assert.deepEqual(new Uint8Array(warm.loaded.get("TR-NewFace-Regular")), otherBytes);
    assert.equal(warm.fonts.get(added).family, "NewFace");
  } finally {
    warm.releaseNative();
  }
});

test("stale or unavailable catalog metadata takes the native startup path", async (t) => {
  const cases = [
    ["revision changed", { revision: bytes.length + "/3/4" }],
    ["storage unavailable", { blocked: true }],
    ["malformed catalog", {}],
  ];
  for (const [description, options] of cases) {
    await t.test(description, async () => {
      const stores = await train();
      if (description === "malformed catalog") stores.get(cacheName).get("catalog").faces[0].postscriptName = 42;
      const warm = start(stores, { ...options, held: true, names: [name] });
      try {
        await eventually(() => warm.counts.query > 0, "native path did not start");
        await nextTurn();
        assert.equal(warm.restore.done, false);
        assert.equal(warm.fonts.get(removed), undefined);
        assert.equal(warm.counts.fileReads, 0);
      } finally {
        warm.releaseNative();
      }
      await warm.restore.promise;
      assert.equal(warm.fonts.get(name).family, "Sample");
    });
  }
});

test("an authoritative empty list removes cached faces in this renderer and the next", async () => {
  const stores = await train();
  const warm = start(stores, { held: true, names: [] });
  try {
    await eventually(() => warm.restore.done, "warm metadata could not be restored");
    assert.equal(warm.fonts.get(name).family, "Sample");
  } finally {
    warm.releaseNative();
  }
  await eventually(() => !warm.fonts.get(name) && !warm.fonts.get(removed), "empty native list did not clear in-memory font names");
  await nextTurn();
  const restarted = start(stores, { held: true, names: [] });
  try {
    await eventually(() => restarted.counts.query > 0, "native path did not start");
    await nextTurn();
    assert.equal(restarted.restore.done, false, "empty result did not invalidate the persisted catalog");
    assert.equal(restarted.fonts.get(name), undefined);
  } finally {
    restarted.releaseNative();
  }
  await restarted.restore.promise;
});

test("an explicit scan recovers a font after a transient native query failure", async () => {
  const warm = start(await train(), { held: true, rejectFirst: true });
  try {
    await eventually(() => warm.restore.done, "warm metadata could not be restored");
    const recovery = track(warm.fonts.ensure(removed));
    await nextTurn();
    assert.equal(recovery.done, false);
    warm.releaseNative();
    assert.equal(await recovery.promise, false);
    assert.equal(warm.fonts.isMissing(removed), true);
  } finally {
    warm.releaseNative();
  }
  assert.ok(await warm.fonts.useInstalled());
  assert.equal(warm.counts.query, 2);
  assert.equal(warm.fonts.isMissing(removed), false);
  assert.deepEqual(new Uint8Array(warm.loaded.get("TR-Transient-Regular")), otherBytes);
});

test("hidden and denied startup do not expose cached fonts or call Chromium", async (t) => {
  for (const [description, options] of [["hidden", { hidden: true }], ["denied", { permission: "denied" }]]) {
    await t.test(description, async () => {
      const warm = start(await train(), { ...options, held: true });
      try {
        await eventually(() => warm.restore.done, "blocked startup waited for Chromium");
        await warm.restore.promise;
        assert.equal(warm.counts.query, 0);
        assert.equal(warm.fonts.get(name), undefined);
        assert.equal(warm.counts.fileReads, 0);
      } finally {
        warm.releaseNative();
      }
    });
  }
});

test("warm startup still accepts a successful name lookup without opening a font file", async () => {
  const warm = start(await train(), { held: true, css: true });
  try {
    await eventually(() => warm.restore.done, "warm metadata could not be restored");
    assert.equal(await warm.fonts.ensure(name), true);
    assert.match(warm.loaded.get("TR-Sample-Regular"), /^local\(/);
    assert.equal(warm.counts.fileReads, 0);
    assert.equal(warm.counts.nativeReads, 0);
  } finally {
    warm.releaseNative();
  }
});

test("a Photoshop alias waits for a newly installed exact match", async () => {
  const exact = "[Sample]-Regular";
  const warm = start(await train(), { held: true, names: [name, exact] });
  await warm.restore.promise;
  const load = track(warm.fonts.ensure(exact));
  await nextTurn();
  warm.releaseNative();
  assert.equal(load.done, false);
  assert.equal(await load.promise, true);
  assert.equal(warm.fonts.get(exact).ready, true);
  assert.equal(warm.fonts.get(name).ready, false);
  assert.deepEqual(new Uint8Array(warm.fonts.get(exact).src), otherBytes);
});

test("a font disabled without deleting its file loses temporary byte recovery", async () => {
  const warm = start(await train(), { held: true, names: [removed] });
  await warm.restore.promise;
  assert.equal(await warm.fonts.ensure(name), true);
  warm.fonts.verticalOf(warm.fonts.get(name));
  await nextTurn();
  assert.equal(warm.loaded.has("TR-Sample-Regular--vert"), true);
  warm.releaseNative();
  await warm.fonts.useInstalled();
  assert.equal(warm.fonts.get(name), undefined);
  assert.equal(warm.loaded.has("TR-Sample-Regular"), false);
  assert.equal(warm.loaded.has("TR-Sample-Regular--vert"), false);
  assert.equal(warm.fonts.isMissing(name), true);
});

test("Font FixeR can transfer a recovered font to its worker more than once", async () => {
  const warm = start(await train(), { held: true });
  try {
    await warm.restore.promise;
    assert.equal(await warm.fonts.ensure(name), true);
    for (let i = 0; i < 2; i++) {
      const buffer = await warm.fonts.editingBuffer(name);
      const received = structuredClone(buffer, { transfer: [buffer] });
      assert.deepEqual(new Uint8Array(received), bytes);
      assert.deepEqual(new Uint8Array(warm.fonts.get(name).src), bytes);
    }
  } finally {
    warm.releaseNative();
  }
});

test("a PSD matches the live spelling when an exact cached name disappears during loading", async () => {
  const live = "[Transient]-Regular";
  const warm = start(await train(), { held: true, names: [live] });
  await warm.restore.promise;
  const opening = track(warm.fonts.ready([removed]));
  await nextTurn();
  warm.releaseNative();
  assert.equal(opening.done, false);
  await opening.promise;
  assert.equal(warm.fonts.isMissing(removed), false);
  assert.equal(warm.fonts.match(removed)?.postScriptName, live);
  assert.equal(warm.counts.query, 1);
});

test("a recovered alias does not hide a new exact PSD match", async () => {
  const exact = "[Sample]-Regular";
  const warm = start(await train(), { held: true, names: [name, exact] });
  await warm.restore.promise;
  await warm.fonts.ensure(name);
  const opening = track(warm.fonts.ready([exact]));
  await nextTurn();
  warm.releaseNative();
  assert.equal(opening.done, false);
  await opening.promise;
  assert.equal(warm.fonts.match(exact)?.postScriptName, exact);
});

// Run the Type tool's startup check with the same renderer and delayed live list.
const appSource = fs.readFileSync(path.join(__dirname, "..", "web", "app.js"), "utf8");
const checkTool = async (state, chosen) => {
  const textDefaults = { font: chosen, family: "Sample", style: "Regular" };
  const check = appSource.slice(appSource.indexOf("const checkTextToolFont ="), appSource.indexOf("const inBoxOf ="));
  await vm.runInNewContext(check + "\ncheckTextToolFont()", {
    window: { TypeRDesktop: { platform: "windows" } }, app: { textDefaults }, Fonts: state.fonts,
    TEXT_TOOL_FONT: { font: "WildjessNormal", family: "Wildjess", style: "Normal" }, renderOptions() {},
  });
  return textDefaults;
};

test("the Type tool drops an uninstalled font after a successful Windows scan", async () => {
  const cold = start(new Map(), { names: [name] });
  await cold.restore.promise;
  const defaults = await checkTool(cold, removed);
  assert.equal(defaults.font, "WildjessNormal");
});

test("the Type tool rechecks provisional fonts without replacing a later choice", async () => {
  const warm = start(await train(), { held: true, names: [] });
  await warm.restore.promise;
  const defaults = await checkTool(warm, name);
  const changed = await checkTool(warm, name);
  assert.equal(defaults.font, name);
  changed.font = "Bangers-Regular";
  warm.releaseNative();
  await warm.fonts.useInstalled();
  assert.equal(defaults.font, "WildjessNormal");
  assert.equal(changed.font, "Bangers-Regular");
});

test("a hidden launch keeps the choice until a successful scan confirms it is gone", async () => {
  const hidden = start(new Map(), { hidden: true, rejectFirst: true, names: [added] });
  await hidden.restore.promise;
  const defaults = await checkTool(hidden, name);
  assert.equal(defaults.font, name);
  await assert.rejects(hidden.fonts.useInstalled());
  assert.equal(defaults.font, name);
  await hidden.fonts.useInstalled();
  assert.equal(defaults.font, "WildjessNormal");
});

test("the Type tool keeps a font rediscovered after a hidden launch", async () => {
  const hidden = start(new Map(), { hidden: true, names: [name] });
  await hidden.restore.promise;
  const defaults = await checkTool(hidden, name);
  await hidden.fonts.useInstalled();
  assert.equal(hidden.fonts.get(name).ready, true);
  assert.equal(defaults.font, name);
});
