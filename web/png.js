// PNG writer shared by the export and Clip Studio workers.
"use strict";

const CRC = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();
const crc32 = (parts) => {
  let c = 0xffffffff;
  parts.forEach((bytes) => {
    for (let i = 0; i < bytes.length; i++) c = CRC[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  });
  return (c ^ 0xffffffff) >>> 0;
};
const be32 = (value) => new Uint8Array([value >>> 24, (value >>> 16) & 255, (value >>> 8) & 255, value & 255]);
// zlib's deflate, by the browser when it can; else stored as it is, which a PNG allows
const deflate = async (bytes) => {
  if (typeof CompressionStream === "function") {
    const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  const parts = [new Uint8Array([0x78, 0x01])];
  let a = 1;
  let b = 0;
  for (let o = 0; o < bytes.length || o === 0; o += 65535) {
    const piece = bytes.subarray(o, o + 65535);
    const last = o + 65535 >= bytes.length ? 1 : 0;
    parts.push(new Uint8Array([last, piece.length & 255, piece.length >>> 8, ~piece.length & 255, (~piece.length >>> 8) & 255]), piece);
    for (let i = 0; i < piece.length; i++) {
      a = (a + piece[i]) % 65521;
      b = (b + a) % 65521;
    }
    if (last) break;
  }
  parts.push(be32(((b << 16) | a) >>> 0));
  return new Uint8Array(await new Blob(parts).arrayBuffer());
};
const chunk = (type, data) => {
  const name = new Uint8Array([type.charCodeAt(0), type.charCodeAt(1), type.charCodeAt(2), type.charCodeAt(3)]);
  return [be32(data.length), name, data, be32(crc32([name, data]))];
};
// A PNG from its rows, including the filter byte before each: `depth` bits a sample, of
// `colorType` (0 grey, 2 RGB, 3 a palette, 4 grey and alpha, 6 RGBA)
const pngOf = async (width, height, depth, colorType, raw, extra = [], compress = deflate) => {
  const head = new Uint8Array(13);
  head.set(be32(width), 0);
  head.set(be32(height), 4);
  head[8] = depth;
  head[9] = colorType;
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), ...chunk("IHDR", head)];
  extra.forEach(([type, data]) => parts.push(...chunk(type, data)));
  parts.push(...chunk("IDAT", await compress(raw)), ...chunk("IEND", new Uint8Array(0)));
  return new Blob(parts, { type: "image/png" });
};
