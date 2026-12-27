// Generative Fill on this device: LaMa Manga, a LaMa inpainting model trained again on manga and
// anime pages (mayocream/lama-manga, here in its ONNX form), run by ONNX Runtime Web, on the
// graphics card through WebGPU when there is one, on the processor otherwise. No key, no prompt:
// it redraws what is under the mask from what surrounds it.
//
// The model (207 MB) and the runtime (27 MB) are downloaded the first time, checked against their
// SHA-256, and kept in the browser's Cache Storage: from then on it works offline.
//
// Messages in: { id, image: ArrayBuffer (RGBA, SIZE × SIZE), mask: ArrayBuffer (one byte a pixel,
// 1 where to draw) }. Out: { id, progress: { phase, loaded, total } }, then { id, image } (RGBA)
// or { id, error: { kind, message } }. { id, task: "download" } only fetches the files, ahead of
// the first fill, and { id, task: "remove" } lets them go; both answer { id, done: true }.

"use strict";

const SIZE = 512;
const MODEL = {
  url: "https://huggingface.co/mayocream/lama-manga-onnx/resolve/b55497aadbfcb9740e1ed16f008268d71b4f3f79/lama-manga.onnx",
  sha256: "4512adab295ee5a5e02ccd1bdf8d45dccbac88309d9cff1532ffd5de876f02a4",
  size: 207482644,
};
importScripts("onnx-worker.js");

// One at a time: the graphics card has one model, and a second run would only wait for it
let queue = Promise.resolve();
const run = async ({ image, mask }) => {
  const { ort, session, device } = await load();
  const rgba = new Uint8ClampedArray(image);
  const hole = new Uint8Array(mask);
  const plane = SIZE * SIZE;
  const prepared = self.TypeRVision?.rgb(rgba, hole);
  const pixels = prepared?.rgb || new Float32Array(plane * 3);
  const holes = prepared?.holes || new Float32Array(plane);
  let grayscale = prepared?.grey ?? true;
  if (!prepared) for (let i = 0; i < plane; i++) {
    if (rgba[i * 4] !== rgba[i * 4 + 1] || rgba[i * 4] !== rgba[i * 4 + 2]) grayscale = false;
    pixels[i] = rgba[i * 4] / 255;
    pixels[plane + i] = rgba[i * 4 + 1] / 255;
    pixels[plane * 2 + i] = rgba[i * 4 + 2] / 255;
    holes[i] = hole[i] ? 1 : 0;
  }
  const feeds = {
    image: new ort.Tensor("float32", pixels, [1, 3, SIZE, SIZE]),
    mask: new ort.Tensor("float32", holes, [1, 1, SIZE, SIZE]),
  };
  const started = Date.now();
  let results;
  try {
    results = await session.run(feeds);
  } finally {
    for (const tensor of Object.values(feeds)) tensor.dispose?.();
  }
  try {
    const output = results[session.outputNames[0]];
    const data = output.data instanceof Float32Array ? output.data : await output.getData();
    const out = self.TypeRVision?.restore(rgba, hole, data, grayscale) || restore(rgba, hole, data, grayscale, plane);
    return { image: out.buffer, device, ms: Date.now() - started };
  } finally {
    for (const tensor of Object.values(results)) tensor.dispose?.();
  }
};
const restore = (rgba, hole, data, grayscale, plane) => {
  const out = new Uint8ClampedArray(plane * 4);
  for (let i = 0; i < plane; i++) {
    if (hole[i]) {
      out[i * 4] = Math.round(data[i] * 255);
      out[i * 4 + 1] = Math.round(data[plane + i] * 255);
      out[i * 4 + 2] = Math.round(data[plane * 2 + i] * 255);
      // LaMa predicts the three channels independently, even on monochrome scans.
      if (grayscale) {
        const p = i * 4;
        out[p] = out[p + 1] = out[p + 2] = Math.round(0.299 * out[p] + 0.587 * out[p + 1] + 0.114 * out[p + 2]);
      }
    } else {
      out[i * 4] = rgba[i * 4];
      out[i * 4 + 1] = rgba[i * 4 + 1];
      out[i * 4 + 2] = rgba[i * 4 + 2];
    }
    out[i * 4 + 3] = 255;
  }
  return out;
};

self.onmessage = (event) => {
  const { id, task, image, mask } = event.data || {};
  if (task !== "download" && task !== "remove" && (!image || !mask)) return;
  const job = queue.then(async () => {
    progressOf = (progress) => self.postMessage({ id, progress });
    try {
      if (task) {
        await (task === "download" ? fetchAll() : removeAll());
        self.postMessage({ id, done: true });
        return;
      }
      self.initVision?.(event.data.wasmKernels);
      const done = await run({ image, mask });
      self.postMessage({ id, image: done.image, device: done.device, ms: done.ms }, [done.image]);
    } catch (error) {
      console.warn("TypeR web: LaMa Manga failed", error);
      self.postMessage({ id, error: { kind: (error && error.kind) || "other", message: String((error && error.message) || error) } });
    }
  });
  queue = job.catch(() => {});
};
