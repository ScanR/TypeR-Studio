// Distribute padding evenly: one input shape per page, with the same 24 px of
// context on each side. Multiples of 16 preserve the 2x model's pixel phase.
"use strict";
const BORDER = 24, GPU_STEP = 400, SMALL_STEP = 144;
// Models trimming their output (waifu2x) need tiles of 48n + 16 px, and more
// context than the 28 px the widest of them removes.
const CROP_BORDER = 32, CROP_STEP = 48;
let raster;
const Half = self.Float16Array || Uint16Array;
const raw = data => new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
function putStrip(strip) {
  const pointer = raster.upscale_strip(strip.length / 4);
  if (!pointer) return false;
  new Uint8Array(raster.memory.buffer, pointer, strip.length).set(strip);
  return true;
}
function prepareTile(pixels, x, y, channels) {
  const address = raster.upscale_input(x, y, channels, +!!custom?.nhwc, +(pixels.BYTES_PER_ELEMENT === 4));
  if (!address) return false;
  raw(pixels).set(new Uint8Array(raster.memory.buffer, address, pixels.byteLength));
  return true;
}
function renderTile(result, x, y, colors, mono, width, height) {
  const wide = +(result.BYTES_PER_ELEMENT === 4);
  const target = raster.upscale_result(colors, scale, wide);
  if (!target) return;
  new Uint8Array(raster.memory.buffer, target, result.byteLength).set(raw(result));
  const address = raster.upscale_draw(x, y, scale, colors, +!!custom?.interleaved, wide, +!!mono);
  if (!address) return;
  return new ImageData(new Uint8ClampedArray(raster.memory.buffer, address, 4 * width * height), width, height);
}
function inputNumber(value) {
  if (Half !== Uint16Array || custom?.type === "float32" || !value) return value;
  const power = Math.floor(Math.log2(value));
  const bits = value * 2 ** (10 - power), floor = Math.trunc(bits);
  return ((power + 14) << 10) + (bits - floor === 0.5 ? floor + (floor & 1) : Math.round(bits));
}
function outputNumber(tensor, index) {
  const n = tensor[index];
  if (Half !== Uint16Array || tensor.BYTES_PER_ELEMENT === 4) return n;
  const exponent = (n >> 10) & 31, fraction = n & 1023;
  const value = !exponent ? fraction / 16777216 : exponent === 31 ? (fraction ? NaN : Infinity) : (1024 + fraction) * 2 ** (exponent - 25);
  return n & 0x8000 ? -value : value;
}
let gpuStep = GPU_STEP;
let scale = 2, custom = null;
function grid(width, height, limit) {
  const align = custom?.crop ? CROP_STEP : 16;
  limit -= limit % align;
  const border = custom?.border ?? BORDER;
  const step = length => align * Math.ceil(length / Math.ceil(length / limit) / align);
  // The compiled grid only knows steps of 16: give it the size of these tiles.
  const side = (length, fixed) => fixed || (custom?.crop ? step(length) + 2 * border : 0);
  const plan = raster?.upscale_grid?.(width, height, limit, side(width, custom?.width), side(height, custom?.height), border);
  if (plan) {
    const [dx, dy, w, h, border, count] = new Uint32Array(raster.memory.buffer, plan, 6);
    return { dx, dy, w, h, border, count, work: w * h * count, compiled: true };
  }
  const dx = custom?.width ? custom.width - 2 * border : step(width);
  const dy = custom?.height ? custom.height - 2 * border : step(height);
  const w = dx + 2 * border, h = dy + 2 * border;
  const count = Math.ceil(width / dx) * Math.ceil(height / dy);
  return { dx, dy, w, h, border, count, work: w * h * count };
}
let ort, session, model, device;

async function init({ wasm, runtime }) {
  const script = URL.createObjectURL(new Blob([runtime], { type: "text/javascript" }));
  try { ort = await import(script); } finally { URL.revokeObjectURL(script); }
  ort.env.wasm.wasmBinary = wasm;
  ort.env.wasm.numThreads = 1;
  ort.env.logLevel = "error";
}
async function load(bytes, imported) {
  native = false;
  scale = 2;
  custom = null;
  if (session) await session.release();
  session = null;
  // The pinned exports use identical symbolic height/width for input and 2x output.
  // Distinguish the input dimensions without changing protobuf lengths or the weights.
  const shape = "\x12\x06height\n\x07\x12\x05width";
  const input = "\n\x05input\x12!\n\x1f\x08\x0a\x12\x1b\n\x02\x08\x01\n\x02\x08\x03\n\x08";
  // Graph inputs follow the initializers, near EOF in all eight verified models.
  const tail = bytes.subarray(-128 * 1024);
  const index = new TextDecoder("latin1").decode(tail).indexOf(input + shape);
  if (index < 0 && !imported) throw Error("ONNX input");
  if (index >= 0) {
    tail[index + input.length + shape.indexOf("height")] = "H".charCodeAt(0);
    tail[index + input.length + shape.indexOf("width")] = "W".charCodeAt(0);
  }
  model = bytes;
  if (self.navigator.gpu) {
    try {
      const adapter = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" });
      if (adapter && (imported || adapter.features.has("shader-f16"))) {
        session = await ort.InferenceSession.create(model, { executionProviders: ["webgpu"] });
        device = "WebGPU";
      }
    } catch (e) { console.warn(e); }
  }
  if (!session) await cpu();
  if (imported) {
    try { await inspect(); }
    catch (error) {
      if (device !== "WebGPU") throw error;
      await cpu();
      await inspect();
    }
    return { scale, ...custom };
  }
}
async function cpu() {
  if (session) await session.release().catch(() => {});
  session = await ort.InferenceSession.create(model, { executionProviders: ["wasm"] });
  device = "CPU";
}
// Probe an actual tile. Many ONNX exporters leave output sizes symbolic.
// waifu2x models also trim the edges of their output. Two tile sizes tell the
// trim apart from the scale: a 4x model turns 64 px into 192, not 256.
async function inspect() {
  const [input] = session.inputMetadata;
  const [output] = session.outputMetadata;
  const valid = t => t?.isTensor && t.shape.length === 4 && ["float16", "float32"].includes(t.type);
  if (session.inputNames.length !== 1 || session.outputNames.length !== 1 || !valid(input) || !valid(output)) throw Error("ONNX I/O");
  // ORT Web reports anonymous dynamic dimensions as unsigned -1.
  const dim = n => Number.isInteger(n) && n > 0 && n !== 0xffffffff ? n : 0;
  const [batch, first, middle, last] = input.shape.map(dim);
  const nhwc = ![1, 3, 4].includes(first) && [1, 3, 4].includes(last);
  const channels = (nhwc ? last : first) || 3;
  const width = nhwc ? middle : last, height = nhwc ? first : middle;
  if (batch > 1 || ![1, 3, 4].includes(channels) || [width, height].some(n => n && (n < 8 || n > 2048))) throw Error("ONNX shape " + JSON.stringify(input));
  const border = Math.min(BORDER, Math.floor(Math.min(width || 128, height || 128) / 4));
  custom = { width, height, channels, nhwc, type: input.type, border };
  const w = width || 64, h = height || 64;
  const result = await runModel(allocate(w * h), w, h);
  const [n, a, b, d] = result.dims;
  const interleaved = [1, 3, 4].includes(d);
  const colors = interleaved ? d : a;
  const across = interleaved ? b : d;
  let factor = across / w, crop = 0;
  if (!width && !height) {
    const wider = await runModel(allocate((w + CROP_STEP) * h), w + CROP_STEP, h);
    factor = (wider.dims[interleaved ? 2 : 3] - across) / CROP_STEP;
    crop = (w * factor - across) / 2;
  }
  if (result.dims.length !== 4 || n !== 1 || ![1, 3, 4].includes(colors) ||
      !Number.isInteger(factor) || factor < 1 || factor > 8 || (interleaved ? a : b) !== h * factor - 2 * crop ||
      !Number.isInteger(crop) || crop < 0 || crop > CROP_BORDER * factor) throw Error("ONNX scale");
  Object.assign(custom, { colors, interleaved, crop });
  if (crop) custom.border = CROP_BORDER;
  scale = factor;
}
function allocate(plane) {
  const ArrayType = custom?.type === "float32" ? Float32Array : Half;
  return new ArrayType(plane * (custom?.channels || 3));
}
async function runModel(pixels, w, h) {
  const c = custom?.channels || 3;
  const shape = custom?.nhwc ? [1, h, w, c] : [1, c, h, w];
  const input = new ort.Tensor(custom?.type || "float16", pixels, shape);
  const out = await session.run({ [session.inputNames[0]]: input });
  return out[session.outputNames[0]];
}
// Keep preprocessing, tile overlap, alpha and PNG encoding identical on every backend.
let reply, native = false;
async function infer(pixels, w, h) {
  if (device === "CUDA" || native) {
    const bytes = await new Promise((resolve, reject) => {
      reply = data => data.error ? reject(Error(data.error)) : resolve(data.bytes);
      postMessage({ tile: { width: w, height: h, bytes: new Uint8Array(pixels.buffer) } });
    });
    if (bytes.byteLength !== w * h * 6 * scale ** 2) throw Error("CUDA output");
    return new Half(bytes.buffer, bytes.byteOffset, bytes.byteLength / 2);
  }
  const { data, dims, type } = await runModel(pixels, w, h);
  const colors = custom?.colors || 3;
  const crop = custom?.crop || 0;
  const tw = w * scale - 2 * crop, th = h * scale - 2 * crop;
  const expected = custom?.interleaved ? [1, th, tw, colors] : [1, colors, th, tw];
  if (dims.join() !== expected.join()) throw Error("ONNX output");
  const result = type === "float32" ? data : new Half(data.buffer, data.byteOffset, data.length);
  return crop ? untrim(result, tw, th, crop, colors) : result;
}
// Put a trimmed output back at its place in a full tile. The missing edges
// always fall in the discarded border.
let full;
function untrim(result, tw, th, crop, colors) {
  const w = tw + 2 * crop, h = th + 2 * crop;
  const planes = custom.interleaved ? 1 : colors, lane = custom.interleaved ? colors : 1;
  if (full?.length !== w * h * colors || full.constructor !== result.constructor) full = new result.constructor(w * h * colors);
  for (let p = 0; p < planes; p++) for (let y = 0; y < th; y++) {
    const from = (p * th + y) * tw * lane;
    full.set(result.subarray(from, from + tw * lane), ((p * h + y + crop) * w + crop) * lane);
  }
  return full;
}
function classify(bitmap) {
  const { width, height } = bitmap;
  const ctx = new OffscreenCanvas(128, 128).getContext("2d");
  if (bitmap.pixels) {
    const input = new OffscreenCanvas(width, height);
    input.getContext("2d").putImageData(new ImageData(bitmap.pixels, width, height), 0, 0);
    ctx.drawImage(input, 0, 0, 128, 128);
    input.width = 0;
  } else ctx.drawImage(bitmap, 0, 0, 128, 128);
  const { data } = ctx.getImageData(0, 0, 128, 128);
  let choice;
  if (raster?.upscale_classify) {
    const address = raster.plane(0, 128 * 128);
    new Uint8Array(raster.memory.buffer, address, data.length).set(data);
    choice = raster.upscale_classify();
  }
  let color = choice === 1 ? 33 : 0;
  if (!choice) for (let i = 0; i < data.length; i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    if (data[i + 3] && Math.max(r, g, b) - Math.min(r, g, b) > 12) color++;
  }
  const heights = [1200, 1300, 1400, 1500, 1600, 1920, 2048];
  const nearest = heights.reduce((a, b) => Math.abs(height - b) < Math.abs(height - a) ? b : a);
  return { width, height, key: color > 32 ? "color" : String(nearest), work: grid(width, height, GPU_STEP).work };
}
// Reflect the page at its boundaries. Discard the halo so neighbouring tiles share context.
function mirror(i, size) {
  const t = Math.abs(i) % (2 * size);
  return t < size ? t : 2 * size - t - 1;
}
// Returning a single transferable surface lets the Rust encoder write
// straight to the chosen folder. Keep the canvas encoder for larger pages.
async function exportPage(canvas, rawOutput) {
  const { width, height } = canvas;
  if (rawOutput && width * height <= 32 * 1024 * 1024) {
    try {
      const ctx = canvas.getContext("2d");
      const pixels = ctx.getImageData(0, 0, width, height).data;
      if (!ctx.isContextLost?.()) return { pixels, width, height };
    } catch { /* use the canvas encoder */ }
  }
  return canvas.convertToBlob({ type: "image/png" });
}
async function upscale(bitmap, mono, target = scale, rawOutput = false) {
  const { width, height } = bitmap;
  const largest = Math.max(scale, target);
  if (width * height * largest ** 2 > 240000000 || Math.max(width, height) * largest > 32767) throw Error(width + " × " + height);
  // Complete horizontal strips are contiguous in a decoded RGBA page.
  // Avoid a full canvas copy and any premultiplication round trip.
  const src = bitmap.pixels ? {
    canvas: { width, height },
    getImageData: (_, y, w, h) => ({ data: bitmap.pixels.subarray(4 * y * w, 4 * (y + h) * w) }),
  } : new OffscreenCanvas(width, height).getContext("2d", { willReadFrequently: true });
  if (!bitmap.pixels) {
    src.drawImage(bitmap, 0, 0);
    bitmap.close();
  }
  const out = new OffscreenCanvas(width * scale, height * scale);
  const ctx = out.getContext("2d");
  if (!ctx) throw Error(width + " × " + height);
  // Retry only inference failures, first with less GPU memory, then on CPU.
  // Reuse the canvases so retrying does not duplicate a full page.
  for (;;) {
    const limit = device === "CPU" ? SMALL_STEP : native || scale > 2 ? Math.min(gpuStep, 208) : gpuStep;
    const layout = grid(width, height, limit);
    const success = await draw(src, ctx, mono, layout);
    if (success) {
      if (target === scale) return exportPage(out, rawOutput);
      // Resize the assembled page once, avoiding discontinuities between tiles.
      const resized = new OffscreenCanvas(Math.round(width * target), Math.round(height * target));
      const dest = resized.getContext("2d");
      dest.imageSmoothingQuality = "high";
      dest.drawImage(out, 0, 0, resized.width, resized.height);
      out.width = 0;
      return exportPage(resized, rawOutput);
    }
    if (gpuStep > SMALL_STEP && Math.max(layout.dx, layout.dy) > SMALL_STEP) gpuStep = SMALL_STEP;
    else await cpu();
  }
}
async function draw(src, ctx, mono, { dx, dy, w, h, border, count, compiled }) {
  const { width, height } = src.canvas;
  const plane = w * h;
  const pixels = allocate(plane);
  const channels = custom?.channels || 3, colors = custom?.colors || 3;
  const stride = custom?.interleaved ? 1 : plane * scale * scale;
  let done = 0;
  for (let y = 0; y < height; y += dy) {
    // Shift the final strip up: reflected rows below the page may reach
    // above y - border when very few rows remain.
    const top = Math.max(0, Math.min(height - h, y - border));
    const strip = src.getImageData(0, top, width, Math.min(h, height)).data;
    const ready = compiled && putStrip(strip);
    for (let x = 0; x < width; x += dx) {
      if (!(ready && prepareTile(pixels, x, y, channels))) for (let j = 0; j < h; j++) {
        const row = (mirror(y + j - border, height) - top) * width;
        for (let i = 0; i < w; i++) {
          const index = (row + mirror(x + i - border, width)) * 4;
          const p = j * w + i;
          if (channels === 1) pixels[p] = inputNumber((0.299 * strip[index] + 0.587 * strip[index+1] + 0.114 * strip[index+2]) / 255);
          else for (let c = 0; c < channels; c++) pixels[custom?.nhwc ? p * channels + c : p + plane * c] = inputNumber(strip[index + c] / 255);
        }
      }
      let result;
      try { result = await infer(pixels, w, h); }
      catch (error) {
        if (device !== "WebGPU") throw error;
        console.warn(error);
        return false;
      }
      const tw = scale * Math.min(dx, width - x), th = scale * Math.min(dy, height - y);
      const rendered = ready && renderTile(result, x, y, colors, mono, tw, th);
      const tile = rendered || ctx.createImageData(tw, th);
      if (!rendered) for (let j = 0; j < tile.height; j++) {
        for (let i = 0; i < tile.width; i++) {
          const offset = (j + scale * border) * scale * w + i + scale * border;
          const p = custom?.interleaved ? offset * colors : offset;
          const k = 4 * (j * tile.width + i);
          const r = outputNumber(result, p), g = colors === 1 ? r : outputNumber(result, p + stride);
          const b = colors === 1 ? r : outputNumber(result, p + 2 * stride);
          const gray = (r + g + b) / 3;
          tile.data[k] = 255 * (mono ? gray : r);
          tile.data[k + 1] = 255 * (mono ? gray : g);
          tile.data[k + 2] = 255 * (mono ? gray : b);
          tile.data[k + 3] = colors === 4 ? 255 * outputNumber(result, p + 3 * stride) :
            strip[4 * ((y - top + Math.floor(j / scale)) * width + x + Math.floor(i / scale)) + 3];
        }
      }
      ctx.putImageData(tile, scale * x, scale * y);
      postMessage({ done: ++done, count, device });
    }
  }
  return true;
}
self.onmessage = async ({ data }) => {
  if (data.type === "raster") {
    try {
      const module = data.payload instanceof WebAssembly.Module ? data.payload : new WebAssembly.Module(data.payload);
      raster = new WebAssembly.Instance(module, { math: Math }).exports;
    } catch { raster = null; }
    return;
  }
  try {
    let value;
    if (data.cudaReply) { reply(data); reply = null; return; }
    if (data.native) {
      native = true;
      scale = data.native.scale;
      device = data.native.device;
    } else if (data.cuda) device = "CUDA";
    else if (data.runtime) await init(data);
    else if (data.model) value = await load(data.model, data.imported);
    else {
      const bitmap = data.frame || await createImageBitmap(data.file);
      try { value = data.scan ? classify(bitmap) : await upscale(bitmap, data.mono, data.target, data.rawOutput); }
      finally { bitmap.close?.(); }
    }
    postMessage({ value }, value?.pixels ? [value.pixels.buffer] : []);
  } catch (e) { postMessage({ error: String(e.message || e) }); }
};
