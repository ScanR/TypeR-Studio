// Reads and writes PSD files away from the page, so that a chapter being opened or saved
// doesn't freeze it. psd.js does the same work itself when a worker isn't available.

"use strict";

self.importScripts("vendor/ag-psd.js");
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
const decodeLayers = (nodes, file) => {
  (nodes || []).forEach((node) => {
    if (node.children) decodeLayers(node.children, file);
    const raw = node.rawData;
    if (!raw) return;
    const slices = channelSlices(raw, file);
    try {
      lib.decodeLayerPixels(node, true);
      if (slices) node.typerSlices = slices;
    } catch (error) {
      delete node.rawData;
    }
  });
};

// A chapter scan only needs the type settings and the groups containing
// them. Leave embedded files, patterns, other effects and profiles here.
const textTree = (nodes) => (nodes || []).filter(node => node.text || node.children).map(node => ({
  name: node.name, hidden: node.hidden, text: node.text,
  effects: node.effects?.stroke ? { stroke: node.effects.stroke } : undefined,
  children: node.children && textTree(node.children),
}));
const read = ({ buffer, textOnly }) => {
  const bytes = new Uint8Array(buffer);
  if (textOnly) {
    const psd = lib.readPsd(bytes, { skipLayerImageData: true, skipCompositeImageData: true, skipThumbnail: true, logMissingFeatures: false });
    return { width: psd.width, height: psd.height, engineData: psd.engineData, children: textTree(psd.children),
      imageResources: { resolutionInfo: psd.imageResources?.resolutionInfo } };
  }
  let psd = lib.readPsd(bytes, { useRawData: true, useImageData: true, skipCompositeImageData: true, skipThumbnail: true, logMissingFeatures: false });
  if (psd.children && psd.children.length) {
    decodeLayers(psd.children, bytes);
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

self.onmessage = ({ data: { id, type, payload } }) => {
  let answer;
  try {
    answer = prepare(type === "read" ? read(payload) : write(payload));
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

self.postMessage({ ready: true, textOnly: true, scanChannels: true, bitmaps: typeof OffscreenCanvas === "function" });
