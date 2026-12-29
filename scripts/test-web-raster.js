"use strict";
const assert = require("node:assert/strict");
const { boot } = require("./whats-new-demos/harness");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const web = name => fs.readFileSync(path.join(__dirname, "../web", name));
async function simulate(mode) {
  const calls = [];
  const window = { WebAssembly };
  if (mode === "desktop") window.TypeRDesktop = {};
  const context = vm.createContext({ window, location: { protocol: "https:" }, performance, setTimeout, clearTimeout,
    fetch: async file => {
      calls.push(file);
      if (mode === "offline") throw Error("offline");
      return { ok: true, arrayBuffer: () => file === "raster.wasm" ? new Uint8Array(0) : web(file) };
    } });
  for (const file of ["raster-kernels.js", "raster-loader.js"]) vm.runInContext(web(file).toString(), context);
  assert.equal(!!await window.TypeRRasterReady, mode === "scalar");
  assert.equal(calls.length, mode === "desktop" ? 0 : 2);
  if (mode === "scalar") assert.deepEqual([...window.TypeRRaster.selectionMask("alpha",2,1,0,0,new Uint8Array([0,0,0,31,0,0,0,255]))],[0,1]);
  else assert.equal(window.TypeRRaster, undefined);
}
(async () => {
  for (const mode of ["scalar", "desktop", "offline"]) await simulate(mode);
  process.env.PORT = "0";
  const { page, browser, server } = await boot({ temporary: true });
  try {
    assert.equal(await page.evaluate(async () => !window.TypeRDesktop && await window.TypeRRasterReady), true);
    const result = await page.evaluate(() => {
      const px = new Uint8ClampedArray([10,20,30,255,10,20,30,255,255,255,255,255]);
      const { seen, left, right } = TypeRRaster.wandPixels(px,3,1,0,0,0,true,false);
      const mask = TypeRRaster.selectionMask("invert",3,1,0,0,{bounds:{left:0,top:0,right:2,bottom:1}});
      return { seen:[...seen], left, right, x:mask.left, width:mask.boxW };
    });
    assert.deepEqual(result, { seen:[1,1,0], left:0, right:1, x:2, width:1 });
    console.log("Browser selection, scalar fallback, missing Wasm and desktop isolation OK");
  } finally { await browser.close(); server.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
