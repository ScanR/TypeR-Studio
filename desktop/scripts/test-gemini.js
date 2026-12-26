// The Gemini app's protocol, read and written without the network (gemini-protocol.js). The
// requests themselves were checked against gemini.google.com without an account; a signed-in
// account is needed to see a picture come back.
//
//   node --test desktop/scripts/test-gemini.js
const { test } = require("node:test");
const assert = require("node:assert/strict");
const protocol = require("../src/gemini-protocol");
const { authUrl, imageUrl, PAGE_CALL, requestPicture } = require("../src/gemini-web");

// Google's framing: each frame preceded by its length, the line break counted, in UTF-16 units
const framed = (...parts) => ")]}'\n\n" + parts.map((part) => {
  const text = `\n${JSON.stringify(part)}\n`;
  return `${text.length}${text}`;
}).join("");
const envelope = (body) => [["wrb.fr", null, JSON.stringify(body)]];

test("frames are cut by their length in UTF-16 units, emoji and accents included", () => {
  const text = framed(envelope([null, ["c_1", "r_1"]]), envelope([null, null, null, null, [["rc_1", ["Voilà 🎨"]]]]));
  const parts = protocol.frames(text);
  assert.equal(parts.length, 2);
  assert.equal(JSON.parse(parts[1][2])[4][0][1][0], "Voilà 🎨");
});

test("a reply's ids, text and drawn pictures are read, from the sparse field too", () => {
  const picture = (url, id) => [[null, null, null, [null, null, "alt", url]], [id]];
  const rich = [{ "8": [[picture("https://lh3.googleusercontent.com/gg-dl/abc", "http://googleusercontent.com/image_generation_content/0")]] }];
  const candidate = ["rc_9", ["Here it is http://googleusercontent.com/image_generation_content/0\n"], null, null, null, null, null, null, [2], null, null, null, rich];
  const text = framed(envelope([null, ["c_9", "r_9"]]), envelope([null, ["c_9", "r_9"], null, null, [candidate]]));
  const reply = protocol.readReply(text);
  assert.deepEqual(reply, {
    cid: "c_9", rid: "r_9", rcid: "rc_9", text: "Here it is", done: true, error: 0,
    images: [{ url: "https://lh3.googleusercontent.com/gg-dl/abc", id: "http://googleusercontent.com/image_generation_content/0" }],
  });
  // At its own place in the array, the same field
  const placed = new Array(8).fill(null);
  placed[7] = [[picture("https://lh3.googleusercontent.com/gg-dl/def", "id2")]];
  candidate[12] = placed;
  assert.equal(protocol.readReply(framed(envelope([null, ["c", "r"], null, null, [candidate]]))).images[0].url, "https://lh3.googleusercontent.com/gg-dl/def");
});

test("a usage limit in the answer is a quota, an unknown code a refusal", () => {
  const text = framed([["wrb.fr", null, null, null, null, [3, null, [["type", [1037]]]]]]);
  const reply = protocol.readReply(text);
  assert.equal(reply.error, 1037);
  assert.equal(protocol.errorOf(reply.error).kind, "quota");
  assert.equal(protocol.errorOf(1060).kind, "blocked");
  assert.equal(protocol.errorOf(4242).kind, "other");
});

test("the account's models and the header picking the Thinking mode for Nano Banana Pro", () => {
  // As a Google AI Pro account listed them on 2026-12-09: codenames, descriptions in its language
  const mode = (id, name, label, number) => { const one = new Array(18).fill(null); Object.assign(one, { 0: id, 1: name, 10: name, 11: label, 17: number }); return one; };
  const status = new Array(18).fill(null);
  status[15] = [mode("8c46e95b1a07cecc", "Auto", "S'adapte à vos besoins", 6), mode("56fdd199312815e2", "4 Hydrogen", "Aide au quotidien", 1), mode("e6fa609c3fa255c0", "Neon", "Analyse plus approfondie", 3), mode("95a4c0abcba24364", "Carbon", "Code et tâches complexes", 8)];
  status[16] = [8, 0, 38];
  status[17] = [2, 140, 3];
  const models = protocol.readModels(status);
  assert.deepEqual(models.map((one) => [one.id, one.number, one.capacity]), [["8c46e95b1a07cecc", 6, 2], ["56fdd199312815e2", 1, 2], ["e6fa609c3fa255c0", 3, 2], ["95a4c0abcba24364", 8, 2]]);
  assert.equal(protocol.pickModel(models, "nano-banana"), null);
  const pro = protocol.pickModel(models, "nano-banana-pro");
  assert.equal(pro.id, "e6fa609c3fa255c0");
  assert.equal(protocol.pickModel([...models, { ...models[3], name: "Thinking", label: "" }], "nano-banana-pro").name, "Thinking");
  const request = protocol.generateRequest({ prompt: "Remove the text", file: "/contrib_service/ttl_1d/x", language: "fr", model: pro, session: "S" });
  const header = JSON.parse(request.headers["x-goog-ext-525001261-jspb"]);
  assert.deepEqual(header, [1, null, null, null, "e6fa609c3fa255c0", null, null, 0, [4, 5, 6, 8], null, null, 2, null, null, 3, 1, "S"]);
  const inner = JSON.parse(JSON.parse(request.form["f.req"])[1]);
  assert.equal(inner.length, 81);
  assert.deepEqual(inner[0], ["Remove the text", 0, null, [[["/contrib_service/ttl_1d/x"], "page.png"]], null, null, 0]);
  assert.equal(inner[45], 1, "a temporary chat, out of the account's history");
  assert.equal(inner[79], 3);
  assert.equal(JSON.parse(request.headers["x-goog-ext-525005358-jspb"])[0], inner[59]);
});

test("the full-size address is asked from its reply and read back", () => {
  const request = protocol.fullSizeRequest({ cid: "c", rid: "r", rcid: "rc", id: "img" }, "S");
  assert.equal(request.params.rpcids, "c8o8Fe");
  const call = JSON.parse(request.form["f.req"])[0][0];
  assert.equal(call[0], "c8o8Fe");
  assert.deepEqual(JSON.parse(call[1])[1], ["r", "rc", "c", null, ""]);
  const answer = framed([["wrb.fr", "c8o8Fe", JSON.stringify(["https://lh3.googleusercontent.com/rd-gg-dl/full"])]]);
  assert.equal(protocol.readFullSize(answer), "https://lh3.googleusercontent.com/rd-gg-dl/full");
  assert.equal(protocol.readFullSize(framed([["wrb.fr", "c8o8Fe", JSON.stringify(["javascript:alert(1)"])]])), null);
});

test("a drawn picture is asked at the size Gemini drew it", () => {
  assert.equal(protocol.nativeUrl("https://lh3.googleusercontent.com/gg/AbC-d_9=s512-rj?x=1", true), "https://lh3.googleusercontent.com/gg/AbC-d_9=s0-rp?x=1");
  assert.equal(protocol.nativeUrl("https://lh3.googleusercontent.com/gg/AbC-d_9", true), "https://lh3.googleusercontent.com/gg/AbC-d_9=s0-rp");
  assert.equal(protocol.nativeUrl("https://lh3.googleusercontent.com/gg/AbC-d_9=s1024-rj"), "https://lh3.googleusercontent.com/gg/AbC-d_9=s0");
  assert.equal(protocol.nativeUrl("https://lh3.googleusercontent.com/gg/AbC-d_9"), "https://lh3.googleusercontent.com/gg/AbC-d_9=s0");
});

test("the credits left for the next 5 hours and the week, with their resets", () => {
  const request = protocol.usageRequest({});
  assert.equal(request.params.rpcids, "jSf9Qc");
  assert.equal(request.params["source-path"], "/usage");
  const body = [2, [[2400, 0, 1, [[1796876861, 614301000]], null, null, 2400], [46731, 0.03414703, 2, [[1797355661, 614366000]], null, null, 48384]], false];
  const usage = protocol.readUsage(framed([["wrb.fr", "jSf9Qc", JSON.stringify(body)]]));
  assert.deepEqual(usage, {
    hours: { remaining: 2400, total: 2400, resetAt: new Date(1796876861000).toISOString() },
    week: { remaining: 46731, total: 48384, resetAt: new Date(1797355661000).toISOString() },
  });
  assert.equal(protocol.readUsage(framed([["wrb.fr", "jSf9Qc", JSON.stringify([2, [], false])]])), null);
  assert.equal(protocol.readUsage(framed([["wrb.fr", "otAQ7b", JSON.stringify(body)]])), null);
});

test("only Google's sign-in pages open, only Google's pictures download", () => {
  for (const url of ["https://accounts.google.com/ServiceLogin", "https://gemini.google.com/app", "https://accounts.google.fr/accounts/SetSID", "https://accounts.youtube.com/accounts/SetSID"]) assert.equal(authUrl(url), true, url);
  for (const url of ["http://accounts.google.com/", "https://google.com.evil.test/", "https://evilgoogle.com/", "https://user:pw@accounts.google.com/"]) assert.equal(authUrl(url), false, url);
  assert.equal(imageUrl("https://lh3.googleusercontent.com/gg-dl/a=s2048-rj"), true);
  assert.equal(imageUrl("https://example.com/a.png"), false);
  assert.doesNotThrow(() => new Function(`return ${PAGE_CALL}`));
});

const options = { prompt: "Clean", file: "/upload/page", session: "S" };
const refusal = (code) => ({ status: 200, text: framed([["wrb.fr", null, null, null, null, [3, null, [["type", [code]]]]]]) });

test("1040 retries the same upload until a picture arrives, with a capped delay", async () => {
  const delays = [];
  const turns = new Set();
  const url = "https://lh3.googleusercontent.com/gg-dl/abc";
  const picture = [[null, null, null, [null, null, "alt", url]], ["image"]];
  const candidate = ["rc_1"];
  candidate[12] = [{ "8": [[picture]] }];
  const call = async (request) => {
    const inner = JSON.parse(JSON.parse(request.form["f.req"])[1]);
    assert.equal(inner[0][3][0][0][0], options.file);
    turns.add(inner[59]);
    if (delays.length < 8) return refusal(1040);
    return { status: 200, text: framed(envelope([null, null, null, null, [candidate]])) };
  };
  const reply = await requestPicture(call, options, new AbortController().signal, (ms) => delays.push(ms));
  assert.equal(reply.images[0].url, url);
  assert.deepEqual(delays, [5000, 10000, 20000, 40000, 60000, 60000, 60000, 60000]);
  assert.equal(turns.size, 9);
});

test("a slow sequence of 1040 responses stops before another long attempt", async t => {
  let now = 0, calls = 0;
  t.mock.method(Date, "now", () => now);
  await assert.rejects(requestPicture(async () => {
    calls++;
    now += 180000;
    return refusal(1040);
  }, options, new AbortController().signal, ms => { now += ms; }), /1040/);
  assert.equal(calls, 2);
});

test("cancelling during the 1040 delay stops the job immediately", async () => {
  const controller = new AbortController();
  let calls = 0;
  const pending = requestPicture(async () => { calls++; return refusal(1040); }, options, controller.signal);
  await new Promise((resolve) => setImmediate(resolve));
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(calls, 1);
});

test("a different refusal after 1040 ends the retries", async () => {
  for (const [response, kind] of [[refusal(1037), "quota"], [refusal(1060), "blocked"], [refusal(4242), "other"], [{ status: 403 }, "googleauth"], [{ status: 429 }, "quota"]]) {
    const answers = [refusal(1040), response];
    await assert.rejects(requestPicture(async () => answers.shift(), options, new AbortController().signal, () => {}), { kind });
    assert.equal(answers.length, 0);
  }
});

const chatReply = (text, done = true) => {
  const candidate = ["rc_1", [text]];
  if (done) candidate[8] = [2];
  return { status: 200, text: framed(envelope([null, null, null, null, [candidate]])) };
};
const missed = "I'm having a hard time fulfilling your request. Can I help you with something else instead?";

test("a completed generic chat failure gets one image edit retry with the same upload", async () => {
  for (const text of [missed, "Je ne peux pas vous aider à ce sujet, car je ne suis qu’un modèle de langage."]) {
    const turns = [];
    const reply = await requestPicture(async request => {
      turns.push(JSON.parse(JSON.parse(request.form["f.req"])[1]));
      assert.ok(turns.length <= 2);
      return chatReply(text);
    }, options, new AbortController().signal, () => {});
    assert.equal(reply.text, text);
    assert.equal(turns.length, 2);
    assert.notEqual(turns[0][59], turns[1][59]);
    assert.deepEqual(turns[0][0][3], turns[1][0][3]);
    assert.match(turns[1][0][0], /^Generate a single edited image.*\n\nClean$/);
  }
});

test("incomplete or unrelated text replies are not retried", async () => {
  for (const answer of [chatReply(missed, false), chatReply("This request violates policy."), chatReply("")]) {
    let calls = 0;
    await requestPicture(async () => { assert.equal(++calls, 1); return answer; }, options, new AbortController().signal, () => {});
  }
});

test("the desktop accepts two distinct requests and cancellation releases only its own slot", async () => {
  const { createGeminiWeb } = require("../src/gemini-web");
  const api = createGeminiWeb();
  // No login window: admitted requests stop at the authentication check.
  const request = { prompt: "Edit", image: new Uint8Array(64), model: "nano-banana" };
  const first = api.generate("gemini-1", request);
  const duplicate = api.generate("gemini-1", request);
  const second = api.generate("gemini-2", request);
  const extra = api.generate("gemini-3", request);
  api.cancel("gemini-1");
  assert.deepEqual((await Promise.all([first, duplicate, second, extra])).map(r => r.kind),
    ["cancelled", "busy", "googleauth", "busy"]);
  assert.equal((await api.generate("gemini-3", request)).kind, "googleauth");
});

test("Pro never defaults to Fast when the account lists no recognized mode", () => {
  const fast = { id: "fast", name: "Fast", label: "Lower cost than Pro" };
  for (const list of [[], [fast], [{ name: "Fast" }]]) assert.throws(() => protocol.pickModel(list, "nano-banana-pro"), { kind: "promodel" });
  assert.equal(protocol.pickModel([fast, { id: "pro", name: "Neon" }], "nano-banana-pro").id, "pro");
  const url = "https://lh3.googleusercontent.com/gg/image=s512-rj?x=1";
  assert.equal(protocol.fullSizeUrl(url), "https://lh3.googleusercontent.com/gg/image=d-I?x=1&alr=yes");
  assert.equal(protocol.pictureUrl(url, "s2048-rj"), "https://lh3.googleusercontent.com/gg/image=s2048-rj?x=1");
});

test("persistent 1040 errors eventually free the generation slot", async () => {
  let calls = 0;
  await assert.rejects(requestPicture(async () => {
    assert.ok(++calls <= 9);
    return refusal(1040);
  }, options, new AbortController().signal, () => {}), /1040/);
  assert.equal(calls, 9);
});

test("failed Pro discovery never uploads, the next edit asks again and reports a preview fallback", async t => {
  const { EventEmitter } = require("node:events");
  const vm = require("node:vm");
  const fs = require("node:fs");
  const calls = [], downloads = [];
  let checks = 0;
  const url = "https://lh3.googleusercontent.com/gg-dl/image=s512-rj?x=1";
  const request = async ({ kind, params, headers }) => {
    if (kind === "session") return { signedIn: true, language: "en" };
    if (params?.rpcids === protocol.RPC.userStatus) {
      if (++checks === 1) return { status: 503 };
      if (checks === 2) return { status: 200, text: "incomplete" };
      const status = [];
      status[15] = checks === 3 ? [] : [["thinking-id", "Neon"]];
      return { status: 200, text: framed([["wrb.fr", protocol.RPC.userStatus, JSON.stringify(status)]]) };
    }
    if (kind === "upload") {
      calls.push("upload");
      return { status: 200, text: "file" };
    }
    calls.push(JSON.parse(headers["x-goog-ext-525001261-jspb"])[4]);
    const candidate = ["rc"];
    candidate[12] = [{ "8": [[[[null, null, null, [null, null, "alt", url]], ["image"]]]] }];
    return { status: 200, text: framed(envelope([null, null, null, null, [candidate]])) };
  };
  class FakeWindow extends EventEmitter {
    webContents = Object.assign(new EventEmitter(), {
      setWindowOpenHandler() {}, getURL: () => "https://gemini.google.com/app", isLoading: () => false,
      executeJavaScript: script => request(JSON.parse(script.slice(PAGE_CALL.length + 1, -1))),
    });
    async loadURL() {}
    isDestroyed() { return false; }
    destroy() {}
  }
  const session = { fromPartition: () => ({
    on() {}, setPermissionRequestHandler() {}, setPermissionCheckHandler() {},
    cookies: { get: async () => [{ domain: "google.com", name: "__Secure-1PSID" }] },
    fetch: async address => {
      downloads.push(address);
      if (downloads.length < 3) return new Response(null, { status: 404 });
      return new Response(Uint8Array.of(255, 216, 255, 1));
    },
  }) };
  const mod = { exports: {} };
  vm.runInNewContext(fs.readFileSync(require.resolve("../src/gemini-web"), "utf8"), {
    module: mod, Buffer, URL, Uint8Array, AbortController, AbortSignal, setTimeout, clearTimeout, setInterval, clearInterval,
    require: name => name === "electron" ? { BrowserWindow: FakeWindow, session } : name === "./gemini-protocol" ? protocol : require("node:module").createRequire(require.resolve("../src/gemini-web"))(name),
  });
  const api = mod.exports.createGeminiWeb();
  t.after(() => api.close());
  await api.status();
  const edit = id => api.generate("gemini-" + id, { prompt: "Edit", model: "nano-banana-pro", image: new Uint8Array(64) });
  assert.equal((await edit(1)).kind, "network");
  assert.equal((await edit(2)).kind, "network");
  assert.equal((await edit(3)).kind, "promodel");
  assert.deepEqual(calls, []);
  const answer = await edit(4);
  assert.equal(answer.ok, true, answer.message);
  assert.equal(answer.reduced, true);
  assert.deepEqual(calls, ["upload", "thinking-id"]);
  assert.deepEqual(downloads, ["s0-rp", "s0", "s2048-rj"].map(size => url.replace("s512-rj", size)));
});
test("cancelling an active upload or request also stops the page fetch", async () => {
  const context = require("node:vm").createContext({
    location: { origin: "https://gemini.google.com" },
    window: { WIZ_global_data: { SNlM0e: "session" } },
    AbortSignal, URLSearchParams, Uint8Array, FormData, Blob, atob,
    fetch: (_url, { signal }) => new Promise((resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    }),
  });
  const call = require("node:vm").runInContext(PAGE_CALL, context);
  for (const kind of ["upload", "request"]) {
    const controller = new AbortController();
    const sending = call({ kind, url: "https://example.invalid", data: "QQ==", name: "test.png", mime: "image/png" }, controller.signal);
    controller.abort();
    await assert.rejects(sending, { name: "AbortError" });
  }
});
