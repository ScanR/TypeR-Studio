// The Gemini app with the person's own Google account (Google AI Pro or Ultra included), in a
// session of its own. Signing in happens on Google's pages; the editor only hears whether the
// account is connected and gets back the pictures drawn, never cookies or tokens.
const { BrowserWindow, session } = require("electron");
const { randomUUID } = require("node:crypto");
const protocol = require("./gemini-protocol");

const { GeminiError } = protocol;
const HOME = "https://gemini.google.com/app";
const SIGN_IN = `https://accounts.google.com/ServiceLogin?continue=${encodeURIComponent(HOME)}`;
const PARTITION = "persist:typer-google-gemini";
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
const { createService, requestPicture, imageUrl, PAGE_CALL } = require("./gemini-core");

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
  const { generate } = createService({
    call, conversation, requestFetch: (...args) => google().fetch(...args),
    session: async () => { await readSession(); return { connected, language }; },
  });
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
