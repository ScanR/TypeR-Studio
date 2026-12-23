"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");

// Chromium won't give the editor a writable handle to Downloads. Keep the
// native choice in the main process. It only grants creation of new PNGs.
async function savePng(directory, name, bytes, signal) {
  if (!directory || typeof name !== "string" || !/^[^\\/:\x00-\x1f]+\.png$/i.test(name)
      || !(bytes instanceof Uint8Array) || !Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
        .subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) throw Error("Invalid PNG output");
  if (await fs.realpath(directory) !== directory) throw Error("Output folder changed");
  for (let n = 1; ; n++) {
    signal.throwIfAborted();
    const file = n === 1 ? name : name.slice(0, -4) + " (" + n + ").png";
    const target = path.join(directory, file);
    let handle;
    try {
      handle = await fs.open(target, "wx");
    } catch (error) {
      if (error.code === "EEXIST") continue;
      throw error;
    }
    try {
      try { await handle.writeFile(bytes, { signal }); }
      finally { await handle.close(); }
    } catch (error) {
      await fs.unlink(target).catch(() => {});
      throw error;
    }
    return file;
  }
}

module.exports = { savePng };
