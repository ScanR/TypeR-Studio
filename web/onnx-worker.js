// Shared by the LaMa and text detection workers. Each supplies its own MODEL before importing.
"use strict";

const CACHE = "typer-models-1";
const ORT = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.30.0/dist/";
const FILES = {
  model: MODEL,
  wasm: {
    url: `${ORT}ort-wasm-simd-threaded.asyncify.wasm`,
    sha256: "39f9f0894d478800487ed9f7dbe92618498db320cf55c8e3d89adff8dce658da",
    size: 26781914,
  },
  runtime: {
    url: `${ORT}ort.webgpu.bundle.min.mjs`,
    sha256: "0730816731ce2cdfb06f273da065d4a1c7091eb9d1756a83b2916c8a89d015e2",
    size: 117732,
  },
};

class ModelError extends Error {
  constructor(kind, message) {
    super(message || kind);
    this.kind = kind;
  }
}

const hex = (buffer) => Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, "0")).join("");
const openCache = async () => {
  try {
    return await caches.open(CACHE);
  } catch (error) {
    // A private window may refuse it: the files then come from the network each time
    return null;
  }
};

// A file, from the cache or else downloaded, checked, and kept. `onBytes(loaded)` follows it.
const fetchFile = async (file, onBytes) => {
  const cache = await openCache();
  if (cache) {
    const held = await cache.match(file.url);
    if (held) {
      const buffer = await held.arrayBuffer();
      if (buffer.byteLength === file.size) {
        onBytes(file.size);
        return buffer;
      }
      await cache.delete(file.url);
    }
  }
  let response;
  try {
    response = await fetch(file.url, { cache: "no-store" });
  } catch (error) {
    throw new ModelError("download", String((error && error.message) || error));
  }
  if (!response.ok || !response.body) throw new ModelError("download", `HTTP ${response.status}`);
  const bytes = new Uint8Array(file.size);
  const reader = response.body.getReader();
  let loaded = 0;
  for (;;) {
    let step;
    try {
      step = await reader.read();
    } catch (error) {
      throw new ModelError("download", String((error && error.message) || error));
    }
    if (step.done) break;
    if (loaded + step.value.length > file.size) throw new ModelError("download", "The file is bigger than expected.");
    bytes.set(step.value, loaded);
    loaded += step.value.length;
    onBytes(loaded);
  }
  if (loaded !== file.size) throw new ModelError("download", "The download stopped before the end.");
  if (hex(await crypto.subtle.digest("SHA-256", bytes)) !== file.sha256) throw new ModelError("download", "The file downloaded isn't the one expected.");
  if (cache) {
    try {
      await cache.put(file.url, new Response(bytes, { headers: { "Content-Type": "application/octet-stream", "Content-Length": String(file.size) } }));
    } catch (error) {
      // No room left: it works this time, and downloads again next time
    }
  }
  return bytes.buffer;
};

// Everything at once, its progress as one: { phase: "download", loaded, total }
let progressOf = () => {};
let loading = null;
const fetchAll = () => {
  const total = FILES.model.size + FILES.wasm.size + FILES.runtime.size;
  const done = { model: 0, wasm: 0, runtime: 0 };
  let shown = 0;
  const tell = (name) => (loaded) => {
    done[name] = loaded;
    const sum = done.model + done.wasm + done.runtime;
    // Not on every chunk: a few hundred messages for the whole download
    if (sum === total || sum - shown > total / 400) {
      shown = sum;
      progressOf({ phase: "download", loaded: sum, total });
    }
  };
  return Promise.all([fetchFile(FILES.model, tell("model")), fetchFile(FILES.wasm, tell("wasm")), fetchFile(FILES.runtime, tell("runtime"))]);
};
// The files let go: the next request downloads them again
const removeAll = async () => {
  loading = null;
  const cache = await openCache();
  if (cache) await Promise.all(Object.values(FILES).map((file) => cache.delete(file.url)));
};
const load = (forceCPU = false) => {
  if (loading && !forceCPU) return loading;
  loading = (async () => {
    const [model, wasm, runtime] = await fetchAll();
    progressOf({ phase: "start" });
    const script = URL.createObjectURL(new Blob([runtime], { type: "text/javascript" }));
    let ort;
    try {
      ort = await import(script);
    } finally {
      URL.revokeObjectURL(script);
    }
    ort.env.wasm.wasmBinary = wasm;
    ort.env.logLevel = "error";
    if (!self.crossOriginIsolated) ort.env.wasm.numThreads = 1;
    let session = null;
    let device = "wasm";
    const gpu = self.navigator && self.navigator.gpu;
    if (gpu && !forceCPU) {
      try {
        if (await gpu.requestAdapter()) {
          session = await ort.InferenceSession.create(model, { executionProviders: ["webgpu"], graphOptimizationLevel: "all" });
          device = "webgpu";
        }
      } catch (error) {
        console.warn("TypeR web: ONNX can't use the graphics card, it runs on the processor", error);
        session = null;
      }
    }
    if (!session) session = await ort.InferenceSession.create(model, { executionProviders: ["wasm"], graphOptimizationLevel: "all" });
    return { ort, session, device };
  })();
  // A failed download is tried again on the next request
  loading.catch(() => { loading = null; });
  return loading;
};

// The desktop engine sends the compiled pixel operations with the first
// inference request. The web worker keeps its existing path on its own.
self.initVision = (module) => {
  if (!module || self.TypeRVision) return;
  let api;
  try {
    api = new WebAssembly.Instance(module instanceof WebAssembly.Module ? module : new WebAssembly.Module(module), { math: Math }).exports;
  } catch { return; }
  if (!api.model_segment) return;
  const bytes = (at, n) => new Uint8Array(api.memory.buffer, at, n);
  const floats = (at, n) => new Float32Array(api.memory.buffer, at, n);
  const doubles = (at, n) => new Float64Array(api.memory.buffer, at, n);
  const tileIn = (tile) => doubles(api.model_tile(), 8).set([
    tile.width, tile.height, tile.inputW, tile.inputH, tile.sx, tile.sy, tile.padX, tile.padY,
  ]);
  const readBoxes = (tile, target) => {
    const n = api.model_regions();
    const view = doubles(api.model_result(), n * 8);
    const pixels = api.model_data();
    for (let i = 0; i < view.length; i += 8) {
      const left = tile.x + view[i], top = tile.y + view[i + 1];
      const right = tile.x + view[i + 2], bottom = tile.y + view[i + 3];
      const mask = bytes(pixels + view[i + 7], (right - left) * (bottom - top)).slice();
      target.push({ left, top, right, bottom, type: view[i + 4], score: view[i + 5], clipped: !!view[i + 6], tile, mask });
    }
  };
  // A backend may transfer its input buffers. Keep those independent of
  // Wasm memory and reuse a bounded scratch area for one strip at a time.
  const strip = 32768;
  self.TypeRVision = {
    rgb(rgba, mask) {
      const n = rgba.length / 4;
      if (!Number.isInteger(n) || !n || n > 4 * 1024 * 1024 || (mask && mask.length !== n)) return;
      const rgb = new Float32Array(3 * n);
      const holes = mask && new Float32Array(n);
      let grey = true;
      for (let i = 0; i < n; i += strip) {
        const size = Math.min(strip, n - i);
        const p = api.model_pixels(size), m = mask && api.model_bytes(size), q = api.model_values((mask ? 4 : 3) * size);
        if (!p || !q || (mask && !m)) return;
        bytes(p, 4 * size).set(rgba.subarray(i * 4, (i + size) * 4));
        if (mask) bytes(m, size).set(mask.subarray(i, i + size));
        const mono = api.model_rgb(mask ? 1 : 0);
        if (mono < 0) return;
        if (!mono) grey = false;
        for (let c = 0; c < 3; c++) rgb.set(floats(q + 4 * c * size, size), c * n + i);
        if (mask) holes.set(floats(q + 12 * size, size), i);
      }
      return { rgb, grey, holes };
    },
    restore(rgba, mask, data, grey) {
      const n = mask.length;
      if (!n || n > 4 * 1024 * 1024 || rgba.length !== n * 4 || data.length !== n * 3 || !(data instanceof Float32Array)) return;
      const output = new Uint8ClampedArray(rgba.length);
      for (let i = 0; i < n; i += strip) {
        const size = Math.min(strip, n - i);
        const p = api.model_pixels(size), m = api.model_bytes(size), q = api.model_values(size * 3);
        if (!p || !m || !q) return;
        bytes(p, 4 * size).set(rgba.subarray(i * 4, (i + size) * 4));
        bytes(m, size).set(mask.subarray(i, i + size));
        for (let c = 0; c < 3; c++) {
          const start = c * n + i;
          floats(q + c * size * 4, size).set(data.subarray(start, start + size));
        }
        if (!api.model_restore(+grey)) return;
        output.set(bytes(p, 4 * size), i * 4);
      }
      return output;
    },
    contrast(ctx, w, h, background) {
      const at = api.model_pixels(w * h);
      if (!at) return false;
      const pixels = ctx.getImageData(0, 0, w, h);
      bytes(at, pixels.data.length).set(pixels.data);
      if (!api.model_contrast(w, h, background)) return false;
      pixels.data.set(bytes(at, pixels.data.length));
      ctx.putImageData(pixels, 0, 0);
      return true;
    },
    detect(mask, stride, tile, boxes, proto, threshold, classes, blocks) {
      const [, channels, ph, pw] = proto.dims;
      const n = boxes.dims[2], fields = boxes.dims[1];
      if (fields !== 4 + classes + channels || !(boxes.data instanceof Float32Array) || !(proto.data instanceof Float32Array) ||
          fields * n !== boxes.data.length || ph * pw * channels !== proto.data.length) return;
      const count = boxes.data.length + proto.data.length;
      // Select the boxes first, then reuse the same storage for one
      // coefficient row and its corresponding prototype plane. Leave
      // enough score rows for either the one- or four-class model.
      const inputs = (4 + classes) * n, area = pw * ph;
      const stream = api.model_project && count >= 131072 && count <= 16 * 1024 * 1024;
      const capacity = stream ? Math.max(inputs, n + area, Math.min(8 * n, count)) : count;
      const start = api.model_values(capacity);
      if (!start) return;
      const { x, y, width: w, height: h } = tile;
      if (!blocks) {
        const at = api.model_bytes(w * h);
        if (!at) return;
        const dst = bytes(at, w * h);
        if (w === stride && x === 0) dst.set(mask.subarray(y * stride, (y + h) * stride));
        else for (let j = 0, i = y * stride + x; j < h; j++, i += stride) dst.set(mask.subarray(i, i + w), j * w);
      }
      tileIn(tile);
      let found = -1;
      if (stream) {
        floats(start, inputs).set(boxes.data.subarray(0, inputs));
        found = api.model_project(n, classes, channels, pw, ph, threshold);
        if (found === 0) return 0;
        if (found > 0) {
          const values = floats(start, capacity);
          for (let i = 0; i < channels; i++) {
            const offset = inputs + n * i;
            values.set(boxes.data.subarray(offset, offset + n));
            values.set(proto.data.subarray(area * i, area * (i + 1)), n);
            if (!api.model_channel()) return;
          }
          found = api.model_finish();
          if (found < 0) return;
        }
      }
      if (found < 0) {
        // Small tensors, older kernels and unusually large overlapping masks.
        const addr = stream ? api.model_values(count) : start;
        if (!addr) return;
        const values = floats(addr, count);
        values.set(boxes.data);
        values.set(proto.data, boxes.data.length);
        found = api.model_segment(n, classes, channels, pw, ph, threshold);
      }
      if (found < 0) return;
      if (blocks) readBoxes(tile, blocks);
      else {
        const src = bytes(api.model_data(), w * h);
        if (w === stride && x === 0) mask.set(src, y * stride);
        else for (let j = 0; j < h; j++) mask.set(src.subarray(j * w, (j + 1) * w), (y + j) * stride + x);
      }
      return found;
    },
    paint(tile, found, blocks) {
      if (!blocks || found.length > 300 || found.some((b) => b.w * b.h !== b.cells.length || !Number.isInteger(b.type))) return;
      const n = found.reduce((sum, b) => sum + b.cells.length, 0);
      const at = api.model_meta(10 * found.length), ptr = api.model_values(n);
      if (!at || !ptr) return;
      const meta = doubles(at, 10 * found.length);
      const cells = floats(ptr, n);
      let offset = 0;
      found.forEach((b, i) => {
        meta.set([b.left, b.top, b.right, b.bottom, b.type, b.score, b.x, b.y, b.w, b.h], i * 10);
        cells.set(b.cells, offset);
        offset += b.cells.length;
      });
      tileIn(tile);
      const count = api.model_online();
      if (count < 0) return;
      readBoxes(tile, blocks);
      return count;
    },
    merge(blocks) {
      if (!blocks.length) return [];
      if (blocks.length > 8192) return;
      const tiles = new Map(), n = blocks.reduce((sum, b) => sum + b.mask.length, 0);
      const start = api.model_bytes(n), info = api.model_meta(9 * blocks.length);
      if (!start || !info) return;
      const data = bytes(start, n), meta = doubles(info, 9 * blocks.length);
      let at = 0;
      for (let i = 0; i < blocks.length; i++) {
        const b = blocks[i];
        if ((b.bottom - b.top) * (b.right - b.left) !== b.mask.length) return;
        if (!tiles.has(b.tile)) tiles.set(b.tile, tiles.size);
        meta.set([b.left, b.top, b.right, b.bottom, b.type, b.score, +!!b.clipped, tiles.get(b.tile), +!!b.tile.detail], 9 * i);
        data.set(b.mask, at);
        at += b.mask.length;
      }
      const count = api.model_deduplicate();
      if (count < 0) return;
      const indices = new Uint32Array(api.memory.buffer, api.model_indices(), count);
      return Array.from(indices, (index) => {
        const { tile, clipped, ...box } = blocks[index];
        return box;
      });
    },
  };
};
