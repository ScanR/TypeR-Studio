// Puts a copy of the site's app in content/: what the desktop app opens with, even on a first
// launch with no connection.

const fs = require("fs");
const path = require("path");
const { REPO, describe } = require("./site-files");
const { brotliCompressSync, constants } = require("node:zlib");
const pkg = require("../package.json");

require("./build-scroll");

const target = path.resolve(__dirname, "..", "content");
fs.rmSync(target, { recursive: true, force: true });

const { id, files } = describe();
// Only the embedded copy is compressed. Keep the public paths and the hashes
// of the original bytes so an update can still reuse all unchanged files.
const brotli = [];
let bytes = 0;
for (const [file, info] of Object.entries(files)) {
  const to = path.join(target, file);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  const from = path.join(REPO, file);
  if (info.size >= 2048 && /\.(?:js|css|html|json|svg|wasm|txt)$/i.test(file) && !files[file + ".br"]) {
    const data = brotliCompressSync(fs.readFileSync(from), { params: { [constants.BROTLI_PARAM_QUALITY]: 6 } });
    if (data.length < info.size * 0.9) {
      fs.writeFileSync(to + ".br", data);
      brotli.push(file);
      bytes += data.length;
      continue;
    }
  }
  fs.copyFileSync(from, to);
  bytes += info.size;
}
const manifest = JSON.stringify({ id, builtAt: Date.now(), minShell: pkg.minContentShell, files, brotli });
fs.writeFileSync(path.join(target, "content.json"), manifest);
bytes += Buffer.byteLength(manifest);
console.log(`Content ${id}: ${Object.keys(files).length} files, ${(bytes / 1048576).toFixed(1)} MiB (${brotli.length} compressed).`);
