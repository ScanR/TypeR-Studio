"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { savePng } = require("../src/upscale-output");

(async () => {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "upscale-output-")));
  const bytes = Buffer.from("89504e470d0a1a0a", "hex");
  const controller = new AbortController();
  const save = name => savePng(dir, name, bytes, controller.signal);
  try {
    await fs.writeFile(path.join(dir, "page ×2.png"), "original");
    assert.deepEqual((await Promise.all([save("page ×2.png"), save("page ×2.png")])).sort(), ["page ×2 (2).png", "page ×2 (3).png"]);
    assert.equal(await fs.readFile(path.join(dir, "page ×2.png"), "utf8"), "original");
    assert.deepEqual(await fs.readFile(path.join(dir, "page ×2 (2).png")), bytes);
    for (const bad of ["../foo.png", "C:\\foo.png", "foo.png.exe", "foo:bar.png"]) await assert.rejects(save(bad), /Invalid PNG/);
    await assert.rejects(savePng(dir, "broken.png", Buffer.alloc(8), controller.signal), /Invalid PNG/);
    controller.abort();
    await assert.rejects(save("stop.png"), { name: "AbortError" });
    assert.equal((await fs.readdir(dir)).length, 3);
    // The main process must only write to its latest native choice. Cancelling
    // the picker preserves the previous choice, closing the dialog revokes it.
    const { EventEmitter } = require("node:events");
    const ipcMain = new EventEmitter();
    let invoke;
    ipcMain.handle = (channel, handler) => { if (channel === "upscale") invoke = handler; };
    const app = new EventEmitter();
    app.getPath = () => dir;
    let canceled = false;
    const dialog = { showOpenDialog: async () => ({ canceled, filePaths: [dir] }) };
    require.cache[require.resolve("../src/local-ai")] = { loaded: true, exports: {} };
    require.cache[require.resolve("electron")] = { loaded: true, exports: { ipcMain, app, dialog } };
    const editor = {};
    require("../src/upscale").register({ fromEditor: event => event === editor, window: () => null });
    assert.equal(await invoke({}, "output"), null);
    const choice = await invoke(editor, "output");
    assert.equal(choice.name, path.basename(dir));
    const task = { id: choice.id, name: "test.png", bytes: new Uint8Array(bytes) };
    canceled = true;
    assert.equal(await invoke(editor, "output"), null);
    assert.equal(await invoke(editor, "save-png", task), "test.png");
    canceled = false;
    const latest = await invoke(editor, "output");
    await assert.rejects(invoke(editor, "save-png", task), /No output folder/);
    ipcMain.emit("upscale-output-close", editor, latest.id);
    await assert.rejects(invoke(editor, "save-png", { ...task, id: latest.id }), /No output folder/);
    console.log("UpscaleR output OK");
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
})();
