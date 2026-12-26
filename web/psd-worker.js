// Reads and writes PSD files away from the page, so that a chapter being opened or saved
// doesn't freeze it. psd.js does the same work itself when a worker isn't available.

"use strict";

self.importScripts(self.location.search === "?typer-rust=1" ? "vendor/ag-psd.js?typer-rust=1" : "vendor/ag-psd.js");
const lib = self.agPsd;
lib.initializeCanvas((width, height) => new OffscreenCanvas(width, height), (width, height) => new ImageData(width, height));

// What leaves for the page: pixels are handed over, not copied. A small array read from the
// file is still a view on all of it, so it gets its own copy, or the whole file would follow.
//
// An image leaves as its pixels and its size (`typerImage`), which psd.js makes an image of
// again: sent as an image, its pixels are copied into the message and copied out of it, a
// page's worth each time, whatever is handed over beside it.
const prepare = (root) => {
  const transfer = new Set();
  const seen = new Set();
  const images = new Map();
  const visit = (holder, key) => {
    const value = holder[key];
    if (!value || typeof value !== "object") return;
    if (value instanceof ImageData) {
      let image = images.get(value);
      if (!image) {
        image = { typerImage: true, width: value.width, height: value.height, data: value.data };
        images.set(value, image);
        transfer.add(value.data.buffer);
      }
      holder[key] = image;
      return;
    }
    if (seen.has(value)) return;
    if (ArrayBuffer.isView(value)) {
      const own = value.byteLength === value.buffer.byteLength ? value : value.slice();
      holder[key] = own;
      transfer.add(own.buffer);
      return;
    }
    seen.add(value);
    if (value instanceof OffscreenCanvas) {
      delete holder[key];
      return;
    }
    Object.keys(value).forEach((name) => visit(value, name));
  };
  const box = { root };
  visit(box, "root");
  return { result: box.root, transfer: Array.from(transfer) };
};

// A layer's channels are kept where they are in the file: if the layer doesn't change, saving
// takes them back from there, byte for byte, with no memory held until then.
const channelSlices = (raw, bytes) => {
  const channels = [];
  for (const { id, compression, data } of raw.channels) {
    const start = data ? data.byteOffset - bytes.byteOffset : null;
    const end = data ? start + data.byteLength : null;
    if (data && (data.buffer !== bytes.buffer || start < 0 || end > bytes.byteLength)) return null;
    channels.push({ id, compression, start, end });
  }
  return { colorMode: raw.colorMode, bitsPerChannel: raw.bitsPerChannel, large: Boolean(raw.large), channels };
};
// Raw channels are already in this worker. Interleave them in small
// blocks, without asking the host to read and return the entire page.
let raster;
const readRaw = (node) => {
  if (!raster || node.mask || node.realMask) return false;
  const { bitsPerChannel, colorMode, channels } = node.rawData;
  const width = node.right - node.left, height = node.bottom - node.top, n = width * height;
  if (bitsPerChannel !== 8 || ![1, 3].includes(colorMode) || !(width > 0 && height > 0) ||
      !(n >= 32768 && n <= 32 * 1024 * 1024)) return false;
  const gray = colorMode === 1;
  const planes = [];
  for (const { id, data, compression } of channels) {
    const index = id === -1 ? 3 : id;
    if (compression !== 0 || data?.length !== n || planes[index] || index < 0 || index > 3) return false;
    planes[index] = data;
  }
  if (!planes[0] || (!gray && !(planes[1] && planes[2]))) return false;
  const tile = 65536, block = raster.psd_block();
  const scratch = new Uint8Array(raster.memory.buffer);
  const image = new ImageData(width, height);
  for (let i = 0; i < n; i += tile) {
    const end = Math.min(n, i + tile);
    for (let c = 0; c < planes.length; ++c) {
      if (planes[c]) scratch.set(planes[c].subarray(i, end), block + c * tile);
    }
    const p = raster.psd_rgba(end - i, +gray, +!!planes[3]);
    image.data.set(scratch.subarray(p, p + 4 * (end - i)), 4 * i);
  }
  node.imageData = image;
  delete node.rawData;
  return true;
};

// A port bound to the exact file snapshot can read a large layer's
// compressed ranges on the desktop. Keep the worker's own bytes available
// for smaller layers, unsupported encodings and edits made by another app.
// An indexed channel starts with its range in a native snapshot. Tiny
// channels are also inline so hundreds of text layers require only one
// message. A failed indexed decode retries the complete original file;
// a partial or empty layer must never be treated as an editable result.
const indexedSlices = (raw) => {
  const channels = [];
  let inline = true;
  for (const channel of raw.channels) {
    const { id, compression, data } = channel;
    let start = null, end = null;
    if (data) {
      if (data.byteLength < 16) throw Error("Truncated PSD index");
      const view = new DataView(data.buffer, data.byteOffset, 16);
      start = Number(view.getBigUint64(0, true));
      end = Number(view.getBigUint64(8, true));
      if (start > end || !Number.isSafeInteger(end)) throw Error("Invalid PSD range");
      if (data.byteLength - 16 !== end - start) inline = false;
      channel.data = data.subarray(16);
    }
    channels.push({ id, compression, start, end });
  }
  return { inline, slices: { colorMode: raw.colorMode, bitsPerChannel: raw.bitsPerChannel, large: !!raw.large, channels } };
};

const readRegions = async (port, node, slices, indexed = false) => {
  const { colorMode, bitsPerChannel: depth, large, channels } = slices;
  if (![1, 3].includes(colorMode) || ![8, 16, 32].includes(depth)) return false;
  const regions = [], targets = [];
  let total = 0;
  for (const [target, mask] of [[node, 0], [node.mask, -2], [node.realMask, -3]]) {
    const parts = channels.filter(c => c.start != null && (mask ? c.id === mask : c.id >= -1));
    if (!parts.length) continue;
    if (!target || (!mask && parts.some(c => c.id > 2))) return false;
    const width = target.right - target.left, height = target.bottom - target.top;
    if (!(width > 0 && height > 0)) return false;
    const gray = !!mask || colorMode === 1;
    const ranges = parts.map(c => [mask ? 0 : c.id === -1 ? 3 : c.id, c.compression, c.start, c.end]);
    regions.push({ width, height, gray, channels: ranges });
    targets.push(target);
    total += width * height * 4 * (depth / 8);
  }
  if (total < (indexed ? 1 : 1024 * 1024) || total > 128 * 1024 * 1024) return false;
  const bytes = await new Promise(resolve => {
    port.onmessage = ({ data }) => resolve(data.buffer);
    port.onmessageerror = () => resolve(null);
    port.postMessage({ depth, large, regions });
  });
  if (bytes?.byteLength !== total) return false;
  let offset = 0;
  const images = regions.map(({ width, height }) => {
    const ArrayType = depth === 8 ? Uint8ClampedArray : depth === 16 ? Uint16Array : Float32Array;
    const data = new ArrayType(bytes, offset, width * height * 4);
    offset += data.byteLength;
    return depth === 8 ? new ImageData(data, width, height) : { width, height, data };
  });
  targets.forEach((target, i) => { target.imageData = images[i]; });
  delete node.rawData;
  return true;
};
const decodeLayers = async (nodes, file, port, indexed) => {
  for (const node of nodes || []) {
    if (node.children) await decodeLayers(node.children, file, port, indexed);
    const raw = node.rawData;
    if (!raw) continue;
    const mapped = indexed && indexedSlices(raw);
    const slices = indexed ? mapped.slices : channelSlices(raw, file);
    if (mapped && !mapped.inline) {
      if (!port || !await readRegions(port, node, slices, true)) throw Error("Unsupported indexed layer");
      node.typerSlices = slices;
      continue;
    }
    try {
      let rawPixels;
      if (raster) {
        try { rawPixels = readRaw(node); } catch { raster = null; }
      }
      if (!rawPixels && (!port || !slices || !await readRegions(port, node, slices).catch(() => false))) {
        lib.decodeLayerPixels(node, true);
      }
      if (slices) node.typerSlices = slices;
    } catch (error) {
      if (indexed) throw error;
      delete node.rawData;
    }
  }
};

// A chapter scan only needs the type settings and the groups containing
// them. Leave embedded files, patterns, other effects and profiles here.
const textTree = (nodes) => (nodes || []).filter(node => node.text || node.children).map(node => ({
  name: node.name, hidden: node.hidden, text: node.text,
  effects: node.effects?.stroke ? { stroke: node.effects.stroke } : undefined,
  children: node.children && textTree(node.children),
}));
const read = async ({ buffer, textOnly, decoder, indexed }) => {
  const bytes = new Uint8Array(buffer);
  if (textOnly) {
    const psd = lib.readPsd(bytes, { skipLayerImageData: true, skipCompositeImageData: true, skipThumbnail: true, logMissingFeatures: false });
    return { width: psd.width, height: psd.height, engineData: psd.engineData, children: textTree(psd.children),
      imageResources: { resolutionInfo: psd.imageResources?.resolutionInfo } };
  }
  let psd = lib.readPsd(bytes, { useRawData: true, useImageData: true, skipCompositeImageData: true, skipThumbnail: true, logMissingFeatures: false });
  if (psd.children && psd.children.length) {
    await decodeLayers(psd.children, bytes, decoder, indexed);
    delete psd.rawCompositeData;
    delete psd.rawCompositeDataInfo;
  } else if (indexed) {
    const { width, height, bitsPerChannel: depth, channels, colorMode, rawCompositeDataInfo: info } = psd;
    if (!decoder || info?.globalAlpha || info?.layersInGlobalInfo) throw Error("Composite matte");
    const names = psd.imageResources?.alphaChannelNames || [];
    const alpha = channels > (colorMode === 1 ? 1 : 3) + names.length;
    const buffer = await new Promise(resolve => {
      decoder.onmessage = ({ data }) => resolve(data.buffer);
      decoder.onmessageerror = () => resolve(null);
      decoder.postMessage({ merged: true, alpha });
    });
    if (buffer?.byteLength !== width * height * 4 * (depth / 8)) throw Error("Unsupported composite");
    const data = depth === 16 ? new Uint16Array(buffer) : depth === 32 ? new Float32Array(buffer) : new Uint8ClampedArray(buffer);
    psd.imageData = depth === 8 ? new ImageData(data, width, height) : { width, height, data };
    delete psd.rawCompositeData;
    delete psd.rawCompositeDataInfo;
  } else psd = lib.readPsd(bytes, { useImageData: true, skipThumbnail: true, logMissingFeatures: false });
  return psd;
};

const restoreImages = (node) => {
  if (!node || typeof node !== "object") return;
  if (node.typerBitmap) {
    const bitmap = node.typerBitmap;
    delete node.typerBitmap;
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    try {
      // Read only once. Keep the same backend as the original scan so
      // translucent colours round the same way on export.
      const ctx = canvas.getContext("2d");
      ctx.drawImage(bitmap, 0, 0);
      node.imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      if (ctx.isContextLost?.()) throw Error("Lost the PSD bitmap context");
    } finally {
      bitmap.close();
      canvas.width = canvas.height = 0;
    }
  }
  if (node.imageData && node.imageData.typerImage) {
    const { width, height, data } = node.imageData;
    node.imageData = new ImageData(data, width, height);
  }
  if (node.mask) restoreImages(node.mask);
  if (node.realMask) restoreImages(node.realMask);
  if (node.children) node.children.forEach(restoreImages);
};

// A new scan has no source-file slices yet. Locate them in the bytes
// just written, without decoding pixels. Trimmed layers must be recomputed.
const scanOffsets = (bytes, psd, indices) => {
  const scans = {};
  if (bytes.byteLength > 24 * 1024 * 1024) return scans;
  try {
    const saved = lib.readPsd(bytes, { useRawData: true, skipCompositeImageData: true, skipThumbnail: true });
    if (saved.children?.length !== psd.children.length) return scans;
    for (const index of indices) {
      const node = saved.children[index];
      const original = psd.children[index];
      if (!node.rawData || ["left", "top", "right", "bottom", "name"].some(key => node[key] !== original[key])) continue;
      scans[index] = channelSlices(node.rawData, bytes);
    }
  } catch {
    // The cache is optional even if the PSD reader cannot reopen this file.
  }
  return scans;
};

const write = ({ psd, options, thumbnail, remember }) => {
  restoreImages(psd);
  if (thumbnail) {
    const { width, height, url } = thumbnail;
    psd.imageResources = Object.assign({}, psd.imageResources, { thumbnail: { width, height, toDataURL: () => url } });
  }
  const bytes = lib.writePsdUint8Array(psd, options);
  return remember?.length ? { bytes, scans: scanOffsets(bytes, psd, remember) } : bytes;
};

self.onmessage = async ({ data: { id, type, payload } }) => {
  if (type === "raster") {
    try {
      const module = payload instanceof WebAssembly.Module ? payload : new WebAssembly.Module(payload);
      raster = new WebAssembly.Instance(module, { math: Math }).exports;
    } catch { raster = null; }
    return;
  }
  let answer;
  try {
    answer = prepare(type === "read" ? await read(payload) : write(payload));
  } catch (error) {
    self.postMessage({ id, error: String((error && error.message) || error) });
    return;
  }
  try {
    self.postMessage({ id, result: answer.result }, answer.transfer);
  } catch (error) {
    self.postMessage({ id, error: String(error), unsent: true });
  }
};

self.postMessage({ ready: true, textOnly: true, scanChannels: true, layerDecoder: self.location.search === "?typer-rust=1", indexedLayers: self.location.search === "?typer-rust=1", nativeCodec: Boolean(lib.typerComposite), bitmaps: typeof OffscreenCanvas === "function" });
