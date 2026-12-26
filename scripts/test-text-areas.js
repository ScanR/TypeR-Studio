// node scripts/test-text-areas.js
// A crowded page can have hundreds of neighbouring captions. They are
// close enough for a single detection group, each inside a separate box.
const fs = require("node:fs");
const vm = require("node:vm");
const assert = require("node:assert/strict");
const window = {};
vm.runInNewContext(fs.readFileSync(require.resolve("../web/textmask.js"), "utf8"), { window });

function tiles(columns, rows) {
  const w = columns * 10, h = rows * 10;
  const rgba = new Uint8ClampedArray(w * h * 4);
  const full = new Uint8Array(w * h);
  const cores = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const u = x % 10, v = y % 10, i = y * w + x;
    const value = u && v ? 250 : 0;
    rgba.set([value, value, value, 255], i * 4);
    if (u >= 3 && u <= 6 && v >= 3 && v <= 6) full[i] = 1;
    if (u === 5 && v === 5) cores[i] = 1;
  }
  return { w, h, rgba, full, cores };
}

for (const [columns, rows] of [[17, 15], [16, 16], [20, 20], [32, 29]]) {
  const { w, h, rgba, full, cores } = tiles(columns, rows);
  const groups = window.TypeRTextMask.textAreas(full, rgba, w, h, 4, cores);
  assert.equal(groups.length, columns * rows);
  for (const [i, group] of groups.entries()) {
    assert.equal(group.count, 16);
    assert.equal(group.left, (i % columns) * 10 + 3);
    assert.equal(group.top, Math.floor(i / columns) * 10 + 3);
    assert.equal(group.data.reduce((n, bit) => n + bit, 0), group.count, "Missing pixels in caption " + (i + 1));
  }
}
console.log("Adjacent captions keep their own pixels beyond 255 boxes");
