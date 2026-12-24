// Run with desktop's dependencies installed and CHROME pointing to Chrome.
const assert = require("node:assert/strict");
const { boot } = require("./whats-new-demos/harness");

async function main() {
  process.env.PORT = "0";
  const { browser, server, page } = await boot({ temporary: true });
  try {
    const results = await page.evaluate(async () => {
      const PS = TypeRPhotoshop;
      const worker = new Worker("image-export-worker.js");
      const compress = blob => new Promise((resolve, reject) => {
        worker.onmessage = ({ data }) => resolve(data);
        worker.onerror = event => reject(Error(event.message));
        worker.postMessage(blob);
      });
      // Decode both files independently of the encoder, without drawing to
      // another canvas (which would round the partially transparent colours).
      const decode = async blob => {
        const decoder = new ImageDecoder({ type: blob.type, data: await blob.arrayBuffer() });
        const { image } = await decoder.decode();
        const pixels = new Uint8Array(image.codedWidth * image.codedHeight * 4);
        await image.copyTo(pixels, { format: "RGBA" });
        image.close();
        decoder.close();
        return pixels;
      };
      const cases = [];
      const width = 513, height = 197; // Odd widths exercise padding after each packed row.
      const canvas = PS.newCanvas(width, height);
      const ctx = canvas.getContext("2d");
      const pixels = ctx.createImageData(width, height);
      let seed = 41;
      const random = () => (seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) >>> 24;
      const check = async (name, original, candidate) => {
        if (candidate.type !== original.type) throw Error(name + " MIME type");
        if (await PS.imageResolution(candidate) !== await PS.imageResolution(original)) throw Error(name + " resolution");
        const a = await decode(original), b = await decode(candidate);
        if (a.length !== b.length) throw Error(name + " dimensions");
        const diff = a.findIndex((v, i) => v !== b[i]);
        if (diff !== -1) throw Error(name + " changed byte " + diff + " from " + a[diff] + " to " + b[diff]);
        const saved = await PS.optimizeImage(original);
        if (saved.size !== Math.min(original.size, candidate.size)) throw Error(name + " size");
        cases.push({ name, before: original.size, after: saved.size });
      };
      const test = async (name, type, depth, color) => {
        for (let i = 0; i < width * height; i++) pixels.data.set(color(i, random()), 4 * i);
        ctx.putImageData(pixels, 0, 0);
        const original = await PS.withResolution(await new Promise(done => canvas.toBlob(done)), 300);
        const candidate = await compress(original);
        if (!candidate) throw Error(name + " failed to encode");
        const header = new DataView(await candidate.slice(0, 26).arrayBuffer());
        if (header.getUint32(16) !== width || header.getUint32(20) !== height ||
            header.getUint8(24) !== depth || header.getUint8(25) !== type) throw Error(name + " format");
        await check(name, original, candidate);
      };
      for (const depth of [1, 2, 4, 8]) {
        await test("gray " + depth, 0, depth, (_, r) => {
          const g = (r % (1 << depth)) * 255 / ((1 << depth) - 1);
          return [g, g, g, 255];
        });
        await test("palette " + depth, 3, depth, (_, r) => [255, 0, 0, 1 + r % Math.min(255, 1 << depth)]);
      }
      await test("gray alpha", 4, 8, (_, r) => [r, r, r, random()]);
      await test("one tinted pixel", 2, 8, (i, r) => i === width * height - 1 ? [1, 1, 2, 255] : [r, r, r, 255]);
      await test("RGBA", 6, 8, (i, r) => [r, i % 256, random(), random()]);
      await test("gradient", 2, 8, i => [i % width >> 1, Math.floor(i / width), 64, 255]);
      for (const quality of [1, 60, 92, 100]) {
        // Exercise both progressive scan layouts, including 4:4:4 colour.
        ctx.fillStyle = "white";
        ctx.fillRect(0, 0, width, height);
        ctx.fillStyle = "black";
        ctx.font = "bold 42px sans-serif";
        ctx.fillText("TypeR Studio", 20, 92);
        for (const kind of ["text", "color"]) {
          if (kind === "color") {
            for (let i = 0; i < width * height; i++) pixels.data.set([random(), random(), random(), 255], i * 4);
            ctx.putImageData(pixels, 0, 0);
          }
          const jpg = await new Promise(done => canvas.toBlob(done, "image/jpeg", quality / 100));
          const original = await PS.withResolution(jpg, 300);
          const candidate = await compress(original);
          if (!candidate) throw Error("JPEG compression unavailable");
          await check("JPEG " + kind + " " + quality, original, candidate);
        }
      }
      worker.terminate();

      const native = await new Promise(done => canvas.toBlob(done));
      const controller = new AbortController();
      const job = PS.optimizeImage(native, controller.signal);
      controller.abort();
      if (await job !== native) throw Error("Cancelled compression");
      const WorkerClass = window.Worker;
      try {
        window.Worker = class { constructor() { throw Error("Unavailable"); } };
        if (await PS.optimizeImage(native) !== native) throw Error("Missing fallback");
      } finally {
        window.Worker = WorkerClass;
      }
      return cases;
    });
    console.table(results);
    assert.ok(results.some(row => row.name.startsWith("JPEG") && row.after < row.before));
    for (const row of results.filter(r => r.name.startsWith("gray "))) {
      assert.ok(row.after < row.before * 0.8, row.name);
    }
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
