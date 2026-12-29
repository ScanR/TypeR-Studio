// Startup and editing never wait for the module. Native shells supply their
// own engine. A blocked download or disabled Wasm leaves the JS paths intact.
(() => {
  "use strict";
  if (window.TypeRDesktop || !window.WebAssembly || !/^https?:$/.test(location.protocol)) return;
  const engine = {};
  async function load() {
    for (const file of ["raster.wasm", "raster-scalar.wasm"]) {
      try {
        const response = await fetch(file, { credentials: "same-origin" });
        if (!response.ok) continue;
        const module = await WebAssembly.compile(await response.arrayBuffer());
        const { exports } = new WebAssembly.Instance(module, { math: Math });
        if (!exports.plane || !exports.stencil_crop || !exports.wand || !exports.blur) continue;
        installTypeRRaster(engine, () => module);
        window.TypeRRaster = engine;
        return true;
      } catch { /* Retry without SIMD, then use the editor's built-in tools. */ }
    }
    return false;
  }
  window.TypeRRasterReady = load();
})();
