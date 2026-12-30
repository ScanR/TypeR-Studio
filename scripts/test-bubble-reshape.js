"use strict";
// node scripts/test-bubble-reshape.js
// Run the actual pick, preview, apply and page composition without a canvas.
const assert = require("node:assert/strict");
const R = require("../web/reshape");

const size = 400, center = size / 2;
const orient = (x, y, turns) => [[x,y],[-y,x],[-x,-y],[y,-x]][turns];
function balloon({ turns = 0, base, length, offset = 0, line = 3, bend = 0,
  dark, square, solid, grey, double, halo, shout }) {
  const data = new Uint8ClampedArray(size * size * 4);
  const paper = dark ? 15 : 245, ink = dark ? 245 : 15;
  const background = grey ? 112 : paper;
  for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) {
    const [x,y] = orient(i + 0.5 - center, j + 0.5 - center, (4 - turns) % 4);
    let d = Math.hypot(x * 0.8, y) - 64;
    if (square) d = Math.hypot(Math.max(0, Math.abs(x) - 66), Math.max(0, Math.abs(y) - 50)) - 14;
    if (shout) d += 9 * Math.cos(Math.atan2(y, x) * 16);
    const t = (y - 64) / length;
    const tail = Math.max(Math.abs(x - t * offset - bend * t * (1 - t)) - base * (1 - t) / 2, y - 64 - length, 52 - y);
    const body = d;
    if (base) d = Math.min(d, tail);
    const edge = double ? line * 3 : line;
    const outside = halo && d < edge + 4 ? paper : background;
    const fill = solid && body > 0 ? ink : paper;
    let color = d < 0 ? fill : d < edge ? ink : outside;
    if (double && d >= line && d < 2 * line) color = paper;
    const k = (j * size + i) * 4;
    data[k] = data[k+1] = data[k+2] = color;
    data[k+3] = 255;
  }
  return { data, width: size, height: size };
}

// Count connected components in the composite, including any old tail left
// behind outside the patch. A double outline has two concentric strokes.
function checkInk(page, result, tip, sample) {
  const mask = new Uint8Array(size * size);
  const { left, top, width, height, rgba } = result;
  let closest = Infinity;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const i = y * size + x;
    let value = page.data[4*i];
    if (x >= left && y >= top && x < left + width && y < top + height) {
      const k = ((y - top) * width + x - left) * 4;
      value += (rgba[k] - value) * rgba[k+3] / 255;
    }
    if (sample.dark ? value > 150 : value < (sample.grey ? 75 : 125)) {
      mask[i] = 1;
      closest = Math.min(closest, Math.hypot(x + 0.5 - tip[0], y + 0.5 - tip[1]));
    }
  }
  assert.ok(closest <= 2.5, sample.name + " missing ink at handle " + closest);
  const components = [];
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    const queue = [i];
    mask[i] = 0;
    for (let k = 0; k < queue.length; k++) {
      for (const step of [-size-1,-size,-size+1,-1,1,size-1,size,size+1]) {
        const j = queue[k] + step;
        if (mask[j]) { mask[j] = 0; queue.push(j); }
      }
    }
    if (queue.length >= 3) components.push(queue.length);
  }
  assert.equal(components.length, sample.double ? 2 : 1, sample.name + " ink fragments " + components);
}

// An S-shaped wobble reverses the sign of the turn along one side.
// Check the actual resampled contour, including tails that cross index zero.
function checkCurve(model, shape, label) {
  const { start, length, tipIndex } = model.tail;
  const mid = (tipIndex - start + model.count) % model.count + 1;
  const { x, y, src, n } = shape;
  const along = i => (src[i] - start + 1 + model.count) % model.count;
  for (const [lo, hi] of [[0, mid], [mid, length + 1]]) {
    let sign = 0, samples = 0;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n, k = (i + 2) % n;
      if (along(i) < lo || along(i) >= hi || along(k) > hi || along(k) < along(i)) continue;
      const turn = (x[j]-x[i]) * (y[k]-y[j]) - (y[j]-y[i]) * (x[k]-x[j]);
      samples++;
      if (Math.abs(turn) < 1e-6) continue;
      if (sign) assert.equal(Math.sign(turn), sign, label + " has a wavy tail");
      sign = Math.sign(turn);
    }
    assert.ok(samples > 2, label + " missing tail side");
  }
}

const samples = [
  { name: "short", base: 12, length: 22, offset: 9, line: 2 },
  { name: "thin", base: 9, length: 54, offset: 12, line: 2 },
  { name: "wide", base: 28, length: 57, offset: -18, turns: 1 },
  { name: "curved", base: 22, length: 63, bend: -36, offset: 25, turns: 2 },
  { name: "rounded box", base: 16, length: 55, square: true, offset: 20, turns: 3 },
  { name: "white ink", base: 17, length: 48, dark: true, offset: 14 },
  { name: "grey paper", base: 14, length: 55, grey: true, offset: 12, turns: 1 },
  { name: "thick", base: 24, length: 55, offset: -21, line: 6 },
  { name: "solid", base: 10, length: 33, offset: 14, solid: true },
  { name: "halo", base: 19, length: 56, offset: 14, grey: true, halo: true },
  { name: "double", base: 26, length: 58, double: true, line: 2, offset: 18 },
];
for (const sample of samples) {
  const page = balloon(sample);
  const m = R.analyze(page, center, center);
  const tip = R.tipOf(m);
  assert.ok(tip, sample.name + " not detected");
  const [dx,dy] = orient(sample.offset, 64 + sample.length, sample.turns || 0);
  assert.ok(Math.hypot(tip[0] - center - dx, tip[1] - center - dy) < 9, sample.name + " tip " + tip);
  if (sample.name === "short") {
    // A pull near the base must not leave the handle floating off the ink.
    const params = R.startParams(m);
    params.tip = [tip[0] + 14, tip[1] + 7];
    params.box.left += 12;
    params.angle = 0.1;
    params.pulls = [{ u: 0.55, v: 1, dx: -25, dy: -6, r: 45 }];
    const shape = R.shapeOf(m, params);
    assert.deepEqual(shape.tipAt, params.tip);
    checkInk(page, R.render(m, shape), params.tip, sample);
  }
  if (sample.halo) assert.ok(m.halo);
  if (sample.double) assert.ok(m.double);
  for (const [sx,sy,angle,drag] of [[0.55,0.6,0], [1.6,0.72,0], [0.7,1.35,0.42], [1.2,0.9,0,true]]) {
    const params = R.startParams(m);
    params.angle = angle;
    params.box = { left:center-80*sx, right:center+80*sx, top:center-64*sy, bottom:center+64*sy };
    if (drag) params.tip = [center + dx * 1.22, center + dy * 1.22];
    const shape = R.shapeOf(m, params);
    if (drag) assert.deepEqual(shape.tipAt, params.tip);
    if (sample.name === "curved" || sample.name === "short") {
      assert.ok(m.tail?.joined, sample.name);
      checkCurve(m, shape, sample.name);
    }
    const preview = R.render(m, shape, { quick:true });
    const final = R.render(m, shape);
    assert.deepEqual(preview.rgba, final.rgba, sample.name + " preview mismatch");
    checkInk(page, final, shape.tipAt, sample);
  }
}
for (const options of [{}, { square:true }, { shout:true }]) {
  const m = R.analyze(balloon(options), center, center);
  assert.ok(!m.error);
  assert.equal(R.tipOf(m), null);
}
console.log("Bubble Reshaper: " + samples.length + " tails, 4 transformations each, 3 controls OK");
