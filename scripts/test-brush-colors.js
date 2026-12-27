// An RGB tip must not tint a later monochrome dab in the same preset.
const assert = require("node:assert/strict");
const engine = require("../web/brush-engine");
const colors = { color: [155, 21, 12], sub: [72, 131, 255], seed: 777 };
const mask = { width: 9, height: 9, alpha: new Uint8Array(81).fill(255) };
const tips = [
  { ...mask, rgb: Uint8Array.from({ length: 243 }, (_, i) => [244, 97, 161][i % 3]) },
  mask,
  { ...mask, gray: new Uint8Array(81).fill(64) },
];
const settings = { size: 9, opacity: 1, hardness: 1, gap: 1, angle: 0, angleBy: {}, flow: 1, thickness: 1, antialias: 1 };
for (const antialias of [0, 1]) for (const darken of [false, true]) {
  const stroke = engine.begin({ settings: { ...settings, antialias, darken }, tips }, colors);
  stroke.add(0.5, 0.5);
  stroke.add(18.5, 0.5);
  stroke.end();
  const centre = x => [...stroke.read(x, 0, 1, 1, new Float32Array(4))];
  assert.deepEqual(centre(0), [244, 97, 161, 1]);
  assert.deepEqual(centre(9), [...colors.color, 1]);
  assert.deepEqual(centre(18), [...colors.color.map((v, i) => Math.fround(v + (colors.sub[i] - v) * (64 / 255))), 1]);
}
console.log("Mixed color, opacity and grayscale tips keep their own colors.");
