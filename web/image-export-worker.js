// Repack PNGs and JPEGs produced by our canvases. Work from the encoded bytes so even
// rounding of partially transparent colours stays identical to the native export.
"use strict";
importScripts("png.js");

// Only the compiled code is shared across the chapter. Each file gets a fresh
// memory, released together with all codec allocations even on an error.
const codecs = new Map();
const runCodec = async (name, bytes) => {
  if (!codecs.has(name)) {
    const load = fetch("vendor/" + name + ".wasm").then(async response => {
      if (!response.ok) throw Error(name);
      return WebAssembly.compile(await response.arrayBuffer());
    });
    codecs.set(name, load);
  }
  const module = await codecs.get(name);
  // No files or host environment are exposed to the WASI runtime.
  const fail = () => { throw Error(name); };
  const { exports } = new WebAssembly.Instance(module, { wasi_snapshot_preview1: {
    environ_sizes_get(count, size) {
      const view = new DataView(exports.memory.buffer);
      view.setUint32(count, 0, true);
      view.setUint32(size, 0, true);
      return 0;
    },
    environ_get: () => 0, fd_close: fail, fd_seek: fail, fd_write: fail, proc_exit: fail,
  } });
  exports._initialize();
  const ptr = exports.malloc(bytes.length);
  if (!ptr) return null;
  new Uint8Array(exports.memory.buffer, ptr, bytes.length).set(bytes);
  const size = exports.optimize(ptr, bytes.length);
  return size ? new Uint8Array(exports.memory.buffer, exports.result(), size) : null;
};

const paeth = (left, up, corner) => {
  const a = Math.abs(up - corner), b = Math.abs(left - corner);
  const c = Math.abs(left + up - 2 * corner);
  return a <= b && a <= c ? left : b <= c ? up : corner;
};

const unpack = async (parts, stride, height, channels) => {
  const bytes = new Uint8Array(stride * height);
  const reader = new Blob(parts).stream().pipeThrough(new DecompressionStream("deflate")).getReader();
  let at = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes.set(value, at);
    at += value.length;
  }
  if (at !== bytes.length) throw Error("Incomplete PNG");
  for (let row = 0; row < bytes.length; row += stride) {
    const filter = bytes[row];
    if (!filter) continue;
    if (filter > 4) throw Error("Unknown PNG filter");
    for (let i = row + 1; i < row + stride; i++) {
      const up = row ? bytes[i - stride] : 0;
      const left = i > row + channels ? bytes[i - channels] : 0;
      if (filter === 1) bytes[i] += left;
      else if (filter === 2) bytes[i] += up;
      else if (filter === 3) bytes[i] += (left + up) >> 1;
      else bytes[i] += paeth(left, up, row && i > row + channels ? bytes[i - stride - channels] : 0);
    }
  }
  return bytes;
};

const paletteKey = (bytes, i, channels) =>
  bytes[i] << 24 | bytes[i + 1] << 16 | bytes[i + 2] << 8 | (channels === 4 ? bytes[i + 3] : 255);

// Most manga pages need just one channel. Check that first so we don't
// build or look up a palette for every pixel of a grayscale chapter.
const formatOf = (bytes, stride, channels, allowGray) => {
  let gray = allowGray, opaque = true, depth = 1;
  for (let row = 0; row < bytes.length && (gray || opaque); row += stride) {
    for (let i = row + 1; i < row + stride; i += channels) {
      if (channels === 4 && bytes[i + 3] !== 255) opaque = false;
      const r = bytes[i];
      if (r !== bytes[i + 1] || r !== bytes[i + 2]) gray = false;
      if (gray && depth < 8 && r !== 0 && r !== 255) {
        depth = r % 17 ? 8 : r % 85 ? 4 : Math.max(depth, 2);
      }
    }
  }
  if (gray && opaque) return { type: 0, depth, channels: 1 };

  // Include opacity in the palette key, even for completely invisible pixels.
  const colors = new Map();
  for (let row = 0; row < bytes.length; row += stride) {
    for (let i = row + 1; i < row + stride; i += channels) {
      const key = paletteKey(bytes, i, channels);
      if (!colors.has(key)) {
        if (colors.size === 256) {
          if (gray) return { type: 4, depth: 8, channels: 2 };
          return opaque ? { type: 2, depth: 8, channels: 3 } : { type: 6, depth: 8, channels: 4 };
        }
        colors.set(key, colors.size);
      }
    }
  }
  const rgb = new Uint8Array(colors.size * 3);
  const alpha = new Uint8Array(colors.size);
  let last = 0;
  for (const [key, index] of colors) {
    rgb.set([key >>> 24, key >>> 16, key >>> 8], index * 3);
    alpha[index] = key;
    if (alpha[index] !== 255) last = index + 1;
  }
  const chunks = [["PLTE", rgb]];
  if (last) chunks.push(["tRNS", alpha.subarray(0, last)]);
  return { type: 3, depth: colors.size <= 2 ? 1 : colors.size <= 4 ? 2 : colors.size <= 16 ? 4 : 8, channels: 1, colors, chunks };
};

// Compact in place. A partial byte at the end of a packed row is padded on the right.
const pack = (bytes, stride, channels, { type, depth, colors }) => {
  let out = 0;
  for (let row = 0; row < bytes.length; row += stride) {
    bytes[out++] = 0;
    let bits = 0, packed = 0;
    for (let i = row + 1; i < row + stride; i += channels) {
      const r = bytes[i], g = bytes[i + 1], b = bytes[i + 2], a = channels === 4 ? bytes[i + 3] : 255;
      if (type === 3 || depth < 8) {
        const value = colors ? colors.get(paletteKey(bytes, i, channels)) : r >> (8 - depth);
        packed = packed << depth | value;
        bits += depth;
        if (bits === 8) {
          bytes[out++] = packed;
          bits = packed = 0;
        }
      } else {
        bytes[out++] = r;
        if (type === 2 || type === 6) {
          bytes[out++] = g;
          bytes[out++] = b;
        }
        if (type === 4 || type === 6) bytes[out++] = a;
      }
    }
    if (bits) bytes[out++] = packed << (8 - bits);
  }
  return bytes.subarray(0, out);
};

// Work backwards so the neighbours used by a filter are still the original samples.
const filterRow = (raw, row, stride, channels, filter) => {
  raw[row] = filter;
  for (let i = row + stride - 1; i > row; i--) {
    const up = row ? raw[i - stride] : 0;
    const left = i > row + channels ? raw[i - channels] : 0;
    if (filter === 1) raw[i] -= left;
    else if (filter === 2) raw[i] -= up;
    else if (filter === 3) raw[i] -= (left + up) >> 1;
    else raw[i] -= paeth(left, up, row && i > row + channels ? raw[i - stride - channels] : 0);
  }
};
const filterRows = (raw, stride, channels, filter) => {
  for (let row = raw.length - stride; row >= 0; row -= stride) filterRow(raw, row, stride, channels, filter);
};

// For grayscale screentones, the best predictor can change at every row.
// Choose the smallest total absolute residual, favouring the preceding
// filter on close scores so repeated rows compress together.
const filterGray = (raw, stride) => {
  const sums = new Float64Array(5);
  const magnitude = value => Math.abs((value << 24) >> 24);
  for (let row = raw.length - stride; row >= 0; row -= stride) {
    sums.fill(0);
    let left = 0, corner = 0;
    for (let i = row + 1; i < row + stride; i++) {
      const up = row ? raw[i - stride] : 0, value = raw[i];
      sums[0] += magnitude(value);
      sums[1] += magnitude(value - left);
      sums[2] += magnitude(value - up);
      sums[3] += magnitude(value - ((left + up) >> 1));
      sums[4] += magnitude(value - paeth(left, up, corner));
      left = value;
      corner = up;
    }
    if (row + stride < raw.length) sums[raw[row + stride]] *= 0.98;
    const filter = sums.indexOf(Math.min(...sums));
    if (filter) filterRow(raw, row, stride, 1, filter);
  }
};

// Screentones often compress better unfiltered, gradients with a predictor.
// Compare strips across the page instead of compressing the whole chapter four times.
const chooseFilter = async (raw, stride, channels) => {
  const height = raw.length / stride;
  const rows = Math.min(height, Math.max(8, Math.floor(65536 / stride)));
  const sample = new Uint8Array(rows * stride);
  for (let y = 0; y < rows; y += 8) {
    const count = Math.min(8, rows - y);
    const start = Math.floor(y * height / rows) * stride;
    sample.set(raw.subarray(start, start + count * stride), y * stride);
  }
  // Only spend time filtering the full page for a meaningful sample gain.
  let best = 0, size = (await deflate(sample)).length * 0.97;
  for (const filter of [1, 2, 4]) {
    const test = sample.slice();
    filterRows(test, stride, channels, filter);
    const length = (await deflate(test)).length;
    if (length < size) {
      best = filter;
      size = length;
    }
  }
  return best;
};

const optimizePng = async (blob) => {
  if (blob.size > 128 * 1024 * 1024) return null;
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const view = new DataView(bytes.buffer);
  const width = view.getUint32(16), height = view.getUint32(20);
  if (view.getUint32(0) !== 0x89504e47 || bytes[24] !== 8 || ![2, 6].includes(bytes[25]) || bytes[28] !== 0) return null;
  const channels = bytes[25] === 6 ? 4 : 3;
  const stride = 1 + width * channels;
  if (!width || !height || stride * height > 128 * 1024 * 1024) return null;
  const data = [], extra = [];
  for (let i = 33; i < bytes.length;) {
    const length = view.getUint32(i);
    const name = String.fromCharCode(...bytes.subarray(i + 4, i + 8));
    const part = bytes.subarray(i + 8, i + 8 + length);
    if (name === "IDAT") data.push(part);
    else if (name === "IEND") break;
    else if (["pHYs", "sRGB", "gAMA", "cHRM", "iCCP", "eXIf"].includes(name)) extra.push([name, part]);
    else return null;
    i += 12 + length;
  }
  const pixels = await unpack(data, stride, height, channels);
  // An embedded RGB profile would be invalid on a grayscale PNG.
  const format = formatOf(pixels, stride, channels, !extra.some(([name]) => name === "iCCP"));
  const raw = pack(pixels, stride, channels, format);
  const step = raw.length / height;
  // Limit the second pass to ordinary page sizes. Its private Wasm memory
  // has to hold both the input and the compressed stream.
  const strong = raw.length <= 32 * 1024 * 1024;
  const adaptive = strong && format.type === 0 && format.depth === 8 ? raw.slice() : null;
  if (format.type !== 3 && format.depth === 8) {
    const filter = await chooseFilter(raw, step, format.channels);
    if (filter) filterRows(raw, step, format.channels, filter);
  }
  const compress = async bytes => {
    const standard = await deflate(bytes);
    if (!strong) return standard;
    try {
      if (adaptive) filterGray(adaptive, step);
      const packed = await runCodec("libdeflate", adaptive || bytes);
      if (packed && packed.length < standard.length) return packed;
    } catch {
      // The browser's deflate stream also works without WebAssembly.
    }
    return standard;
  };
  return pngOf(width, height, format.depth, format.type, raw, extra.concat(format.chunks || []), compress);
};

self.onmessage = async ({ data }) => {
  try {
    if (data.type === "image/jpeg" && data.size <= 32 * 1024 * 1024) {
      const bytes = await runCodec("mozjpeg", new Uint8Array(await data.arrayBuffer()));
      self.postMessage(bytes ? new Blob([bytes], { type: data.type }) : null);
    } else {
      self.postMessage(data.type === "image/png" ? await optimizePng(data) : null);
    }
  } catch {
    self.postMessage(null);
  }
};
