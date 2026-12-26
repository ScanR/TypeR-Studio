// Run the native queue with a fake process, short deadlines and no network or model files.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const vm = require("node:vm");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");
const { createHash } = require("node:crypto");

const source = fs.readFileSync(path.join(__dirname, "../src/local-ai.js"), "utf8")
  .replace(/const (START_LIMIT|CANCEL_LIMIT) = .*;/g, "const $1 = 80;")
  .replace(/const (STEP_LIMIT|DOWNLOAD_LIMIT) = .*;/g, "const $1 = 200;");

function fixture(t, fetch, execFile) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "typer-local-"));
  const processes = [];
  const spawn = () => {
    const proc = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null,
      kill(signal) { this.signalCode = signal; this.emit("exit"); },
    });
    processes.push(proc);
    return proc;
  };
  const mod = { exports: {} };
  const setup = execFile ? source : source.replace(/const installed = .*;/, "const installed = () => true;");
  const context = vm.createContext({
    module: mod, Buffer, console, setTimeout, clearTimeout, AbortController, AbortSignal, fetch,
    process: { platform: "win32", env: { TYPER_LOCAL_AI_DIR: dir }, on() {} },
    require(name) {
      if (name === "./local-ai.json") return structuredClone(require("../src/local-ai.json"));
      if (name === "electron") return { app: { on() {}, whenReady: () => new Promise(() => {}) } };
      if (name === "child_process") return { spawn, execFile, execFileSync: () => context.taskList };
      if (name === "os") return { ...os, totalmem: () => 24 * 1024 ** 3 };
      if (name === "node:timers/promises") return { setTimeout: () => new Promise(setImmediate) };
      return require(name);
    },
  });
  vm.runInContext(setup, context);
  if (execFile) {
    for (const file of vm.runInContext("[engine, ...Object.values(FILES)]", context)) {
      file.size = 3;
      file.sha256 = createHash("sha256").update("abc").digest("hex");
    }
  }
  const api = mod.exports;
  t.after(() => {
    api.stopServer();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const run = (signal, tell = () => {}) => api.generate({
    model: "flux3-klein", image: Uint8Array.of(1), mask: Uint8Array.of(1), width: 512, height: 512,
  }, signal, tell);
  return { dir, api, processes, run, context };
}
test("cleanup targets the leftover engine and never reuses a process killed by a signal", async t => {
  const { dir, context, processes, run } = fixture(t, async url => Response.json(url.endsWith("img_gen")
    ? { id: 1 } : { status: "completed", result: { images: [{ b64_json: "b2s=" }] } }));
  const killed = [];
  context.process.kill = (pid, signal) => killed.push([pid, signal]);
  const script = vm.runInContext("WATCH", context);
  vm.runInNewContext(script, {
    process: {
      argv: ["10", "20"], exit() {},
      kill(pid, signal) {
        if (pid === 10) throw Error("app gone");
        if (signal) killed.push([pid, signal]);
      },
    },
    setInterval: fn => fn(),
  });
  assert.deepEqual(killed, [[20, "SIGKILL"]]);
  context.taskList = "other.exe";
  fs.writeFileSync(path.join(dir, "server.pid"), "21");
  vm.runInContext("killLeftover()", context);
  assert.deepEqual(killed, [[20, "SIGKILL"]]);
  context.taskList = "sd-server.exe";
  fs.writeFileSync(path.join(dir, "server.pid"), "22");
  vm.runInContext("killLeftover()", context);
  assert.deepEqual(killed, [[20, "SIGKILL"], [22, "SIGKILL"]]);
  await run(new AbortController().signal);
  processes[0].signalCode = "SIGTERM";
  await run(new AbortController().signal);
  assert.equal(processes.length, 2);
  assert.equal(processes[0].signalCode, "SIGTERM");
});
const silent = signal => new Promise((_, reject) => {
  signal.throwIfAborted();
  signal.addEventListener("abort", () => reject(signal.reason), { once: true });
});
for (const stage of ["capabilities", "img_gen", "jobs/1", "frozen step"]) {
  for (const cancel of [true, false]) test(`${cancel ? "Stop" : "timeout"} frees the queue during ${stage}`, { timeout: 3000 }, async t => {
    const ctrl = new AbortController();
    const progress = [];
    let blocked = false;
    const { run, processes } = fixture(t, async (url, { signal }) => {
      if (url.endsWith("/cancel")) return Response.json({ accepted: true });
      if (processes.length === 1 && (url.endsWith(stage) || (stage === "frozen step" && url.endsWith("jobs/1")))) {
        if (!blocked && cancel) setImmediate(() => ctrl.abort());
        blocked = true;
        if (stage !== "frozen step") return silent(signal);
        return Response.json({ status: "generating", preview: { step: 1, total_steps: 8 } });
      }
      if (url.endsWith("img_gen")) return Response.json({ id: 1 });
      return Response.json({ status: "completed", result: { images: [{ b64_json: "b2s=" }] } });
    });
    const first = run(ctrl.signal, p => progress.push(p.phase));
    const next = run(new AbortController().signal);
    await assert.rejects(first, { kind: cancel ? "cancelled" : "local" });
    assert.ok(blocked);
    assert.deepEqual(progress, stage === "frozen step" ? ["start", "step"] : ["start"]);
    assert.equal((await next).toString(), "ok");
    assert.equal(processes.length, 2);
    assert.equal(processes[0].signalCode, "SIGKILL");
    assert.ok(!processes[1].signalCode);
  });
}

for (const state of ["cancelled", "failed", "rejected"]) test(`FLUX stays loaded after a confirmed ${state} request`, async t => {
  const ctrl = new AbortController();
  let requests = 0, cancels = 0, checks = 0;
  const { run, processes } = fixture(t, async (url, { signal }) => {
    if (url.endsWith("img_gen")) {
      if (++requests === 1 && state === "rejected") return Response.json({ error: "bad input" }, { status: 400 });
      return Response.json({ id: requests });
    }
    if (url.endsWith("jobs/1/cancel")) {
      cancels++;
      return Response.json({ accepted: true });
    }
    if (url.endsWith("jobs/1")) {
      if (state === "failed") return Response.json({ status: "failed" });
      if (!cancels) {
        setImmediate(() => ctrl.abort());
        return silent(signal);
      }
      return Response.json({ status: ++checks === 1 ? "generating" : "cancelled" });
    }
    return Response.json({ status: "completed", result: { images: [{ b64_json: "b2s=" }] } });
  });
  const first = run(ctrl.signal);
  const next = run(new AbortController().signal);
  await assert.rejects(first, { kind: state === "cancelled" ? "cancelled" : "local" });
  assert.equal((await next).toString(), "ok");
  assert.equal(cancels, state === "cancelled" ? 1 : 0);
  assert.equal(checks, state === "cancelled" ? 2 : 0);
  assert.equal(processes.length, 1);
  assert.ok(!processes[0].signalCode);
});

test("a stalled model download can resume when the host ignores Range", async t => {
  let stalled = true;
  const { dir, api } = fixture(t, async (_, { headers }) => {
    if (stalled) return new Response(new ReadableStream({ start(c) { c.enqueue(Uint8Array.of(97)); } }));
    assert.equal(headers.Range, "bytes=1-");
    return new Response("abc");
  });
  const file = { url: "mock", size: 3, sha256: createHash("sha256").update("abc").digest("hex") };
  const dest = path.join(dir, "test");
  const download = () => api.download(file, dest, new AbortController().signal, () => {});
  await assert.rejects(download(), { kind: "download" });
  stalled = false;
  await download();
  assert.equal(fs.readFileSync(dest, "utf8"), "abc");
  assert.ok(api.isChecked(dest, file));
});

test("Stop during resume preserves the partial model and prevents upload or download", async t => {
  let requests = 0;
  const { dir, api } = fixture(t, () => { requests++; });
  const dest = path.join(dir, "model");
  fs.writeFileSync(dest + ".part", "a");
  const ctrl = new AbortController();
  const file = { url: "mock", size: 3, sha256: createHash("sha256").update("abc").digest("hex") };
  const pending = api.download(file, dest, ctrl.signal, () => {});
  ctrl.abort();
  await assert.rejects(pending, { kind: "cancelled" });
  assert.equal(requests, 0);
  assert.equal(fs.readFileSync(dest + ".part", "utf8"), "a");
});

test("stopping an extraction cannot mark a partial engine ready", async t => {
  const ctrl = new AbortController();
  let extractions = 0;
  const { dir, api } = fixture(t, async () => new Response("abc"), (_, args, { signal }, done) => {
    fs.writeFileSync(path.join(dir, "engine", "sd-server.exe"), "engine");
    if (++extractions === 1) ctrl.abort();
    done(signal.aborted ? signal.reason : null);
  });
  const model = "flux3-klein";
  await assert.rejects(api.install(model, ctrl.signal, () => {}), { kind: "cancelled" });
  assert.equal(api.status().models[model].installed, false);
  assert.ok(!fs.existsSync(path.join(dir, "engine", "sd-server.exe.ok")));
  const result = await api.install(model, new AbortController().signal, () => {});
  assert.equal(extractions, 2);
  assert.equal(result.models[model].installed, true);
});
