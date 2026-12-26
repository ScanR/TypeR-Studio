// Shared by Electron and Rust. All session access runs on Google's own origin.
const protocol = require("./gemini-protocol");
const { GeminiError } = protocol;
const bytesOf = require("./provider-bytes");
const randomUUID = () => globalThis.crypto.randomUUID();
const sleep = (ms, _, { signal }) => new Promise((resolve,reject) => {
  signal.throwIfAborted();
  const timer = setTimeout(() => { signal.removeEventListener("abort",stop); resolve(); },ms);
  const stop = () => { clearTimeout(timer); reject(signal.reason); };
  signal.addEventListener("abort",stop,{once:true});
});
const MAX_IMAGE = 32 * 1024 * 1024;
const imageUrl = (value) => {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && (url.hostname.endsWith(".googleusercontent.com") || url.hostname.endsWith(".ggpht.com"));
  } catch { return false; }
};

// Run in gemini.google.com's own page, with the page's session: the requests go out exactly as
// the app's own. Fixed code; only the call's data (JSON) comes from TypeR.
const pageCall = async (call, signal) => {
  const timeout = (ms) => signal ? AbortSignal.any([signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms);
  if (location.origin !== "https://gemini.google.com") return { error: "origin" };
  const wiz = window.WIZ_global_data || {};
  const token = typeof wiz.SNlM0e === "string" ? wiz.SNlM0e : "";
  const language = typeof wiz.TuX5cc === "string" && wiz.TuX5cc ? wiz.TuX5cc : "en";
  if (call.kind === "session") return { signedIn: Boolean(token), language };
  if (!token) return { error: "signedout" };
  if (call.kind === "upload") {
    const binary = atob(call.data);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const body = new FormData();
    body.append("file", new Blob([bytes], { type: call.mime }), call.name);
    const push = typeof wiz.qKIAYe === "string" && wiz.qKIAYe ? wiz.qKIAYe : call.push;
    const response = await fetch(call.url, { method: "POST", signal: timeout(90000), headers: { "Push-ID": push, "X-Tenant-Id": "bard-storage" }, body, credentials: "include" });
    return { status: response.status, text: await response.text() };
  }
  window.__typerRequest = (window.__typerRequest || Math.floor(10000 + Math.random() * 90000)) + 100000;
  const params = new URLSearchParams(Object.assign({}, call.params, { hl: language, _reqid: String(window.__typerRequest), rt: "c" }));
  if (typeof wiz.cfb2h === "string" && wiz.cfb2h) params.set("bl", wiz.cfb2h);
  if (typeof wiz.FdrFJe === "string" && wiz.FdrFJe) params.set("f.sid", wiz.FdrFJe);
  const body = new URLSearchParams(Object.assign({ at: token }, call.form));
  const response = await fetch(`${call.url}?${params}`, {
    method: "POST", credentials: "include", signal: timeout(call.timeout || 60000),
    headers: Object.assign({ "Content-Type": "application/x-www-form-urlencoded;charset=utf-8", "X-Same-Domain": "1" }, call.headers),
    body,
  });
  return { status: response.status, text: await response.text(), language };
};
const PAGE_CALL = `(${pageCall.toString()})`;

// These completed chat replies say the model did not perform the edit.
// Never repeat an incomplete response: it may already have cost a credit.
const missedEdit = (reply) => {
  if (!reply.done || reply.images.length) return false;
  const text = reply.text.replace(/[’]/g, "'").replace(/\s+/g, " ").trim();
  return /^I'm having a hard time fulfilling your request\. Can I help you with something else instead\s*\?$/i.test(text) ||
    /^Je ne peux pas vous aider à ce sujet, car je ne suis qu'un modèle de langage\.?$/i.test(text);
};
const requestPicture = async (call, options, signal, wait = sleep) => {
  // Only begin retries in the first six minutes. Allow an edit already
  // submitted to finish within its own timeout, even after this deadline.
  const retryUntil = Date.now() + 6 * 60 * 1000;
  let clarified = false;
  let retries = 0;
  for (let delay = 5000; ; delay = Math.min(60000, delay * 2)) {
    signal.throwIfAborted();
    const answer = await call({ kind: "post", timeout: 5 * 60 * 1000, ...protocol.generateRequest(options) }, signal);
    signal.throwIfAborted();
    if (answer.status === 401 || answer.status === 403) throw new GeminiError("googleauth", `Google HTTP ${answer.status}.`);
    if (answer.status === 429) throw new GeminiError("quota", "Google HTTP 429.");
    if (answer.status !== 200) throw new GeminiError("other", `Google HTTP ${answer.status}.`);
    const reply = protocol.readReply(answer.text);
    if (reply.error !== 1040) {
      if (reply.error) throw protocol.errorOf(reply.error);
      if (!clarified && missedEdit(reply) && Date.now() + 2000 < retryUntil) {
        clarified = true;
        options = { ...options, prompt: "Generate a single edited image from the attached PNG. Return only the resulting image.\n\n" + options.prompt };
        await wait(2000, undefined, { signal });
        continue;
      }
      return reply;
    }
    if (reply.images.length) return reply;
    if (++retries > 8 || Date.now() + delay >= retryUntil) throw protocol.errorOf(reply.error);
    await wait(delay, undefined, { signal });
    if (Date.now() >= retryUntil) throw protocol.errorOf(reply.error);
  }
};

const createService = ({ call, requestFetch, session, conversation }) => {
  const download = async (address, signal) => {
    signal = AbortSignal.any([signal, AbortSignal.timeout(90000)]);
    let url = address;
    for (let hop = 0; hop < 4; hop++) {
      if (!imageUrl(url)) throw new GeminiError("noimage", "Gemini sent an unexpected picture address.");
      const response = await requestFetch(url, { credentials: "include", redirect: "follow", signal, headers: { Referer: "https://gemini.google.com/" } });
      if (!response.ok) throw new GeminiError("noimage", `Google HTTP ${response.status} for the picture.`);
      if (Number(response.headers.get("content-length")) > MAX_IMAGE) throw new GeminiError("noimage", "The picture is too large.");
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.length > MAX_IMAGE) throw new GeminiError("noimage", "The picture is too large.");
      const png = bytesOf.png(bytes);
      const jpeg = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
      const webp = bytesOf.webp(bytes);
      if (png || jpeg || webp) return new Uint8Array(bytes);
      // The full size comes by way of addresses given as text
      const next = bytesOf.decode(bytes).trim();
      if (!/^https:\/\/\S+$/.test(next)) throw new GeminiError("noimage", "Gemini sent no picture.");
      url = next;
    }
    throw new GeminiError("noimage", "Gemini sent no picture.");
  };
  // Check before uploading or spending a credit. A transient empty list must
  // never select the default mode or poison the rest of the session.
  const listModels = async (signal) => {
    const answer = await call({ kind: "post", ...protocol.batchRequest(protocol.RPC.userStatus, "[]", conversation) }, signal);
    if (answer.status === 401 || answer.status === 403) throw new GeminiError("googleauth");
    if (answer.status !== 200) throw new GeminiError("network");
    const status = protocol.readRpc(answer.text, protocol.RPC.userStatus);
    if (!Array.isArray(status) || !Array.isArray(status[15])) throw new GeminiError("network");
    return protocol.readModels(status);
  };
  const generate = async (request, signal) => {
    if (!request || typeof request.prompt !== "string" || !request.prompt.trim() || request.prompt.length > 32000) throw new GeminiError("other", "Invalid prompt.");
    if (!(request.image instanceof Uint8Array) || request.image.length < 33 || request.image.length > MAX_IMAGE) throw new GeminiError("other", "Invalid image.");
    if (!["nano-banana", "nano-banana-pro"].includes(request.model)) throw new GeminiError("other", "Unknown model.");
    const { connected, language } = await session();
    if (!connected) throw new GeminiError("googleauth", "Sign in to Google in Generative Fill settings.");
    const model = request.model === "nano-banana-pro" ? protocol.pickModel(await listModels(signal), request.model) : null;
    signal.throwIfAborted();
    const uploaded = await call({ kind: "upload", url: protocol.UPLOAD, push: protocol.PUSH_ID, mime: "image/png", name: "page.png", data: bytesOf.base64(request.image) }, signal);
    const file = String(uploaded.text || "").trim();
    if (uploaded.status !== 200 || !file || file.length > 2048 || /\s/.test(file)) throw new GeminiError("other", `Google HTTP ${uploaded.status} for the upload.`);
    const chat = randomUUID().toUpperCase();
    const reply = await requestPicture(call, { prompt: request.prompt, file, fileName: "page.png", language, model, session: chat }, signal);
    const image = reply.images[0];
    if (!image) throw new GeminiError("noimage", reply.text ? reply.text.slice(0, 300) : "Gemini answered without a picture.");
    // At native size, prefer PNG to avoid another JPEG pass over the line art and screentones.
    // Some temporary chats have no separate "Download full size" link.
    const native = AbortSignal.any([signal, AbortSignal.timeout(180000)]);
    for (const png of [true, false]) {
      if (native.aborted) break;
      try {
        return { value: await download(protocol.nativeUrl(image.url, png), native) };
      } catch (error) {
        if (signal.aborted) throw error;
      }
    }
    if (!native.aborted && image.id && reply.cid && reply.rid && reply.rcid) {
      try {
        const full = await call({ kind: "post", ...protocol.fullSizeRequest({ ...reply, id: image.id }, chat) }, native);
        const url = full.status === 200 ? protocol.readFullSize(full.text) : null;
        if (url) return { value: await download(protocol.fullSizeUrl(url), native) };
      } catch (error) {
        if (signal.aborted) throw error;
      }
    }
    signal.throwIfAborted();
    // Keep an already paid-for edit even when only the preview is accessible.
    return { reduced: true, value: await download(protocol.pictureUrl(image.url, "s2048-rj"), signal) };
  };
  return { generate };
};
module.exports = { createService, requestPicture, imageUrl, pageCall, PAGE_CALL };
