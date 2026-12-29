"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { verify } = require("../src/transition-install");
const { snapshot } = require("../rust/scripts/migrate.cjs");
const { filenames, manifest, sign } = require("../rust/scripts/manifest.cjs");
const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
const dir = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "typer-transition-"));
try {
  const version = require("../package.json").version;
  for (const target of ["mac-arm64","mac-x64","win-x64","linux-x64","linux-x64-appimage"]) {
    const { payload, index } = filenames(target);
    const data = crypto.randomBytes(1024);
    const file = path.join(dir, payload);
    fs.writeFileSync(file, data);
    fs.writeFileSync(path.join(dir, index), JSON.stringify(sign(manifest(target, data, version), privateKey)));
    assert.equal(verify(dir, target, version, publicKey), file);
    assert.throws(() => verify(dir, target, "1.0.0", publicKey), /Incorrect installer/);
    assert.throws(() => verify(dir, target, version, crypto.generateKeyPairSync("ed25519").publicKey), /signature/);
    fs.appendFileSync(file, "x");
    assert.throws(() => verify(dir, target, version, publicKey), /Incorrect installer/);
  }
  const src = path.join(dir, "source"), dst = path.join(dir, "copy");
  fs.mkdirSync(src);
  fs.writeFileSync(path.join(src, "SingletonLock"), "");
  assert.throws(() => snapshot(src,dst), /Close TypeR/);
  fs.mkdirSync(path.join(src,"IndexedDB","https_other_0.indexeddb.leveldb"), { recursive: true });
  fs.writeFileSync(path.join(src,"Cookies"), "private");
  snapshot(src,dst,true);
  assert.deepEqual(fs.readdirSync(dst), []);
  console.log("Signed transition packages, version, tampering, profile lock and snapshot isolation OK");
} finally { fs.rmSync(dir, {recursive:true,force:true}); }
