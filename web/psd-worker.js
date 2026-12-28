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
// Only images created from a fresh native read can be retired as a
// group once the layer and its masks have been copied to their canvases.
const decodedPixels = new WeakSet();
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
        if (decodedPixels.has(value)) image.typerDecoded = true;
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
// Decode and interleave a stripe in the worker that already owns the
// file. A local file with large compressed ranges uses the host instead.
let raster;
// Manga scans are often stored as RGB even when all three encoded
// planes are identical. Keep every original slice for the next save.
const sameChannel = (left, right) => {
  const a = left.data, b = right.data;
  if (a.length !== b.length || left.runs !== right.runs) return false;
  const x = new DataView(a.buffer, a.byteOffset, a.length);
  const y = new DataView(b.buffer, b.byteOffset, b.length);
  const end = a.length - a.length % 4;
  for (let i = 0; i < end; i += 4) {
    if (x.getUint32(i, true) !== y.getUint32(i, true)) return false;
  }
  for (let i = end; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
};
const readRaw = (node, allowRuns, stats) => {
  if (!raster || node.mask || node.realMask) return false;
  const { bitsPerChannel, colorMode, channels, large } = node.rawData;
  const width = node.right - node.left, height = node.bottom - node.top, n = width * height;
  if (bitsPerChannel !== 8 || ![1, 3].includes(colorMode) || !(width > 0 && height > 0) ||
      !(n >= 32768 && n <= 32 * 1024 * 1024)) return false;
  let gray = colorMode === 1;
  const step = large ? 4 : 2;
  const planes = [];
  let packed = false;
  for (const { id, data, compression } of channels) {
    const index = id === -1 ? 3 : id;
    if (!data || planes[index] || index < 0 || index > 3 || (gray && index !== 0 && index !== 3)) return false;
    if (compression === 0) {
      if (data.length !== n) return false;
      planes[index] = { data, offset: 0 };
    } else if (compression === 1 && allowRuns && raster.psd_runs && data.length >= height * step) {
      packed = true;
      planes[index] = { data, offset: height * step, runs: true };
    } else return false;
  }
  if (!planes[0] || (!gray && !(planes[1] && planes[2]))) return false;
  if (!gray && sameChannel(planes[0], planes[1]) && sameChannel(planes[0], planes[2])) {
    gray = true;
    planes[1] = planes[2] = null;
  }
  const tile = 65536, block = raster.psd_block(), tmp = block + 4 * tile;
  const rows = Math.min(tile / 2, Math.floor(tile / width));
  if (!rows) return false;
  const scratch = new Uint8Array(raster.memory.buffer);
  const image = new ImageData(width, height), output = new Uint8Array(image.data.buffer);
  for (let y = 0; y < height; y += rows) {
    const count = Math.min(rows, height - y), pixels = count * width;
    for (let c = 0; c < planes.length; ++c) {
      const plane = planes[c];
      if (!plane) continue;
      const { data, offset } = plane;
      if (plane.runs) {
        scratch.set(data.subarray(y * step, (y + count) * step), tmp);
        const size = raster.psd_run_bytes(count, +!!large);
        if (!size || offset + size > data.length) return false;
        scratch.set(data.subarray(offset, offset + size), tmp + count * step);
        if (!raster.psd_runs(c, width, count, +!!large, size)) return false;
        plane.offset += size;
      } else {
        scratch.set(data.subarray(offset, offset + pixels), block + c * tile);
        plane.offset += pixels;
      }
    }
    const p = raster.psd_rgba(pixels, +gray, +!!planes[3]);
    output.set(scratch.subarray(p, p + 4 * pixels), 4 * width * y);
  }
  if (planes.some(p => p && p.offset !== p.data.length)) return false;
  if (packed) stats.packedLayers = (stats.packedLayers || 0) + 1;
  decodedPixels.add(image);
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
  targets.forEach((target, i) => {
    target.imageData = images[i];
    if (depth === 8) decodedPixels.add(images[i]);
  });
  delete node.rawData;
  return true;
};
// Well-compressed 8-bit layers take less work to expand on this side
// of the port. The snapshot still owns the original channels for saving.
const readPacked = async (port, node, slices, stats) => {
  if (!raster?.psd_runs || node.mask || node.realMask || slices.bitsPerChannel !== 8) return false;
  const n = (node.right-node.left) * (node.bottom-node.top);
  if (!(n >= 262144 && n <= 32 * 1024 * 1024)) return false;
  const { channels } = slices;
  const from = channels[0]?.start;
  if (from == null) return false;
  let to = from - 2;
  for (const { start, end, compression } of channels) {
    // Each PSD or PSB channel is preceded by its two-byte mode.
    if (compression !== 1 || start !== to + 2 || end <= start) return false;
    to = end;
  }
  if (to <= from || to - from > Math.min(n, 8 * 1024 * 1024)) return false;
  const bytes = await new Promise(resolve => {
    port.onmessage = ({ data }) => resolve(data.buffer);
    port.onmessageerror = () => resolve(null);
    port.postMessage({ packed: { from, to } });
  });
  if (bytes?.byteLength !== to - from) return false;
  const { rawData } = node;
  for (let i = 0; i < channels.length; i++) {
    const { start, end } = channels[i];
    rawData.channels[i].data = new Uint8Array(bytes, start - from, end - start);
  }
  return readRaw(node, true, stats);
};
const decodeLayers = async (nodes, file, port, indexed, stats) => {
  for (const node of nodes || []) {
    if (node.children) await decodeLayers(node.children, file, port, indexed, stats);
    const raw = node.rawData;
    if (!raw) continue;
    const mapped = indexed && indexedSlices(raw);
    const slices = indexed ? mapped.slices : channelSlices(raw, file);
    if (mapped && !mapped.inline) {
      if (!port) throw Error("No indexed reader");
      const packed = await readPacked(port, node, slices, stats).catch(() => false);
      if (!packed && !await readRegions(port, node, slices, true)) throw Error("Unsupported indexed layer");
      node.typerSlices = slices;
      continue;
    }
    try {
      let rawPixels;
      if (raster) {
        try { rawPixels = readRaw(node, !port || indexed || (node.right-node.left)*(node.bottom-node.top) < 262144, stats); } catch { raster = null; }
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
const read = async ({ buffer, textOnly, decoder, indexed, directComposite }, stats) => {
  const bytes = new Uint8Array(buffer);
  if (textOnly) {
    const psd = lib.readPsd(bytes, { skipLayerImageData: true, skipCompositeImageData: true, skipThumbnail: true, logMissingFeatures: false });
    return { width: psd.width, height: psd.height, engineData: psd.engineData, children: textTree(psd.children),
      imageResources: { resolutionInfo: psd.imageResources?.resolutionInfo } };
  }
  let psd = lib.readPsd(bytes, { useRawData: true, useImageData: true, skipCompositeImageData: true, skipThumbnail: true, logMissingFeatures: false });
  if (psd.children && psd.children.length) {
    // A native compositor can compile alongside the channel decoder.
    // The notification carries no layer data and has no job id.
    if (self.location.search === "?typer-rust=1" && psd.width * psd.height >= 262144) {
      let count = 0, mixed = false;
      for (const layer of psd.children) {
        if (layer.children || layer.clipping || layer.text || layer.effects || layer.adjustment || layer.mask || layer.vectorMask || layer.placedLayer) break;
        if (layer.hidden || !layer.rawData) continue;
        count++;
        mixed ||= layer.opacity < 1 || Boolean(layer.blendMode && layer.blendMode !== "normal");
      }
      if (mixed && count > 1) self.postMessage({ type: "psd-layers", width: psd.width, height: psd.height });
    }
    await decodeLayers(psd.children, bytes, decoder, indexed, stats);
    delete psd.rawCompositeData;
    delete psd.rawCompositeDataInfo;
  } else if (indexed) {
    const { width, height, bitsPerChannel: depth, channels, colorMode, rawCompositeDataInfo: info } = psd;
    if (!decoder || info?.globalAlpha || info?.layersInGlobalInfo) throw Error("Composite matte");
    const names = psd.imageResources?.alphaChannelNames || [];
    const alpha = channels > (colorMode === 1 ? 1 : 3) + names.length;
    if (directComposite && depth === 8) {
      // Only metadata is needed here. Deliver the merged pixels once,
      // straight from the native reader to the canvas.
      psd.typerMergedAlpha = alpha;
      delete psd.rawCompositeData;
      delete psd.rawCompositeDataInfo;
      return psd;
    }
    const buffer = await new Promise(resolve => {
      decoder.onmessage = ({ data }) => resolve(data.buffer);
      decoder.onmessageerror = () => resolve(null);
      decoder.postMessage({ merged: true, alpha });
    });
    if (buffer?.byteLength !== width * height * 4 * (depth / 8)) throw Error("Unsupported composite");
    const data = depth === 16 ? new Uint16Array(buffer) : depth === 32 ? new Float32Array(buffer) : new Uint8ClampedArray(buffer);
    psd.imageData = depth === 8 ? new ImageData(data, width, height) : { width, height, data };
    if (depth === 8) decodedPixels.add(psd.imageData);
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

// A new scan has no source-file slices yet. A channel can be reused
// only at its encoded size and offset, including a transparent crop.
const scanRect = ({ left, top, right, bottom }) => ({ left, top, right, bottom });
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
      const record = channelSlices(node.rawData, bytes);
      if (record) scans[index] = { ...record, storedBounds: scanRect(node) };
    }
  } catch {
    // The cache is optional even if the PSD reader cannot reopen this file.
  }
  return scans;
};

// On desktop the large pages arrive compressed by the host. Smaller
// layers stay in this worker, which runs the same Rust encoder without
// a request per bubble. A failed layer, including its masks, remains
// untouched for the original encoder.
// A native file transaction already holds the larger encoded images. Its
// worker receives short receipts, never a path, handle or write token.
const channelBlock = (packet, start, end) => {
  if (packet.byteLength === 44 && packet[3] === 0x80) {
    const view = new DataView(packet.buffer, packet.byteOffset, packet.byteLength);
    const slot = view.getUint32(36, true), size = view.getUint32(40, true);
    const length = (end ?? size) - start;
    if (!slot || start < 36 || length <= 0 || start + length > size) throw Error("Invalid channel receipt");
    return { slot, start, length };
  }
  return packet.subarray(start, end);
};
const diskPlan = (header, parts, merged, table, size) => {
  const offset = 20 + 12 * (parts.length + 1);
  const inline = (n, data) => n + (data.slot ? 0 : data.length);
  const length = offset + header.length + parts.reduce(inline, inline(0, merged));
  if (length > 128 * 1024 * 1024) throw Error("Large inline PSD payload");
  const packet = new Uint8Array(length);
  const view = new DataView(packet.buffer);
  let index = 0, pos = 0;
  const word = n => { view.setUint32(index, n, true); index += 4; };
  word(0x31505254); // TRP1
  word(parts.length);
  word(header.length);
  word(table || 0);
  word(size);
  packet.set(header, offset);
  const add = data => {
    word(data.slot || 0);
    word(data.slot ? data.start : pos);
    word(data.length);
    if (!data.slot) {
      packet.set(data, offset + header.length + pos);
      pos += data.length;
    }
  };
  parts.forEach(add);
  add(merged);
  return packet;
};
const packImages = (psd, options, inputs) => {
  const colorMode = psd.colorMode ?? 3, gray = colorMode === 1;
  if (!lib.typerComposite || (!gray && colorMode !== 3) || (psd.bitsPerChannel ?? 8) !== 8) return;
  let packedLayers = 0;
  const large = !!options.psb;
  const flags = +large | (+gray << 1) | (+!!options.trimImageData << 2);
  const encode = (node, kind) => {
    const buffer = node.typerChannels?.buffer || node.imageData?.data?.buffer;
    if (buffer instanceof ArrayBuffer && buffer.byteLength >= 32768) inputs?.add(buffer);
    if (node.typerChannels) return node.typerChannels;
    const pic = node.imageData;
    if (!raster?.psd_channels || !pic || pic.data.BYTES_PER_ELEMENT !== 1) return;
    const { width, height, data } = pic, count = width * height;
    if (!(count > 0 && count <= 4 * 1024 * 1024) || data.length !== count * 4) return;
    const start = raster.plane(0, count);
    new Uint8Array(raster.memory.buffer, start, data.length).set(data);
    const length = raster.psd_channels(width, height, flags | (kind << 3));
    if (length) return new Uint8Array(raster.memory.buffer, raster.psd_channel_data(), length).slice();
  };
  const rect = (node, data) => {
    const view = new DataView(data.buffer, data.byteOffset, 36);
    const left = (node.left | 0) + view.getUint32(20, true), top = (node.top | 0) + view.getUint32(24, true);
    return { left, top, right: left + view.getUint32(28, true), bottom: top + view.getUint32(32, true) };
  };
  const planes = (data) => {
    const view = new DataView(data.buffer, data.byteOffset, 36), length = view.getUint8(0);
    if (!length) return [-1, 0, 1, 2].map(id => ({ id, compression: 0 }));
    let p = 36;
    const planes = Array.from({ length }, (_, i) => {
      const start = p;
      p += view.getUint32(4 + i * 4, true);
      return { id: i + (gray || length < 3 ? 1 : 3) - length, compression: 1, data: channelBlock(data, start, p) };
    });
    if (!gray && length < 3) {
      // The host encoded the single grey plane of an RGB image. All
      // three channels reference the exact same PackBits stream.
      const last = planes[length - 1];
      planes.push({ ...last, id: 1 }, { ...last, id: 2 });
    }
    return planes;
  };
  const pack = (node, base) => {
    if (node.children) {
      for (const child of node.children) pack(child, false);
      return;
    }
    if (node.rawData || options.compress) return;
    const image = encode(node, base && !node.mask ? 1 : 0);
    if (!image) return;
    const masks = [node.mask, node.realMask].filter(Boolean);
    const packed = masks.map(mask => encode(mask, 2));
    if (!packed.every(Boolean)) return;
    const channels = planes(image);
    for (const [i, mask] of masks.entries()) {
      Object.assign(mask, rect(mask, packed[i]));
      delete mask.imageData;
      channels.push({ id: -2 - i, compression: 1, data: packed[i].subarray(36) });
    }
    Object.assign(node, rect(node, image));
    node.rawData = { colorMode, bitsPerChannel: 8, large, channels };
    delete node.imageData;
    delete node.typerChannels;
    packedLayers++;
  };
  for (const [i, child] of (psd.children || []).entries()) pack(child, !i && !options.noBackground);
  if (!psd.typerChannels && (psd.imageData?.width !== psd.width || psd.imageData?.height !== psd.height)) return packedLayers;
  const merged = encode(psd, 3);
  if (merged) {
    psd.typerComposite = { alpha: merged[0] === (gray ? 2 : 4), data: channelBlock(merged, 36) };
    if (!gray && merged[0] === 1) psd.typerComposite.table = psd.height * (large ? 4 : 2);
    delete psd.typerChannels;
    delete psd.imageData;
    packedLayers++;
  }
  return packedLayers;
};

// Leave already compressed payloads out of the growable metadata
// buffer. The desktop codec patches the PSD/PSB section lengths, the
// layer padding and each channel header before a single exact-sized copy.
// The flattened image puts its three row tables first, then its three
// compressed planes. Copy into the final file to avoid another RGB buffer.
const placeComposite = (out, start, { data, table }) => {
  if (!table) { out.set(data, start); return; }
  const sizes = data.subarray(0, table), rows = data.subarray(table);
  for (let i = 0; i < 3; i++) {
    out.set(sizes, start + table * i);
    out.set(rows, start + table * 3 + rows.length * i);
  }
};
const assembled = (psd, options, remember, direct) => {
  const merged = psd.typerComposite?.data;
  if (!merged || !raster?.psd_arrange || options.compress) return;
  const mode = psd.colorMode ?? 3, parts = [];
  const mergedLength = merged.length * (psd.typerComposite.table ? 3 : 1);
  let size = mergedLength;
  const locations = new Map(), scans = {};
  const reduced = (node) => {
    const children = node.children?.map(reduced);
    const raw = node.rawData;
    if (!raw || raw.bitsPerChannel !== 8 || raw.colorMode !== mode || raw.large !== !!options.psb) {
      return children ? { ...node, children } : node;
    }
    if (remember?.length) locations.set(node, parts.length);
    const channels = raw.channels.map(channel => {
      const { compression, data } = channel;
      if (!(data instanceof Uint8Array || (direct && data?.slot)) || !data.length || !(compression >= 0 && compression <= 3)) return channel;
      size += data.length;
      parts.push(data);
      return { id: channel.id, compression: compression | 0x8000 };
    });
    return { ...node, children, rawData: { ...raw, channels } };
  };
  const stripped = reduced(psd);
  if ((!direct && size < 256 * 1024) || size > 0x7fffffff || parts.length > 131072) return;
  const model = { ...stripped, typerComposite: { alpha: psd.typerComposite.alpha, data: new Uint8Array(0) } };
  const header = lib.writePsdUint8Array(model, options);
  if (header.length > 32 * 1024 * 1024) return;
  const table = raster.psd_offsets(parts.length), address = raster.plane(5, header.length);
  if (!table || !address) return;
  const sizes = new Uint32Array(raster.memory.buffer, table, parts.length);
  parts.forEach((v, i) => { sizes[i] = v.length; });
  new Uint8Array(raster.memory.buffer, address, header.length).set(header);
  if (!raster.psd_arrange()) return;
  const bytes = new Uint8Array(raster.memory.buffer, address, header.length);
  const positions = new Uint32Array(raster.memory.buffer, table, parts.length + 4);
  const [stop, resume, padding, count] = positions.subarray(parts.length);
  if (count + mergedLength > 0x7fffffff) return;
  const out = direct ? null : new Uint8Array(count + mergedLength);
  let from = 0, to = 0;
  for (const [i, payload] of parts.entries()) {
    const end = positions[i];
    if (out) out.set(bytes.subarray(from, end), to);
    to += end - from;
    if (out) out.set(payload, to);
    if (remember?.length) positions[i] = to;
    to += payload.length;
    from = end;
  }
  if (out) out.set(bytes.subarray(from, stop), to);
  to += stop - from + padding;
  if (to + bytes.length - resume !== count) throw Error("Invalid PSD section length");
  if (out) {
    out.set(bytes.subarray(resume), to);
    placeComposite(out, count, psd.typerComposite);
  }
  if (remember?.length) {
    // Limit the retained Blobs, even for an export hundreds of MB long.
    // These are exact insertion offsets, so no second parse is needed.
    let budget = 32 * 1024 * 1024;
    for (const index of remember) {
      const node = psd.children[index], first = locations.get(node);
      if (first === undefined) continue;
      const raw = node.rawData;
      let slot = first;
      const channels = [];
      for (const { id, compression, data } of raw.channels) {
        if (data?.length && parts[slot] !== data) break;
        const start = data?.length ? positions[slot++] : null;
        const end = start == null ? null : start + data.length;
        channels.push({ id, compression, start, end });
      }
      if (channels.length !== raw.channels.length) continue;
      const length = channels.reduce((n, c) => n + (c.end - c.start), 0);
      if (length > budget) continue;
      budget -= length;
      scans[index] = { ...raw, channels, storedBounds: scanRect(node) };
    }
  }
  if (direct) return { plan: true, bytes: diskPlan(header, parts, merged, psd.typerComposite.table, count + mergedLength), scans };
  return { bytes: out, scans };
};

// A snapshot is complete only when all outstanding host packets have
// arrived. Reject incomplete transfers and let the editor retry the save.
const completeLayers = (psd, { count, port }) => new Promise((resolve, reject) => {
  const waiting = new Map();
  const fail = () => reject(Error("Incomplete PSD channel transfer"));
  const find = node => {
    if (node.typerPending !== undefined) waiting.set(node.typerPending, node);
    if (node.children) node.children.forEach(find);
  };
  find(psd);
  if (!port || count < 1 || count > 2 || waiting.size !== count) return fail();
  const timer = setTimeout(() => { port.close(); fail(); }, 60000);
  const close = () => { clearTimeout(timer); port.close(); };
  port.onmessageerror = () => { close(); fail(); };
  port.onmessage = ({ data }) => {
    const node = waiting.get(data?.id);
    if (!node || data.error || !(data.typerChannels || data.imageData)) {
      close();
      return fail();
    }
    try {
      waiting.delete(data.id);
      delete node.typerPending;
      if (data.typerChannels) node.typerChannels = data.typerChannels;
      else {
        const { width, height, data: pixels } = data.imageData;
        node.imageData = new ImageData(pixels, width, height);
      }
    } catch (error) {
      close();
      return reject(error);
    }
    if (!waiting.size) { close(); resolve(); }
  };
});
const write = async ({ psd, options, thumbnail, remember, pending, direct }, stats, inputs) => {
  restoreImages(psd);
  stats.packed = packImages(psd, options, inputs);
  if (pending) {
    stats.overlapped = pending.count;
    await completeLayers(psd, pending);
    stats.packed += packImages(psd, options, inputs);
  }
  if (thumbnail) {
    const { width, height, url } = thumbnail;
    psd.imageResources = Object.assign({}, psd.imageResources, { thumbnail: { width, height, toDataURL: () => url } });
  }
  const packet = assembled(psd, options, remember, direct);
  stats.assembled = !!packet;
  if (direct && !packet) throw Error("Unsupported local PSD layout");
  if (packet) return direct || remember?.length ? packet : packet.bytes;
  if (psd.typerComposite?.table) {
    const data = new Uint8Array(psd.typerComposite.data.length * 3);
    placeComposite(data, 0, psd.typerComposite);
    psd.typerComposite = { alpha: false, data };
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
    const stats = {};
    const inputs = type === "write" && lib.typerComposite ? new Set() : null;
    answer = prepare(type === "read" ? await read(payload, stats) : await write(payload, stats, inputs));
    answer.stats = stats;
    // The Rust writer can keep the worker alive for an entire chapter.
    // Only retire private input buffers once assembly has succeeded and
    // all output views, including remembered scans, have been collected.
    if (inputs?.size) {
      for (const buffer of answer.transfer) inputs.delete(buffer);
      try { structuredClone(null, { transfer: [...inputs] }); } catch { /* Collected normally. */ }
    }
  } catch (error) {
    self.postMessage({ id, error: String((error && error.message) || error) });
    return;
  }
  try {
    self.postMessage({ id, result: answer.result, ...answer.stats }, answer.transfer);
    // The caller can keep its original. No slice of the worker's copy
    // remains live after the reply and the transfer of all output views.
    if (type === "read" && lib.typerComposite && payload.buffer instanceof ArrayBuffer && payload.buffer.byteLength >= 32768) {
      try { structuredClone(null, { transfer: [payload.buffer] }); } catch { /* Collected normally. */ }
    }
  } catch (error) {
    self.postMessage({ id, error: String(error), unsent: true });
  }
};

self.postMessage({ ready: true, textOnly: true, scanChannels: true, layerDecoder: self.location.search === "?typer-rust=1", indexedLayers: self.location.search === "?typer-rust=1", nativeCodec: Boolean(lib.typerComposite), channelBlocks: 1, channelStream: true, sharedGray: true, diskPlan: 1, bitmaps: typeof OffscreenCanvas === "function" });
