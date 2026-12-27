// Runs in either the Electron renderer or the Rust webview. Keep identical
// model selection, tile, color, resize and alpha checks on the two paths.
module.exports = async function run(source, paths) {
  const worker = (!paths && TypeRDesktop.createUpscaleWorker?.()) ||
    new Worker(URL.createObjectURL(new Blob([source], { type: "text/javascript" })));
  const read = key => paths ? new Uint8Array(require("fs").readFileSync(paths[key])) : TypeRDesktop.upscale.read(key);
  let device, tiles, count;
  function call(message) {
    return new Promise((resolve, reject) => {
      worker.onerror = e => reject(Error(e.message));
      worker.onmessage = ({ data }) => {
        if (data.done) { device = data.device; tiles = data.done; count = data.count; }
        else if (data.error) reject(Error(data.error));
        else if (data.value?.pixels) resolve(TypeRDesktop.upscale.encodeCanvas(data.value));
        else resolve(data.value);
      };
      if (message.file && !message.scan && !paths && TypeRDesktop.upscale.encodeCanvas) message.rawOutput = true;
      worker.postMessage(message);
    });
  }
  await call({ runtime: await read("runtime"), wasm: await read("wasm") });
  for (const [height, expected] of [[1250, 1200], [1251, 1300], [1390, 1400], [1500, 1500], [1760, 1600], [1984, 1920], [2200, 2048]]) {
    const page = new OffscreenCanvas(13, height);
    page.getContext("2d").fillRect(0, 0, 13, height);
    const scan = await call({ file: await page.convertToBlob(), scan: true });
    if (scan.key !== String(expected)) throw Error("Wrong model for " + height);
  }
  // CoreGraphics may dither a grayscale texture when drawing it back in
  // RGB. Check the samples stored in the PNG using the desktop reader.
  async function open(blob) {
    if (!paths && TypeRDesktop.readPicture) {
      const file = new File([blob], "scaled.png", { type: blob.type });
      const decoded = await TypeRDesktop.readPicture(file);
      if (!decoded) throw Error("Cannot reopen UpscaleR output");
      const canvas = new OffscreenCanvas(decoded.width, decoded.height);
      canvas.getContext("2d").putImageData(decoded.image, 0, 0);
      canvas.close = () => { canvas.width = 0; };
      return canvas;
    }
    return createImageBitmap(blob);
  }
  const results = [];
  for (const fill of ["#bbbbbb", "#e05c30"]) {
    const canvas = new OffscreenCanvas(29, 401);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = fill;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const file = await canvas.convertToBlob();
    const { key } = await call({ file, scan: true });
    await call({ model: await read(key) });
    const output = await open(await call({ file, mono: key !== "color" }));
    // Sample the bottom strip, where a short final tile must reflect earlier rows.
    ctx.drawImage(output, 0, -798);
    if (tiles !== count) throw Error("Incomplete progress");
    results.push([key, output.width, output.height, tiles, device, [...ctx.getImageData(1, 1, 1, 1).data]]);
  }
  // Tiny ONNX Resize graphs with arbitrary I/O names, created for this test.
  // Dynamic RGB NCHW, fixed 96px grayscale, and dynamic RGBA NHWC.
  // The last one trims 32 px from each edge of its output, as waifu2x does.
  const examples = [
    [4, "CAk6xgEKZgoFaW1hZ2UKAAoEem9vbRIIdXBzY2FsZWQiBlJlc2l6ZSovCh5jb29yZGluYXRlX3RyYW5zZm9ybWF0aW9uX21vZGUiCmFzeW1tZXRyaWOgAQMqEgoEbW9kZSIHbmVhcmVzdKABAxIDUkdCKhwIBBABIhAAAIA/AACAPwAAgEAAAIBAQgR6b29tWhsKBWltYWdlEhIKEAgBEgwKAggBCgIIAwoACgBiHAoIdXBzY2FsZWQSEAoOCAESCgoCCAEKAAoACgBCBAoAEBE="],
    [3, "CAk6ywEKZgoFaW1hZ2UKAAoEem9vbRIIdXBzY2FsZWQiBlJlc2l6ZSovCh5jb29yZGluYXRlX3RyYW5zZm9ybWF0aW9uX21vZGUiCmFzeW1tZXRyaWOgAQMqEgoEbW9kZSIHbmVhcmVzdKABAxIER3JheSocCAQQASIQAACAPwAAgD8AAEBAAABAQEIEem9vbVofCgVpbWFnZRIWChQIARIQCgIIAQoCCAEKAghgCgIIYGIcCgh1cHNjYWxlZBIQCg4IARIKCgIIAQoACgAKAEIECgAQEQ=="],
    [2, "CAk6yAEKZgoFaW1hZ2UKAAoEem9vbRIIdXBzY2FsZWQiBlJlc2l6ZSovCh5jb29yZGluYXRlX3RyYW5zZm9ybWF0aW9uX21vZGUiCmFzeW1tZXRyaWOgAQMqEgoEbW9kZSIHbmVhcmVzdKABAxIFQWxwaGEqHAgEEAEiEAAAgD8AAABAAAAAQAAAgD9CBHpvb21aGwoFaW1hZ2USEgoQCAESDAoCCAEKAAoACgIIBGIcCgh1cHNjYWxlZBIQCg4IARIKCgIIAQoACgAKAEIECgAQEQ=="],
    [4, "CAk6wwIKYQoFaW1hZ2UKAAoEem9vbRIDYmlnIgZSZXNpemUqLwoeY29vcmRpbmF0ZV90cmFuc2Zvcm1hdGlvbl9tb2RlIgphc3ltbWV0cmljoAEDKhIKBG1vZGUiB25lYXJlc3SgAQMKJgoDYmlnCgRmcm9tCgJ0bwoEYXhlcxIIdXBzY2FsZWQiBVNsaWNlEgdUcmltbWVkKhwIBBABQgR6b29tShAAAIA/AACAPwAAgEAAAIBAKhwIAhAHQgRmcm9tShAgAAAAAAAAACAAAAAAAAAAKhoIAhAHQgJ0b0oQ4P/////////g/////////yocCAIQB0IEYXhlc0oQAgAAAAAAAAADAAAAAAAAAFoZCgVpbWFnZRIQCg4IARIKCgAKAggDCgAKAGIcCgh1cHNjYWxlZBIQCg4IARIKCgAKAggDCgAKAEIECgAQEQ=="],
  ];
  const image = new OffscreenCanvas(43, 107);
  const context = image.getContext("2d");
  context.fillStyle = "#993322";
  context.fillRect(0, 0, image.width, image.height);
  const file = await image.convertToBlob();
  for (const [scale, encoded] of examples) {
    const metadata = await call({ model: Uint8Array.fromBase64(encoded), imported: true });
    if (metadata.scale !== scale) throw Error("Wrong native scale");
    for (const target of [scale, 1.5]) {
      const output = await open(await call({ file, target }));
      if (output.width !== Math.round(43 * target) || output.height !== Math.round(107 * target)) throw Error("Wrong output size");
      context.drawImage(output, 0, 0);
      const [r, g, b, a] = context.getImageData(5, 5, 1, 1).data;
      if (a !== 255 || (scale === 3 ? r !== g || g !== b : r < g + 70)) throw Error("Wrong color");
      output.close();
    }
  }
  worker.terminate();
  return results;
};
