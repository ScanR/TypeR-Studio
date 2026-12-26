// env -u ELECTRON_RUN_AS_NODE node_modules/.bin/electron scripts/test-upscale.js /path/to/TypeR-MangaJaNai
const { app, BrowserWindow } = require("electron");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { files, status } = require("../src/upscale");
const run = require("./upscale-workload");
const dir = path.resolve(process.argv[2]);
app.whenReady().then(async () => {
  assert.ok(status(dir).ready);
  const win = new BrowserWindow({ show: false, webPreferences: { nodeIntegration: true, contextIsolation: false } });
  await win.loadFile(path.resolve(__dirname, "../../web/upscale-worker.js"));
  const source = fs.readFileSync(path.resolve(__dirname, "../../web/upscale-worker.js"), "utf8");
  const paths = Object.fromEntries(Object.entries(files).map(([k, f]) => [k, path.join(dir, f.name)]));
  const results = await win.webContents.executeJavaScript(`(${run})(${JSON.stringify(source)},${JSON.stringify(paths)})`);
  for (const [key, width, height, tiles, device, pixel] of results) {
    console.log({ key, width, height, tiles, device, pixel });
    assert.ok(["1200", "color"].includes(key));
    assert.deepEqual([width, height, tiles], [58, 802, device === "CPU" ? 3 : 2]);
    assert.ok(pixel[0] > 100 && pixel[3] === 255);
    assert.ok(key === "color" ? pixel[0] > pixel[2] + 50 : pixel[0] === pixel[2]);
  }
  assert.deepEqual(results.map(r => r[0]), ["1200", "color"]);
}).then(() => app.exit(0), e => { console.error(e); app.exit(1); });
