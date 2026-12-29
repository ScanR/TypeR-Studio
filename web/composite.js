// RGB document compositing. Keep adjustments as PSD records, including channels
// the user hasn't edited. Tables live only as long as their immutable record.
(function () {
  "use strict";
  const byte = (x) => Math.max(0, Math.min(255, Math.round(x)));
  const ramp = (f) => Uint8Array.from({ length: 256 }, (_, x) => byte(f(x)));
  const unit = ramp((x) => x);
  const tables = new WeakMap();
  const grey = (p, i) => (4915 * p[i] + 9667 * p[i + 1] + 1802 * p[i + 2] + 8192) >> 14;

  // Natural cubic through the control points. Outside the end points, hold
  // black/white at the chosen output values. Pencil maps bypass interpolation.
  function curve(points) {
    if (!points?.length) return unit;
    const sorted = new Map();
    for (const { input, output } of points) sorted.set(byte(input), byte(output));
    const x = [...sorted.keys()].sort((a, b) => a - b);
    if (x.length < 2) return unit;
    const y = x.map((n) => sorted.get(n));
    const h = x.slice(1).map((v, i) => v - x[i]);
    const slope = h.map((width, i) => (y[i + 1] - y[i]) / width);
    const c = new Float64Array(x.length);
    const d = new Float64Array(x.length);
    for (let i = 1; i < h.length; i++) {
      const norm = 2 * h[i] + (2 - c[i - 1]) * h[i - 1];
      c[i] = h[i] / norm;
      d[i] = (6 * (slope[i] - slope[i - 1]) - h[i - 1] * d[i - 1]) / norm;
    }
    for (let i = h.length - 1; i > 0; i--) d[i] -= c[i] * d[i + 1];
    let j = 0;
    return ramp((v) => {
      if (v <= x[0]) return y[0];
      if (v >= x[h.length]) return y[h.length];
      while (v > x[j + 1]) j++;
      const t = (v - x[j]) / h[j], u = 1 - t;
      return u * y[j] + t * y[j + 1] - h[j] ** 2 * t * u * ((1 + u) * d[j] + (1 + t) * d[j + 1]) / 6;
    });
  }

  const types = {
    levels: "Levels…", curves: "Curves…", threshold: "Threshold…", "brightness/contrast": "Brightness/Contrast…",
    "hue/saturation": "Hue/Saturation…", exposure: "Exposure…", posterize: "Posterize…", "gradient map": "Gradient Map…", invert: "Invert",
  };
  const supported = (a) => {
    if (!a || !Object.hasOwn(types, a.type)) return false;
    if (a.type === "gradient map") return a.gradientType !== "noise" && a.colorStops?.length > 0 && a.colorStops.every((s) => s.color?.r != null);
    if (a.type === "hue/saturation") return !["reds","yellows","greens","cyans","blues","magentas"].some((key) => a[key]?.hue || a[key]?.saturation || a[key]?.lightness);
    return true;
  };

  function gradient(a) {
    const stops = a.colorStops.slice().sort((x, y) => x.location - y.location);
    return ["r", "g", "b"].map((key) => ramp((v) => {
      const x = a.reverse ? 1 - v / 255 : v / 255;
      const i = stops.findIndex((s) => s.location >= x);
      if (i <= 0) return stops[i < 0 ? stops.length - 1 : 0].color[key];
      const l = stops[i - 1], r = stops[i], m = l.midpoint ?? 0.5;
      const u = (x - l.location) / (r.location - l.location);
      const t = u < m ? 0.5 * u / m : m === 1 ? 1 : 1 - 0.5 * (1 - u) / (1 - m);
      return l.color[key] + (r.color[key] - l.color[key]) * t;
    }));
  }

  function lookup(a) {
    if (tables.has(a)) return tables.get(a);
    const channel = (i) => {
      const ch = a.channels?.[i];
      if (a.type === "levels") return !ch ? unit : api.levelsCurve({
        inBlack: ch.shadowInput, inWhite: ch.highlightInput, gamma: ch.midtoneInput || 1,
        outBlack: ch.shadowOutput, outWhite: ch.highlightOutput,
      });
      return a.values?.[i]?.length ? ramp((x) => a.values[i][x] ?? x) : curve(ch);
    };
    let result, all;
    switch (a.type) {
      case "curves":
      case "levels":
        all = channel(0);
        result = [1, 2, 3].map((i) => channel(i).map((v) => all[v]));
        break;
      case "gradient map": result = gradient(a); break;
      case "brightness/contrast": all = api.brightnessContrastTable({ ...a, legacy: a.useLegacy }); break;
      case "invert": all = ramp((v) => 255 - v); break;
      case "threshold": all = ramp((v) => v >= a.level ? 255 : 0); break;
      case "posterize": {
        const steps = Math.max(1, a.levels - 1);
        all = ramp((v) => 255 * Math.round(v * steps / 255) / steps);
        break;
      }
      case "exposure":
        all = ramp((v) => 255 * Math.max(0, (v / 255) ** 2.2 * 2 ** a.exposure + a.offset) ** (1 / (2.2 * a.gamma)));
        break;
    }
    result ||= [all, all, all];
    tables.set(a, result);
    return result;
  }

  function hue(p, a) {
    const { hue = 0, saturation = 0, lightness = 0 } = (a.colorize ? a.colorization : a.master) || {};
    const shift = hue / 60 + 6, s = saturation / 100, light = lightness / 100;
    for (let i = 0; i < p.length; i += 4) {
      const r = p[i], g = p[i + 1], b = p[i + 2];
      const hi = Math.max(r,g,b), lo = Math.min(r,g,b), span = hi - lo;
      const mid = a.colorize ? grey(p, i) : (hi + lo) / 2;
      const max = Math.min(mid, 255 - mid);
      const amp = a.colorize ? max * s : !span ? 0 : s <= 0 ? span * (1 + s) / 2 : Math.min(max, span / (2 * (1 - s)));
      const h = shift + (a.colorize || !span ? 0 : hi === r ? (g-b)/span : hi === g ? 2+(b-r)/span : 4+(r-g)/span);
      for (let k = 0; k < 3; k++) {
        const v = mid + amp * Math.max(-1, Math.min(1, Math.abs((h + 6 - 2*k) % 6 - 3) * 2 - 3));
        p[i+k] = v * (1 - Math.abs(light)) + 255 * Math.max(light, 0);
      }
    }
  }

  function adjust(p, a) {
    const mapped = a.type === "hue/saturation" ? null : lookup(a);
    if ((window.TypeRDesktop || window.TypeRRaster)?.adjustPixels?.(p, a, mapped)) return;
    if (!mapped) return hue(p, a);
    const [r, g, b] = mapped;
    if (a.type === "gradient map" || a.type === "threshold") {
      for (let i = 0; i < p.length; i += 4) {
        const v = grey(p, i);
        p[i] = r[v]; p[i+1] = g[v]; p[i+2] = b[v];
      }
    } else for (let i = 0; i < p.length; i += 4) {
      p[i] = r[p[i]]; p[i+1] = g[p[i+1]]; p[i+2] = b[p[i+2]];
    }
  }

  const modes = {
    dissolve: "Dissolve", "linear burn": "Linear Burn", "darker color": "Darker Colour", "lighter color": "Lighter Colour",
    "vivid light": "Vivid Light", "linear light": "Linear Light", "pin light": "Pin Light", "hard mix": "Hard Mix",
    subtract: "Subtract", divide: "Divide",
  };
  const vivid = (b, s) => s === 0 ? 0 : s === 255 ? 255 : s < 128
    ? Math.max(0, 255 - (255 - b) * 255 / (2 * s))
    : Math.min(255, b * 255 / (510 - 2 * s));
  const channels = {
    "linear burn": (b,s) => Math.max(0, b+s-255),
    "linear light": (b,s) => Math.max(0, Math.min(255, b+2*s-255)),
    "vivid light": vivid,
    "pin light": (b,s) => s < 128 ? Math.min(b,2*s) : Math.max(b,2*s-255),
    "hard mix": (b,s) => vivid(b,s) >= 127.5 ? 255 : 0,
    subtract: (b,s) => Math.max(0,b-s),
    divide: (b,s) => b === 0 ? 0 : Math.min(255,b*255/s),
  };
  const full = [0,0,255,255];
  const limitsCache = new WeakMap();
  const ranges = (raw) => {
    if (!raw || typeof raw !== "object") return null;
    if (limitsCache.has(raw)) return limitsCache.get(raw);
    const list = [];
    function pair(index, src, dst) {
      for (const [source, range] of [[true, src],[false, dst]]) {
        if (range?.length === 4 && range.some((n, k) => n !== full[k])) list.push({ index, source, range });
      }
    }
    pair(-1, raw.compositeGrayBlendSource, raw.compositeGraphBlendDestinationRange);
    raw.ranges?.slice(0,3).forEach((ch, i) => pair(i, ch.sourceRange, ch.destRange));
    limitsCache.set(raw, list.length ? list : null);
    return limitsCache.get(raw);
  };
  const weight = (x, [a,b,c,d]) => x < a || x > d ? 0 : x < b ? (x-a)/(b-a) : x > c ? (d-x)/(d-c) : 1;

  // Compute the source colour in the overlap only. Canvas then does source-over
  // once, including global opacity, the clip and the transparent backdrop.
  function mix(src, dst, mode, limits, opacity, x, y, width) {
    if ((window.TypeRDesktop || window.TypeRRaster)?.mixPixels?.(src, dst, mode, limits, opacity, x, y, width)) return;
    const fn = channels[mode];
    const lighter = mode === "lighter color", darker = mode === "darker color";
    for (let i = 0; i < src.length; i += 4) {
      if (!src[i+3]) continue;
      if (limits) {
        let factor = 1;
        for (const { index, source, range } of limits) {
          const pixel = source ? src : dst;
          factor *= weight(index < 0 ? grey(pixel,i) : pixel[i+index], range);
        }
        src[i+3] *= factor;
      }
      if (mode === "dissolve") {
        const n = i / 4;
        let h = Math.imul(x + n % width, 374761393) + Math.imul(y + Math.floor(n / width), 668265263);
        h = Math.imul(h ^ (h >>> 13), 1274126177);
        src[i+3] = ((h ^ (h >>> 16)) >>> 0) / 4294967296 < opacity * src[i+3] / 255 ? 255 : 0;
        continue;
      }
      const alpha = dst[i+3] / 255;
      if (!alpha || (!fn && !lighter && !darker)) continue;
      if (!fn && (lighter ? grey(src,i) > grey(dst,i) : grey(src,i) < grey(dst,i))) continue;
      for (let k = i; k < i+3; k++) {
        const color = fn ? fn(dst[k],src[k]) : dst[k];
        src[k] += alpha * (color - src[k]);
      }
    }
  }
  const api = { adjust, supported, types, curve, modes, ranges, mix, full };
  window.TypeRComposite = api;
})();
