// The Gemini app with the person's own Google account (Google AI Pro or Ultra included), in a
// session of its own. Signing in happens on Google's pages; the editor only hears whether the
// account is connected and gets back the pictures drawn, never cookies or tokens.
const { BrowserWindow, session } = require("electron");
const { randomUUID } = require("node:crypto");
const { setTimeout: sleep } = require("node:timers/promises");
const protocol = require("./gemini-protocol");

const { GeminiError } = protocol;
const HOME = "https://gemini.google.com/app";
const SIGN_IN = `https://accounts.google.com/ServiceLogin?continue=${encodeURIComponent(HOME)}`;
const PARTITION = "persist:typer-google-gemini";
const MAX_IMAGE = 32 * 1024 * 1024;
const PAUSE = 15 * 60 * 1000;
// Google's sign-in passes through its country domains and YouTube's to set its cookies
const authUrl = (value) => {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password) return false;
    const host = url.hostname;
    return host === "google.com" || host.endsWith(".google.com") || /^(?:accounts|www)\.google\.[a-z]{2,3}(?:\.[a-z]{2})?$/.test(host) || host === "accounts.youtube.com" || host === "gds.google.com";
  } catch { return false; }
};
const imageUrl = (value) => {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && (url.hostname.endsWith(".googleusercontent.com") || url.hostname.endsWith(".ggpht.com"));
  } catch { return false; }
};

// Run in gemini.google.com's own page, with the page's session: the requests go out exactly as
// the app's own. Fixed code; only the call's data (JSON) comes from TypeR.
const pageCall = async (call) => {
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
    const response = await fetch(call.url, { method: "POST", signal: AbortSignal.timeout(90000), headers: { "Push-ID": push, "X-Tenant-Id": "bard-storage" }, body, credentials: "include" });
    return { status: response.status, text: await response.text() };
  }
  window.__typerRequest = (window.__typerRequest || Math.floor(10000 + Math.random() * 90000)) + 100000;
  const params = new URLSearchParams(Object.assign({}, call.params, { hl: language, _reqid: String(window.__typerRequest), rt: "c" }));
  if (typeof wiz.cfb2h === "string" && wiz.cfb2h) params.set("bl", wiz.cfb2h);
  if (typeof wiz.FdrFJe === "string" && wiz.FdrFJe) params.set("f.sid", wiz.FdrFJe);
  const body = new URLSearchParams(Object.assign({ at: token }, call.form));
  const response = await fetch(`${call.url}?${params}`, {
    method: "POST", credentials: "include", signal: AbortSignal.timeout(call.timeout || 60000),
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

const createGeminiWeb = ({ changed = () => {}, parent = () => null } = {}) => {
  let googleSession = null;
  let login = null;
  let connected = false;
  let language = "en";
  let connecting = null;
  let timer = null;
  let reading = false;
  let restored = false;
  let shuttingDown = false;
  let epoch = 0;
  let pause = { until: 0, kind: "", message: "" };
  const conversation = randomUUID().toUpperCase();
  const popups = new Set();
  const jobs = new Map();
  const state = () => ({ connected, connecting: Boolean(connecting) });
  const announce = () => changed(state());
  // As for Firefly: the window belongs to the editor's only while it is shown, or Windows shows
  // it again, blank, when the editor is maximized
  const reveal = (window) => {
    const owner = parent();
    if (owner && !owner.isDestroyed()) window.setParentWindow(owner);
    window.show();
    window.focus();
  };
  const conceal = (window) => {
    window.hide();
    window.setParentWindow(null);
  };
  const google = () => {
    if (googleSession) return googleSession;
    googleSession = session.fromPartition(PARTITION);
    // The window keeps the app's own user agent: Google refuses to sign in a window claiming to be
    // Chrome, its other signals saying otherwise
    googleSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    googleSession.setPermissionCheckHandler(() => false);
    googleSession.on("will-download", (event) => event.preventDefault());
    return googleSession;
  };
  const onGemini = () => {
    if (!login || login.isDestroyed()) return false;
    try { return new URL(login.webContents.getURL()).origin === "https://gemini.google.com"; } catch { return false; }
  };
  // `signal` stops waiting; what Google is already drawing is let go
  const call = async (request, signal = null) => {
    if (!onGemini()) throw new GeminiError("googleauth", "Sign in to Google in Generative Fill settings.");
    signal?.throwIfAborted();
    const asked = login.webContents.executeJavaScript(`${PAGE_CALL}(${JSON.stringify(request)})`);
    let abort;
    const answer = signal ? await Promise.race([asked, new Promise((_resolve, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
    })]).finally(() => signal.removeEventListener("abort", abort)) : await asked;
    if (answer?.error === "signedout" || answer?.error === "origin") throw new GeminiError("googleauth", "Sign in to Google in Generative Fill settings.");
    return answer || {};
  };
  const readSession = async () => {
    if (reading || !onGemini() || login.webContents.isLoading()) return;
    const window = login;
    const version = epoch;
    reading = true;
    try {
      const result = await call({ kind: "session" });
      if (window !== login || version !== epoch || shuttingDown) return;
      if (result.language) language = result.language;
      const was = connected;
      connected = Boolean(result.signedIn);
      if (connected && connecting) {
        for (const popup of popups) if (!popup.isDestroyed()) popup.close();
        const resolve = connecting.resolve;
        clearTimeout(connecting.timeout);
        connecting = null;
        conceal(login);
        resolve({ ok: true, ...state() });
        announce();
      } else if (was !== connected) announce();
    } catch { /* The page may be between two sign-in steps */ }
    finally { reading = false; }
  };
  const secure = (page) => {
    page.on("before-input-event", (event, input) => {
      if (input.type !== "keyDown" || input.alt || input.shift) return;
      if (input.key === "F5" || ((input.control || input.meta) && input.key.toLowerCase() === "r")) {
        event.preventDefault();
        page.reload();
      }
    });
    page.on("will-navigate", (event, url) => { if (!authUrl(url)) event.preventDefault(); });
    page.on("will-redirect", (event, url) => { if (!authUrl(url)) event.preventDefault(); });
    page.setWindowOpenHandler(({ url }) => ({ action: authUrl(url) ? "allow" : "deny", overrideBrowserWindowOptions: {
      width: 520, height: 720, autoHideMenuBar: true,
      webPreferences: { partition: PARTITION, nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true },
    } }));
    page.on("did-create-window", (child) => {
      popups.add(child);
      child.on("closed", () => { popups.delete(child); void readSession(); });
      secure(child.webContents);
    });
  };
  const open = (address = HOME) => {
    if (login && !login.isDestroyed()) return login;
    google();
    login = new BrowserWindow({
      width: 520, height: 720, show: false, title: "Google", autoHideMenuBar: true,
      webPreferences: { partition: PARTITION, nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true },
    });
    secure(login.webContents);
    login.webContents.on("did-finish-load", () => { void readSession(); });
    login.on("close", (event) => {
      if (shuttingDown) return;
      event.preventDefault();
      conceal(login);
      if (connecting) {
        const resolve = connecting.resolve;
        clearTimeout(connecting.timeout);
        connecting = null;
        resolve({ ok: false, kind: "cancelled", ...state() });
        announce();
      }
    });
    // The page renews Google's cookies by itself; a check now and then notices a sign-out
    timer = setInterval(() => { void readSession(); }, connecting ? 2000 : 60000);
    timer.unref();
    login.loadURL(address).catch(() => {});
    return login;
  };
  const disposeWindow = () => {
    clearInterval(timer);
    timer = null;
    for (const popup of popups) if (!popup.isDestroyed()) popup.destroy();
    popups.clear();
    if (login && !login.isDestroyed()) login.destroy();
    login = null;
  };
  // A picture Google keeps for the account: its own session fetches it, by its cookies
  const download = async (address, signal) => {
    signal = AbortSignal.any([signal, AbortSignal.timeout(90000)]);
    let url = address;
    for (let hop = 0; hop < 4; hop++) {
      if (!imageUrl(url)) throw new GeminiError("noimage", "Gemini sent an unexpected picture address.");
      const response = await google().fetch(url, { credentials: "include", redirect: "follow", signal, headers: { Referer: "https://gemini.google.com/" } });
      if (!response.ok) throw new GeminiError("noimage", `Google HTTP ${response.status} for the picture.`);
      if (Number(response.headers.get("content-length")) > MAX_IMAGE) throw new GeminiError("noimage", "The picture is too large.");
      const bytes = Buffer.from(await response.arrayBuffer());
      if (bytes.length > MAX_IMAGE) throw new GeminiError("noimage", "The picture is too large.");
      const png = bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
      const jpeg = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
      const webp = bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP";
      if (png || jpeg || webp) return new Uint8Array(bytes);
      // The full size comes by way of addresses given as text
      const next = bytes.toString("utf8").trim();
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
    await readSession();
    if (!connected) throw new GeminiError("googleauth", "Sign in to Google in Generative Fill settings.");
    const model = request.model === "nano-banana-pro" ? protocol.pickModel(await listModels(signal), request.model) : null;
    signal.throwIfAborted();
    const uploaded = await call({ kind: "upload", url: protocol.UPLOAD, push: protocol.PUSH_ID, mime: "image/png", name: "page.png", data: Buffer.from(request.image).toString("base64") }, signal);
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
  const api = {
    async status() {
      // An account already signed in comes back without a window shown; a fresh install loads
      // nothing from Google until Connect is chosen
      if (!restored) {
        restored = true;
        const version = epoch;
        const cookies = await google().cookies.get({});
        const signedIn = cookies.some((cookie) => /(?:^|\.)google\.com$/.test(cookie.domain.replace(/^\./, "")) && /^__Secure-[13]PSID$/.test(cookie.name));
        if (version === epoch && !shuttingDown && signedIn) open();
      }
      await readSession();
      return state();
    },
    connect() {
      if (connecting) { reveal(open()); return connecting.promise; }
      const fresh = !login || login.isDestroyed();
      const window = open(fresh ? SIGN_IN : HOME);
      if (!fresh && !onGemini()) window.loadURL(SIGN_IN).catch(() => {});
      let resolve;
      const promise = new Promise((done) => { resolve = done; });
      const timeout = setTimeout(() => {
        connecting = null;
        resolve({ ok: false, kind: "googleauth", ...state() });
        announce();
      }, 5 * 60 * 1000);
      connecting = { promise, resolve, timeout };
      clearInterval(timer);
      timer = setInterval(() => { void readSession(); }, 2000);
      timer.unref();
      reveal(window);
      announce();
      void readSession();
      return promise.finally(() => {
        clearInterval(timer);
        timer = setInterval(() => { void readSession(); }, 60000);
        timer.unref();
      });
    },
    // What is left of the account's limits, as the app's usage page says it
    async usage() {
      await readSession();
      if (!connected) return { status: "signedout" };
      const version = epoch;
      try {
        const answer = await call({ kind: "post", ...protocol.usageRequest(conversation) });
        const usage = answer.status === 200 ? protocol.readUsage(answer.text) : null;
        if (version !== epoch || !connected) return { status: "signedout" };
        return usage ? { status: "ready", ...usage, updatedAt: Date.now() } : { status: "unavailable" };
      } catch { return { status: "unavailable" }; }
    },
    async disconnect() {
      epoch += 1;
      for (const controller of jobs.values()) controller.abort();
      if (connecting) { clearTimeout(connecting.timeout); connecting.resolve({ ok: false, kind: "cancelled" }); connecting = null; }
      disposeWindow();
      connected = false;
      restored = true;
      if (googleSession) {
        await googleSession.clearStorageData();
        await googleSession.clearCache();
        await googleSession.closeAllConnections();
      }
      announce();
      return state();
    },
    async generate(id, request) {
      // Enforce the limit advertised in preload even for calls outside the editor queue.
      if (typeof id !== "string" || !/^gemini-\d+$/.test(id) || jobs.has(id) || jobs.size >= 2) return { ok: false, kind: "busy", message: "Gemini is busy with another picture." };
      // Once Google has slowed this account down or said its limit is reached, nothing more is
      // asked for a while: the other areas of a batch fail at once instead of insisting
      if (Date.now() < pause.until) return { ok: false, kind: pause.kind, message: `${pause.message} TypeR waits ${Math.ceil((pause.until - Date.now()) / 60000)} min before asking again.` };
      const controller = new AbortController();
      jobs.set(id, controller);
      try { return { ok: true, ...await generate(request, controller.signal) }; }
      catch (error) {
        if (controller.signal.aborted) return { ok: false, kind: "cancelled", message: "Cancelled." };
        if (error.kind === "quota" || error.kind === "blocked") pause = { until: Date.now() + PAUSE, kind: error.kind, message: error.message };
        if (error.kind === "googleauth") {
          connected = false;
          if (jobs.size === 1 && login && !login.isDestroyed()) login.webContents.loadURL(HOME).catch(() => {});
          announce();
        }
        return { ok: false, kind: error.kind || "network", message: error instanceof GeminiError ? error.message : "The Gemini app could not be reached." };
      } finally { jobs.delete(id); }
    },
    cancel(id) { jobs.get(id)?.abort(); },
    close() {
      epoch += 1;
      shuttingDown = true;
      for (const controller of jobs.values()) controller.abort();
      if (connecting) { clearTimeout(connecting.timeout); connecting.resolve({ ok: false, kind: "cancelled" }); connecting = null; }
      disposeWindow();
      connected = false;
    },
  };
  return api;
};

module.exports = { createGeminiWeb, requestPicture, PAGE_CALL, authUrl, imageUrl };
