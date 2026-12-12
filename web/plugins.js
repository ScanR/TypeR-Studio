// The plugins: what the community adds to TypeR Studio. A plugin is a folder: a manifest.json
// that names it, a main.js that runs with `typer` in scope, and whatever else it needs
// (other scripts, images, translations in locales/<language>.json). It runs in the page, as
// free as TypeR Studio's own code. `typer` is what TypeR Studio promises to keep working from
// one version to the next (plugins/api.md says what is in it); `typer.internals` is the rest,
// without that promise.
//
// Where a plugin comes from:
//   - the hub (Plugins > Browse Plugins…), where each one is read by a person before it is
//     listed: installed after review, kept up to date at each start, and turned off
//     everywhere if the hub takes it down (see "the hub" below);
//   - a .typerplugin file, the folder zipped, that someone shared: asked about first, as
//     nobody reviewed it;
//   - a folder on this computer, for whoever is writing it: read again each time one of its
//     files is saved.
//
// A plugin is kept whole in IndexedDB ("typer-web-plugins"), so it works offline, in the
// browser and in the desktop app alike. What it keeps for itself (typer.storage) is in
// localStorage, under its id.
//
// What a plugin adds (a command, a style sheet, a listener) is taken back when it stops: a
// plugin is turned off, removed or loaded again without the page being reloaded.
//
// Changing `typer`: plugins/api.md is its contract with the plugins' authors, changed in the
// same commit, with an example, and scripts/test-plugins.js checks it. So are api.fr.md, its
// French version, and typer.d.ts, the same for the editors that complete code. Whatever `typer` adds
// for a plugin is undone through the plugin's `cleanups`; whatever a plugin gives to be called
// later is called through `guarded`, so that its errors are told and stop nothing else.
//
// manifest.json: { id, name, version, author, description, category, license, api, main, network }
//   id       lowercase letters, digits and dashes: what the plugin is known by, for good
//   version  "1.0.0"
//   category, license   for the hub: its shelf there (CATEGORIES below), and "MIT"
//   api      the version of `typer` it was written for (API below); a plugin written for a
//            later one isn't loaded
//   main     its first script, "main.js" unless said
//   network  the sites it talks to, shown before it is installed
(function () {
  "use strict";

  const App = window.TypeRApp;
  const PS = window.TypeRPhotoshop;
  const Kit = window.TypeRKit;
  const Fonts = window.TypeRFonts;
  // The touch interface and the phone app have no Plugins menu; a page still in a browser's
  // cache may have an app.js from before the plugins
  if (!App || !App.plugins || !App.MENUS.some(([name]) => name === "Plugins")) return;

  const { T, fill } = App;
  const { lang } = App.plugins;
  const API = 1;
  const DATA = "typer.plugins.data.";
  const AUTHOR = "typer.plugins.author";
  // The plugin whose first lines are running: still there at the next start, it never came
  // back from them, and stays off
  const STARTING = "typer.plugins.starting";
  const DEVELOPER = "typer.plugins.developer";
  const developer = () => read(DEVELOPER) === "1";
  const MAX_FILES = 400;
  const MAX_BYTES = 64 * 1024 * 1024;
  const WATCH_EVERY = 1500;
  const ID = /^[a-z0-9][a-z0-9-]{1,48}[a-z0-9]$/;
  const VERSION = /^\d+\.\d+\.\d+$/;
  // What a Mac or a text editor leaves in a folder
  const SKIPPED = /(^|\/)(\.[^/]*|__MACOSX|node_modules|Thumbs\.db)(\/|$)/;

  const read = (key) => {
    try {
      return window.localStorage.getItem(key);
    } catch (error) {
      return null;
    }
  };
  const write = (key, value) => {
    try {
      if (value === null) window.localStorage.removeItem(key);
      else window.localStorage.setItem(key, value);
      return true;
    } catch (error) {
      console.warn("TypeR plugins: could not keep", key, error);
      return false;
    }
  };

  /* ------------------------------- what is kept ------------------------------ */

  let opening = null;
  const openDb = () => {
    if (!opening) {
      opening = new Promise((done, fail) => {
        const request = indexedDB.open("typer-web-plugins", 1);
        request.onupgradeneeded = () => request.result.createObjectStore("plugins", { keyPath: "id" });
        request.onsuccess = () => done(request.result);
        request.onerror = () => fail(request.error);
      });
    }
    return opening;
  };
  const inStore = async (mode, act) => {
    const db = await openDb();
    return new Promise((done, fail) => {
      const tx = db.transaction("plugins", mode);
      const request = act(tx.objectStore("plugins"));
      tx.oncomplete = () => done(request && request.result);
      tx.onabort = () => fail(tx.error);
      tx.onerror = () => fail(tx.error);
    });
  };
  // { id, manifest, files: { path: Blob }, source: "file" | "folder", enabled, failed, handle }
  const records = new Map();
  const keep = (record) => inStore("readwrite", (store) => store.put(record)).catch((error) => {
    console.warn("TypeR plugins: could not keep", record.id, error);
    App.toast(T("This plugin can't be kept on this device: it will be gone when the page closes."), true);
  });
  const forget = (id) => inStore("readwrite", (store) => store.delete(id)).catch((error) => console.warn("TypeR plugins: could not remove", id, error));

  /* ------------------------------- the manifest ------------------------------ */

  const problem = (text, values) => new Error(values ? fill(text, values) : text);
  const readManifest = (text) => {
    let given;
    try {
      given = JSON.parse(text);
    } catch (error) {
      throw problem(T("Its manifest.json can't be read: {error}"), { error: error.message });
    }
    if (!given || typeof given !== "object" || Array.isArray(given)) throw problem(T("Its manifest.json can't be read: {error}"), { error: "not an object" });
    const need = (key, test, example) => {
      if (typeof given[key] !== "string" || !test(given[key].trim())) throw problem(T("Its manifest.json needs \"{key}\", such as {example}."), { key, example });
      return given[key].trim();
    };
    const manifest = {
      id: need("id", (value) => ID.test(value), "\"my-plugin\""),
      name: need("name", (value) => value.length > 0 && value.length <= 60, "\"My Plugin\""),
      version: need("version", (value) => VERSION.test(value), "\"1.0.0\""),
      author: typeof given.author === "string" ? given.author.trim().slice(0, 60) : "",
      description: typeof given.description === "string" ? given.description.trim().slice(0, 300) : "",
      category: typeof given.category === "string" ? given.category.trim().slice(0, 20) : "",
      license: typeof given.license === "string" ? given.license.trim().slice(0, 40) : "",
      api: Number.isInteger(given.api) && given.api > 0 ? given.api : 1,
      main: typeof given.main === "string" && given.main.trim() ? given.main.trim().replace(/^\.?\//, "") : "main.js",
      network: Array.isArray(given.network) ? given.network.filter((site) => typeof site === "string" && site.trim()).map((site) => site.trim()) : [],
    };
    if (manifest.api > API) throw problem(T("It was written for a newer TypeR Studio. Update TypeR Studio first."));
    return manifest;
  };
  // A folder's files as a plugin: the manifest read, the main script there. `files` is
  // { path: Blob }, the paths from the folder that holds manifest.json.
  const asPlugin = async (files) => {
    if (!files["manifest.json"]) throw problem(T("It has no manifest.json."));
    const manifest = readManifest(await files["manifest.json"].text());
    if (!files[manifest.main]) throw problem(T("{file} is missing."), { file: manifest.main });
    return { manifest, files };
  };
  // An archive's files, from the folder that holds manifest.json: zipping a folder puts its
  // name in front of everything
  const readArchive = async (file) => {
    const zip = Kit.zipEntries(await file.arrayBuffer());
    const entries = zip.entries.filter((entry) => !SKIPPED.test(entry.name));
    if (entries.length > MAX_FILES || entries.reduce((sum, entry) => sum + entry.size, 0) > MAX_BYTES) throw problem(T("This folder is too large for a plugin."));
    const manifest = entries.map((entry) => entry.name).filter((name) => /(^|\/)manifest\.json$/.test(name)).sort((a, b) => a.length - b.length)[0];
    if (manifest === undefined) throw problem(T("It has no manifest.json."));
    const root = manifest.slice(0, manifest.length - "manifest.json".length);
    const files = {};
    for (const entry of entries) {
      if (!entry.name.startsWith(root)) continue;
      files[entry.name.slice(root.length)] = new Blob([await zip.read(entry)], { type: typeOf(entry.name) });
    }
    return asPlugin(sized(files));
  };
  const TYPES = { js: "text/javascript", json: "application/json", css: "text/css", html: "text/html", md: "text/markdown", txt: "text/plain", svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", woff2: "font/woff2", woff: "font/woff", ttf: "font/ttf", otf: "font/otf", wasm: "application/wasm", mp4: "video/mp4" };
  const typeOf = (name) => TYPES[name.slice(name.lastIndexOf(".") + 1).toLowerCase()] || "application/octet-stream";
  const sized = (files) => {
    const paths = Object.keys(files);
    if (paths.length > MAX_FILES || paths.reduce((total, path) => total + files[path].size, 0) > MAX_BYTES) throw problem(T("This folder is too large for a plugin."));
    return files;
  };

  /* ------------------------------- a folder ------------------------------ */

  // A folder's files and what tells one save from the next, by its handle (Chrome, Edge and
  // the desktop app)
  const readHandle = async (handle) => {
    const files = {};
    const stamp = [];
    const walk = async (dir, prefix) => {
      for await (const [name, entry] of dir.entries()) {
        const path = prefix + name;
        if (SKIPPED.test(path)) continue;
        if (entry.kind === "directory") await walk(entry, `${path}/`);
        else {
          const file = await entry.getFile();
          files[path] = new Blob([file], { type: typeOf(name) });
          stamp.push(`${path}:${file.lastModified}:${file.size}`);
          if (stamp.length > MAX_FILES) throw problem(T("This folder is too large for a plugin."));
        }
      }
    };
    await walk(handle, "");
    return { files: sized(files), stamp: stamp.sort().join("|") };
  };
  const stampOf = async (handle) => {
    const stamp = [];
    const walk = async (dir, prefix) => {
      for await (const [name, entry] of dir.entries()) {
        const path = prefix + name;
        if (SKIPPED.test(path)) continue;
        if (entry.kind === "directory") await walk(entry, `${path}/`);
        else {
          const file = await entry.getFile();
          stamp.push(`${path}:${file.lastModified}:${file.size}`);
          if (stamp.length > MAX_FILES) return;
        }
      }
    };
    await walk(handle, "");
    return stamp.sort().join("|");
  };
  const allowed = async (handle, ask) => {
    try {
      if ((await handle.queryPermission({ mode: "read" })) === "granted") return true;
      return ask ? (await handle.requestPermission({ mode: "read" })) === "granted" : false;
    } catch (error) {
      return false;
    }
  };

  /* ------------------------------- a plugin running ------------------------------ */

  // id → { record, manifest, strings, cleanups, commands, urls, error }
  const live = new Map();
  const nameOf = (plugin) => (plugin.strings && plugin.strings[plugin.manifest.name]) || plugin.manifest.name;
  // Where in the plugin an error came from, by the name its scripts run under
  const placeOf = (plugin, error) => {
    const found = error && typeof error.stack === "string" && error.stack.match(new RegExp(`typer-plugin:///${plugin.manifest.id}/([^\\s:)]+):(\\d+)`));
    return found ? `${found[1]}:${found[2]}` : "";
  };
  const LOG = "typer.plugins.log.";
  const logOf = (id) => {
    try {
      const rows = JSON.parse(read(LOG + id));
      return Array.isArray(rows) ? rows : [];
    } catch {
      return [];
    }
  };
  const logError = (record, message) => {
    const clean = String(message).replace(/(https?:\/\/[^?\s]+)\?\S+/gi, "$1").replace(/((?:api[_-]?key|token|password|bearer)[:= ]+)\S+/gi, "$1…").slice(0, 500);
    const line = new Date().toISOString() + "  v" + record.manifest.version + "  " + clean;
    write(LOG + record.id, JSON.stringify([line, ...logOf(record.id)].slice(0, 20)));
  };
  const report = (plugin, error) => {
    const place = error && error.place ? error.place : placeOf(plugin, error);
    const message = `${(error && error.message) || error}${place ? ` (${place})` : ""}`;
    plugin.error = message;
    logError(plugin.record, message);
    console.error(`TypeR plugin "${plugin.manifest.id}":`, error);
    App.toast(fill(T("{plugin}: {error}"), { plugin: nameOf(plugin), error: message }), true);
    return message;
  };
  // What a plugin gave to be called later, called without its errors stopping anything else
  const guarded = (plugin, act) => (...values) => {
    try {
      const result = act(...values);
      if (result && typeof result.then === "function") return result.catch((error) => { report(plugin, error); });
      return result;
    } catch (error) {
      report(plugin, error);
      return undefined;
    }
  };

  // "ctrl+shift+k", "Cmd+Shift+K": the way the shortcuts are written here, Alt+Shift+Cmd+K.
  // Cmd is the Mac's ⌘ and Ctrl everywhere else.
  const keysOf = (keys) => {
    if (typeof keys !== "string" || !keys.trim()) return "";
    const parts = keys.split("+").map((part) => part.trim()).filter(Boolean);
    let key = keys.trim().endsWith("+") ? "+" : parts.pop();
    if (!key) return "";
    const held = new Set(parts.map((part) => part.toLowerCase()));
    if (key.length === 1) key = key.toUpperCase();
    else key = key.charAt(0).toUpperCase() + key.slice(1);
    const out = [];
    if (held.has("alt") || held.has("option") || held.has("opt")) out.push("Alt");
    if (held.has("shift")) out.push("Shift");
    if (["cmd", "ctrl", "command", "control", "meta", "mod"].some((name) => held.has(name))) out.push("Cmd");
    out.push(key);
    return out.join("+");
  };
  const WHEN = {
    document: () => Boolean(PS.app.doc),
    layer: () => Boolean(PS.app.doc) && PS.app.doc.state.activeIds.length > 0,
    text: () => Boolean(PS.app.doc) && PS.app.doc.state.layers.some((layer) => layer.kind === "text" && PS.app.doc.state.activeIds.includes(layer.id)),
    selection: () => Boolean(PS.app.doc) && Boolean(PS.app.doc.state.selection),
  };
  const menuNames = () => App.MENUS.map(([name]) => name).filter((name) => name !== "TypeR");

  // If two operations on the same plugin overlap we cannot attribute their
  // asynchronous continuations reliably. Keep individual undo steps in that case.
  const beginHistory = (plugin, doc, name) => {
    const from = doc && doc.history[doc.historyIndex];
    const owner = {};
    plugin.edits.add(owner);
    if (plugin.edits.size > 1) plugin.edits.forEach((edit) => { edit.overlap = true; });
    return () => {
      plugin.edits.delete(owner);
      if (!owner.overlap && from && PS.app.docs.includes(doc)) PS.ops.groupHistory(doc, from.id, name, owner);
    };
  };
  const runCommand = (plugin, command) => {
    const settle = beginHistory(plugin, PS.app.doc, command.item.label);
    let result;
    try {
      result = command.run();
    } catch (error) {
      settle();
      report(plugin, error);
      return undefined;
    }
    if (result && typeof result.then === "function") return result.then(settle, (error) => { settle(); report(plugin, error); });
    settle();
    return undefined;
  };

  /* ------------------------------- the pages, as a plugin sees them ------------------------------ */

  // A page and its layers, each an object that stays the same from one call to the next and
  // always says what is there now. Reading works on any open page; changing, on the one in
  // front, each change a step of the history as if the user had made it.
  const KINDS = { raster: "pixels", text: "text", group: "group" };
  const rectOf = (box) => ({ left: box.left, top: box.top, width: box.right - box.left, height: box.bottom - box.top });
  const hexOf = (color) => `#${["red", "green", "blue"].map((part) => Math.max(0, Math.min(255, Math.round((color && color[part]) || 0))).toString(16).padStart(2, "0")).join("")}`;
  const colorOf = (value) => {
    const found = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(value).trim());
    if (!found) throw new Error(`a colour is written "#rrggbb": ${value}`);
    const digits = found[1].length === 3 ? found[1].split("").map((digit) => digit + digit).join("") : found[1];
    return { red: parseInt(digits.slice(0, 2), 16), green: parseInt(digits.slice(2, 4), 16), blue: parseInt(digits.slice(4, 6), 16) };
  };
  // A picture a plugin gives, as the canvas a layer holds
  const canvasOf = (image) => {
    const width = image && (image.naturalWidth || image.width);
    const height = image && (image.naturalHeight || image.height);
    if (!width || !height) throw new Error("an image is needed: an ImageData, a canvas, an ImageBitmap or an <img>");
    const canvas = PS.newCanvas(width, height);
    const ctx = canvas.getContext("2d");
    if (typeof ImageData !== "undefined" && image instanceof ImageData) ctx.putImageData(image, 0, 0);
    else ctx.drawImage(image, 0, 0);
    return canvas;
  };
  // A layer's picture as the pixels a plugin reads: null for a layer with nothing on it
  const pixelsOf = (visual) => {
    if (!visual || !visual.canvas || !visual.canvas.width || !visual.canvas.height) return null;
    return { image: visual.canvas.getContext("2d").getImageData(0, 0, visual.canvas.width, visual.canvas.height), left: Math.round(visual.x), top: Math.round(visual.y) };
  };
  const inFront = (doc) => {
    if (PS.app.doc !== doc) throw new Error(`"${doc.name}" is not the page in front: only that one can be changed`);
  };
  const refused = (result, what) => {
    if (result && result.error) throw new Error(result.error === "locked" ? `${what}: the layer is locked` : `${what}: ${result.error}`);
  };
  const ALIGNS = ["left", "center", "right", "justifyLeft", "justifyCenter", "justifyRight", "justifyAll"];
  const layerFace = (plugin, doc, id) => {
    const { layerFaces, ops } = plugin;
    if (!layerFaces.has(doc)) layerFaces.set(doc, new Map());
    const known = layerFaces.get(doc);
    if (known.has(id)) return known.get(id);
    const find = () => doc.state.layers.find((layer) => layer.id === id) || null;
    const need = () => {
      const layer = find();
      if (!layer) throw new Error("this layer is no longer on the page");
      return layer;
    };
    const textOnly = (layer, what) => {
      if (layer.kind !== "text") throw new Error(`${what} is a text layer's: "${layer.name}" is not one`);
    };
    const face = Object.freeze({
      id,
      get exists() { return Boolean(find()); },
      get name() { return need().name; },
      get kind() { return KINDS[need().kind] || need().kind; },
      get visible() { return need().visible !== false; },
      // 0 to 100, as the Layers panel shows it
      get opacity() { return Math.round((need().opacity === undefined ? 1 : need().opacity) * 100); },
      get blend() { return need().blend || "normal"; },
      get locked() { return Boolean(need().locked); },
      // The group it is in, or null
      get parent() { return need().group ? layerFace(plugin, doc, need().group) : null; },
      // Where it is on the page: { left, top, width, height }
      get bounds() { return rectOf(PS.boxOf(need(), doc)); },
      // A text layer's text, its lines apart by "\n"; null for another layer
      get text() {
        const layer = need();
        return layer.kind === "text" ? String(layer.params.layerText.textKey || "").replace(/\r\n?/g, "\n") : null;
      },
      // A text layer's style, as its first letter has it; null for another layer
      get style() {
        const layer = need();
        if (layer.kind !== "text") return null;
        const lt = layer.params.layerText;
        const style = (lt.textStyleRange && lt.textStyleRange[0] && lt.textStyleRange[0].textStyle) || {};
        const paragraph = (lt.paragraphStyleRange && lt.paragraphStyleRange[0] && lt.paragraphStyleRange[0].paragraphStyle) || {};
        return {
          font: style.fontPostScriptName || "",
          family: style.fontName || "",
          size: style.impliedFontSize || style.size || 0,
          color: hexOf(style.color),
          tracking: style.tracking || 0,
          leading: style.autoLeading === false ? style.impliedLeading || style.leading || null : null,
          align: paragraph.alignment || "left",
        };
      },
      // The layer's own pixels: { image (an ImageData), left, top }, or null when it is empty.
      // A text layer or a group gives what it looks like.
      pixels() {
        const layer = need();
        if (layer.kind === "group") return pixelsOf(PS.groupVisual(layer, doc));
        return pixelsOf(PS.visualOf(layer.kind === "raster" ? Object.assign({}, layer, { mask: null, vectorMask: null }) : layer, doc));
      },
      // New pixels in place of the layer's: an ImageData, a canvas, an ImageBitmap or an <img>,
      // its top left corner at (left, top) of the page
      setPixels(image, where) {
        const layer = need();
        inFront(doc);
        if (layer.kind !== "raster") throw new Error(`setPixels is a pixel layer's: "${layer.name}" is not one`);
        refused(ops.setLayerPixels(id, canvasOf(image), Math.round((where && where.left) || 0), Math.round((where && where.top) || 0)), "setPixels");
      },
      // { name, visible, opacity, blend }, and for a text layer { text, size, color, tracking,
      // leading, align }
      set(changes) {
        const layer = need();
        inFront(doc);
        const given = changes || {};
        const props = {};
        if (given.name !== undefined) props.name = String(given.name);
        if (given.visible !== undefined) props.visible = Boolean(given.visible);
        if (given.opacity !== undefined) props.opacity = Math.max(0, Math.min(100, Number(given.opacity) || 0)) / 100;
        if (given.blend !== undefined) props.blend = String(given.blend);
        if (Object.keys(props).length) ops.setLayerProps(id, props, Object.keys(props).length === 1 && props.name !== undefined ? "Rename Layer" : "Layer Properties");
        const patch = {};
        if (given.size !== undefined) {
          if (!(Number(given.size) > 0)) throw new Error("set: size is a number of points above 0");
          patch.size = Number(given.size);
        }
        if (given.color !== undefined) patch.color = colorOf(given.color);
        if (given.tracking !== undefined) patch.tracking = Number(given.tracking) || 0;
        if (given.leading !== undefined) {
          if (given.leading === null || given.leading === "auto") patch.autoLeading = true;
          else Object.assign(patch, { autoLeading: false, leading: Number(given.leading) });
        }
        if (given.align !== undefined && !ALIGNS.includes(given.align)) throw new Error(`set: align is one of ${ALIGNS.join(", ")}`);
        const styled = Object.keys(patch).length > 0 || given.align !== undefined;
        if (given.text !== undefined || styled) textOnly(layer, "set({ text, size, color, tracking, leading, align })");
        if (given.text !== undefined) ops.setText(id, String(given.text));
        if (styled) ops.setTextStyle([id], Object.keys(patch).length ? patch : null, given.align !== undefined ? { alignment: given.align } : null);
      },
      // The layer chosen in the Layers panel, alone or (add: true) with those that are
      select(options) {
        need();
        inFront(doc);
        if (options && options.add) {
          if (!doc.state.activeIds.includes(id)) ops.chooseLayers(doc.state.activeIds.concat([id]));
        } else ops.chooseLayers([id]);
        PS.announce("history");
      },
      // A text's font, by its id as typer.fonts.list() gives it. It waits for the font to be
      // ready to draw: false when TypeR Studio doesn't have that font.
      async setFont(font) {
        textOnly(need(), "setFont");
        const known = Fonts.list().find((one) => one.postScriptName === font);
        if (!known || (await Fonts.ensure(known.postScriptName)) === false) return false;
        need();
        inFront(doc);
        ops.setTextStyle([id], { fontPostScriptName: known.postScriptName, fontName: known.family, fontStyleName: known.style }, null);
        return true;
      },
      move(dx, dy) {
        need();
        inFront(doc);
        ops.moveLayers([id], Math.round(Number(dx) || 0), Math.round(Number(dy) || 0));
      },
      // Gone, with what it holds when it is a group
      remove() {
        need();
        inFront(doc);
        const chosen = doc.state.activeIds.filter((other) => other !== id);
        ops.chooseLayers([id]);
        ops.deleteLayers();
        if (find()) throw new Error("remove: the layer is locked");
        const left = chosen.filter((other) => doc.state.layers.some((layer) => layer.id === other));
        if (left.length) ops.chooseLayers(left);
        PS.announce("history");
      },
    });
    known.set(id, face);
    return face;
  };
  const faceOf = (plugin, doc) => {
    const { faces, ops } = plugin;
    if (!doc) return null;
    if (faces.has(doc)) return faces.get(doc);
    const face = Object.freeze({
      get name() { return doc.name; },
      get width() { return doc.width; },
      get height() { return doc.height; },
      // Pixels per inch
      get resolution() { return doc.resolution; },
      // Whether it is the page in front, the only one a plugin can change
      get active() { return PS.app.doc === doc; },
      // From the top of the Layers panel to its bottom
      get layers() { return doc.state.layers.slice().reverse().map((layer) => layerFace(plugin, doc, layer.id)); },
      get activeLayers() { return doc.state.layers.slice().reverse().filter((layer) => doc.state.activeIds.includes(layer.id)).map((layer) => layerFace(plugin, doc, layer.id)); },
      layer: (id) => (doc.state.layers.some((layer) => layer.id === id) ? layerFace(plugin, doc, id) : null),
      // The selection's box, { left, top, width, height }, or null without one
      get selection() { return doc.state.selection ? rectOf(doc.state.selection.bounds) : null; },
      // The page as it looks, { image (an ImageData the size of the page), left: 0, top: 0 }:
      // with `text: false`, without its text layers, as the cleaning tools see it
      pixels(options) {
        const canvas = PS.newCanvas(doc.width, doc.height);
        const ctx = canvas.getContext("2d");
        const bare = options && options.text === false;
        PS.paintDoc(doc, ctx, bare ? { keep: true, skip: (layer) => layer.kind === "text" } : { keep: true });
        return { image: ctx.getImageData(0, 0, doc.width, doc.height), left: 0, top: 0 };
      },
      // A new pixel layer above the chosen one: { name, image, left, top }, all optional
      addLayer(given) {
        inFront(doc);
        const { name, image, left, top } = given || {};
        const layer = ops.newLayer(name ? String(name) : undefined, undefined, image ? { bitmap: canvasOf(image), left: Math.round(left || 0), top: Math.round(top || 0) } : undefined);
        return layerFace(plugin, doc, layer.id);
      },
      // A new text layer, in the style the Type tool would give it: { text, x, y } says where its
      // first line starts, then { size, color, tracking, leading, align } as layer.set takes them
      addText(given) {
        inFront(doc);
        const { text, x, y } = given || {};
        const layer = ops.newText(Number(x) || 0, Number(y) || 0, String(text === undefined ? "" : text));
        const face = layerFace(plugin, doc, layer.id);
        const style = {};
        ["size", "color", "tracking", "leading", "align"].forEach((key) => { if (given && given[key] !== undefined) style[key] = given[key]; });
        if (Object.keys(style).length) face.set(style);
        return face;
      },
      // A rectangle selected: { left, top, width, height }
      select(box) {
        inFront(doc);
        if (!box || !(box.width > 0) || !(box.height > 0)) throw new Error("select: { left, top, width, height } is needed");
        ops.rectangle(box.left || 0, box.top || 0, (box.left || 0) + box.width, (box.top || 0) + box.height, "new");
      },
      selectAll() {
        inFront(doc);
        ops.selectAll();
      },
      deselect() {
        inFront(doc);
        ops.deselect();
      },
      // Everything `change` does to the page as one step of the history, named `name`. A
      // command's run() is one already.
      batch(name, change) {
        inFront(doc);
        const settle = beginHistory(plugin, doc, String(name));
        let result;
        try {
          result = change();
        } catch (error) {
          settle();
          throw error;
        }
        if (result && typeof result.then === "function") return result.then((value) => { settle(); return value; }, (error) => { settle(); throw error; });
        settle();
        return result;
      },
    });
    faces.set(doc, face);
    return face;
  };
  // PS.on's events, under the names a plugin listens to
  const EVENTS = { document: "document", history: "change", selection: "selection", saved: "save" };

  /* ------------------------------- the formats plugins read and write ------------------------------ */

  // The tools that plugins add: { plugin, key, command, face }, `face` what app.js takes
  // (setPluginTools)
  const tools = [];
  // { plugin, id, name, extensions, open, save }: a file with one of the extensions goes to
  // `open`, which gives its pictures, each one a page; `save` makes a file of the page in front
  const formats = [];
  const extensionOf = (name) => (/\.([^./\\]+)$/.exec(String(name)) || ["", ""])[1].toLowerCase();
  const readerOf = (name) => formats.find((format) => format.open && format.extensions.includes(extensionOf(name))) || null;
  const blobOf = (made, extension) => {
    if (made instanceof Blob) return made;
    if (typeof made === "string" || made instanceof ArrayBuffer || ArrayBuffer.isView(made)) return new Blob([made], { type: typeOf(`file.${extension}`) });
    throw new Error("save() gives the file: a Blob, a Uint8Array, an ArrayBuffer or a text");
  };
  // A file read by a plugin's format: the pages it made
  const openFile = async (file) => {
    const format = readerOf(file.name);
    if (!format) return [];
    let made;
    try {
      made = await format.open(file);
    } catch (error) {
      report(format.plugin, error);
      return [];
    }
    const pictures = (Array.isArray(made) ? made : [made]).filter(Boolean);
    const base = file.name.replace(/\.[^.]+$/, "");
    const docs = [];
    for (const [at, given] of pictures.entries()) {
      const picture = given && given.image ? given : { image: given };
      let image;
      try {
        image = picture.image instanceof Blob ? await createImageBitmap(picture.image) : canvasOf(picture.image);
      } catch (error) {
        report(format.plugin, error);
        continue;
      }
      const name = picture.name ? String(picture.name) : pictures.length > 1 ? `${base}-${String(at + 1).padStart(String(pictures.length).length, "0")}` : base;
      docs.push(PS.ops.imageDocument(image, name, null, null, Number(picture.resolution) > 0 ? Number(picture.resolution) : undefined));
    }
    return docs;
  };
  // The page in front as a file of a plugin's format: { blob, name }, or null when it failed
  const exportWith = async (format) => {
    const doc = PS.app.doc;
    if (!doc || !format.save) return null;
    App.plugins.endEdit();
    try {
      const blob = blobOf(await format.save(faceOf(format.plugin, doc)), format.extensions[0]);
      return { blob, name: `${doc.name.replace(/\.[^.]+$/, "")}.${format.extensions[0]}` };
    } catch (error) {
      report(format.plugin, error);
      return null;
    }
  };

  const pending = new Map();
  let runs = 0;
  // One of the plugin's scripts, run with `typer` in scope: what it returns is the answer. Its
  // lines are numbered as in its file, and named after it in the errors and the debugger.
  const runFile = (plugin, typer, path, starting) => new Promise((done, fail) => {
    const blob = plugin.record.files[path];
    if (!blob) {
      fail(problem(T("{file} is missing."), { file: path }));
      return;
    }
    blob.text().then((source) => {
      const key = `${plugin.manifest.id}/${path}#${++runs}`;
      const name = `typer-plugin:///${plugin.manifest.id}/${path}`;
      const code = `TypeRPlugins.define(${JSON.stringify(key)}, async function (typer) {"use strict";${source}\n});\n//# sourceURL=${name}`;
      const url = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
      const script = document.createElement("script");
      // A script that can't be read as JavaScript says so to the window, not to its tag
      let unread = null;
      const heard = (event) => {
        if (event.filename === url || event.filename === name) unread = event;
      };
      const settle = () => {
        window.removeEventListener("error", heard, true);
        URL.revokeObjectURL(url);
        script.remove();
      };
      window.addEventListener("error", heard, true);
      script.onload = () => {
        settle();
        const run = pending.get(key);
        pending.delete(key);
        if (live.get(plugin.manifest.id) !== plugin || !runnable(plugin.record)) {
          done();
          return;
        }
        if (!run) {
          const error = new Error(unread ? String(unread.message).replace(/^Uncaught /, "") : "it can't be read as JavaScript");
          error.place = unread && unread.lineno ? `${path}:${unread.lineno}` : path;
          fail(error);
          return;
        }
        let result;
        try {
          if (starting) write(STARTING, plugin.manifest.id);
          result = run(typer);
        } finally {
          if (starting) write(STARTING, null);
        }
        result.then(done, fail);
      };
      script.onerror = () => {
        settle();
        fail(problem(T("{file} is missing."), { file: path }));
      };
      script.src = url;
      document.head.appendChild(script);
    }, fail);
  });

  // The fields of a dialog as a plugin gives them, as App.dialog takes them
  const fieldsOf = (fields) => (fields || []).map((field) => {
    const type = field.type === "select" || field.options ? undefined : field.type === "checkbox" ? "checkbox" : field.type === "number" || field.type === "range" || field.type === "color" ? field.type : "text";
    return {
      id: field.id,
      label: String(field.label === undefined ? field.id : field.label),
      type,
      value: field.value === undefined ? (type === "number" || type === "range" ? 0 : "") : field.value,
      checked: Boolean(field.value),
      min: field.min,
      step: field.step,
      max: field.max,
      placeholder: field.placeholder,
      options: field.options ? field.options.map((option) => (Array.isArray(option) ? [String(option[0]), String(option[1])] : option && typeof option === "object" ? [String(option.value), String(option.label === undefined ? option.value : option.label)] : [String(option), String(option)])) : undefined,
      numeric: type === "number" || type === "range" || (field.options && typeof field.value === "number"),
    };
  });
  // A dialog made of fields: their values by their ids, numbers as numbers, or null when it
  // is cancelled
  const ask = async ({ title, text, fields: given, ok, cancel }) => {
    const fields = fieldsOf(given);
    const values = await App.dialog({
      title,
      body: text ? String(text) : undefined,
      fields,
      ok: ok ? String(ok) : undefined,
      cancel: cancel ? String(cancel) : undefined,
      ready(inputs) {
        fields.forEach((field) => {
          const input = inputs[field.id];
          if (field.max !== undefined) input.max = field.max;
          if (field.placeholder) input.placeholder = String(field.placeholder);
          if (field.options && field.value !== undefined) input.value = String(field.value);
        });
      },
    });
    if (!values) return null;
    fields.forEach((field) => {
      if (field.numeric) values[field.id] = Number(values[field.id]);
    });
    return values;
  };
  // What the user chose in a plugin's settings, by the fields' ids
  const SETTINGS = "typer.plugins.settings.";
  const settingsOf = (id) => {
    try {
      const kept = JSON.parse(read(SETTINGS + id));
      return kept && typeof kept === "object" ? kept : {};
    } catch (error) {
      return {};
    }
  };
  // A plugin's settings, as the fields it declared (typer.settings.add): true once saved
  const showSettings = async (plugin) => {
    const { fields, changed } = plugin.settings;
    const kept = settingsOf(plugin.manifest.id);
    const values = await ask({
      title: fill(T("{name} Settings"), { name: nameOf(plugin) }),
      fields: fields.map((field) => Object.assign({}, field, Object.prototype.hasOwnProperty.call(kept, field.id) ? { value: kept[field.id] } : {})),
      ok: T("Save"),
    });
    if (!values) return false;
    write(SETTINGS + plugin.manifest.id, JSON.stringify(Object.assign(kept, values)));
    if (changed && live.get(plugin.manifest.id) === plugin) changed(values);
    return true;
  };

  // What a plugin is given: `typer`
  const apiFor = (plugin) => {
    const { manifest, record } = plugin;
    plugin.faces = new WeakMap();
    plugin.layerFaces = new WeakMap();
    plugin.edits = new Set();
    plugin.ops = new Proxy(PS.ops, {
      get(target, key) {
        const act = target[key];
        if (typeof act !== "function") return act;
        return (...args) => PS.withHistoryOwner(plugin.edits.values().next().value, () => act.apply(target, args));
      },
    });
    const photoshop = Object.create(PS, { ops: { value: plugin.ops } });
    const later = (undo) => { plugin.cleanups.push(undo); };
    const fileOf = (path) => {
      const blob = record.files[String(path).replace(/^\.?\//, "")];
      if (!blob) throw problem(T("{file} is missing."), { file: path });
      return blob;
    };
    const stored = () => {
      try {
        const kept = JSON.parse(read(DATA + manifest.id));
        return kept && typeof kept === "object" ? kept : {};
      } catch (error) {
        return {};
      }
    };
    const typer = {
      api: API,
      plugin: Object.freeze({ id: manifest.id, name: manifest.name, version: manifest.version }),
      language: lang,
      platform: App.plugins.DESKTOP ? "desktop" : "web",
      mac: App.plugins.IS_MAC,
      // A text of the plugin's in the user's language: locales/<language>.json gives it by
      // its English wording, as TypeR Studio's own texts are
      t(text, values) {
        const said = (plugin.strings && plugin.strings[text]) || text;
        return values ? fill(said, values) : said;
      },
      commands: {
        // { id, label, keys, menu, after, when, enabled, run }
        add(given) {
          if (!given || typeof given.id !== "string" || !/^[A-Za-z0-9_-]+$/.test(given.id)) throw new Error("typer.commands.add: a command needs an id made of letters, digits, dashes or underscores");
          if (typeof given.run !== "function") throw new Error(`typer.commands.add: the command "${given.id}" needs a run() function`);
          if (plugin.commands.some((known) => known.id === given.id)) throw new Error(`typer.commands.add: the command "${given.id}" is already there`);
          const when = given.when ? WHEN[given.when] : null;
          if (given.when && !when) throw new Error(`typer.commands.add: "when" is one of ${Object.keys(WHEN).join(", ")}`);
          const enabled = typeof given.enabled === "function" ? given.enabled : null;
          const command = { id: given.id, run: given.run, menu: menuNames().includes(given.menu) && given.menu !== "Plugins" ? given.menu : null, after: typeof given.after === "string" ? given.after : null };
          command.item = {
            id: `${manifest.id}.${given.id}`,
            label: String(given.label || given.id),
            keys: keysOf(given.keys),
            enabled: () => {
              if (when && !when()) return false;
              if (!enabled) return true;
              try {
                return Boolean(enabled());
              } catch (error) {
                return false;
              }
            },
            action: () => runCommand(plugin, command),
          };
          plugin.commands.push(command);
          syncSoon();
          const remove = () => {
            const at = plugin.commands.indexOf(command);
            if (at < 0) return;
            plugin.commands.splice(at, 1);
            syncSoon();
          };
          return { remove };
        },
        // One of the plugin's own by its id, or any command of TypeR Studio's by the id the
        // actions know it by ("Layer:Merge Down"): false when it is greyed or unknown
        run(id) {
          const own = plugin.commands.find((command) => command.id === id);
          const item = own ? own.item : App.plugins.commandById(String(id));
          if (!item || (item.enabled && !item.enabled())) return false;
          const result = App.plugins.run(item);
          return result && typeof result.then === "function" ? result.then(() => true) : true;
        },
        list: () => App.plugins.commandIds(),
      },
      tools: {
        // A tool of the plugin's on the page, with its button after the toolbar's own:
        // { id, label, keys, icon, cursor, down, move, up, hover, options, selected, deselected }.
        // down, move, up and hover get the pointer's place on the page, { x, y } in its pixels,
        // and the browser's event. What a press changes until its release is one step of the
        // history.
        add(given) {
          if (!given || typeof given.id !== "string" || !/^[A-Za-z0-9_-]+$/.test(given.id)) throw new Error("typer.tools.add: a tool needs an id made of letters, digits, dashes or underscores");
          const key = `plugin:${manifest.id}.${given.id}`;
          if (tools.some((known) => known.key === key)) throw new Error(`typer.tools.add: the tool "${given.id}" is already there`);
          const label = String(given.label || given.id);
          const call = (name) => (typeof given[name] === "function" ? guarded(plugin, given[name]) : () => {});
          const handlers = { down: call("down"), move: call("move"), up: call("up"), hover: call("hover"), options: call("options"), selected: call("selected"), deselected: call("deselected") };
          const at = (point) => ({ x: point[0], y: point[1] });
          // The page and the step a press started from
          let pressed = null;
          const command = { id: `tool:${given.id}`, run: () => {}, menu: null, after: null };
          command.item = { id: `${manifest.id}.tool-${given.id}`, label, keys: keysOf(given.keys), check: () => App.plugins.tool() === key, action: () => { App.setTool(key); } };
          const tool = { plugin, key, command };
          tool.face = {
            id: key,
            label,
            item: command.item,
            icon: typeof given.icon === "string" && given.icon.trim() ? given.icon : '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M12 8v8M8 12h8"/>',
            cursor: typeof given.cursor === "string" && given.cursor.trim() ? given.cursor : "crosshair",
            down(point, event) {
              if (pressed) pressed();
              pressed = beginHistory(plugin, PS.app.doc, label);
              handlers.down(at(point), event);
            },
            move: (point, event) => handlers.move(at(point), event),
            up(point, event, cancelled) {
              const settle = pressed || (() => {});
              pressed = null;
              const result = handlers.up(at(point), event, Boolean(cancelled));
              if (result && typeof result.then === "function") result.then(settle);
              else settle();
            },
            hover: (point, event) => handlers.hover(at(point), event),
            options(bar) {
              const box = document.createElement("div");
              box.className = "obar__plugin";
              bar.appendChild(box);
              handlers.options(box);
            },
            chosen: () => handlers.selected(),
            left: () => handlers.deselected(),
          };
          tools.push(tool);
          plugin.commands.push(command);
          syncSoon();
          const remove = () => {
            const index = tools.indexOf(tool);
            if (index < 0) return;
            tools.splice(index, 1);
            plugin.commands.splice(plugin.commands.indexOf(command), 1);
            syncSoon();
          };
          later(remove);
          return {
            get active() { return App.plugins.tool() === key; },
            select() { App.setTool(key); },
            // The options bar drawn again, when what it shows changed
            refresh() { if (App.plugins.tool() === key) App.renderOptions(); },
            remove,
          };
        },
      },
      formats: {
        // A kind of file the plugin reads, writes, or both: { id, name, extensions, open, save,
        // label }. `open(file)` gives its pictures, each one a page; `save(page)` gives the
        // file, and File > Export as <name>… offers it.
        add(given) {
          if (!given || typeof given.id !== "string" || !/^[A-Za-z0-9_-]+$/.test(given.id)) throw new Error("typer.formats.add: a format needs an id made of letters, digits, dashes or underscores");
          const extensions = (Array.isArray(given.extensions) ? given.extensions : []).map((extension) => String(extension).replace(/^\./, "").toLowerCase()).filter((extension) => /^[a-z0-9]+$/.test(extension));
          if (!extensions.length) throw new Error(`typer.formats.add: the format "${given.id}" needs its extensions, such as ["cbz"]`);
          if (typeof given.open !== "function" && typeof given.save !== "function") throw new Error(`typer.formats.add: the format "${given.id}" needs open(file), save(page) or both`);
          if (formats.some((known) => known.plugin === plugin && known.id === given.id)) throw new Error(`typer.formats.add: the format "${given.id}" is already there`);
          const name = String(given.name || extensions[0].toUpperCase());
          const format = { plugin, id: given.id, name, extensions, open: typeof given.open === "function" ? given.open : null, save: typeof given.save === "function" ? given.save : null };
          formats.push(format);
          let command = null;
          if (format.save) {
            command = { id: `format:${given.id}`, run: () => {}, menu: "File", after: "Export as WebP…" };
            command.item = {
              id: `${manifest.id}.export-${given.id}`,
              label: given.label ? String(given.label) : fill(T("Export as {format}…"), { format: name }),
              keys: keysOf(given.keys),
              enabled: () => Boolean(PS.app.doc),
              action: async () => {
                const made = await exportWith(format);
                if (made) await App.plugins.saveExport(made.blob, made.name, name, `.${extensions[0]}`);
              },
            };
            plugin.commands.push(command);
            syncSoon();
          }
          const remove = () => {
            const at = formats.indexOf(format);
            if (at < 0) return;
            formats.splice(at, 1);
            if (command) {
              plugin.commands.splice(plugin.commands.indexOf(command), 1);
              syncSoon();
            }
          };
          later(remove);
          return { remove };
        },
      },
      panels: {
        // A panel of the plugin's among TypeR Studio's: { id, title, width, height, icon }.
        // `element` is the empty box to fill. The user moves it, docks it and closes it as any
        // other, and finds it where it was left; the Plugins menu shows and hides it.
        add(given) {
          if (!given || typeof given.id !== "string" || !/^[A-Za-z0-9_-]+$/.test(given.id)) throw new Error("typer.panels.add: a panel needs an id made of letters, digits, dashes or underscores");
          const id = `plugin-${manifest.id}--${given.id}`;
          if (plugin.panels.has(id)) throw new Error(`typer.panels.add: the panel "${given.id}" is already there`);
          const Workspace = window.TypeRWorkspace;
          const title = String(given.title || nameOf(plugin));
          const element = Workspace.addPanel({ id, title, icon: typeof given.icon === "string" ? given.icon : null, width: Number(given.width) || 0, height: Number(given.height) || 0 });
          element.textContent = "";
          element.dataset.plugin = manifest.id;
          plugin.panels.add(id);
          const command = { id: `panel:${given.id}`, run: () => Workspace.toggle(id), menu: null, after: null };
          command.item = { id: `${manifest.id}.panel-${given.id}`, label: title, keys: keysOf(given.keys), check: () => Workspace.isVisible(id), action: () => { Workspace.toggle(id); } };
          plugin.commands.push(command);
          syncSoon();
          const remove = () => {
            if (!plugin.panels.delete(id)) return;
            Workspace.removePanel(id);
            const at = plugin.commands.indexOf(command);
            if (at >= 0) plugin.commands.splice(at, 1);
            syncSoon();
          };
          later(remove);
          return {
            element,
            get visible() { return Workspace.isVisible(id); },
            show() { if (!Workspace.isVisible(id)) Workspace.setVisible(id, true); },
            hide() { if (plugin.panels.has(id)) Workspace.setVisible(id, false); },
            remove,
          };
        },
      },
      ui: {
        toast(text, options) {
          App.toast(String(text), Boolean(options && options.long));
        },
        // The line that says TypeR Studio is busy, until working(null)
        working(text) {
          App.working(text ? String(text) : null);
        },
        // Long work that stops nothing: a line at the bottom of the page. { say(text), done() }
        task(text) {
          const task = App.plugins.background(String(text));
          later(() => task.done());
          return task;
        },
        async alert(given) {
          const { title, text } = typeof given === "object" && given ? given : { text: given };
          await App.dialog({ title: String(title || nameOf(plugin)), body: String(text === undefined ? "" : text), cancel: false });
        },
        async confirm(given) {
          const { title, text, ok, cancel } = typeof given === "object" && given ? given : { text: given };
          return Boolean(await App.dialog({ title: String(title || nameOf(plugin)), body: String(text === undefined ? "" : text), ok: ok ? String(ok) : undefined, cancel: cancel ? String(cancel) : undefined }));
        },
        // A dialog with fields: their values by their ids, or null when cancelled.
        // { title, text, fields: [{ id, label, type, value, min, max, step, options, placeholder }], ok, cancel }
        dialog: (given) => ask({ title: String((given && given.title) || nameOf(plugin)), text: given && given.text, fields: given && given.fields, ok: given && given.ok, cancel: given && given.cancel }),
        // A style sheet of the plugin's, there while it runs
        style(css) {
          const sheet = document.createElement("style");
          sheet.dataset.plugin = manifest.id;
          sheet.textContent = String(css);
          document.head.appendChild(sheet);
          later(() => sheet.remove());
          return sheet;
        },
      },
      // What the plugin keeps on this device from one time to the next: anything JSON can hold
      storage: {
        get(key, otherwise) {
          const kept = stored();
          return Object.prototype.hasOwnProperty.call(kept, key) ? kept[key] : otherwise;
        },
        set(key, value) {
          const kept = stored();
          kept[key] = value;
          return write(DATA + manifest.id, JSON.stringify(kept));
        },
        remove(key) {
          const kept = stored();
          delete kept[key];
          write(DATA + manifest.id, JSON.stringify(kept));
        },
      },
      // The plugin's settings: it says what they are, TypeR Studio makes their dialog (Plugins
      // > <its name> Settings…, and Installed Plugins) and keeps their values
      settings: {
        // The fields as typer.ui.dialog takes them, `value` being what a setting is until the
        // user changes it; `changed(values)` is called when they are saved
        add(fields, changed) {
          if (!Array.isArray(fields) || !fields.length || fields.some((field) => !field || typeof field.id !== "string" || !field.id)) throw new Error("typer.settings.add: a list of fields is needed, each with an id");
          if (plugin.settings) throw new Error("typer.settings.add: the settings are already there");
          plugin.settings = { fields, changed: typeof changed === "function" ? guarded(plugin, changed) : null };
          const command = { id: "typer-settings", run: () => showSettings(plugin), menu: null, after: null };
          command.item = { id: `${manifest.id}.typer-settings`, label: fill(T("{name} Settings…"), { name: nameOf(plugin) }), keys: "", enabled: () => true, action: () => { showSettings(plugin); } };
          plugin.commands.push(command);
          syncSoon();
          later(() => { plugin.settings = null; });
        },
        get(id) {
          const field = plugin.settings && plugin.settings.fields.find((one) => one.id === id);
          const kept = settingsOf(manifest.id);
          return Object.prototype.hasOwnProperty.call(kept, id) ? kept[id] : field ? field.value : undefined;
        },
        set(id, value) {
          const kept = settingsOf(manifest.id);
          kept[id] = value;
          write(SETTINGS + manifest.id, JSON.stringify(kept));
        },
        // The dialog, opened by the plugin: true when the user saved
        show: () => (plugin.settings ? showSettings(plugin) : Promise.resolve(false)),
      },
      // The fonts TypeR Studio has: [{ id, name, family, style }]. `id` is what a text layer's
      // style.font and setFont use.
      fonts: {
        list: () => Fonts.list().map((font) => ({ id: font.postScriptName, name: font.name, family: font.family, style: font.style })),
      },
      // The files of the plugin's folder
      files: {
        list: () => Object.keys(record.files).sort(),
        has: (path) => Boolean(record.files[String(path).replace(/^\.?\//, "")]),
        blob: async (path) => fileOf(path),
        text: async (path) => fileOf(path).text(),
        json: async (path) => JSON.parse(await fileOf(path).text()),
        bytes: async (path) => new Uint8Array(await fileOf(path).arrayBuffer()),
        // An address for an <img>, a font or a worker, good while the plugin runs
        url(path) {
          const name = String(path).replace(/^\.?\//, "");
          if (!plugin.urls.has(name)) plugin.urls.set(name, URL.createObjectURL(fileOf(name)));
          return plugin.urls.get(name);
        },
      },
      // Another script of the plugin's, run as main.js is, `typer` in scope: what it returns
      load: (path) => runFile(plugin, typer, String(path).replace(/^\.?\//, "")),
      // "document" (another page in front, or none), "change" (the page changed, undo and redo
      // too), "selection", "save". Gives back what stops the listening.
      on(name, listener) {
        if (!Object.values(EVENTS).includes(name)) throw new Error(`typer.on: the events are ${Object.values(EVENTS).join(", ")}`);
        if (typeof listener !== "function") throw new Error("typer.on: a function is needed");
        const heard = guarded(plugin, listener);
        const stop = PS.on((type) => {
          if (EVENTS[type] === name) heard();
        });
        later(stop);
        return stop;
      },
      // What to take back when the plugin stops, that `typer` doesn't know it added
      onUnload(undo) {
        if (typeof undo !== "function") throw new Error("typer.onUnload: a function is needed");
        later(guarded(plugin, undo));
      },
      get document() {
        return faceOf(plugin, PS.app.doc);
      },
      get documents() {
        return PS.app.docs.map((doc) => faceOf(plugin, doc));
      },
      // TypeR Studio's own parts, as its own code uses them: everything is there, nothing is
      // promised to stay
      internals: {
        get App() { return window.TypeRApp; },
        get Photoshop() { return photoshop; },
      },
    };
    return typer;
  };

  const stringsOf = async (record) => {
    const file = record.files[`locales/${lang}.json`];
    if (!file) return null;
    try {
      const given = JSON.parse(await file.text());
      return given && typeof given === "object" ? given : null;
    } catch (error) {
      console.warn(`TypeR plugin "${record.id}": locales/${lang}.json can't be read`, error);
      return null;
    }
  };

  const stop = (id) => {
    const plugin = live.get(id);
    if (!plugin) return;
    live.delete(id);
    plugin.cleanups.reverse().forEach((undo) => {
      try {
        undo();
      } catch (error) {
        console.error(`TypeR plugin "${id}":`, error);
      }
    });
    plugin.urls.forEach((url) => URL.revokeObjectURL(url));
    plugin.commands.length = 0;
    syncSoon();
  };
  // A plugin started: true when its first script ran to its end
  const runnable = (record) => !off && records.get(record.id) === record && record.enabled && !record.revoked &&
    !removed.has(record.id) && (record.source !== "folder" || developer());
  const start = async (record) => {
    if (!runnable(record)) return false;
    stop(record.id);
    const plugin = { record, manifest: record.manifest, strings: await stringsOf(record), cleanups: [], commands: [], panels: new Set(), urls: new Map(), settings: null, error: "" };
    if (!runnable(record)) return false;
    live.set(record.id, plugin);
    try {
      await runFile(plugin, apiFor(plugin), record.manifest.main, true);
      return live.get(record.id) === plugin;
    } catch (error) {
      const message = report(plugin, error);
      // Not there by halves. One being written stays on: its next save is read again.
      if (live.get(record.id) === plugin) stop(record.id);
      record.failed = message;
      if (record.source !== "folder") record.enabled = false;
      await keep(record);
      return false;
    }
  };

  /* ------------------------------- the menu ------------------------------ */

  const sorted = () => Array.from(records.values()).sort((a, b) => a.manifest.name.localeCompare(b.manifest.name));
  let syncing = false;
  const sync = () => {
    syncing = false;
    const own = [];
    const placed = [];
    const commands = FIXED.filter(Boolean);
    sorted().forEach((record) => {
      const plugin = live.get(record.id);
      if (!plugin || !plugin.commands.length) return;
      const here = plugin.commands.filter((command) => !command.menu);
      if (here.length) own.push(null, ...here.map((command) => command.item));
      plugin.commands.filter((command) => command.menu).forEach((command) => placed.push({ menu: command.menu, after: command.after, item: command.item }));
      commands.push(...plugin.commands.map((command) => command.item));
    });
    App.plugins.setItems({ menu: [...FIXED, ...own], placed, commands });
    // Their tools after their keys, which their buttons show
    App.plugins.setTools(tools.map((tool) => tool.face));
  };
  // Once for all that a plugin adds as it starts
  const syncSoon = () => {
    if (syncing) return;
    syncing = true;
    Promise.resolve().then(sync);
  };

  /* ------------------------------- installing ------------------------------ */

  const install = async ({ manifest, files }, source, more) => {
    if (off) throw problem(T("Plugins are off for now: reload the page to get them back."));
    if (removed.has(manifest.id) || records.get(manifest.id)?.revoked) throw problem(T("It was taken down from the hub."));
    if (source === "folder" && !developer()) throw problem(T("Developer Mode"));
    const before = records.get(manifest.id);
    const record = Object.assign({ id: manifest.id, manifest, files, source, enabled: true, failed: "", handle: null, stamp: "" }, more);
    records.set(record.id, record);
    await keep(record);
    if (before && before.source === "folder" && source !== "folder") unwatch();
    // One that was off stays off: an update doesn't turn it back on
    if (record.enabled) await start(record);
    else stop(record.id);
    syncSoon();
    return record;
  };
  const remove = async (id) => {
    stop(id);
    records.delete(id);
    write(DATA + id, null);
    write(SETTINGS + id, null);
    write(LOG + id, null);
    await forget(id);
    syncSoon();
  };

  const paragraphs = (...texts) => {
    const box = document.createElement("div");
    box.className = "plugins__ask";
    texts.filter(Boolean).forEach((text) => {
      const p = document.createElement("p");
      p.textContent = text;
      box.appendChild(p);
    });
    return box;
  };
  const sitesOf = (manifest) => manifest.network.length
    ? fill(T("It says it connects to: {sites}."), { sites: manifest.network.join(", ") })
    : T("No sites declared.");
  const confirmExternal = async (manifest, ok) => {
    // The first installation on this device had no records to check at startup.
    if (!removed.has(manifest.id)) await checkHub();
    const before = records.get(manifest.id);
    if (removed.has(manifest.id) || before?.revoked) {
      App.toast(T("It was taken down from the hub."), true);
      return false;
    }
    return App.dialog({
      title: fill(T("Install {name}?"), { name: manifest.name }),
      body: paragraphs(
        manifest.author ? fill(T("{name} {version}, by {author}."), manifest) : fill(T("{name} {version}."), manifest),
        manifest.description,
        T("Nobody has reviewed this plugin. A plugin can do anything TypeR Studio can: read your open pages and what is kept on this device, such as your API keys. Install it only if you trust who made it."),
        sitesOf(manifest),
        before && moreAccess(before, manifest) ? fill(T("Previously declared: {sites}"), { sites: before.manifest.network.join(", ") || T("No sites declared.") }) : "",
        before ? fill(T("It replaces version {version}."), { version: before.manifest.version }) : "",
      ),
      ok,
    });
  };
  // A plugin someone shared: nobody reviewed it, and it can do what TypeR Studio can
  const installFile = async (file) => {
    let pack;
    try {
      pack = await readArchive(file);
    } catch (error) {
      App.toast(fill(T("{name} can't be installed. {error}"), { name: file.name, error: error.message }), true);
      return false;
    }
    const { manifest } = pack;
    if (!await confirmExternal(manifest, T("Install"))) return false;
    let record;
    try {
      record = await install(pack, "file");
    } catch (error) {
      App.toast(error.message, true);
      return false;
    }
    if (!record.failed) App.toast(fill(T("{name} is installed."), { name: manifest.name }));
    return !record.failed;
  };
  const pick = (attributes) => new Promise((done) => {
    const input = document.createElement("input");
    input.type = "file";
    Object.assign(input, attributes);
    input.hidden = true;
    input.addEventListener("change", () => {
      done(Array.from(input.files));
      input.remove();
    });
    input.addEventListener("cancel", () => {
      done([]);
      input.remove();
    });
    document.body.appendChild(input);
    input.click();
  });
  const pickFile = async () => {
    const [file] = await pick({ accept: ".typerplugin,.zip" });
    if (file) await installFile(file);
  };

  /* ------------------------------- a folder, for who writes a plugin ------------------------------ */

  let watching = 0;
  const unwatch = () => {
    if (Array.from(records.values()).some((record) => record.source === "folder" && record.handle && record.enabled)) return;
    clearInterval(watching);
    watching = 0;
  };
  // A folder read again: its plugin as it is now, running or saying what stops it
  const reread = async (record, quiet) => {
    let pack;
    try {
      const { files, stamp } = await readHandle(record.handle);
      record.stamp = stamp;
      pack = await asPlugin(files);
      if (pack.manifest.id !== record.id) throw problem(T("Its id changed to \"{id}\": load its folder again."), { id: pack.manifest.id });
    } catch (error) {
      stop(record.id);
      record.failed = error.message;
      logError(record, error.message);
      App.toast(fill(T("{plugin}: {error}"), { plugin: record.manifest.name, error: error.message }), true);
      return false;
    }
    if (!runnable(record)) return false;
    // A watcher cannot ask for consent over an editor dialog. Keep the approved
    // copy until the developer explicitly loads the changed folder.
    if (moreAccess(record, pack.manifest)) {
      const message = sitesOf(pack.manifest) + " " + T("Load Plugin Folder…");
      App.toast(fill(T("{plugin}: {error}"), { plugin: record.manifest.name, error: message }), true);
      if (!live.has(record.id)) await start(record);
      return false;
    }
    Object.assign(record, { manifest: pack.manifest, files: pack.files, failed: "" });
    await keep(record);
    const ran = record.enabled ? await start(record) : false;
    if (ran && !quiet) App.toast(fill(T("{name} loaded again."), { name: record.manifest.name }));
    return ran;
  };
  let looking = false;
  const look = async () => {
    if (looking) return;
    looking = true;
    try {
      for (const record of Array.from(records.values())) {
        if (record.source !== "folder" || !record.handle || !runnable(record)) continue;
        if (!(await allowed(record.handle, false))) continue;
        const stamp = await stampOf(record.handle).catch(() => null);
        if (stamp !== null && stamp !== undefined && stamp !== record.stamp && records.get(record.id) === record) await reread(record);
      }
    } finally {
      looking = false;
    }
  };
  const watch = () => {
    if (!watching) watching = setInterval(look, WATCH_EVERY);
  };
  window.addEventListener("focus", () => { if (watching) look(); });

  const linkFolder = async (handle, created = false) => {
    const { files, stamp } = await readHandle(handle);
    const pack = await asPlugin(files);
    if (!created && !await confirmExternal(pack.manifest, T("Load Plugin Folder…"))) return null;
    const record = await install(pack, "folder", { handle, stamp });
    watch();
    return record;
  };
  const canPickFolders = () => typeof window.showDirectoryPicker === "function";
  const pickFolder = async () => {
    try {
      if (canPickFolders()) {
        const handle = await window.showDirectoryPicker({ id: "typer-plugin", mode: "read" });
        const record = await linkFolder(handle);
        if (record && !record.failed) App.toast(fill(T("{name} is loaded. It loads again each time you save one of its files."), { name: record.manifest.name }), true);
        return;
      }
      // A browser that only hands the files over once: loaded again by choosing the folder again
      const chosen = await pick({ webkitdirectory: true, multiple: true });
      if (!chosen.length) return;
      const files = {};
      chosen.forEach((file) => {
        const path = (file.webkitRelativePath || file.name).split("/").slice(1).join("/") || file.name;
        if (!SKIPPED.test(path)) files[path] = new Blob([file], { type: typeOf(path) });
      });
      const pack = await asPlugin(sized(files));
      if (!await confirmExternal(pack.manifest, T("Load Plugin Folder…"))) return;
      const record = await install(pack, "folder");
      if (!record.failed) App.toast(fill(T("{name} is loaded. Choose its folder again to load your changes."), { name: record.manifest.name }), true);
    } catch (error) {
      if (error && error.name === "AbortError") return;
      App.toast(fill(T("This folder can't be loaded. {error}"), { error: (error && error.message) || error }), true);
    }
  };
  // Every plugin started again, the folders read again first
  const reloadAll = async () => {
    for (const record of sorted()) {
      if (!runnable(record)) continue;
      if (record.source === "folder" && record.handle && await allowed(record.handle, true)) await reread(record, true);
      else await start(record);
    }
    App.toast(T("Plugins loaded again."));
  };

  /* ------------------------------- a new plugin ------------------------------ */

  const slug = (name) => name.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  const text = (value) => new TextEncoder().encode(value);
  // The texts of a new plugin's first command, which its main.js says in English: T("Say
  // Hello"), T("Hello from {name}!"), T("Hello! Open a page to see its name here.")
  const STARTER_TEXTS = ["Say Hello", "Hello from {name}!", "Hello! Open a page to see its name here."];
  // What a new plugin starts from: one command, and what tells its author where to go next
  const starter = async ({ id, name, author }) => {
    const manifest = { id, name, version: "1.0.0", author, description: "", category: "other", license: "MIT", api: API, main: "main.js", network: [] };
    const main = [
      `// ${name}: a TypeR Studio plugin.`,
      "//",
      "// `typer` is everything TypeR Studio offers a plugin: typer-api.md, next to this file, lists it",
      "// with examples. Give that file to an AI assistant along with what you want to build.",
      "//",
      "// Each time you save this file, TypeR Studio loads the plugin again.",
      "",
      "typer.commands.add({",
      "  id: \"hello\",",
      "  label: typer.t(\"Say Hello\"),",
      "  run() {",
      "    const page = typer.document;",
      "    typer.ui.toast(page ? typer.t(\"Hello from {name}!\", { name: page.name }) : typer.t(\"Hello! Open a page to see its name here.\"));",
      "  },",
      "});",
      "",
    ].join("\n");
    const files = { "manifest.json": text(`${JSON.stringify(manifest, null, 2)}\n`), "main.js": text(main) };
    // Its texts in the author's language, to show how a plugin speaks several
    if (lang !== "en") files[`locales/${lang}.json`] = text(`${JSON.stringify(Object.assign({ [name]: name }, ...STARTER_TEXTS.map((english) => ({ [english]: T(english) }))), null, 2)}\n`);
    // What `typer` is: for a person or an AI assistant to read, and for a code editor to
    // complete what is typed
    for (const [from, to] of [["plugins/api.md", "typer-api.md"], ["plugins/typer.d.ts", "typer.d.ts"]]) {
      try {
        const given = await fetch(from);
        if (given.ok) files[to] = new Uint8Array(await given.arrayBuffer());
      } catch (error) {
        console.warn("TypeR plugins: the API's description didn't come", error);
      }
    }
    return files;
  };
  const download = (blob, name) => {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = name;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
  };
  // The new plugin's folder, made in the folder chosen, and loaded from there
  const createIn = async (parent, id, files) => {
    if (!developer()) throw problem(T("Developer Mode"));
    const taken = await parent.getDirectoryHandle(id).then(() => true, () => false);
    if (taken) {
      App.toast(fill(T("There is already a folder named {name} there."), { name: id }), true);
      return null;
    }
    const folder = await parent.getDirectoryHandle(id, { create: true });
    for (const path of Object.keys(files)) {
      const parts = path.split("/");
      let dir = folder;
      for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part, { create: true });
      const writable = await (await dir.getFileHandle(parts[parts.length - 1], { create: true })).createWritable();
      await writable.write(files[path]);
      await writable.close();
    }
    return linkFolder(folder, true);
  };
  const newPlugin = async () => {
    const values = await App.dialog({
      title: T("New Plugin"),
      body: canPickFolders()
        ? T("TypeR Studio creates the plugin's folder where you choose, with a first command to start from, and loads it.")
        : T("TypeR Studio downloads the plugin's folder as a zip, with a first command to start from."),
      fields: [
        { id: "name", label: T("Plugin name"), value: T("My Plugin") },
        { id: "author", label: T("Your name"), value: read(AUTHOR) || "" },
      ],
      ok: canPickFolders() ? T("Choose a Place…") : T("Download"),
    });
    if (!values) return;
    const name = values.name.trim().slice(0, 60);
    const author = values.author.trim().slice(0, 60);
    if (!name) {
      App.toast(T("Give the plugin a name with a few letters or digits."), true);
      return;
    }
    // An id is made of Latin letters and digits: a name with none of them gets one drawn
    const named = slug(name);
    const id = ID.test(named) ? named : `plugin-${Math.random().toString(36).slice(2, 8).padEnd(6, "0")}`;
    if (author) write(AUTHOR, author);
    const files = await starter({ id, name, author });
    if (!canPickFolders()) {
      download(await Kit.writeArchive(Object.keys(files).map((path) => ({ name: `${id}/${path}`, data: files[path] }))), `${id}.zip`);
      await App.dialog({ title: fill(T("{name} is ready"), { name }), body: T("Unzip the file you just got, then choose its folder with Plugins > Load Plugin Folder…. Chrome, Edge and the desktop app load your changes each time you save; this browser needs the folder chosen again."), cancel: false });
      return;
    }
    try {
      const record = await createIn(await window.showDirectoryPicker({ id: "typer-plugin", mode: "readwrite" }), id, files);
      if (!record || record.failed) return;
      await App.dialog({
        title: fill(T("{name} is ready"), { name }),
        body: paragraphs(
          fill(T("Its folder is {folder}, in the place you chose. Open main.js in a text editor: each time you save, TypeR Studio loads the plugin again."), { folder: id }),
          fill(T("Its first command is in the Plugins menu: {command}."), { command: T("Say Hello") }),
          T("typer-api.md, in the same folder, lists everything a plugin can do. Give it to an AI assistant along with what you want to build."),
        ),
        cancel: false,
      });
    } catch (error) {
      if (error && error.name === "AbortError") return;
      App.toast(fill(T("The plugin's folder can't be created. {error}"), { error: (error && error.message) || error }), true);
    }
  };
  // A plugin's files as an archive. Its copy of the API's description is TypeR Studio's, not
  // the plugin's; hub/, what its page on the hub shows, goes to the hub only.
  const archiveOf = async (record, forHub) => {
    const entries = [];
    for (const path of Object.keys(record.files).sort()) {
      if (path === "typer-api.md" || path === "typer.d.ts" || (!forHub && path.startsWith("hub/"))) continue;
      entries.push({ name: forHub ? `${record.id}/${path}` : path, data: new Uint8Array(await record.files[path].arrayBuffer()) });
    }
    return Kit.writeArchive(entries);
  };
  // A plugin as the file to share
  const exportPlugin = async (record) => download(await archiveOf(record, false), `${record.id}-${record.manifest.version}.typerplugin`);

  /* ------------------------------- Plugins > Installed Plugins ------------------------------ */

  const make = (tag, className, parent, content) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (content !== undefined) node.textContent = content;
    if (parent) parent.appendChild(node);
    return node;
  };
  const smallButton = (parent, label, action) => {
    const button = make("button", "btn btn--small", parent, label);
    button.type = "button";
    button.addEventListener("click", action);
    return button;
  };
  const removalButton = (parent, record, render) => {
    const button = smallButton(parent, T("Remove"), () => {
      button.hidden = true;
      const ask = make("div", "plugins__confirm", parent);
      make("p", "", ask, fill(T("Remove {name} and delete its settings and data?"), { name: record.manifest.name }));
      const cancel = smallButton(ask, T("Cancel"), () => {
        ask.remove();
        button.hidden = false;
        button.focus();
      });
      const confirm = smallButton(ask, T("Remove"), async () => {
        confirm.disabled = true;
        if (records.get(record.id) === record) await remove(record.id);
        unwatch();
        render();
      });
      cancel.focus();
    });
    button.classList.add("plugins__remove");
  };
  const showLog = (row, record) => {
    const lines = logOf(record.id);
    if (!lines.length) return;
    const details = make("details", "plugins__log", row);
    make("summary", "", details, T("Error log") + " (" + lines.length + ")");
    const diagnostic = [record.id + " · " + record.source + " · API " + API, ...lines].join("\n");
    const content = make("pre", "", details, diagnostic);
    smallButton(details, T("Copy diagnostic"), async () => {
      try {
        await navigator.clipboard.writeText(diagnostic);
        App.toast(T("Copied."));
      } catch {
        window.getSelection().selectAllChildren(content);
      }
    });
  };
  // The list carries preferences, never plugin code, settings, file handles or service keys.
  const exportList = () => {
    const plugins = sorted().map(({ id, manifest, source, enabled, autoUpdate }) => ({
      id, name: manifest.name, version: manifest.version, source, enabled, autoUpdate: autoUpdate !== false,
    }));
    download(new Blob([JSON.stringify({ typerPlugins: 1, plugins }, null, 2)], { type: "application/json" }), "TypeR-plugins.json");
  };
  const importList = async (body, render) => {
    const [file] = await pick({ accept: ".json" });
    if (!file || !body.isConnected) return;
    let list;
    try {
      if (file.size > 1024 * 1024) throw new Error();
      const data = JSON.parse(await file.text());
      list = data.plugins;
      if (data.typerPlugins !== 1 || !Array.isArray(list) || !list.length || list.length > 1000 ||
          list.some((item) => !item || typeof item.id !== "string" || !ID.test(item.id) ||
            !["hub", "file", "folder"].includes(item.source) || typeof item.enabled !== "boolean" ||
            typeof item.autoUpdate !== "boolean") || new Set(list.map((item) => item.id)).size !== list.length) throw new Error();
    } catch {
      App.toast(T("Invalid plugin list."), true);
      return;
    }
    const needsHub = list.some((item) => item.source === "hub" && !records.has(item.id));
    const index = needsHub ? await checkHub() : { plugins: [] };
    if (!body.isConnected) return;
    body.textContent = "";
    smallButton(body, T("Back"), render);
    if (!index) make("p", "plugins__error", body, T("The hub can't be reached. Check your connection and try again."));
    make("p", "plugins__text", body, T("Plugins can read your pages and API keys. Site declarations are not enforced."));
    const choices = [];
    for (const item of list) {
      const row = make("div", "plugins__row", body);
      const entry = item.source === "hub" && index?.plugins.find((plugin) => plugin.id === item.id);
      if (records.has(item.id) || !entry || entry.api > API) {
        const status = records.has(item.id) ? T("Installed") : removed.has(item.id) ? T("It was taken down from the hub.") :
          entry ? T("Needs a newer TypeR Studio") : T("Install separately");
        make("p", "plugins__text", row, item.id + " · " + status);
        continue;
      }
      const label = make("label", "plugins__head", row);
      const choice = make("input", "", label);
      choice.type = "checkbox";
      choice.checked = true;
      make("span", "", label, entry.name + " " + entry.version + " · " + entry.id);
      make("p", "plugins__about", row, sitesOf(entry));
      if (entry.internals) make("p", "plugins__error", row, T("It uses parts of TypeR Studio that can change: an update of TypeR Studio may break it until its author follows."));
      choices.push({ entry, item, row, choice });
    }
    if (!choices.length) return;
    const apply = smallButton(body, T("Install"), async () => {
      apply.disabled = true;
      const selected = choices.filter(({ choice }) => choice.checked);
      choices.forEach(({ choice }) => { choice.disabled = true; });
      for (const { entry, item, row } of selected) {
        if (!row.isConnected) break;
        if (records.has(item.id)) continue;
        const status = make("p", "plugins__about", row, T("Installing…"));
        try {
          const record = await installFromHub(entry, true, item);
          status.textContent = record?.failed || T("Installed");
        } catch (error) {
          status.className = "plugins__error";
          status.textContent = error.message;
        }
      }
      apply.remove();
    });
    apply.classList.add("btn--main", "plugins__apply");
  };
  const showInstalled = () => {
    const body = make("div", "plugins");
    const render = () => {
      body.textContent = "";
      const actions = make("div", "plugins__buttons", body);
      if (off) make("p", "plugins__about", body, T("Plugins are off for now: reload the page to get them back."));
      smallButton(actions, T("Export list…"), exportList).disabled = !records.size;
      smallButton(actions, T("Import list…"), () => importList(body, render)).disabled = off;
      if (!records.size) {
        make("p", "plugins__none", body, T("No plugins yet. Install one from a file, or write your own with Plugins > New Plugin…."));
        return;
      }
      sorted().forEach((record) => {
        const plugin = live.get(record.id);
        const { manifest } = record;
        const row = make("div", "plugins__row", body);
        const head = make("label", "plugins__head", row);
        const on = make("input", "", head);
        on.type = "checkbox";
        on.checked = record.enabled;
        // Taken down from the hub: it can be removed, not turned back on
        on.disabled = removed.has(record.id) || Boolean(record.revoked) || (record.source === "folder" && !developer());
        on.setAttribute("aria-label", fill(T("Turn {name} on or off"), { name: manifest.name }));
        make("span", "plugins__name", head, plugin ? nameOf(plugin) : manifest.name);
        make("span", "plugins__version", head, manifest.version);
        const about = [manifest.author ? fill(T("by {author}"), { author: manifest.author }) : "", record.source === "folder" ? T("From a folder on this computer") : record.source === "hub" ? T("From the hub") : T("Installed from a file, not reviewed")].filter(Boolean).join(" · ");
        make("p", "plugins__about", row, about);
        make("p", record.source === "hub" ? "plugins__verified" : "plugins__external", row,
          (record.source === "hub" ? T("Reviewed") : T("Not reviewed")) + " · " + sitesOf(manifest));
        if (manifest.description) make("p", "plugins__text", row, (plugin && plugin.strings && plugin.strings[manifest.description]) || manifest.description);
        const error = record.failed || (plugin && plugin.error);
        if (error) make("p", "plugins__error", row, record.failed && !record.enabled ? fill(T("Turned off after an error: {error}"), { error }) : fill(T("Last error: {error}"), { error }));
        if (record.source === "hub" && !record.revoked) {
          const label = make("label", "plugins__head", row);
          const auto = make("input", "plugins__auto", label);
          auto.type = "checkbox";
          auto.checked = record.autoUpdate !== false;
          make("span", "", label, T("Automatic updates"));
          auto.addEventListener("change", () => {
            record.autoUpdate = auto.checked;
            keep(record);
          });
        }
        showLog(row, record);
        const buttons = make("div", "plugins__buttons", row);
        if (plugin && plugin.settings) {
          const settings = make("button", "btn btn--small", buttons, T("Settings…"));
          settings.type = "button";
          // One dialog at a time: its settings, then this list again
          settings.addEventListener("click", async () => {
            await showSettings(plugin);
            showInstalled();
          });
        }
        const share = make("button", "btn btn--small", buttons, T("Export…"));
        share.type = "button";
        share.title = T("Saves the plugin as a .typerplugin file, to share it");
        share.addEventListener("click", () => exportPlugin(record));
        if (record.source === "folder") {
          const send = make("button", "btn btn--small", buttons, T("Send to the Hub…"));
          send.type = "button";
          send.title = T("Offers the plugin to everyone, once it has been reviewed");
          send.addEventListener("click", () => sendToHub(record));
        }
        removalButton(buttons, record, render);
        on.addEventListener("change", async () => {
          record.enabled = on.checked;
          record.failed = "";
          await keep(record);
          if (off) return render();
          if (!record.enabled) {
            stop(record.id);
            unwatch();
          } else if (record.source === "folder" && record.handle && await allowed(record.handle, true)) {
            await reread(record, true);
            watch();
          } else await start(record);
          render();
        });
      });
    };
    render();
    return App.dialog({ title: T("Installed Plugins"), body, cancel: false, ok: T("Close") });
  };

  /* ------------------------------- the hub ------------------------------ */

  // The hub is a repository (HUB_SOURCE) where each plugin is read by a person before it is
  // listed. TypeR Studio reads its list, index.json, which names each plugin's archive and
  // that archive's SHA-256, and is signed with the key that signs the desktop app's updates
  // (the hub's scripts/publish.js, run on the maintainer's computer). A list that isn't
  // signed, or an archive that isn't the one named, is never installed: whoever gets hold
  // of the repository or of what serves it still can't hand out a plugin.
  const HUB = "https://scanr.github.io/TypeR-Plugins/";
  const HUB_SOURCE = "https://github.com/ScanR/TypeR-Plugins";
  const HUB_KEY = "MCowBQYDK2VwAyEAqbtQ28SsUCV+klZc6YdD6dGGOx9ZNUNrtll2advbBuU=";
  // What is signed starts with this: a signature made for something else isn't a list's
  const HUB_PREFIX = "typer-plugins-index\n";
  // { builtAt }: the date of the last list read, an older one isn't taken
  const HUB_SEEN = "typer.plugins.hub";
  const COUNTS = "https://stats.teamscanr.fr/plugins";
  const SHARE = "https://typer.hayasaku.fr/web/?plugin=";
  const DOCS = "https://typer.hayasaku.fr/web/plugins/";
  // The hub's shelves: a plugin's "category" in its manifest.json
  const CATEGORIES = [["text", "Text and Lettering"], ["cleaning", "Cleaning and Redraw"], ["effects", "Filters and Effects"], ["files", "Files and Formats"], ["workflow", "Workflow"], ["services", "Online Services"], ["other", "Other"]];
  const asked = new URLSearchParams(window.location.search);
  // A copy of the page on this computer may be pointed at another hub, with its key: for
  // the tests (scripts/test-plugins.js). Nowhere else.
  const onThisComputer = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(window.location.hostname);
  const hub = { base: (onThisComputer && asked.get("hub")) || HUB, key: (onThisComputer && asked.get("hubkey")) || HUB_KEY };

  const bytesOf = (base64) => Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
  const newer = (version, than) => {
    const a = version.split(".").map(Number);
    const b = than.split(".").map(Number);
    for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
    return false;
  };
  // What the hub may name: its own files, by their path
  const hubPath = (path) => (typeof path === "string" && /^(plugins|packages)\/[A-Za-z0-9._/-]+$/.test(path) && !path.includes("..") ? hub.base + path : "");

  // Keep the last signed list of withdrawals even after uninstalling a plugin.
  const lastHub = () => {
    try {
      return JSON.parse(read(HUB_SEEN)) || {};
    } catch {
      return {};
    }
  };
  const cachedRemoved = lastHub().removed;
  const removed = new Set(Array.isArray(cachedRemoved) ? cachedRemoved : []);
  const revoke = async (record) => {
    if (record.revoked) return;
    stop(record.id);
    Object.assign(record, { enabled: false, revoked: true, failed: T("It was taken down from the hub.") });
    await keep(record);
    syncSoon();
    App.toast(fill(T("{plugin} is turned off: it was taken down from the hub."), { plugin: record.manifest.name }), true);
  };
  // The hub's list, its signature checked: { plugins: [...], removed: [ids] }
  const fetchIndex = async (signal) => {
    let signed;
    try {
      const response = await fetch(`${hub.base}index.json`, { cache: "no-cache", signal });
      if (!response.ok) throw new Error(String(response.status));
      signed = await response.json();
    } catch (error) {
      throw problem(T("The hub can't be reached. Check your connection and try again."));
    }
    let signedByTypeR = false;
    try {
      const key = await window.crypto.subtle.importKey("spki", bytesOf(hub.key), { name: "Ed25519" }, false, ["verify"]);
      signedByTypeR = await window.crypto.subtle.verify({ name: "Ed25519" }, key, bytesOf(signed.signature), new TextEncoder().encode(HUB_PREFIX + signed.payload));
    } catch (error) {
      if (error && error.name === "NotSupportedError") throw problem(T("This browser can't check the hub's signature. Update it, or use the desktop app."));
      console.warn("TypeR plugins: the hub's list", error);
    }
    if (!signedByTypeR) throw problem(T("The hub's list isn't signed by TypeR Studio: nothing was taken from it."));
    const index = JSON.parse(signed.payload);
    if (index.hub !== 1 || !Array.isArray(index.plugins) || !Array.isArray(index.removed)) throw problem(T("The hub's list was made for a newer TypeR Studio. Update TypeR Studio first."));
    if (!Number.isFinite(index.builtAt) || !index.removed.every((id) => typeof id === "string" && ID.test(id))) throw problem(T("The hub can't be reached. Check your connection and try again."));
    const seen = Number(lastHub().builtAt) || 0;
    // An older list than the last: what serves the hub hasn't caught up, or someone plays
    // back a list from before a plugin was taken down
    if (index.builtAt < seen) throw problem(T("The hub is being updated. Try again in a few minutes."));
    for (const id of index.removed) removed.add(id);
    write(HUB_SEEN, JSON.stringify({ builtAt: index.builtAt, removed: [...removed] }));
    await Promise.all([...records.values()].filter((record) => removed.has(record.id)).map(revoke));
    index.plugins = index.plugins.filter((entry) => entry && ID.test(entry.id) && !removed.has(entry.id) && VERSION.test(entry.version) && Array.isArray(entry.network) && entry.network.every((site) => typeof site === "string") && typeof entry.name === "string" && typeof entry.sha256 === "string" && hubPath(entry.package));
    return index;
  };
  // A plugin's archive from the hub, only if it is the one the list names
  const fetchPackage = async (entry) => {
    const name = entry.name;
    let buffer;
    try {
      const response = await fetch(hubPath(entry.package), { cache: "no-cache" });
      if (!response.ok) throw new Error(String(response.status));
      buffer = await response.arrayBuffer();
    } catch (error) {
      throw problem(T("{name} couldn't be downloaded. Check your connection and try again."), { name });
    }
    const digest = Array.from(new Uint8Array(await window.crypto.subtle.digest("SHA-256", buffer)), (byte) => byte.toString(16).padStart(2, "0")).join("");
    if (digest !== entry.sha256) throw problem(T("{name} isn't the file the hub's list names: it wasn't installed."), { name });
    const pack = await readArchive(new Blob([buffer]));
    if (pack.manifest.id !== entry.id || pack.manifest.version !== entry.version || JSON.stringify(pack.manifest.network) !== JSON.stringify(entry.network)) throw problem(T("{name} isn't the file the hub's list names: it wasn't installed."), { name });
    return pack;
  };
  // How many times each plugin was installed, when the counter answers
  const fetchCounts = async () => {
    try {
      const response = await fetch(COUNTS);
      const counts = response.ok ? await response.json() : null;
      return counts && typeof counts === "object" ? counts : {};
    } catch (error) {
      return {};
    }
  };

  const moreAccess = (record, entry) => (entry.internals && !record.internals) ||
    entry.network.some((site) => !record.manifest.network.includes(site));
  const installFromHub = async (entry, approved, preferences) => {
    const before = records.get(entry.id);
    if (!approved && (before?.source !== "hub" || moreAccess(before, entry))) return null;
    const pack = await fetchPackage(entry);
    if (records.get(entry.id) !== before || (!approved && before.autoUpdate === false)) return null;
    const enabled = preferences ? preferences.enabled : before?.source !== "hub" || before.enabled || Boolean(before.failed);
    const record = await install(pack, "hub", { enabled, autoUpdate: (preferences || before)?.autoUpdate !== false, internals: Boolean(entry.internals) });
    if (!before && window.TypeRStats && window.TypeRStats.plugin) window.TypeRStats.plugin(entry.id);
    return record;
  };

  const checkHub = async () => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 4000);
    try {
      return await fetchIndex(controller.signal);
    } catch (error) {
      console.warn("TypeR plugins: the hub wasn't read,", error.message);
      return null;
    } finally {
      clearTimeout(timeout);
    }
  };
  // Only downloads happen in the background. Revocations have already been applied.
  const followHub = async (index) => {
    if (!index) return;
    for (const record of [...records.values()]) {
      if (record.source !== "hub" || record.autoUpdate === false || record.revoked || records.get(record.id) !== record) continue;
      const entry = index.plugins.find((one) => one.id === record.id);
      if (!entry || entry.api > API || !newer(entry.version, record.manifest.version)) continue;
      if (moreAccess(record, entry)) {
        App.toast(fill(T("Review new access for {name} in Browse Plugins…"), { name: entry.name }), true);
        continue;
      }
      try {
        const updated = await installFromHub(entry, false);
        if (updated && !updated.failed) App.toast(fill(T("{name} was updated to version {version}."), { name: entry.name, version: entry.version }));
      } catch (error) {
        logError(record, error.message);
        console.warn(`TypeR plugins: ${record.id} wasn't updated,`, error.message);
      }
    }
  };

  const countText = (count) => (count === 1 ? T("1 install") : fill(T("{count} installs"), { count: count.toLocaleString(lang) }));
  const categoryName = (id) => T((CATEGORIES.find(([known]) => known === id) || CATEGORIES[CATEGORIES.length - 1])[1]);
  const copy = async (text) => {
    try {
      await navigator.clipboard.writeText(text);
      App.toast(T("Link copied."));
    } catch (error) {
      App.toast(text, true);
    }
  };

  // Plugins > Browse Plugins…: the hub's shelves, and a plugin's page. `first` is the id of
  // the plugin whose page a shared link asks for.
  const FAVOURITES = "typer.plugins.favourites";
  const favouriteIds = () => {
    try {
      return new Set(JSON.parse(read(FAVOURITES)).filter((id) => ID.test(id)));
    } catch {
      return new Set();
    }
  };
  const showHub = (first) => {
    const favourites = favouriteIds();
    const star = (entry, parent, changed) => {
      const button = smallButton(parent, "", (event) => {
        event.stopPropagation();
        if (favourites.has(entry.id)) favourites.delete(entry.id);
        else favourites.add(entry.id);
        write(FAVOURITES, JSON.stringify([...favourites]));
        refresh();
        if (changed) changed();
      });
      const refresh = () => {
        const saved = favourites.has(entry.id);
        button.textContent = saved ? "★" : "☆";
        button.title = saved ? T("Remove from favourites") : T("Add to favourites");
        button.setAttribute("aria-label", button.title + " · " + entry.name);
        button.setAttribute("aria-pressed", String(saved));
      };
      button.classList.add("hub__star");
      refresh();
    };
    const body = make("div", "hub");
    const state = { index: null, counts: {}, find: "", shelf: "", sort: "recommended", favourites: false, open: typeof first === "string" ? first : "", busy: "" };
    const said = (entry, key) => (entry.locales && entry.locales[lang] && entry.locales[lang][key]) || entry[key] || "";
    const iconOf = (entry, parent) => {
      const box = make("span", "hub__icon", parent);
      const url = hubPath(entry.icon);
      if (url) {
        const picture = make("img", "", box);
        picture.alt = "";
        picture.loading = "lazy";
        picture.src = url;
      } else box.textContent = said(entry, "name").trim().charAt(0).toUpperCase();
      return box;
    };
    // What can be done with a plugin now, in words: never by its colour alone
    const stateOf = (entry) => {
      const record = records.get(entry.id);
      if (off) return { text: T("Restart with plugins"), off: true };
      if (entry.api > API) return { text: T("Needs a newer TypeR Studio"), off: true };
      if (!record || record.source !== "hub") return { text: record ? T("Install the Hub's Version") : T("Install"), act: true };
      if (newer(entry.version, record.manifest.version)) return { text: T("Update"), act: true };
      return { text: T("Installed"), off: true, installed: true };
    };
    const act = async (entry) => {
      if (state.busy) return;
      if (state.open !== entry.id) {
        state.open = entry.id;
        render();
        return;
      }
      state.busy = entry.id;
      render();
      try {
        const record = await installFromHub(entry, true);
        if (record && !record.failed) App.toast(fill(T("{name} is installed."), { name: said(entry, "name") }));
      } catch (error) {
        App.toast(error.message, true);
      }
      state.busy = "";
      render();
    };
    const button = (entry, parent) => {
      const now = stateOf(entry);
      const busy = state.busy === entry.id;
      const node = make("button", now.act ? "btn btn--main hub__act" : "btn hub__act", parent, busy ? T("Installing…") : now.act && state.open !== entry.id ? T("Review…") : now.text);
      node.type = "button";
      node.disabled = Boolean(now.off) || Boolean(state.busy);
      node.addEventListener("click", (event) => {
        event.stopPropagation();
        act(entry);
      });
      return node;
    };

    const sheet = (entry) => {
      const back = make("button", "btn btn--small hub__back", body, `‹ ${T("All Plugins")}`);
      back.type = "button";
      back.addEventListener("click", () => {
        state.open = "";
        render();
      });
      const head = make("div", "hub__head", body);
      iconOf(entry, head);
      const names = make("div", "hub__names", head);
      make("div", "hub__name", names, said(entry, "name"));
      make("div", "hub__by", names, [fill(T("by {author}"), { author: entry.author }), categoryName(entry.category), state.counts[entry.id] ? countText(state.counts[entry.id]) : ""].filter(Boolean).join(" · "));

      star(entry, head);
      const media = [hubPath(entry.video), ...(Array.isArray(entry.pictures) ? entry.pictures.map(hubPath) : [])].filter(Boolean);
      if (media.length) {
        const strip = make("div", "hub__media", body);
        media.forEach((url, at) => {
          if (at === 0 && hubPath(entry.video)) {
            const video = make("video", "", strip);
            video.controls = true;
            video.muted = true;
            video.preload = "metadata";
            video.src = url;
          } else {
            const picture = make("img", "", strip);
            picture.alt = "";
            picture.loading = "lazy";
            picture.src = url;
          }
        });
      }
      make("p", "hub__text", body, said(entry, "description"));
      const facts = make("ul", "hub__facts", body);
      const record = records.get(entry.id);
      make("li", "", facts, fill(T("Version {version}, updated on {date}"), { version: entry.version, date: new Date(entry.updated).toLocaleDateString(lang, { year: "numeric", month: "long", day: "numeric" }) }));
      if (record && record.source === "hub" && record.manifest.version !== entry.version) make("li", "", facts, fill(T("You have version {version}."), { version: record.manifest.version }));
      const expanded = record && moreAccess(record, entry);
      make("li", expanded ? "hub__warn" : "", facts, sitesOf(entry));
      make("li", "", facts, T("Plugins can read your pages and API keys. Site declarations are not enforced."));
      if (entry.internals) make("li", "hub__warn", facts, T("It uses parts of TypeR Studio that can change: an update of TypeR Studio may break it until its author follows."));
      make("li", "", facts, T("Read by TypeR Studio's team before it was listed. Free, under the MIT licence."));
      if (expanded) make("li", "hub__warn", facts, fill(T("Previously declared: {sites}"), { sites: record.manifest.network.join(", ") || T("No sites declared.") }));
      const consent = button(entry, body);
      if (expanded && stateOf(entry).act && !state.busy) consent.textContent = T("Allow and Update");
      const releases = Array.isArray(entry.history) && entry.history.length ? entry.history : [{ version: entry.version, date: entry.updated }];
      const history = make("details", "hub__history", body);
      make("summary", "", history, T("History") + " · " + T("What's New"));
      for (const release of releases) {
        const line = make("div", "hub__release", history);
        make("strong", "", line, release.version + " · " + release.date);
        const note = release.notes?.[lang] || release.notes?.en;
        if (note) make("p", "", line, note);
      }
      const links = make("div", "hub__links", body);
      const report = make("a", "btn btn--small hub__report", links, T("Report plugin…"));
      const issue = new URL(HUB_SOURCE + "/issues/new");
      issue.searchParams.set("title", "[" + entry.id + "] " + entry.version + " · ");
      issue.searchParams.set("body", entry.name + " " + entry.version + "\n" + SHARE + entry.id + "\n\n");
      report.href = issue.href;
      report.target = "_blank";
      report.rel = "noopener";
      const share = make("button", "btn btn--small", links, T("Copy Its Link"));
      share.type = "button";
      share.title = T("A link that opens this page in TypeR Studio");
      share.addEventListener("click", () => copy(SHARE + entry.id));
      const code = make("a", "btn btn--small", links, T("Read Its Code"));
      code.href = `${HUB_SOURCE}/tree/main/plugins/${entry.id}`;
      code.target = "_blank";
      code.rel = "noopener";
      if (record && record.source === "hub") {
        removalButton(links, record, render);
      }
    };

    const shelves = () => {
      const bar = make("div", "hub__bar", body);
      const find = make("input", "hub__find", bar);
      find.type = "search";
      find.placeholder = T("Search the plugins");
      find.value = state.find;
      find.setAttribute("aria-label", T("Search the plugins"));
      const shelf = make("select", "hub__shelf", bar);
      shelf.setAttribute("aria-label", T("Category"));
      [["", "All Categories"], ...CATEGORIES].forEach(([id, name]) => {
        if (id && !state.index.plugins.some((entry) => entry.category === id)) return;
        const option = make("option", "", shelf, T(name));
        option.value = id;
      });
      shelf.value = state.shelf;
      const filters = make("div", "hub__links hub__filters", body);
      for (const [mode, title] of [["recommended", T("Recommended by TypeR")], ["popular", T("Popular")], ["name", T("Name")]]) {
        const button = smallButton(filters, title, () => {
          state.sort = mode;
          filters.querySelectorAll("[data-sort]").forEach((item) => item.setAttribute("aria-pressed", String(item === button)));
          fillList();
        });
        button.dataset.sort = mode;
        button.setAttribute("aria-pressed", String(mode === state.sort));
      }
      const only = smallButton(filters, "★ " + T("Show favourites only"), () => {
        state.favourites = !state.favourites;
        only.setAttribute("aria-pressed", String(state.favourites));
        fillList();
      });
      only.classList.add("hub__only");
      only.setAttribute("aria-pressed", String(state.favourites));
      const list = make("div", "hub__list", body);
      const fillList = () => {
        list.textContent = "";
        const wanted = state.find.trim().toLowerCase();
        const shown = state.index.plugins
          .filter((entry) => !state.favourites || favourites.has(entry.id))
          .filter((entry) => !state.shelf || entry.category === state.shelf)
          .filter((entry) => !wanted || [entry.name, entry.description, entry.author, said(entry, "name"), said(entry, "description")].some((text) => String(text).toLowerCase().includes(wanted)))
          .sort((a, b) => {
            if (state.sort === "recommended" && Boolean(a.recommended) !== Boolean(b.recommended)) return a.recommended ? -1 : 1;
            const popularity = state.sort === "name" ? 0 : (state.counts[b.id] || 0) - (state.counts[a.id] || 0);
            return popularity || said(a, "name").localeCompare(said(b, "name"), lang);
          });
        if (!shown.length) {
          make("p", "hub__none", list, state.index.plugins.length ? T("No plugin matches.") : T("The hub has no plugins yet."));
          return;
        }
        shown.forEach((entry) => {
          const card = make("div", "hub__card", list);
          card.tabIndex = 0;
          card.setAttribute("role", "button");
          iconOf(entry, card);
          const names = make("div", "hub__names", card);
          make("div", "hub__name", names, said(entry, "name"));
          make("div", "hub__by", names, [fill(T("by {author}"), { author: entry.author }), state.counts[entry.id] ? countText(state.counts[entry.id]) : ""].filter(Boolean).join(" · "));
          make("div", "hub__about", names, said(entry, "description"));
          if (entry.recommended) make("span", "hub__pick", names, T("Recommended by TypeR"));
          star(entry, card, () => { if (state.favourites) fillList(); });
          button(entry, card);
          const open = () => {
            state.open = entry.id;
            render();
          };
          card.addEventListener("click", open);
          card.addEventListener("keydown", (event) => {
            if (event.target === card && (event.key === "Enter" || event.key === " ")) {
              event.preventDefault();
              open();
            }
          });
        });
      };
      find.addEventListener("input", () => {
        state.find = find.value;
        fillList();
      });
      shelf.addEventListener("change", () => {
        state.shelf = shelf.value;
        fillList();
      });
      fillList();
    };

    const render = () => {
      body.textContent = "";
      if (state.error) {
        make("p", "hub__none", body, state.error);
        const again = make("button", "btn", body, T("Try Again"));
        again.type = "button";
        again.addEventListener("click", load);
        return;
      }
      if (!state.index) {
        make("p", "hub__none", body, T("Reading the hub…"));
        return;
      }
      const entry = state.open && state.index.plugins.find((one) => one.id === state.open);
      if (entry) sheet(entry);
      else shelves();
    };
    const load = async () => {
      state.error = "";
      state.index = null;
      render();
      try {
        [state.index, state.counts] = await Promise.all([fetchIndex(), fetchCounts()]);
        if (state.open && !state.index.plugins.some((one) => one.id === state.open)) {
          App.toast(T("This plugin isn't on the hub."), true);
          state.open = "";
        }
      } catch (error) {
        state.error = error.message;
      }
      render();
    };
    load();
    const shown = App.dialog({ title: T("Plugins"), body, cancel: false, ok: T("Close"), link: { href: `${HUB_SOURCE}#readme`, label: T("Publish Yours…") } });
    // Wider than a question: the dialog is on the page as soon as it is asked for
    const modal = body.closest("dialog");
    if (modal) modal.classList.add("modal--hub");
    return shown;
  };

  // A plugin sent to the hub by who wrote it: as the .zip its form takes
  const sendToHub = async (record) => {
    const { manifest } = record;
    const missing = [];
    if (!manifest.author) missing.push(T("\"author\": your name"));
    if (!manifest.description) missing.push(T("\"description\": one sentence that says what it does"));
    if (!CATEGORIES.some(([id]) => id === manifest.category)) missing.push(fill(T("\"category\": one of {list}"), { list: CATEGORIES.map(([id]) => id).join(", ") }));
    if (manifest.license !== "MIT") missing.push(T("\"license\": \"MIT\", the licence of every plugin on the hub"));
    if (missing.length) {
      await App.dialog({ title: T("Before Sending It"), body: paragraphs(T("The hub needs these in manifest.json:"), ...missing), cancel: false });
      return;
    }
    const sure = await App.dialog({
      title: fill(T("Send {name} to the Hub"), { name: manifest.name }),
      body: paragraphs(
        T("TypeR Studio saves the plugin as a .zip. Drop it in the hub's form: the hub checks it, tells you there what to fix if anything, and it is listed once someone of TypeR Studio's team has read it."),
        T("Screenshots or a short video in a folder named hub, in the plugin's folder, are shown on its page."),
        T("Everything on the hub is free, with its code readable, under the MIT licence."),
      ),
      ok: T("Save the .zip"),
    });
    if (!sure) return;
    const file = `${record.id}-${manifest.version}.zip`;
    download(await archiveOf(record, true), file);
    await App.dialog({
      title: fill(T("Send {name} to the Hub"), { name: manifest.name }),
      body: fill(T("{file} is saved. Open the hub's form and drop it in its first box."), { file }),
      link: { href: `${HUB_SOURCE}/issues/new?template=publish.yml&title=${encodeURIComponent(`Publish: ${manifest.name} ${manifest.version}`)}`, label: T("Open the Form") },
      cancel: false,
      ok: T("Close"),
    });
  };

  const toggleDeveloper = async () => {
    const enable = !developer();
    if (!write(DEVELOPER, enable ? "1" : null)) return;
    if (!enable) {
      for (const record of records.values()) {
        if (record.source !== "folder" || !record.enabled) continue;
        record.enabled = false;
        stop(record.id);
        await keep(record);
      }
      unwatch();
    }
    syncSoon();
  };
  const off = asked.get("plugins") === "off";
  const restart = () => {
    const target = new URL(location.href);
    if (off) return location.reload();
    target.searchParams.set("plugins", "off");
    location.replace(target.href);
  };
  const FIXED = [
    { label: "Browse Plugins…", action: () => { showHub(); } },
    { label: "Installed Plugins…", action: () => { showInstalled(); } },
    { label: "Install Plugin from File…", enabled: () => !off, action: () => { pickFile(); } },
    null,
    { label: "Developer Mode", check: developer, action: toggleDeveloper },
    { label: "New Plugin…", enabled: () => !off && developer(), action: () => { newPlugin(); } },
    { label: "Load Plugin Folder…", enabled: () => !off && developer(), action: () => { pickFolder(); } },
    { label: off ? "Restart with plugins" : "Restart without plugins", action: restart },
    { label: "Reload Plugins", enabled: () => !off && Array.from(records.values()).some((record) => record.enabled), action: () => { reloadAll(); } },
    // The guide and the reference (web/plugins/index.html), in French or in English
    { label: "Plugin Guide", action: () => { window.open(`${DOCS}?lang=${lang === "fr" ? "fr" : "en"}`, "_blank", "noopener"); } },
  ];

  /* ------------------------------- starting ------------------------------ */

  // ?plugins=off: the page without its plugins, for when one of them is in the way

  // The start's look at the hub, for who waits for its end
  let followed = Promise.resolve();
  const boot = async () => {
    sync();
    let rows = [];
    try {
      rows = await inStore("readonly", (store) => store.getAll());
    } catch (error) {
      console.warn("TypeR plugins: nothing can be read", error);
    }
    rows.forEach((record) => records.set(record.id, record));
    // The one that never came back from its first lines last time
    const stuck = read(STARTING);
    write(STARTING, null);
    if (stuck && records.has(stuck)) {
      const record = records.get(stuck);
      record.enabled = false;
      record.failed = T("TypeR Studio didn't finish starting with it.");
      logError(record, record.failed);
      await keep(record);
      App.toast(fill(T("{plugin} is turned off: TypeR Studio didn't finish starting with it."), { plugin: record.manifest.name }), true);
    }
    if (off) {
      // Only this launch skips plugins. A normal reload must recover the usual setup.
      const clean = new URL(location.href);
      clean.searchParams.delete("plugins");
      history.replaceState(null, "", clean.href);
      if (records.size) App.toast(T("Plugins are off for now: reload the page to get them back."), true);
      return;
    }
    for (const record of records.values()) {
      if (record.revoked) removed.add(record.id);
      if (removed.has(record.id)) await revoke(record);
      if (record.source === "folder" && !developer() && record.enabled) {
        record.enabled = false;
        await keep(record);
      }
    }
    const index = records.size ? await checkHub() : null;
    for (const record of sorted()) {
      if (!runnable(record) || live.has(record.id)) continue;
      // What a folder holds now, when the browser still lets it be read; else as it was last
      if (record.source === "folder" && record.handle && await allowed(record.handle, false)) {
        await reread(record, true);
        watch();
      } else await start(record);
    }
    sync();
    followed = followHub(index);
    // A plugin's link (the hub's Copy Its Link): its page, once, and the address left clean
    const wanted = asked.get("plugin");
    if (wanted && ID.test(wanted)) {
      asked.delete("plugin");
      const rest = asked.toString();
      window.history.replaceState(null, "", window.location.pathname + (rest ? `?${rest}` : "") + window.location.hash);
      showHub(wanted);
    }
  };

  window.TypeRPlugins = {
    API,
    define: (key, run) => { pending.set(key, run); },
    installFile,
    // The formats that plugins read: for opening a file (app.js), and the Open window's list
    reads: (name) => Boolean(readerOf(name)),
    openFile,
    openTypes: () => formats.filter((format) => format.open).map((format) => ({ description: format.name, accept: { "application/octet-stream": format.extensions.map((extension) => `.${extension}`) } })),
    // For tests: the page in front as a plugin's format makes it, { blob, name }
    exportAs: (pluginId, formatId) => {
      const format = formats.find((known) => known.plugin.manifest.id === pluginId && known.id === formatId);
      return format ? exportWith(format) : null;
    },
    // For tests and scripts: a plugin from its files ({ path: text or Blob }), as if its folder
    // had been loaded
    async loadFiles(given) {
      if (!developer()) throw problem(T("Developer Mode"));
      const files = {};
      Object.keys(given).forEach((path) => { files[path] = given[path] instanceof Blob ? given[path] : new Blob([given[path]], { type: typeOf(path) }); });
      return install(await asPlugin(files), "folder");
    },
    // For tests too: a new plugin made in a folder (a directory handle), as New Plugin… does
    // once the place is chosen
    createIn: async (parent, { name, author }) => createIn(parent, slug(name), await starter({ id: slug(name), name, author: author || "" })),
    remove,
    list: () => sorted().map((record) => ({ id: record.id, name: record.manifest.name, version: record.manifest.version, source: record.source, enabled: record.enabled, running: live.has(record.id), failed: record.failed || "" })),
    showInstalled,
    showHub,
    // For tests: the hub's list as it is read, a plugin installed from it by its id, and the
    // start's look at the hub (updates, plugins taken down) once it is over
    hub: {
      list: fetchIndex,
      follow: async () => followHub(await checkHub()),
      followed: () => followed,
    },
    ready: boot(),
  };
})();
