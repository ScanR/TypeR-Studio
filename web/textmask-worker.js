// SafInk by edsseds, CC BY-NC 4.0 (https://creativecommons.org/licenses/by-nc/4.0/).
// https://huggingface.co/edsseds/safink-text-seg
"use strict";

const SAFINK = {
  url: "https://huggingface.co/edsseds/safink-text-seg/resolve/cbc190753cc28637a2cd1b03bc1803a1ea8201db/seg.onnx",
  sha256: "e539068f9621abdfddd49e906621682c792e84d5ff135f400dbf36a5faa5395d",
  size: 89466750,
};
const TYPER = {
  url: "https://huggingface.co/ImSakushi/typer-text-detect/resolve/211dd6823698a6bfddc827ade4851bc0192570d3/typer-text-detect-v5.onnx",
  sha256: "70f233466cdcd874cf69138311d34cdea3592932d99944c023f70f1cec65896c",
  size: 41032133,
};
// "typer-online": the same model on TypeR's server (detect-server/), everything else here
const ONLINE = self.name === "typer-online";
const MODEL = ONLINE || self.name === "typer" ? TYPER : SAFINK;
importScripts("onnx-worker.js");

const SIZE = 1280;
// YOLO segmentation, exported without NMS. Each column holds a box,
// its class scores and the coefficients of its mask in the prototype planes.
const boxesOf = ({ data, dims }, confidence, classes = 1) => {
  const n = dims[2];
  const candidates = [];
  for (let i = 0; i < n; i++) {
    let type = 0, score = data[4 * n + i];
    for (let c = 1; c < classes; c++) {
      const value = data[(4 + c) * n + i];
      if (value > score) { type = c; score = value; }
    }
    if (score < confidence) continue;
    const x = data[i], y = data[n + i], w = data[2 * n + i], h = data[3 * n + i];
    candidates.push({ i, type, score, left: x - w / 2, right: x + w / 2, top: y - h / 2, bottom: y + h / 2, area: w * h });
  }
  const kept = [];
  for (const box of candidates.sort((a, b) => b.score - a.score)) {
    const duplicate = kept.some((other) => {
      const w = Math.min(box.right, other.right) - Math.max(box.left, other.left);
      const h = Math.min(box.bottom, other.bottom) - Math.max(box.top, other.top);
      return w > 0 && h > 0 && w * h > 0.7 * (box.area + other.area - w * h);
    });
    if (!duplicate) kept.push(box);
    if (kept.length === 300) break;
  }
  return kept;
};

// An incomplete detection touching a cut can lie entirely inside the full one.
// Prefer the complete block even when the fragment scored higher.
const mergeBlocks = (blocks) => {
  const kept = [];
  const area = (b) => (b.right - b.left) * (b.bottom - b.top);
  // The same letters can get very different boxes. Compare the actual ink in
  // page coordinates, counting each mask only when its box overlaps another.
  const counts = new WeakMap();
  const ink = (mask) => {
    if (!counts.has(mask)) {
      let n = 0;
      for (let i = 0; i < mask.length; i++) n += mask[i];
      counts.set(mask, n);
    }
    return counts.get(mask);
  };
  const sameLetters = (a, b, w, h) => {
    const na = ink(a.mask), nb = ink(b.mask);
    if (Math.min(na, nb, w * h) <= 0.8 * Math.max(na, nb)) return false;
    const x = Math.max(a.left, b.left), y = Math.max(a.top, b.top);
    const aw = a.right - a.left, bw = b.right - b.left;
    let common = 0;
    for (let j = 0; j < h; j++) {
      const ai = (y + j - a.top) * aw + x - a.left;
      const bi = (y + j - b.top) * bw + x - b.left;
      for (let i = 0; i < w; i++) common += a.mask[ai + i] & b.mask[bi + i];
    }
    return common > 0.8 * (na + nb - common);
  };
  const priority = (b) => (b.clipped ? 2 : 0) + (b.tile.detail ? 1 : 0);
  for (const b of blocks.sort((a, b) => priority(a) - priority(b) || b.score - a.score)) {
    const duplicate = kept.some((a) => {
      const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      if (w <= 0 || h <= 0) return false;
      if (sameLetters(a, b, w, h)) return true;
      const overlap = w * h;
      if (a.tile === b.tile && !b.tile.detail) return a.type !== b.type && overlap > 0.55 * (area(a) + area(b) - overlap);
      // A second reading can split a line or group several lines. Keep the original
      // classification and fine mask where we already have a complete detection.
      if (b.tile.detail && !a.clipped && overlap > 0.6 * Math.min(area(a), area(b))) return true;
      return overlap > 0.5 * (area(a) + area(b) - overlap) || (b.clipped && overlap > 0.75 * area(b));
    });
    if (!duplicate) kept.push(b);
  }
  return kept.map(({ tile, clipped, ...box }) => box);
};

// Each block kept, with the part of its mask under it: `cells`, the logits of the prototype planes
// from (x, y), w by h. Their margin leaves room for rounding the box to the page's pixels.
const MARGIN = 3;
const blocksOf = (boxes, proto, confidence, classes, inputW, inputH) => {
  const [, channels, ph, pw] = proto.dims;
  if (boxes.dims[1] !== 4 + classes + channels) throw new Error("Unexpected segmentation output");
  return boxesOf(boxes, confidence, classes).map((box) => {
    const x = Math.max(0, Math.floor(box.left * pw / inputW) - MARGIN), y = Math.max(0, Math.floor(box.top * ph / inputH) - MARGIN);
    const w = Math.min(pw, Math.floor(box.right * pw / inputW) + MARGIN + 2) - x, h = Math.min(ph, Math.floor(box.bottom * ph / inputH) + MARGIN + 2) - y;
    const cells = new Float32Array(Math.max(0, w) * Math.max(0, h));
    for (let c = 0; c < channels; c++) {
      const weight = boxes.data[(4 + classes + c) * boxes.dims[2] + box.i];
      for (let row = 0; row < h; row++) {
        const from = (c * ph + y + row) * pw + x;
        for (let k = 0; k < w; k++) cells[row * w + k] += weight * proto.data[from + k];
      }
    }
    return { ...box, x, y, w, h, cells };
  });
};

// Interpolate the logits at page pixel centres before thresholding. A positive one means a
// probability > 0.5. `found`: blocksOf's, or the server's.
const paint = (mask, pageWidth, tile, found, blocks) => {
  const { x, y, width, height, sx, sy, padX, padY, inputW, inputH } = tile;
  const pw = inputW / 4, ph = inputH / 4;
  for (const box of found) {
    if (box.w <= 0 || box.h <= 0) continue;
    const within = (value, count) => Math.max(0, Math.min(count - 1, value));
    const px = (u) => within(((u + 0.5) * sx + padX) * pw / inputW - 0.5 - box.x, box.w);
    const py = (v) => within(((v + 0.5) * sy + padY) * ph / inputH - 0.5 - box.y, box.h);
    const left = Math.max(0, Math.round((box.left - padX) / sx));
    const top = Math.max(0, Math.round((box.top - padY) / sy));
    const right = Math.min(width, Math.round((box.right - padX) / sx));
    const bottom = Math.min(height, Math.round((box.bottom - padY) / sy));
    if (left >= right || top >= bottom) continue;
    const stride = blocks ? right - left : pageWidth;
    const target = blocks ? new Uint8Array(stride * (bottom - top)) : mask;
    const origin = blocks ? -top * stride - left : y * stride + x;
    const { cells } = box;
    for (let v = top; v < bottom; v++) {
      const fy = py(v), a = Math.floor(fy) * box.w, b = Math.ceil(fy) * box.w, dy = fy - Math.floor(fy);
      for (let u = left; u < right; u++) {
        const fx = px(u), l = Math.floor(fx), r = Math.ceil(fx), dx = fx - l;
        const upper = cells[a + l] * (1 - dx) + cells[a + r] * dx;
        const lower = cells[b + l] * (1 - dx) + cells[b + r] * dx;
        if (upper * (1 - dy) + lower * dy > 0) target[origin + v * stride + u] = 1;
      }
    }
    if (blocks) {
      const clipped = left <= 2 || top <= 2 || right >= width - 2 || bottom >= height - 2;
      blocks.push({ left: x + left, top: y + top, right: x + right, bottom: y + bottom, type: box.type, score: box.score, clipped, tile, mask: target });
    }
  }
  return found.length;
};

// The picture sent to the server, which answers as blocksOf does, the logits 256 times larger
// in whole numbers. Busy for a few seconds only: asked again, then left to this device.
const PATIENCE = 10;
const TRIES = 4;
const TIMEOUT = 30000;
const ask = async (canvas, { api, install, confidence }) => {
  const body = await canvas.convertToBlob({ type: "image/webp", quality: 0.95 });
  for (let tries = 1; ; tries++) {
    let response, answer;
    try {
      response = await fetch(`${api}/v1/detect?confidence=${confidence}`, {
        method: "POST", body, headers: { "Content-Type": body.type, "X-Install": install }, signal: AbortSignal.timeout(TIMEOUT),
      });
      answer = await response.json();
    } catch (error) {
      throw Object.assign(new Error(error.message), { kind: "network" });
    }
    if (response.ok) {
      return answer.blocks.map((box) => {
        const bytes = new DataView(Uint8Array.from(atob(box.cells), (c) => c.charCodeAt(0)).buffer);
        return { ...box, cells: Float32Array.from({ length: box.w * box.h }, (_, i) => bytes.getInt16(i * 2, true) / 256) };
      });
    }
    const retry = Number(response.headers.get("Retry-After")) || 0;
    if (response.status !== 429 || retry > PATIENCE || tries === TRIES) throw Object.assign(new Error(answer.detail), { kind: response.status === 429 ? "quota" : "other", retry });
    await new Promise((resolve) => setTimeout(resolve, retry * 1000));
  }
};

// Overlap strips so a line at the boundary still has context on one side.
function* tiles(width, height, limit = Infinity) {
  const vertical = height >= width;
  const length = Math.max(width, height);
  const short = Math.min(width, height);
  const span = Math.min(length, Math.max(short, limit), Math.max(512, 2 * short));
  const steps = Math.ceil((length - span) / (span * 0.85));
  for (let i = 0; i <= steps; i++) {
    const at = Math.round(i * (length - span) / (steps || 1));
    yield vertical ? { x: 0, y: at, width, height: span } : { x: at, y: 0, width: span, height };
  }
}

// Keep a normal page in one piece at any scan resolution. A fixed pixel cutoff
// used to feed two almost identical crops to Moji just above 2048 px.
const pageSpan = (width, height) => Math.max(2048, Math.round(1.5 * Math.min(width, height)));

// A widespread grey screen can hide light lettering. Sample 8x8 patches on a
// fixed grid: look for texture with a recurring mean tone, ignoring flat fills,
// hard black/white edges and colour. No full-size copy or scan of the page.
const screened = (data, stride, { x, y, width, height }) => {
  if (Math.max(width, height) <= SIZE || Math.min(width, height) < 32) return false;
  // Ignore the outer tenth on each side: decorative borders can be screened too.
  const at = (index, size) => Math.floor((0.1 + (index + 0.5) * 0.8 / 32) * (size - 8));
  const bins = new Uint16Array(32);
  for (let j = 0; j < 32; j++) {
    const top = y + at(j, height);
    for (let i = 0; i < 32; i++) {
      const left = x + at(i, width);
      let r = 0, g = 0, b = 0, squares = 0;
      for (let row = 0; row < 8; row++) {
        let p = ((top + row) * stride + left) * 4;
        for (let col = 0; col < 8; col++, p += 4) {
          r += data[p]; g += data[p + 1]; b += data[p + 2];
          squares += data[p + 1] ** 2;
        }
      }
      const mean = g / 64, variance = squares / 64 - mean * mean;
      if (mean < 50 || mean > 215 || variance < 6 ** 2 || variance > 70 ** 2 || Math.max(r, g, b) - Math.min(r, g, b) >= 10 * 64) continue;
      const bin = Math.floor(mean / 8);
      // An eighth of the samples within a 16-level band.
      if (++bins[bin] + Math.max(bins[bin - 1], bins[bin + 1]) >= 128) return true;
    }
  }
  return false;
};

// Suppress the dots before comparing each stroke with its local background.
// Both dark and light letters become dark on the model's second input only.
const localContrast = (ctx, width, height) => {
  const bg = new OffscreenCanvas(width, height).getContext("2d");
  bg.filter = "blur(10px)";
  bg.drawImage(ctx.canvas, 0, 0);
  const base = bg.getImageData(0, 0, width, height).data;
  const pixels = ctx.getImageData(0, 0, width, height);
  const ink = pixels.data;
  for (let i = 0; i < ink.length; i += 4) {
    const delta = (base[i] - ink[i]) + 2 * (base[i + 1] - ink[i + 1]) + (base[i + 2] - ink[i + 2]);
    ink[i] = ink[i + 1] = ink[i + 2] = 215 - 6 * Math.abs(delta / 4);
  }
  ctx.putImageData(pixels, 0, 0);
};

function* inputs(data, width, height, moji, referenceSize) {
  const page = new ImageData(data, width, height);
  for (const region of tiles(width, height, moji ? pageSpan(width, height) : Infinity)) {
    const source = new OffscreenCanvas(region.width, region.height);
    source.getContext("2d").putImageData(page, -region.x, -region.y);
    const extra = moji && screened(data, width, region);
    for (const detail of extra ? [false, true] : [false]) {
      // A small crop should keep the lettering near its scale on the original
      // page. Give it context with white padding instead of magnifying it.
      const fit = (detail ? 864 : SIZE) / Math.max(region.width, region.height);
      const scale = referenceSize ? Math.min(fit, 1, 1.45 * SIZE / referenceSize) : fit;
      const w = Math.max(1, Math.round(region.width * scale)), h = Math.max(1, Math.round(region.height * scale));
      const minimum = referenceSize ? 512 : 0;
      const inputW = Math.max(minimum, Math.ceil(w / 32) * 32), inputH = Math.max(minimum, Math.ceil(h / 32) * 32);
      const padX = Math.floor((inputW - w) / 2), padY = Math.floor((inputH - h) / 2);
      const ctx = new OffscreenCanvas(inputW, inputH).getContext("2d");
      if (detail && !("filter" in ctx)) {
        // Some desktop engines expose OffscreenCanvas without filters.
        // Keep the second contrast pass for tiny letters on screentones.
        if (!self.TypeRVision) continue;
        ctx.drawImage(source, padX, padY, w, h);
        if (!self.TypeRVision.contrast(ctx, inputW, inputH, referenceSize ? 255 : 114)) continue;
      } else {
        ctx.fillStyle = referenceSize ? "#fff" : "#727272";
        ctx.fillRect(0, 0, inputW, inputH);
        if (detail) ctx.filter = "blur(1px)";
        ctx.drawImage(source, padX, padY, w, h);
        if (detail) localContrast(ctx, inputW, inputH);
      }
      const tile = { ...region, detail, inputW, inputH, padX, padY, sx: w / region.width, sy: h / region.height };
      yield { tile, ctx };
    }
  }
}

const run = async ({ data, width, height, confidence, api, install, referenceSize }) => {
  let { ort, session, device } = ONLINE ? { device: "online" } : await load();
  const started = performance.now();
  const blocks = MODEL === TYPER ? [] : null;
  const mask = blocks ? null : new Uint8Array(width * height);
  let count = 0;
  for (const { tile, ctx } of inputs(data, width, height, !!blocks, referenceSize)) {
    const { inputW, inputH } = tile;
    if (ONLINE) {
      // A quota reached on the optional pass must not discard a successful first
      // reading or force the user to download the local model.
      let found;
      try {
        found = await ask(ctx.canvas, { api, install, confidence });
      } catch (error) {
        if (tile.detail && (error.kind === "network" || error.kind === "quota")) continue;
        throw error;
      }
      count += self.TypeRVision?.paint(tile, found, blocks) ?? paint(null, width, tile, found, blocks);
      continue;
    }
    const rgba = ctx.getImageData(0, 0, inputW, inputH).data;
    const plane = inputW * inputH;
    const planes = self.TypeRVision?.rgb(rgba);
    const rgb = planes?.rgb || new Float32Array(3 * plane);
    if (!planes) for (let c = 0; c < 3; c++) {
      for (let i = 0; i < plane; i++) rgb[c * plane + i] = rgba[i * 4 + c] / 255;
    }
    const input = new ort.Tensor("float32", rgb, [1, 3, inputH, inputW]);
    let outputs;
    try {
      outputs = await session.run({ images: input });
    } catch (error) {
      // Some adapters accept the model, then fail on the first dynamic shape.
      if (device !== "webgpu") throw error;
      await session.release().catch(() => {});
      ({ session, device } = await load(true));
      outputs = await session.run({ images: input });
    } finally {
      input.dispose();
    }
    try {
      const classes = blocks ? 4 : 1;
      count += self.TypeRVision?.detect(mask, width, tile, outputs.output0, outputs.output1, confidence, classes, blocks)
        ?? paint(mask, width, tile, blocksOf(outputs.output0, outputs.output1, confidence, classes, inputW, inputH), blocks);
    } finally {
      for (const output of Object.values(outputs)) output.dispose();
    }
  }
  const seconds = (performance.now() - started) / 1000;
  if (blocks) {
    const merged = self.TypeRVision?.merge(blocks) ?? mergeBlocks(blocks);
    return { blocks: merged, count: merged.length, seconds, device };
  }
  return { mask, count, seconds, device };
};

self.onmessage = async ({ data }) => {
  progressOf = (progress) => self.postMessage({ progress });
  try {
    self.initVision?.(data.wasmKernels);
    const result = await run(data);
    self.postMessage(result, result.mask ? [result.mask.buffer] : result.blocks.map((b) => b.mask.buffer));
  } catch (error) {
    self.postMessage({ error: error.message, kind: error.kind, retry: error.retry });
  }
};
