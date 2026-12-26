// node scripts/test-generation-detail.js
// Measure the finished layer with a deliberately blurred or lighter model response.
const assert = require("node:assert/strict");
const { boot } = require("./whats-new-demos/harness");

async function main() {
  process.env.PORT = "0";
  const { browser, server, page } = await boot({ temporary: true });
  try {
    // A very light screen mistaken for noise used to come back as one solid grey.
    const pale = await page.evaluate(async () => {
      const { ops, app } = TypeRPhotoshop;
      const canvas = Object.assign(document.createElement("canvas"), { width: 200, height: 200 });
      const ctx = canvas.getContext("2d");
      const pixels = ctx.createImageData(200, 200);
      const wave = v => Math.cos(2 * Math.PI * v / 3.2);
      for (let y = 0; y < 200; y++) for (let x = 0; x < 200; x++) {
        const v = 221 + 4 * (wave(x) + wave(y));
        pixels.data.set([v, v, v, 255], 4 * (y * 200 + x));
      }
      ctx.putImageData(pixels, 0, 0);
      await ops.openBlob(new File([await new Promise(resolve => canvas.toBlob(resolve))], "pale.png", { type: "image/png" }));
      ops.rectangle(70, 50, 130, 150, "new");
      await ops.generativeFill({
        wholePage: true, inPlace: true, matchTones: false,
        draw: async input => {
          const output = input.cloneNode();
          const c = output.getContext("2d");
          c.fillStyle = "rgb(218,223,218)";
          c.fillRect(0, 0, output.width, output.height);
          return output;
        },
      });
      const { data } = ops.reshapePage();
      let error = 0, tint = 0, count = 0;
      for (let y = 60; y < 140; y++) for (let x = 80; x < 120; x++) {
        const i = 4 * (y * 200 + x);
        error += Math.abs(data[i] - pixels.data[i]);
        tint += Math.abs(data[i] - data[i + 1]);
        count++;
      }
      ops.closeDoc(app.doc);
      return { tint, error: error / count };
    });
    assert.equal(pale.tint, 0);
    assert.ok(pale.error < 1, JSON.stringify(pale));
    const strip = await page.evaluate(async () => {
      const { ops, app } = TypeRPhotoshop;
      const width = 512, height = 5200;
      const canvas = Object.assign(document.createElement("canvas"), { width, height });
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#eee";
      ctx.fillRect(0, 0, width, height);
      const dots = ctx.createImageData(width, 480);
      const wave = v => Math.cos(2 * Math.PI * v / 3.2);
      for (let y = 0; y < 480; y++) for (let x = 0; x < width; x++) {
        const v = 186 + 36 * (wave(x) + wave(y));
        dots.data.set([v, v, v, 255], 4 * (y * width + x));
      }
      for (const y of [0, height - 480]) ctx.putImageData(dots, 0, y);
      const blob = await new Promise(resolve => canvas.toBlob(resolve));
      await ops.openBlob(new File([blob], "strip.png", { type: blob.type }), "strip.png");
      ops.rectangle(227, 177, 273, 303, "new");
      ops.rectangle(227, height - 303, 273, height - 177, "add");
      const requests = [];
      const result = await ops.generativeFill({
        wholePage: true, pixels: 7.5 * 1024 * 1024, inPlace: true, matchTones: true,
        draw: async input => {
          requests.push([input.width, input.height]);
          const output = input.cloneNode();
          const c = output.getContext("2d");
          c.fillStyle = "rgb(186,186,186)";
          c.fillRect(0, 0, output.width, output.height);
          return output;
        },
      });
      const patch = app.doc.state.layers.find(l => l.id === result.id).paint[0].source.canvas;
      const data = patch.getContext("2d").getImageData(0, 0, patch.width, patch.height).data;
      const contrasts = [0, patch.height - 126].map(offset => {
        let dx = 0, dy = 0, count = 0;
        for (let y = 13; y < 113; y++) for (let x = 10; x < patch.width - 10; x++) {
          const i = ((y + offset) * patch.width + x) * 4;
          dx += Math.abs(data[i] - data[i + 4]);
          dy += Math.abs(data[i] - data[i + 4 * patch.width]);
          count++;
        }
        return [dx / count, dy / count];
      });
      const gap = ops.reshapePage().data[(2600 * width + 250) * 4];
      ops.closeDoc(app.doc);
      return { requests, contrasts, gap };
    });
    assert.deepEqual(strip.requests, [[403, 4096]]);
    assert.equal(strip.gap, 238);
    for (const [dx, dy] of strip.contrasts) {
      assert.ok(Math.min(dx, dy) > 25 && Math.abs(dx - dy) < 5, JSON.stringify(strip));
    }

    const white = await page.evaluate(async () => {
      const { ops, app } = TypeRPhotoshop;
      const canvas = Object.assign(document.createElement("canvas"), { width: 320, height: 900 });
      const ctx = canvas.getContext("2d");
      ctx.fillRect(155, 445, 10, 10);
      const blob = await new Promise(resolve => canvas.toBlob(resolve));
      await ops.openBlob(new File([blob], "transparent.png", { type: blob.type }), "transparent.png");
      ops.rectangle(130, 420, 190, 480, "new");
      const result = await ops.generativeFill({
        wholePage: true, folder: {}, longest: 384, inPlace: true, matchTones: true,
        draw: async input => {
          if (input.height !== 384) throw Error("Expected a downscaled page");
          const output = input.cloneNode();
          const c = output.getContext("2d");
          c.fillStyle = "white";
          c.fillRect(0, 0, output.width, output.height);
          return output;
        },
      });
      const patch = app.doc.state.layers.find(l => l.id === result.id).paint[0].source.canvas;
      const data = patch.getContext("2d").getImageData(0, 0, patch.width, patch.height).data;
      ops.closeDoc(app.doc);
      return data.reduce((min, value) => Math.min(min, value), 255);
    });
    assert.equal(white, 255, "transparent surroundings must match the white sent to the model");

    const jumps = await page.evaluate(async () => {
      const { ops, app } = TypeRPhotoshop;
      const width = 1400, height = 1400;
      const canvas = Object.assign(document.createElement("canvas"), { width, height });
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#969696";
      ctx.fillRect(0, 0, width, height);
      const blob = await new Promise(resolve => canvas.toBlob(resolve));
      await ops.openBlob(new File([blob], "tone.png", { type: blob.type }), "tone.png");
      ops.rectangle(100, 100, 1300, 1300, "new");
      const result = await ops.generativeFill({
        wholePage: true, inPlace: true, matchTones: true,
        draw: async input => {
          const output = input.cloneNode();
          const c = output.getContext("2d");
          const drift = c.createLinearGradient(0, 0, width, height);
          drift.addColorStop(0, "#999");
          drift.addColorStop(1, "#bbb");
          c.fillStyle = drift;
          c.fillRect(0, 0, width, height);
          return output;
        },
      });
      const patch = app.doc.state.layers.find(l => l.id === result.id).paint[0].source.canvas;
      const data = patch.getContext("2d").getImageData(0, 0, patch.width, patch.height).data;
      let max = 0;
      for (let y = 840; y <= 1050; y++) for (let x = 840; x <= 1050; x++) {
        const i = (y * patch.width + x) * 4;
        max = Math.max(max, Math.abs(data[i] - data[i + 4]), Math.abs(data[i] - data[i + patch.width * 4]));
      }
      return max;
    });
    assert.ok(jumps <= 2, `tone discontinuity at the four-tile junction: ${jumps}`);
    const interrupted = await page.evaluate(async () => {
      const { ops, app } = TypeRPhotoshop;
      const doc = app.doc, count = doc.state.layers.length;
      const post = Worker.prototype.postMessage;
      const native = window.TypeRDesktop?.matchTones;
      const results = [];
      try {
        for (const action of ["cancel", "close"]) {
          const ctrl = new AbortController();
          let fired = false;
          const interrupt = () => {
            if (fired) return;
            fired = true;
            setTimeout(() => action === "cancel" ? ctrl.abort() : ops.closeDoc(doc), 0);
          };
          // The desktop engine processes a whole tile in Rust in one call.
          // Interrupt it after submission at the same point as the web worker.
          if (native) window.TypeRDesktop.matchTones = function (...args) {
            const result = native.apply(this, args);
            interrupt();
            return result;
          };
          else Worker.prototype.postMessage = function (...args) {
            post.apply(this, args);
            if (args[0]?.[0] instanceof ImageData) interrupt();
          };
          ops.rectangle(100, 100, 1300, 1300, "new");
          try {
            const result = await ops.generativeFill({
              wholePage: true, signal: ctrl.signal, inPlace: true, matchTones: true, draw: async input => input,
            });
            results.push(result.outcome);
          } catch (error) {
            results.push(error.name);
          }
          if (!fired || doc.state.layers.length !== count) throw Error("Unexpected layer or missing tile worker");
        }
      } finally {
        Worker.prototype.postMessage = post;
        if (native) window.TypeRDesktop.matchTones = native;
      }
      return results;
    });
    assert.deepEqual(interrupted, ["AbortError", "gone"]);
    console.log("Generation detail OK", strip, { jumps });
  } finally {
    await browser.close();
    server.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
