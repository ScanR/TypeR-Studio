// The library's files read away from the page (library.js asks, csp.js reads): Clip Studio
// Paint's brushes and materials, alone or in archives, each brush sent back with a stroke of it
// as its thumbnail, each material as a PNG.
//
//   { op: "import", id, files: [{ name, bytes }] }
//       → { id, type: "brush", name, group, file, index, size, notes, thumb }   (file: the .sut's
//          bytes, kept as they are: a brush's pictures are read from them when it is chosen)
//       → { id, type: "material", name, group, width, height, pageWidth, pageHeight, tiling,
//           png, thumb }   (pageWidth, pageHeight: the page the material was made on)
//       → { id, type: "progress", done, total, name }, { id, type: "skipped", name, why }
//       → { id, type: "done" }
//   { op: "load", id, file, index }
//       → { id, type: "loaded", brush: { settings, tips, texture, notes } }  or  { id, type: "error" }

"use strict";

importScripts("vendor/pako_inflate.min.js", "csp.js", "brush-engine.js", "png.js");

const CSP = self.TypeRCSP;
const Engine = self.TypeRBrushEngine;

/* --------------------------------- PNG --------------------------------- */

// A picture as the smallest PNG that holds it: two bits a pixel when it is black, white and
// nothing, grey and alpha when it has no colours
const bitPalette = () => [["PLTE", new Uint8Array([0, 0, 0, 0, 0, 0, 255, 255, 255])], ["tRNS", new Uint8Array([0, 255, 255])]];
const pngOfPicture = async (picture) => {
  const { width, height, alpha, gray, rgb } = picture;
  if (picture.bits) {
    const row = Math.ceil(width / 4) + 1;
    const raw = new Uint8Array(row * height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = y * width + x;
        const index = !alpha[i] ? 0 : gray && gray[i] ? 2 : 1;
        if (index) raw[y * row + 1 + (x >> 2)] |= index << (6 - (x & 3) * 2);
      }
    }
    return pngOf(width, height, 2, 3, raw, bitPalette());
  }
  if (rgb) {
    const row = width * 4 + 1;
    const raw = new Uint8Array(row * height);
    for (let y = 0; y < height; y++) {
      for (let x = 0, o = y * row + 1, i = y * width; x < width; x++, o += 4, i++) {
        raw[o] = rgb[i * 3];
        raw[o + 1] = rgb[i * 3 + 1];
        raw[o + 2] = rgb[i * 3 + 2];
        raw[o + 3] = alpha[i];
      }
    }
    return pngOf(width, height, 8, 6, raw);
  }
  const row = width * 2 + 1;
  const raw = new Uint8Array(row * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0, o = y * row + 1, i = y * width; x < width; x++, o += 2, i++) {
      raw[o] = gray ? gray[i] : 0;
      raw[o + 1] = alpha[i];
    }
  }
  return pngOf(width, height, 8, 4, raw);
};
const pngOfRgba = (width, height, rgba) => {
  const row = width * 4 + 1;
  const raw = new Uint8Array(row * height);
  for (let y = 0; y < height; y++) raw.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), y * row + 1);
  return pngOf(width, height, 8, 6, raw);
};

/* --------------------------------- thumbnails --------------------------------- */

const THUMB = 96;
// A material small enough for the panel: all of it when it is one picture, a corner of it at
// a size its marks still show when it is a pattern
const thumbOfPicture = (picture, tiling) => {
  const side = tiling ? Math.min(picture.width, picture.height, THUMB * 4) : 0;
  const fromW = tiling ? side : picture.width;
  const fromH = tiling ? side : picture.height;
  const scale = Math.min(1, THUMB / Math.max(fromW, fromH));
  const w = Math.max(1, Math.round(fromW * scale));
  const h = Math.max(1, Math.round(fromH * scale));
  const out = new Uint8Array(w * h * 4);
  const { alpha, gray, rgb } = picture;
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor((y * fromH) / h);
    const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * fromH) / h));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor((x * fromW) / w);
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * fromW) / w));
      // A few pixels of each cell are enough for a thumbnail
      const stepY = Math.max(1, Math.floor((y1 - y0) / 6));
      const stepX = Math.max(1, Math.floor((x1 - x0) / 6));
      let a = 0;
      let r = 0;
      let g = 0;
      let b = 0;
      let n = 0;
      for (let sy = y0; sy < y1; sy += stepY) {
        for (let sx = x0; sx < x1; sx += stepX) {
          const i = sy * picture.width + sx;
          const pa = alpha[i];
          a += pa;
          if (rgb) {
            r += rgb[i * 3] * pa;
            g += rgb[i * 3 + 1] * pa;
            b += rgb[i * 3 + 2] * pa;
          } else if (gray) {
            r += gray[i] * pa;
            g += gray[i] * pa;
            b += gray[i] * pa;
          }
          n++;
        }
      }
      const o = (y * w + x) * 4;
      if (a > 0) {
        out[o] = r / a;
        out[o + 1] = g / a;
        out[o + 2] = b / a;
      }
      out[o + 3] = a / n;
    }
  }
  return pngOfRgba(w, h, out);
};
// A brush's thumbnail: a stroke of it, pressed then let go, as the panel shows it
const STROKE_W = 216;
const STROKE_H = 48;
const thumbOfBrush = (brush) => {
  const s = brush.settings;
  const size = Math.max(3, Math.min(s.size, s.ribbon || brush.texture ? 30 : 22));
  const stroke = Engine.begin(brush, { color: [0, 0, 0], sub: [255, 255, 255], size, seed: 20261118 });
  const steps = 72;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    stroke.add(16 + t * (STROKE_W - 32), STROKE_H / 2 + Math.sin(t * Math.PI * 2) * (STROKE_H / 2 - size / 2 - 3) * 0.55, 0.25 + 0.75 * Math.sin(t * Math.PI), i * 12);
  }
  stroke.end();
  const packed = stroke.preview?.(STROKE_W, STROKE_H);
  if (packed) return pngOf(STROKE_W, STROKE_H, 8, 6, packed, [], data => data);
  const pixels = stroke.read(0, 0, STROKE_W, STROKE_H, new Float32Array(STROKE_W * STROKE_H * 4), true);
  const out = new Uint8Array(STROKE_W * STROKE_H * 4);
  for (let i = 0; i < out.length; i += 4) {
    out[i] = pixels[i];
    out[i + 1] = pixels[i + 1];
    out[i + 2] = pixels[i + 2];
    out[i + 3] = Math.round(pixels[i + 3] * 255);
  }
  return pngOfRgba(STROKE_W, STROKE_H, out);
};

/* --------------------------------- reading --------------------------------- */

// A brush as the engine takes it: its pictures beside its settings
const brushOf = (read) => {
  const tips = read.tips.map((tip) => tip.picture).filter(Boolean);
  const texture = read.texture && read.texture.picture ? Object.assign({}, read.texture, read.texture.picture, { picture: undefined, preview: undefined }) : null;
  const notes = read.notes.slice();
  if (read.tips.length > tips.length && !notes.includes("tip")) notes.push("tip");
  if (read.texture && !texture && !notes.includes("texture")) notes.push("texture");
  return { settings: read.settings, tips, texture, notes };
};
const baseName = (path) => path.replace(/^.*[\\/]/, "");
const folderOf = (path) => {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts.length > 1 ? parts[parts.length - 2] : "";
};
const stem = (name) => baseName(name).replace(/\.[^.]+$/, "");

let nativeArchives = false;
const nestedArchive = (bytes) => new Promise((resolve) => {
  const { port1, port2 } = new MessageChannel();
  const finish = (data) => {
    clearTimeout(deadline);
    port1.close();
    resolve(data);
  };
  const deadline = setTimeout(() => finish(null), 30000);
  port1.onmessage = ({ data }) => finish(data);
  // Sibling entries may still refer to the same parent archive.
  const copy = bytes.slice();
  self.postMessage({ type: "archive-bytes", bytes: copy }, [copy.buffer, port2]);
});
const importFiles = async (id, files) => {
  // Archives are opened as they are met: what they hold joins the list
  const queue = files.map((file) => ({ name: file.name, bytes: new Uint8Array(file.bytes), group: "", unpacked: file.unpacked }));
  let done = 0;
  const send = (message, transfer) => self.postMessage(Object.assign({ id }, message), transfer || []);
  while (queue.length) {
    const entry = queue.shift();
    const name = baseName(entry.name);
    const kind = CSP.kindOf(entry.bytes);
    send({ type: "progress", done, total: done + queue.length + 1, name });
    try {
      if (entry.unpacked || (kind === "zip" && /\.zip$/i.test(name)) || kind === "7z") {
        // A pack: each folder of it is a group; a set of brushes in an archive of its own, one too
        const direct = entry.unpacked || (nativeArchives && entry.bytes.length <= 64 * 1024 * 1024 && await nestedArchive(entry.bytes));
        const inside = direct || (kind === "7z" ? CSP.un7z(entry.bytes) : CSP.unzip(entry.bytes)).filter((file) => /\.(sut|clip|zip|7z|png|jpe?g|webp|tiff?|ps[db])$/i.test(file.name) && !/(^|\/)(__MACOSX|\.)/.test(file.name));
        if (!inside.length) send({ type: "skipped", name, why: "empty" });
        inside.forEach((file) => queue.push({ name: file.name, bytes: direct ? file.bytes : file.bytes(), group: folderOf(file.name) || entry.group || stem(name) }));
      } else if (/\.(png|jpe?g|webp|tiff?|ps[db])$/i.test(name)) {
        send({ type: "picture", name, group: entry.group, file: new File([entry.bytes], name) });
      } else if (kind === "sut") {
        const read = CSP.readSut(entry.bytes, name);
        if (!read.brushes.length) send({ type: "skipped", name, why: "unread" });
        // The file's own bytes, apart from the archive they came in
        const file = entry.bytes.slice().buffer;
        for (let index = 0; index < read.brushes.length; index++) {
          const brush = brushOf(read.brushes[index]);
          let thumb = null;
          try {
            thumb = await thumbOfBrush(brush);
          } catch (error) {
            thumb = null;
          }
          send({ type: "brush", name: read.brushes[index].name || stem(name), group: entry.group || folderOf(entry.name), file: index === 0 ? file : null, shared: index > 0, index, count: read.brushes.length, size: brush.settings.size, erase: brush.settings.blend === "erase", textured: Boolean(brush.texture), notes: brush.notes, thumb });
        }
      } else if (kind === "clip") {
        const doc = CSP.readClip(entry.bytes);
        let read = 0;
        for (const material of doc.materials) {
          let loaded = null;
          try {
            loaded = material.load();
          } catch (error) {
            loaded = null;
          }
          if (!loaded) continue;
          read++;
          const { picture, tiling } = loaded;
          const set = entry.group || stem(name);
          const compressed = picture.typerPacked || self.TypeRMaterialImages?.(picture, tiling);
          const [png, thumb] = await (compressed || Promise.all([pngOfPicture(picture), thumbOfPicture(picture, tiling)]));
          send({ type: "material", name: material.name || stem(name), group: material.group ? `${set} / ${material.group}` : set, width: picture.width, height: picture.height, pageWidth: doc.width, pageHeight: doc.height, tiling, png, thumb });
        }
        if (read < doc.materials.length) send({ type: "skipped", name, why: "layers", count: doc.materials.length - read });
        else if (!read) send({ type: "skipped", name, why: "unread" });
      } else send({ type: "skipped", name, why: "kind" });
    } catch (error) {
      send({ type: "skipped", name, why: "unread", detail: String(error && error.message) });
    }
    done++;
  }
  send({ type: "done" });
};

const loadBrush = (id, file, index) => {
  try {
    const read = CSP.readSut(new Uint8Array(file), "");
    const brush = brushOf(read.brushes[index] || read.brushes[0]);
    const buffers = new Set();
    brush.tips.concat(brush.texture ? [brush.texture] : []).forEach((picture) => {
      ["alpha", "gray", "rgb"].forEach((plane) => {
        if (picture[plane]) buffers.add(picture[plane].buffer);
      });
    });
    self.postMessage({ id, type: "loaded", brush }, Array.from(buffers));
  } catch (error) {
    self.postMessage({ id, type: "error", detail: String(error && error.message) });
  }
};

// The desktop shares a compiled module with this worker. Decode one
// picture per instance so a large texture cannot pin memory between imports.
// Read the public SQLite tables of a sub tool or .clip. Each query owns
// its result until the next table is requested, so retained blobs are copied.
const catalogReader = (module, bytes, encoding) => {
  if (!module || bytes.length > 96 * 1024 * 1024) return;
  const api = new WebAssembly.Instance(module, { math: Math }).exports;
  const input = api.catalog_file?.(bytes.length);
  if (!input) return;
  new Uint8Array(api.memory.buffer, input, bytes.length).set(bytes);
  const decoder = new TextDecoder(encoding);
  return (page, wanted, receive) => {
    const n = wanted ? Math.max(0, ...wanted) + 1 : 0;
    const mask = api.catalog_fields(n);
    if (!mask) throw Error("csp: column limit");
    if (wanted) {
      const flags = new Uint8Array(api.memory.buffer, mask, n);
      for (const column of wanted) flags[column] = 1;
    }
    const result = api.catalog_read(page);
    if (!result) throw Error("csp: table not readable");
    const buffer = api.memory.buffer, view = new DataView(buffer);
    const count = view.getUint32(result, true);
    let at = result + 4;
    for (let i = 0; i < count; i++) {
      const id = view.getFloat64(at, true);
      const size = view.getUint32(at + 8, true);
      const row = [];
      at += 12;
      for (let j = 0; j < size; j++) {
        const col = view.getUint16(at, true);
        const kind = view.getUint8(at + 2);
        at += 3;
        if (!kind) row[col] = null;
        else if (kind === 1) {
          row[col] = view.getFloat64(at, true);
          at += 8;
        } else {
          const length = view.getUint32(at, true);
          const data = new Uint8Array(buffer, at + 4, length);
          row[col] = kind === 2 ? decoder.decode(data) : data.slice();
          at += length + 4;
        }
      }
      receive(id, row);
    }
  };
};

// Pass raw, big-endian Clip Studio records to Rust. The surrounding
// little-endian lengths keep all views local to this one layer.
const vectorReader = (module) => {
  let scratch;
  return (lists, styles, graphs, material = false) => {
    const api = scratch || new WebAssembly.Instance(module, { math: Math }).exports;
    scratch = null;
    if (!api.clip_vectors_input || styles.size > 65536 || graphs.size > 65536) return;
    let length = 20 + 12 * (styles.size + graphs.size);
    for (const data of lists) length += data?.byteLength || 0;
    for (const row of styles.values()) length += row.SizeEffector?.byteLength || 0;
    for (const row of graphs.values()) length += row.ControlPoints?.byteLength || 0;
    if (length > 48 * 1024 * 1024) return;
    const start = api.clip_vectors_input(length);
    if (!start) return;
    const bytes = new Uint8Array(api.memory.buffer, start, length);
    const fields = new DataView(bytes.buffer, start, length);
    let offset = 0;
    const word = n => { fields.setUint32(offset, n, true); offset += 4; };
    const blob = data => {
      word(data?.byteLength || 0);
      if (data?.byteLength) { bytes.set(data, offset); offset += data.byteLength; }
    };
    lists.forEach(blob);
    word(styles.size);
    for (const [id, row] of styles) { word(id); word(+!!row.AntiAlias); blob(row.SizeEffector); }
    word(graphs.size);
    for (const [id, row] of graphs) { word(id); word(row.ControlNumber || 0); blob(row.ControlPoints); }
    if (offset !== length) return;
    const picture = api.clip_vectors_render();
    if (!picture) return;
    const [width, height, bits, ink, color] = new Uint32Array(api.memory.buffer, picture, 5);
    if (material && api.clip_vectors_material) {
      const out = api.clip_vectors_material();
      if (!out) return null;
      const [w, h] = new Uint32Array(api.memory.buffer, out + 24, 2);
      // Do not reuse the instance while either encoder is reading it,
      // including when another import starts in the same worker.
      const typerPacked = materialPng(api, out, w, h, bits, false).then(pair => {
        if (api.memory.buffer.byteLength <= 32 * 1024 * 1024) scratch = api;
        return pair;
      });
      return { width: w, height: h, typerPacked };
    }
    const pixels = new Uint8Array(api.memory.buffer);
    const size = width * height;
    const result = { width, height, alpha: pixels.slice(ink, ink + size), gray: pixels.slice(color, color + size) };
    if (bits) result.bits = true;
    if (api.memory.buffer.byteLength <= 32 * 1024 * 1024) scratch = api;
    return result;
  };
};

const materialImages = (module) => (picture, tiling) => {
  const { width, height, alpha, gray, rgb, bits } = picture;
  const size = width * height, planes = rgb ? 3 : gray ? 1 : 0;
  if (size > 32 * 1024 * 1024 || alpha.length !== size) return;
  const color = rgb || gray;
  if (color && color.length !== size * planes) return;
  const api = new WebAssembly.Instance(module, { math: Math }).exports;
  const offset = api.clip_image_input?.(size * (1 + planes));
  if (!offset) return;
  const raw = new Uint8Array(api.memory.buffer);
  raw.set(alpha, offset);
  if (color) raw.set(color, offset + size);
  const out = api.clip_image_output(width, height, planes, (bits ? 1 : 0) | (tiling ? 2 : 0));
  if (!out) return;
  return materialPng(api, out, width, height, bits, rgb);
};

// Feed the worker's immutable packed rows directly to the compressor.
// Keep the original stream fallback for WebViews without CompressionStream.
const materialDeflate = async bytes => {
  if (typeof CompressionStream !== "function") return deflate(bytes);
  try {
    const stream = new ReadableStream({ start(c) { c.enqueue(bytes); c.close(); } });
    return new Uint8Array(await new Response(stream.pipeThrough(new CompressionStream("deflate"))).arrayBuffer());
  } catch {
    return deflate(bytes);
  }
};

// The last two fields of a vector result give the size of its cropped
// ink. The encoder reads the original planes with their original stride.
const materialPng = (api, out, width, height, bits, rgb) => {
  const [start, length, w, h, thumbStart, thumbSize] = new Uint32Array(api.memory.buffer, out, 6);
  const pixels = new Uint8Array(api.memory.buffer, start, length);
  const thumb = new Uint8Array(api.memory.buffer, thumbStart, thumbSize);
  return Promise.all([
    bits ? pngOf(width, height, 2, 3, pixels, bitPalette(), materialDeflate)
         : pngOf(width, height, 8, rgb ? 6 : 4, pixels, [], materialDeflate),
    pngOfRgba(w, h, thumb),
  ]);
};

const materialReader = (payload) => {
  const module = payload instanceof WebAssembly.Module ? payload : new WebAssembly.Module(payload);
  self.TypeRCatalog = (bytes, encoding) => catalogReader(module, bytes, encoding);
  self.TypeRClipVectors = vectorReader(module);
  self.TypeRMaterialImages = materialImages(module);
  // Thumbnail painting is synchronous. Its pixels have been copied by
  // the time the next stroke begins. Release unusually large tip buffers.
  let preview;
  self.TypeRDesktop = { beginBrush: (args) => {
    if (!preview || preview.memory.buffer.byteLength > 4 * 1024 * 1024)
      preview = new WebAssembly.Instance(module, { math: Math }).exports;
    return Engine.beginNative?.(module, args, preview);
  } };
  return (attr, stream) => {
    const { width, height, across, down, planes, imageAt, imageRow } = attr;
    const bits = attr.alphaRow === 32;
    const api = new WebAssembly.Instance(module, { math: Math }).exports;
    if (!api.material_input) return;
    const input = api.material_input(stream.length);
    if (!input) return;
    new Uint8Array(api.memory.buffer, input, stream.length).set(stream);
    const offset = api.material_decode(width, height, across, down, planes, imageAt, imageRow,
      (bits ? 1 : 0) | (attr.init[1] ? 2 : 0));
    if (!offset) return;
    if (offset === 1) return null;
    const n = width * height;
    const bytes = new Uint8Array(api.memory.buffer);
    const picture = { width, height, alpha: bytes.slice(offset, offset + n) };
    if (planes === 1) picture.gray = bytes.slice(offset + n, offset + n * 2);
    if (planes === 4) picture.rgb = bytes.slice(offset + n, offset + n * 4);
    if (bits) picture.bits = true;
    return picture;
  };
};
self.onmessage = (event) => {
  const message = event.data || {};
  if (message.type === "archive-reader") {
    nativeArchives = true;
    return;
  }
  if (message.type === "raster") {
    try { self.TypeRMaterial = materialReader(message.payload); }
    catch { self.TypeRMaterial = null; }
    return;
  }
  if (message.op === "import") importFiles(message.id, message.files);
  else if (message.op === "load") loadBrush(message.id, message.file, message.index);
};
