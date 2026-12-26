"use strict";

// Whether a picture has screentones that beat when shown small: `small`, made smaller in
// halves (halve), and `plain`, the same size drawn at once as the browser does. Where the
// first is flat, the second beats: a dot read here and missed there, or the tone darker or
// lighter than it is. Counted by patches of 8 × 8 pixels, so that the edges of the letters
// and of the lines (never flat) don't count, nor a few stray pixels. A page without any keeps
// the browser's drawing, a little sharper.
self.TypeRScreentones = (small, plain) => {
  const w = small.width;
  const h = small.height;
  if (w < 12 || h < 12) return false;
  const detected = self.TypeRDesktop?.screenDetector?.(small, plain);
  if (typeof detected === "boolean") return detected;
  const raster = self.TypeRScreenRaster;
  if (raster && w * h <= 2 * 1024 * 1024) {
    try {
      const n = w * h;
      const a = raster.plane(0, n);
      const b = raster.plane(1, n);
      if (a && b) {
        const send = (ptr, canvas) => new Uint8Array(raster.memory.buffer, ptr, n * 4)
          .set(canvas.getContext("2d").getImageData(0, 0, w, h).data);
        send(a, small);
        send(b, plain);
        const result = raster.screen_detect(w, h);
        if (result >= 0) return result === 1;
      }
    } catch { /* Keep the same detector on older engines. */ }
  }
  const grey = (picture) => {
    const data = picture.getContext("2d").getImageData(0, 0, w, h).data;
    const out = new Float32Array(w * h);
    for (let i = 0; i < out.length; i++) out[i] = 0.3 * data[i * 4] + 0.59 * data[i * 4 + 1] + 0.11 * data[i * 4 + 2];
    return out;
  };
  const a = grey(small);
  const b = grey(plain);
  const T = 8;
  const across = Math.floor((w - 4) / T);
  const down = Math.floor((h - 4) / T);
  const needed = Math.max(3, across * down / 1000);
  // A flat patch varies by at most 12. If each pixel changes by at most
  // 10, neither its mean nor its new range (12 + 2 * 10) can pass the
  // thresholds below. Include the one-pixel border read by the 3x3 test.
  const differs = (x, y) => {
    for (let j = y - 1; j <= y + T; j++) {
      const row = j * w + x;
      for (let i = row - 1; i <= row + T; i++) {
        if (Math.abs(a[i] - b[i]) > 10) return true;
      }
    }
    return false;
  };
  let toned = 0;
  for (let ty = 2; ty + T <= h - 2; ty += T) {
    for (let tx = 2; tx + T <= w - 2; tx += T) {
      if (!differs(tx, ty)) continue;
      let count = 0;
      tile: for (let y = ty; y < ty + T; y++) {
        pixel: for (let x = tx; x < tx + T; x++) {
          let lo = 255;
          let hi = 0;
          for (let j = -2; j <= 2; j++) {
            for (let i = -2; i <= 2; i++) {
              const v = a[(y + j) * w + x + i];
              if (v < lo) lo = v;
              if (v > hi) hi = v;
              if (hi - lo > 12) continue pixel;
            }
          }
          let sa = 0;
          let sb = 0;
          let blo = 255;
          let bhi = 0;
          for (let j = -1; j <= 1; j++) {
            for (let i = -1; i <= 1; i++) {
              const q = (y + j) * w + x + i;
              sa += a[q];
              sb += b[q];
              if (b[q] < blo) blo = b[q];
              if (b[q] > bhi) bhi = b[q];
            }
          }
          if (Math.abs(sa - sb) > 12 * 9 || bhi - blo > 32) {
            if (++count >= (T * T) / 2) {
              if (++toned >= needed) return true;
              break tile;
            }
          }
        }
        if (count + (ty + T - y - 1) * T < (T * T) / 2) break;
      }
    }
  }
  return false;
};
