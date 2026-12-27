// Check the data across the worker boundary, not wall-clock timings.
// Run with node scripts/test-studio-psd-performance.js.
const { boot } = require("./whats-new-demos/harness");

async function main() {
  process.env.PORT = "0";
  const { browser, server, page } = await boot({ temporary: true, dpr: 1 });
  const errors = [];
  page.on("pageerror", e => errors.push(e));
  try {
    await page.evaluate(async () => {
      const PS = TypeRPhotoshop;
      const { ops } = PS;
      const ag = await TypeRPSD.library();
      const check = (ok, message) => { if (!ok) throw Error(message); };
      const pixels = c => c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
      const same = (a, b, label) => {
        check(a.length === b.length, label + " dimensions");
        const at = a.findIndex((v, i) => v !== b[i]);
        check(at === -1, label + " byte " + at + " (" + a[at] + " vs " + b[at] + ")");
      };
      const width = 900, height = 1100;
      const doc = ops.newDocument({ name: "before.psd", width, height, resolution: 72, background: "#ffffff" });
      const scan = PS.newCanvas(width, height);
      const ctx = scan.getContext("2d");
      const image = ctx.createImageData(width, height);
      // Include coloured translucent pixels and at least one opaque pixel on each edge.
      for (let i = 0; i < width * height; i++) {
        image.data[4 * i] = i & 255;
        image.data[4 * i + 1] = (i >> 5) & 255;
        image.data[4 * i + 2] = (i >> 3) & 255;
        image.data[4 * i + 3] = i === 0 || i === width * height - 1 ? 255 : (i >> 2) & 255;
      }
      ctx.putImageData(image, 0, 0);
      const brush = PS.newRaster("Retouch");
      PS.commitEdit(doc, "Page", { layers: doc.state.layers.concat(PS.newRaster("Scan", { bitmap: scan }), brush), activeIds: [brush.id] });
      const stroke = x => {
        ops.beginStroke(brush.id, { size: 15, hardness: 100, color: { r: 0, g: 0, b: 0 } });
        ops.extendStroke(x, 794);
        ops.extendStroke(x + 75, 833);
        ops.endStroke();
      };
      stroke(560);
      ops.moveLayers([brush.id], -32, 18);
      const text = ops.newText(250, 150, "Original");
      const view = PS.newCanvas(width, height);
      const paint = () => PS.paintDoc(doc, view.getContext("2d", { willReadFrequently: true }), { keep: true });
      paint();
      const rendered = pixels(view);
      const source = PS.visualOf({ ...text, unblended: true }, doc).canvas;
      const first = pixels(source);
      for (let i = 1; i < 20; i++) PS.visualOf({ ...text, opacity: i / 20 }, doc);
      const again = PS.visualOf({ ...text, unblended: true }, doc).canvas;
      check(again === source, "Changing opacity displaced the unblended source");
      same(first, pixels(again), "Letter coverage");

      const post = Worker.prototype.postMessage;
      let cropped = false, transferred = false, scanned = false;
      const reused = [];
      Worker.prototype.postMessage = function (message, ...args) {
        if (message.type === "write") {
          const layer = message.payload.psd.children.find(l => l.name === "Scan");
          // Native compression transfers one packet. Preserved channels
          // from a previous save each own their separate buffer.
          const parts = layer?.rawData?.channels;
          const packet = parts?.[0]?.data?.buffer;
          const packed = Boolean(window.TypeRDesktop?.preparePsd && packet && parts.length >= 3 &&
            parts.every(c => c.data?.buffer === packet && c.compression === 1) && args[0].includes(packet));
          reused.push(Boolean(layer?.rawData) && !packed);
          const frame = layer?.typerChannels;
          const compiled = window.TypeRDesktop?.preparePsd && frame instanceof Uint8Array && frame[0] === 4 && args[0].includes(frame.buffer);
          const pending = message.payload.pending;
          const streaming = Number.isInteger(layer?.typerPending) && pending?.port instanceof MessagePort &&
            layer.typerPending < pending.count && args[0].includes(pending.port) && !layer.imageData;
          if (!transferred && (packed || compiled || streaming)) transferred = true;
        }
        if (message.type === "write" && reused.length === 1) {
          const nodes = message.payload.psd.children;
          const retouch = nodes.find(l => l.name === "Retouch");
          cropped = retouch.imageData.width < width && retouch.imageData.height < height;
          transferred ||= nodes.find(l => l.name === "Scan").typerBitmap instanceof ImageBitmap;
        }
        if (message.type === "read" && message.payload.textOnly) scanned = true;
        return post.call(this, message, ...args);
      };
      const saving = TypeRPSD.write(doc);
      ops.setText(text.id, "Changed");
      const data = await saving;
      const saved = ag.readPsd(data);
      check(cropped && transferred, "Expected cropped paint and a transferred scan");
      check(saved.children.find(l => l.text).text.text === "Original", "A later edit leaked into the saved layer");
      same(rendered, pixels(saved.canvas), "Saved composite");
      same(pixels(scan), pixels(saved.children.find(l => l.name === "Scan").canvas), "Translucent scan");
      const marks = saved.children.find(l => l.name === "Retouch");
      const layer = PS.layerIndex(doc).get(brush.id);
      const expected = PS.visualOf(layer, doc);
      const onPage = (canvas, x, y) => {
        const c = PS.newCanvas(width, height);
        c.getContext("2d").drawImage(canvas, x, y);
        return pixels(c);
      };
      same(onPage(expected.canvas, expected.x, expected.y), onPage(marks.canvas, marks.left, marks.top), "Cropped paint offset");
      const file = new File([data], "test.psd");
      const meta = await TypeRPSD.readText(await file.arrayBuffer());
      const fromWorker = await TypeRPSD.readText(await file.arrayBuffer(), file);
      check(scanned && JSON.stringify(meta) === JSON.stringify(fromWorker), "Text scan disagrees with local parser");
      const edited = await TypeRPSD.write(doc);
      check(!reused[0] && reused[1], "Saving a text change read the scan again");
      check(ag.readPsd(edited).children.find(l => l.text).text.text === "Changed", "Missing text change");
      const reopened = await ops.readDetached(file, file.name);
      // Compare the actual compressed bytes. Drawing the translucent colours
      // back to a canvas can round them differently on different backends.
      const channels = bytes => ag.readPsd(bytes, { useRawData: true, skipCompositeImageData: true, skipThumbnail: true })
        .children.find(l => l.name === "Scan").rawData.channels;
      const original = channels(data);
      for (const bytes of [edited, await TypeRPSD.write(reopened), await TypeRPSD.write(reopened)]) {
        const next = channels(bytes);
        check(next.length === original.length, "Missing channel");
        next.forEach(({ id, compression, data }, index) => {
          const ref = original[index];
          check(id === ref.id && compression === ref.compression, "Channel order or encoding");
          same(data, ref.data, "Preserved raw channels");
        });
      }
      const scanLayer = doc.state.layers.find(l => l.name === "Scan");
      ops.selectLayer(scanLayer.id);
      ops.beginStroke(scanLayer.id, { size: 15, hardness: 100, color: { r: 0, g: 0, b: 0 } });
      ops.extendStroke(220, 280);
      ops.extendStroke(265, 280);
      ops.endStroke();
      const retouched = ag.readPsd(await TypeRPSD.write(doc));
      check(!reused.at(-1), "Stale scan after painting");
      const changed = retouched.children.find(l => l.name === "Scan");
      same(new Uint8Array([0, 0, 0, 255]), changed.canvas.getContext("2d").getImageData(240, 280, 1, 1).data, "Saved brush mark");
      const closing = TypeRPSD.write(doc, "test.psb");
      ops.closeDoc(doc);
      const psb = ag.readPsd(await closing);
      check(psb.children.find(l => l.text).text.text === "Changed", "Closed the tab during Save");
      Worker.prototype.postMessage = post;
      ops.dropDetached(reopened);
    });
    if (errors.length) throw errors[0];
    console.log("PSD and PSB snapshots, opacity, paint bounds, worker pixels, text scan and channel reuse OK");
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
