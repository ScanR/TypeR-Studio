// Checks the plugins (web/plugins.js) in a real page: a plugin loaded from its files gets its
// commands in the menus, the shortcuts and the search; what a command changes is one step of
// the history; a plugin that fails stops alone; a .typerplugin file is asked about, then
// installed; and what is installed is still there after the page is reloaded.
//
//   node scripts/test-plugins.js [-v]        -v lists every check
//
// Needs Google Chrome (CHROME) and desktop/node_modules (npm install in desktop/, or PLAYWRIGHT
// for playwright-core elsewhere).
const crypto = require("crypto");
const http = require("http");
const fs = require("fs");
const path = require("path");
const REPO = path.resolve(__dirname, "..");
const { chromium } = require(process.env.PLAYWRIGHT || path.join(REPO, "desktop", "node_modules", "playwright-core"));
const CHROME = process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".wasm": "application/wasm", ".md": "text/markdown" };

const first = async () => {
  const App = window.TypeRApp;
  const PS = window.TypeRPhotoshop;
  const Plugins = window.TypeRPlugins;
  const Kit = window.TypeRKit;
  const log = [];
  const ok = (name, cond, extra) => log.push(`${cond ? "ok  " : "FAIL"} ${name}${extra ? "  " + extra : ""}`);
  const wait = (ms) => new Promise((done) => setTimeout(done, ms));
  const manifest = (more) => JSON.stringify(Object.assign({ id: "test-plugin", name: "Test Plugin", version: "1.0.0", author: "Someone", api: 1 }, more));
  const rows = (menu) => {
    const button = Array.from(document.querySelectorAll(".menu__button")).find((one) => one.textContent === menu);
    return button ? Array.from(button.parentElement.querySelectorAll(":scope > .menu__list > .menu__item, :scope > .menu__list > .menu__subwrap > .menu__item")).map((row) => row.firstElementChild.textContent.trim()) : null;
  };
  const keysOf = (menu, label) => {
    const button = Array.from(document.querySelectorAll(".menu__button")).find((one) => one.textContent === menu);
    const row = Array.from(button.parentElement.querySelectorAll(".menu__item")).find((one) => one.firstElementChild.textContent.trim() === label);
    const keys = row && row.querySelector("kbd");
    return keys ? keys.textContent : "";
  };
  await Plugins.ready;

  ok("the Plugins menu is there before any plugin", JSON.stringify(rows("Plugins")) === JSON.stringify(["Browse Plugins…", "Installed Plugins…", "Install Plugin from File…", "Developer Mode", "New Plugin…", "Load Plugin Folder…", "Restart without plugins", "Reload Plugins", "Plugin Guide"]), JSON.stringify(rows("Plugins")));
  ok("its commands can be given keys", App.plugins.commandIds().includes("Plugins:Installed Plugins…"));

  const developer = App.plugins.commandById("Plugins:Developer Mode");
  const folderItem = App.plugins.commandById("Plugins:Load Plugin Folder…");
  ok("folders are off by default", !folderItem.enabled() && await Plugins.loadFiles({}).then(() => false, () => true));
  await developer.action();
  ok("developer mode unlocks folders", folderItem.enabled());
  const main = `
    window.testPlugin = { ran: 0, events: [] };
    typer.commands.add({ id: "hello", label: typer.t("Say Hello"), keys: "ctrl+shift+alt+y", run() { window.testPlugin.ran++; } });
    typer.commands.add({ id: "save", label: "Takes Save's Keys", keys: "Cmd+S", run() {} });
    typer.commands.add({ id: "merge", label: "After Merge Down", menu: "Layer", after: "Merge Down", run() {} });
    typer.commands.add({ id: "filter", label: "In Filter", menu: "Filter", when: "document", run() {} });
    typer.commands.add({ id: "two", label: "Two Layers", when: "document", run() {
      typer.internals.Photoshop.ops.newLayer("one");
      typer.internals.Photoshop.ops.newLayer("two");
    } });
    typer.commands.add({ id: "later", label: "Two Layers Later", async run() {
      typer.internals.Photoshop.ops.newLayer("three");
      await new Promise((done) => setTimeout(done, 30));
      typer.internals.Photoshop.ops.newLayer("four");
    } });
    typer.commands.add({ id: "throws", label: "Throws", run() { throw new Error("on purpose"); } });
    typer.ui.style(".test-plugin { color: red; }");
    typer.on("change", () => window.testPlugin.events.push("change"));
    typer.onUnload(() => { window.testPlugin.unloaded = true; });
    typer.storage.set("kept", { amount: 3 });
    const lib = await typer.load("lib.js");
    window.testPlugin.lib = lib.double(4);
    window.testPlugin.text = await typer.files.text("data/note.txt");
    window.testPlugin.files = typer.files.list();
    window.testPlugin.kept = typer.storage.get("kept").amount + typer.storage.get("missing", 10);
    window.testPlugin.typer = typer;
  `;
  const record = await Plugins.loadFiles({ "manifest.json": manifest(), "main.js": main, "lib.js": "return { double: (value) => value * 2 };", "data/note.txt": "a note", "locales/fr.json": JSON.stringify({ "Say Hello": "Dire bonjour" }) });
  await wait(50);
  ok("a plugin loads from its files", record && !record.failed && Plugins.list()[0].running, record && record.failed);
  ok("its other script ran and answered", window.testPlugin.lib === 8);
  ok("it reads its own files", window.testPlugin.text === "a note" && window.testPlugin.files.join() === "data/note.txt,lib.js,locales/fr.json,main.js,manifest.json", window.testPlugin.files.join());
  ok("it keeps what it stores", window.testPlugin.kept === 13);
  ok("its commands are in the Plugins menu", ["Say Hello", "Takes Save's Keys", "Two Layers", "Throws"].every((label) => rows("Plugins").includes(label)), JSON.stringify(rows("Plugins")));
  ok("a command placed after a row comes after it", rows("Layer").indexOf("After Merge Down") === rows("Layer").indexOf("Merge Down") + 1 && rows("Layer").indexOf("Merge Down") >= 0);
  ok("a command placed in a menu goes at its end", rows("Filter")[rows("Filter").length - 1] === "In Filter", JSON.stringify(rows("Filter")));
  ok("placed commands are not in the Plugins menu too", !rows("Plugins").includes("In Filter") && !rows("Plugins").includes("After Merge Down"));
  ok("its keys are written TypeR Studio's way", App.plugins.commandById("Plugins:test-plugin.hello").keys === "Alt+Shift+Cmd+Y", App.plugins.commandById("Plugins:test-plugin.hello").keys);
  ok("the menu shows them", keysOf("Plugins", "Say Hello").length > 0, keysOf("Plugins", "Say Hello"));
  ok("keys TypeR Studio uses are not a plugin's", App.plugins.commandById("Plugins:test-plugin.save").keys === "" && App.plugins.commandById("File:Save").keys === "Cmd+S");
  ok("every command is known by its id", ["hello", "save", "merge", "filter", "two", "throws"].every((id) => App.plugins.commandIds().includes(`Plugins:test-plugin.${id}`)));

  const typer = window.testPlugin.typer;
  ok("typer.commands.run runs the plugin's own", typer.commands.run("hello") === true && window.testPlugin.ran === 1);
  ok("a command that needs a page is greyed without one", typer.commands.run("two") === false);
  ok("typer.document is null without a page", typer.document === null && typer.documents.length === 0);

  PS.ops.newDocument({ name: "page", width: 300, height: 200, resolution: 72, background: "#ffffff" });
  await wait(50);
  const doc = PS.app.doc;
  ok("typer.document is the page in front", typer.document && typer.document.name === "page" && typer.document.width === 300 && typer.document.height === 200 && typer.documents.length === 1);

  // The page's layers, their pixels and their text
  const page = typer.document;
  ok("the page lists its layers", page.layers.length === 1 && page.layers[0].kind === "pixels" && page.active === true, page.layers.map((layer) => `${layer.kind}:${layer.name}`).join());
  const red = new ImageData(20, 10);
  for (let i = 0; i < red.data.length; i += 4) red.data.set([255, 0, 0, 255], i);
  const added = page.addLayer({ name: "Red", image: red, left: 30, top: 40 });
  ok("addLayer adds a pixel layer with its picture, on top", page.layers.length === 2 && page.layers[0] === added && added.name === "Red" && added.kind === "pixels" && JSON.stringify(added.bounds) === JSON.stringify({ left: 30, top: 40, width: 20, height: 10 }), JSON.stringify(added.bounds));
  const seen = added.pixels();
  ok("pixels() reads it back", seen && seen.left === 30 && seen.top === 40 && seen.image.width === 20 && seen.image.height === 10 && Array.from(seen.image.data.slice(0, 4)).join() === "255,0,0,255");
  for (let i = 0; i < seen.image.data.length; i += 4) seen.image.data.set([0, 0, 255, 255], i);
  added.setPixels(seen.image, { left: 50, top: 60 });
  const moved = added.pixels();
  ok("setPixels writes new ones, where asked", moved.left === 50 && moved.top === 60 && Array.from(moved.image.data.slice(0, 4)).join() === "0,0,255,255", `${moved.left},${moved.top} ${Array.from(moved.image.data.slice(0, 4)).join()}`);
  const whole = page.pixels();
  const pixelAt = (x, y) => Array.from(whole.image.data.slice((y * 300 + x) * 4, (y * 300 + x) * 4 + 4)).join();
  ok("page.pixels() is the page as it looks", whole.image.width === 300 && whole.image.height === 200 && pixelAt(55, 65) === "0,0,255,255" && pixelAt(5, 5) === "255,255,255,255", `${pixelAt(55, 65)} ${pixelAt(5, 5)}`);
  added.set({ name: "Blue", opacity: 50, visible: false });
  ok("set() changes a layer", added.name === "Blue" && added.opacity === 50 && added.visible === false);
  ok("a layer is the same object each time", page.layers[0] === added && page.layer(added.id) === added && typer.document === page);
  page.layers[1].select();
  added.select({ add: true });
  ok("select() chooses layers", page.activeLayers.length === 2 && page.activeLayers[0] === added);
  added.select();
  added.move(5, -5);
  ok("move() moves one", added.bounds.left === 55 && added.bounds.top === 55, JSON.stringify(added.bounds));
  const stepsBefore = doc.historyIndex;
  page.batch("Three Things", () => {
    added.set({ visible: true });
    added.move(1, 1);
    added.set({ opacity: 80 });
  });
  ok("batch() makes one step of several changes", doc.historyIndex === stepsBefore + 1 && doc.history[doc.historyIndex].name === "Three Things" && added.opacity === 80, `${doc.historyIndex - stepsBefore} steps`);
  const words = page.addText({ text: "Hello\nthere", x: 100, y: 100, size: 20, color: "#ff0000", align: "center" });
  ok("addText adds a text layer in the style asked", words.kind === "text" && words.text === "Hello\nthere" && words.style.size === 20 && words.style.color === "#ff0000" && words.style.align === "center" && page.layers.length === 3, JSON.stringify(words.style));
  words.set({ text: "Changed", size: 30, tracking: 50, leading: 40 });
  ok("set() changes a text and its style", words.text === "Changed" && words.style.size === 30 && words.style.tracking === 50 && words.style.leading === 40, `${words.text} ${JSON.stringify(words.style)}`);
  words.set({ leading: "auto" });
  ok("and gives the leading back to Auto", words.style.leading === null);
  const fonts = typer.fonts.list();
  const other = fonts.find((font) => font.id !== words.style.font);
  ok("typer.fonts.list names the fonts there are", fonts.length > 1 && fonts.every((font) => font.id && font.name && font.family), String(fonts.length));
  const fontSet = other ? await words.setFont(other.id) : false;
  ok("setFont gives a text another font", fontSet === true && words.style.font === other.id && words.style.family === other.family, `${fontSet} ${words.style.font}`);
  ok("and says so when the font isn't there", (await words.setFont("NoSuchFont-Regular")) === false && words.style.font === other.id);
  ok("a pixel layer has no text", added.text === null && added.style === null);

  // Its settings: declared once, kept, and their dialog made for it
  let saved = null;
  typer.settings.add([{ id: "amount", label: "Amount", type: "number", value: 12, min: 1, max: 99 }, { id: "soft", label: "Soft", type: "checkbox", value: false }], (values) => { saved = values; });
  await wait(20);
  ok("a setting is its default until it is changed", typer.settings.get("amount") === 12 && typer.settings.get("soft") === false);
  ok("its settings are in the Plugins menu", rows("Plugins").includes("Test Plugin Settings…"), JSON.stringify(rows("Plugins")));
  const shown = typer.settings.show();
  await wait(50);
  const amount = document.querySelector("dialog[open] input[type=number]");
  ok("their dialog holds the fields declared", amount && amount.value === "12" && /Test Plugin Settings/.test(document.querySelector("dialog[open] .modal__head").textContent));
  amount.value = "30";
  document.querySelector("dialog[open] .modal__foot .btn--main").click();
  ok("saved, they are kept and the plugin is told", (await shown) === true && typer.settings.get("amount") === 30 && saved && saved.amount === 30 && saved.soft === false, JSON.stringify(saved));
  typer.settings.set("amount", 5);
  ok("the plugin can set one itself", typer.settings.get("amount") === 5);
  let complaint = "";
  try {
    added.set({ text: "no" });
  } catch (error) {
    complaint = error.message;
  }
  ok("and says so when given one", /text layer/.test(complaint), complaint);
  page.select({ left: 10, top: 10, width: 50, height: 40 });
  ok("select() selects a rectangle", JSON.stringify(page.selection) === JSON.stringify({ left: 10, top: 10, width: 50, height: 40 }), JSON.stringify(page.selection));
  page.deselect();
  ok("deselect() drops it", page.selection === null);
  words.remove();
  complaint = "";
  try {
    complaint = words.name;
  } catch (error) {
    complaint = error.message;
  }
  ok("remove() takes a layer away, and it says it is gone", words.exists === false && page.layers.length === 2 && /no longer/.test(complaint), complaint);
  added.remove();
  ok("the page is as it was", page.layers.length === 1);

  // A panel of the plugin's, among TypeR Studio's
  const panel = typer.panels.add({ id: "notes", title: "Notes", width: 260, height: 180 });
  panel.element.textContent = "what the plugin shows";
  await wait(50);
  const pane = document.getElementById("pane-plugin-test-plugin--notes");
  const paneBox = pane && pane.getBoundingClientRect();
  ok("typer.panels.add shows a panel, with its title and its box", pane && !pane.hidden && pane.querySelector(".dock__head > span").textContent === "Notes" && pane.contains(panel.element) && panel.visible === true && Math.round(paneBox.width) === 260, pane ? `${Math.round(paneBox.width)}x${Math.round(paneBox.height)}` : "no pane");
  ok("with what a panel's title bar has", Boolean(pane.querySelector(".dock__float")) && Boolean(pane.querySelector(".tab__close")) && pane.classList.contains("is-floating"));
  ok("the Plugins menu shows and hides it", rows("Plugins").includes("Notes") && App.plugins.commandIds().includes("Plugins:test-plugin.panel-notes"));
  typer.commands.run("Plugins:test-plugin.panel-notes");
  ok("hidden from the menu", pane.hidden && panel.visible === false);
  panel.show();
  ok("shown again by the plugin", !pane.hidden && panel.visible === true);
  pane.querySelector(".tab__close").click();
  ok("closed by its own button", pane.hidden && panel.visible === false);
  panel.show();
  pane.querySelector(".dock__float").click();
  await wait(50);
  ok("docked like any other", !pane.hidden && !pane.classList.contains("is-floating") && panel.visible === true);

  // A kind of file of the plugin's: read, each picture a page, and written from the page
  typer.formats.add({
    id: "list",
    name: "Picture List",
    extensions: [".PicList"],
    async open(file) {
      return (await file.text()).trim().split("\n").map((line, index) => {
        const [width, height] = line.split("x").map(Number);
        const image = new ImageData(width, height);
        image.data.fill(255);
        return { name: `made-${index + 1}`, image };
      });
    },
    save: (shown) => `${shown.name}:${shown.width}x${shown.height}`,
  });
  await wait(50);
  ok("a format that writes is in File, after the other exports", rows("File").indexOf("Export as Picture List…") === rows("File").indexOf("Export as WebP…") + 1 && rows("File").indexOf("Export as WebP…") >= 0, JSON.stringify(rows("File").slice(8, 16)));
  ok("its extension is known, whatever the case", Plugins.reads("pages.PICLIST") && !Plugins.reads("pages.png") && Plugins.openTypes().length === 1);
  const written = await Plugins.exportAs("test-plugin", "list");
  ok("save() makes the file of the page in front", written && written.name === "page.piclist" && (await written.blob.text()) === "page:300x200", written && written.name);
  const openBefore = PS.app.docs.length;
  await App.openFiles([new File(["40x30\n50x20"], "two.piclist")]);
  const one = PS.app.docs.find((other) => other.name === "made-1");
  const two = PS.app.docs.find((other) => other.name === "made-2");
  ok("a file of its extension opens through open(), each picture a page", PS.app.docs.length === openBefore + 2 && one && one.width === 40 && one.height === 30 && two && two.width === 50 && two.height === 20 && typer.documents.length === 3, PS.app.docs.map((other) => other.name).join());
  ok("only the page in front can be changed", (() => {
    try {
      page.addLayer({ name: "no" });
      return false;
    } catch (error) {
      return /not the page in front/.test(error.message);
    }
  })());
  PS.setActiveDoc(doc);
  await wait(50);

  let at = doc.historyIndex;
  let count = doc.state.layers.length;
  typer.commands.run("two");
  ok("what a command changes is one step of the history", doc.historyIndex === at + 1 && doc.state.layers.length === count + 2 && doc.history[doc.historyIndex].name === "Two Layers", `${doc.historyIndex - at} steps, "${doc.history[doc.historyIndex].name}"`);
  PS.ops.undo();
  ok("one Undo takes it back", doc.state.layers.length === count);
  at = doc.historyIndex;
  count = doc.state.layers.length;
  await typer.commands.run("later");
  ok("an async command's too", doc.historyIndex === at + 1 && doc.state.layers.length === count + 2 && doc.history[doc.historyIndex].name === "Two Layers Later", `${doc.historyIndex - at} steps`);
  const pendingEdit = typer.commands.run("later");
  PS.ops.newLayer("manual");
  await pendingEdit;
  PS.ops.undo();
  ok("Undo keeps the manual edit made while a command awaited", doc.state.layers.some((layer) => layer.name === "manual"));
  PS.ops.undo();
  ok("the manual edit still has its own Undo", !doc.state.layers.some((layer) => layer.name === "manual") && doc.state.layers.some((layer) => layer.name === "three"));
  PS.ops.undo();
  const waiting = page.batch("Waiting", async () => { await wait(20); });
  PS.ops.newLayer("during batch");
  const original = doc.history[doc.historyIndex].name;
  await waiting;
  ok("a batch cannot rename an unrelated edit", doc.history[doc.historyIndex].name === original);
  PS.ops.undo();
  ok("typer.on hears the page change", window.testPlugin.events.includes("change"));
  ok("a command of TypeR Studio runs by its id", typer.commands.run("Select:All") === true && Boolean(doc.state.selection));
  ok("an unknown command doesn't", typer.commands.run("Nothing:There") === false);

  typer.commands.run("throws");
  ok("a command that throws is told, and nothing else stops", /on purpose/.test(document.getElementById("toast").textContent) && Plugins.list()[0].running, document.getElementById("toast").textContent);

  // A dialog with fields: filled and accepted
  const asked = typer.ui.dialog({ title: "Ask", fields: [{ id: "amount", label: "Amount", type: "number", value: 5, max: 9 }, { id: "keep", label: "Keep", type: "checkbox", value: true }, { id: "mode", label: "Mode", options: [["a", "A"], ["b", "B"]], value: "b" }] });
  await wait(50);
  const modal = document.getElementById("modal");
  const inputs = Array.from(modal.querySelectorAll("input, select"));
  ok("typer.ui.dialog shows its fields", modal.open && inputs.length === 3 && inputs[0].max === "9" && inputs[2].value === "b");
  inputs[0].value = "7";
  modal.querySelector(".btn--main").click();
  const values = await asked;
  ok("and gives their values, numbers as numbers", values && values.amount === 7 && values.keep === true && values.mode === "b", JSON.stringify(values));

  // A style sheet of the plugin's is there while it runs
  ok("typer.ui.style adds a style sheet", document.querySelectorAll('style[data-plugin="test-plugin"]').length === 1);

  // The same plugin loaded again: nothing of the first time is left
  await Plugins.loadFiles({ "manifest.json": manifest({ version: "1.0.1" }), "main.js": "typer.commands.add({ id: \"only\", label: \"Only One\", run() {} });" });
  await wait(50);
  ok("loaded again, what it had added is taken back", window.testPlugin.unloaded === true && document.querySelectorAll('style[data-plugin="test-plugin"]').length === 0 && !rows("Plugins").includes("Say Hello") && rows("Plugins").includes("Only One") && !rows("Layer").includes("After Merge Down") && !rows("Filter").includes("In Filter"), JSON.stringify(rows("Plugins")));
  ok("the menus it was in are as they were", rows("Filter")[rows("Filter").length - 1] !== "In Filter" && Plugins.list().length === 1 && Plugins.list()[0].version === "1.0.1");
  ok("its panel is out of sight, and out of the menu", document.getElementById("pane-plugin-test-plugin--notes").hidden && !rows("Plugins").includes("Notes") && document.getElementById("pane-plugin-test-plugin--notes").querySelector(".pane__plugin").textContent === "");
  // The plugin back with its panel: found where it was left, docked
  await Plugins.loadFiles({ "manifest.json": manifest({ version: "1.0.2" }), "main.js": "typer.commands.add({ id: \"only\", label: \"Only One\", run() {} });\nwindow.testPanel = typer.panels.add({ id: \"notes\", title: \"Notes\" });\nwindow.testPanel.element.textContent = \"back\";" });
  await wait(50);
  ok("back, its panel is where it was left", !document.getElementById("pane-plugin-test-plugin--notes").hidden && !document.getElementById("pane-plugin-test-plugin--notes").classList.contains("is-floating") && window.testPanel.visible === true);

  // Plugins that fail
  const broken = await Plugins.loadFiles({ "manifest.json": manifest({ id: "broken-plugin", name: "Broken" }), "main.js": "typer.commands.add({ id: \"a\", label: \"Never\", run() {} });\nconst x = ;\n" });
  ok("a script that isn't JavaScript stops its plugin, with the line", Boolean(broken.failed) && /main\.js:2/.test(broken.failed) && !Plugins.list().find((one) => one.id === "broken-plugin").running, broken.failed);
  const thrower = await Plugins.loadFiles({ "manifest.json": manifest({ id: "thrower-plugin", name: "Thrower" }), "main.js": "typer.commands.add({ id: \"a\", label: \"Half There\", run() {} });\n\nnoSuchThing();\n" });
  await wait(50);
  ok("a plugin that throws as it starts stops, with the line", /noSuchThing/.test(thrower.failed) && /main\.js:3/.test(thrower.failed), thrower.failed);
  ok("and leaves nothing behind", !rows("Plugins").includes("Half There"));
  let refused = "";
  try {
    await Plugins.loadFiles({ "manifest.json": manifest({ id: "Bad Id" }), "main.js": "" });
  } catch (error) {
    refused = error.message;
  }
  ok("a manifest without a proper id is refused", /"id"/.test(refused), refused);
  try {
    refused = "";
    await Plugins.loadFiles({ "manifest.json": manifest({ id: "newer-plugin", api: 99 }), "main.js": "" });
  } catch (error) {
    refused = error.message;
  }
  ok("a plugin written for a later TypeR Studio is refused", /newer/.test(refused), refused);
  await Plugins.remove("broken-plugin");
  await Plugins.remove("thrower-plugin");

  // A .typerplugin file: asked about, then installed
  const bytes = (text) => new TextEncoder().encode(text);
  const archive = await Kit.writeArchive([
    { name: "shared-plugin/manifest.json", data: bytes(manifest({ id: "shared-plugin", name: "Shared Plugin", network: ["api.example.com"] })) },
    { name: "shared-plugin/main.js", data: bytes("typer.commands.add({ id: \"shared\", label: \"Shared Command\", run() { window.sharedRan = true; } });") },
    { name: "__MACOSX/shared-plugin/._main.js", data: bytes("junk") },
  ]);
  const installing = Plugins.installFile(new File([archive], "shared-plugin-1.0.0.typerplugin"));
  await wait(150);
  const said = modal.textContent;
  ok("a shared plugin is asked about first", modal.open && /Install Shared Plugin\?/.test(said) && /Nobody has reviewed/.test(said) && /api\.example\.com/.test(said) && !rows("Plugins").includes("Shared Command"), said.slice(0, 120));
  modal.querySelector(".btn--main").click();
  ok("and installed once agreed to", (await installing) === true && rows("Plugins").includes("Shared Command"));
  const cancelled = Plugins.installFile(new File([archive], "shared-plugin-1.0.0.typerplugin"));
  await wait(150);
  ok("installing it again says what it replaces", /replaces version 1\.0\.0/.test(modal.textContent));
  Array.from(modal.querySelectorAll(".btn")).find((button) => !button.classList.contains("btn--main")).click();
  ok("cancelled, nothing changes", (await cancelled) === false);
  const notOne = await Plugins.installFile(new File([bytes("not a zip")], "nothing.typerplugin"));
  ok("a file that isn't a plugin is refused", notOne === false && /can't be installed/.test(document.getElementById("toast").textContent));

  // Installed Plugins: turning one off takes its commands away
  Plugins.showInstalled();
  await wait(50);
  const shared = Array.from(modal.querySelectorAll(".plugins__row")).find((row) => /Shared Plugin/.test(row.textContent));
  ok("Installed Plugins lists them", modal.querySelectorAll(".plugins__row").length === 2 && Boolean(shared) && /not reviewed/.test(shared.textContent));
  const logBox = modal.querySelector(".plugins__log");
  let diagnostic = "";
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (value) => { diagnostic = value; } } });
  logBox.querySelector("button").click();
  delete navigator.clipboard;
  ok("the diagnostic survives a plugin reload", /test-plugin/.test(diagnostic) && /on purpose/.test(diagnostic));
  shared.querySelector(".plugins__remove").click();
  shared.querySelector(".plugins__confirm button").click();
  ok("removal can be cancelled", !shared.querySelector(".plugins__confirm") && Plugins.list().length === 2);
  shared.querySelector("input").click();
  await wait(100);
  ok("a plugin turned off loses its commands", !rows("Plugins").includes("Shared Command") && Plugins.list().find((one) => one.id === "shared-plugin").enabled === false);
  Array.from(modal.querySelectorAll(".plugins__row")).find((row) => /Shared Plugin/.test(row.textContent)).querySelector("input").click();
  await wait(100);
  ok("turned on again, it has them back", rows("Plugins").includes("Shared Command"));
  modal.querySelector(".btn--main").click();

  // A new plugin, in a folder (the browser's own, which needs no one to choose it): made,
  // loaded, and loaded again when one of its files is saved
  const parent = await navigator.storage.getDirectory();
  await parent.removeEntry("my-plugin", { recursive: true }).catch(() => {});
  const made = await Plugins.createIn(parent, { name: "My Plugin", author: "Me" });
  await wait(50);
  const folder = await parent.getDirectoryHandle("my-plugin");
  const names = [];
  for await (const name of folder.keys()) names.push(name);
  ok("New Plugin makes its folder", made && !made.failed && ["main.js", "manifest.json", "typer-api.md", "typer.d.ts"].every((name) => names.includes(name)), names.join());
  ok("and loads it, its first command in the menu", rows("Plugins").includes("Say Hello") && Plugins.list().find((one) => one.id === "my-plugin").source === "folder");
  typer.commands.run("Plugins:my-plugin.hello");
  ok("which says hello from the page", /Hello from page/.test(document.getElementById("toast").textContent), document.getElementById("toast").textContent);
  const save = async (name, content) => {
    const writable = await (await folder.getFileHandle(name)).createWritable();
    await writable.write(content);
    await writable.close();
  };
  await wait(1100);
  await save("main.js", "typer.commands.add({ id: \"saved\", label: \"Saved Again\", keys: \"Alt+Shift+Cmd+Y\", run() { window.savedRan = (window.savedRan || 0) + 1; } });");
  await wait(3500);
  ok("a file saved loads the plugin again", rows("Plugins").includes("Saved Again") && !rows("Plugins").includes("Say Hello"), JSON.stringify(rows("Plugins")));
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Y", code: "KeyY", altKey: true, shiftKey: true, metaKey: true, bubbles: true, cancelable: true }));
  ok("its keys run the command", window.savedRan === 1);
  typer.commands.run("Edit:Search…");
  await wait(50);
  const field = document.querySelector(".search input");
  field.value = "saved again";
  field.dispatchEvent(new Event("input", { bubbles: true }));
  await wait(50);
  ok("Edit > Search finds it", /Saved Again/.test(document.querySelector(".search").textContent), document.querySelector(".search").textContent.slice(0, 80));
  field.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await wait(1100);
  await save("main.js", "typer.commands.add({ id: \"saved\", label: \"Saved Again\", run() {} });\nthis is not JavaScript\n");
  await wait(3500);
  ok("a save that breaks it says where, and takes its commands away", !rows("Plugins").includes("Saved Again") && /main\.js:2/.test(Plugins.list().find((one) => one.id === "my-plugin").failed), Plugins.list().find((one) => one.id === "my-plugin").failed);
  await wait(1100);
  await save("main.js", "typer.commands.add({ id: \"saved\", label: \"Mended\", run() {} });");
  await wait(3500);
  ok("and the next save mends it", rows("Plugins").includes("Mended") && Plugins.list().find((one) => one.id === "my-plugin").failed === "");
  await save("manifest.json", manifest({ id: "my-plugin", name: "My Plugin", network: ["new.example.com"] }));
  await save("main.js", "window.unapproved = true;");
  window.dispatchEvent(new Event("focus"));
  await wait(300);
  ok("folder reload keeps the approved code when a site is added", !window.unapproved && rows("Plugins").includes("Mended") && /new.example.com/.test(document.getElementById("toast").textContent));
  Plugins.showInstalled();
  const mine = Array.from(modal.querySelectorAll(".plugins__row")).find((row) => row.textContent.includes("My Plugin"));
  mine.querySelector(".plugins__remove").click();
  mine.querySelector(".plugins__confirm button:last-child").click();
  await wait(100);
  ok("confirmed removal clears the local diagnostic", !localStorage.getItem("typer.plugins.log.my-plugin"));
  modal.querySelector(".btn--main").click();
  await parent.removeEntry("my-plugin", { recursive: true }).catch(() => {});
  ok("removed, it is gone", !rows("Plugins").includes("Mended") && Plugins.list().length === 2);
  return log;
};

// After the page is reloaded
const second = async () => {
  const App = window.TypeRApp;
  const Plugins = window.TypeRPlugins;
  const log = [];
  const ok = (name, cond, extra) => log.push(`${cond ? "ok  " : "FAIL"} ${name}${extra ? "  " + extra : ""}`);
  await Plugins.ready;
  await new Promise((done) => setTimeout(done, 100));
  const list = Plugins.list();
  ok("the plugins are still there after a reload", list.length === 2 && list.every((one) => one.running), JSON.stringify(list));
  ok("with their commands", App.plugins.commandIds().includes("Plugins:shared-plugin.shared") && App.plugins.commandIds().includes("Plugins:test-plugin.only"));
  const pane = document.getElementById("pane-plugin-test-plugin--notes");
  ok("and their panels, where they were left", pane && !pane.hidden && !pane.classList.contains("is-floating") && window.testPanel.visible === true && pane.querySelector(".pane__plugin").textContent === "back");
  const item = App.plugins.commandById("Plugins:shared-plugin.shared");
  App.plugins.run(item);
  ok("which run", window.sharedRan === true);
  // As if this one had never come back from its first lines
  window.localStorage.setItem("typer.plugins.starting", "shared-plugin");
  return log;
};

// After a start that one plugin didn't finish
const third = async () => {
  const Plugins = window.TypeRPlugins;
  const log = [];
  const ok = (name, cond, extra) => log.push(`${cond ? "ok  " : "FAIL"} ${name}${extra ? "  " + extra : ""}`);
  await Plugins.ready;
  const shared = Plugins.list().find((one) => one.id === "shared-plugin");
  const other = Plugins.list().find((one) => one.id === "test-plugin");
  ok("a plugin that never came back from its start is turned off", shared && shared.enabled === false && !shared.running && Boolean(shared.failed), JSON.stringify(shared));
  ok("the others still run", other && other.running);
  return log;
};

// With ?plugins=off
const fourth = async () => {
  const Plugins = window.TypeRPlugins;
  const log = [];
  const ok = (name, cond, extra) => log.push(`${cond ? "ok  " : "FAIL"} ${name}${extra ? "  " + extra : ""}`);
  await Plugins.ready;
  ok("?plugins=off starts without them", Plugins.list().length === 2 && Plugins.list().every((one) => !one.running), JSON.stringify(Plugins.list()));
  Plugins.showInstalled();
  for (const id of ["test-plugin", "shared-plugin"]) {
    const record = Plugins.list().find((item) => item.id === id);
    document.querySelector('input[aria-label="Turn ' + record.name + ' on or off"]').click();
    await new Promise((done) => setTimeout(done, 100));
  }
  ok("recovery changes next startup without running code", Plugins.list().every((item) => !item.running && item.enabled === (item.id === "shared-plugin")));
  return log;
};

// A plugin's tool: set up here, used with the mouse from outside, then looked at
const toolSetup = async () => {
  const PS = window.TypeRPhotoshop;
  const Plugins = window.TypeRPlugins;
  await Plugins.ready;
  PS.ops.newDocument({ name: "tooled", width: 300, height: 200, resolution: 72, background: "#ffffff" });
  await Plugins.loadFiles({
    "manifest.json": JSON.stringify({ id: "tool-plugin", name: "Tool Plugin", version: "1.0.0", api: 1 }),
    "main.js": `
      window.toolLog = [];
      const place = (point) => [Math.round(point.x), Math.round(point.y)].join();
      window.toolApi = typer.tools.add({
        id: "dot",
        label: "Dot",
        cursor: "cell",
        down(point) { window.toolLog.push("down " + place(point)); typer.document.addLayer({ name: "first" }); },
        move(point) { window.toolMoved = place(point); },
        up(point, event, cancelled) { window.toolLog.push("up " + place(point) + " " + cancelled); typer.document.addLayer({ name: "second" }); },
        hover(point) { window.toolHovered = place(point); },
        options(bar) { const label = document.createElement("span"); label.textContent = "Dot options"; bar.appendChild(label); },
        selected() { window.toolLog.push("selected"); },
        deselected() { window.toolLog.push("deselected"); },
      });
    `,
  });
  await new Promise((done) => setTimeout(done, 100));
  window.TypeRApp.fitView();
  await new Promise((done) => setTimeout(done, 100));
  const box = document.getElementById("stage").getBoundingClientRect();
  const on = (x, y) => {
    const [sx, sy] = window.TypeRApp.toScreen(x, y);
    return [box.left + sx, box.top + sy];
  };
  return { from: on(50, 40), to: on(80, 60), over: on(20, 20) };
};
const toolChosen = async () => {
  const log = [];
  const ok = (name, cond, extra) => log.push(`${cond ? "ok  " : "FAIL"} ${name}${extra ? "  " + extra : ""}`);
  const button = document.querySelector('.tool--plugin[data-tool="plugin:tool-plugin.dot"]');
  ok("a plugin's tool has its button, chosen by a click", button && button.classList.contains("is-on") && window.TypeRApp.plugins.tool() === "plugin:tool-plugin.dot" && window.toolApi.active === true);
  ok("it is told so, and has its pointer and its options", window.toolLog.join() === "selected" && document.getElementById("stage").style.cursor === "cell" && /Dot options/.test(document.getElementById("options").textContent), `${window.toolLog.join()} ${document.getElementById("stage").style.cursor}`);
  ok("the Plugins menu and the search know it", window.TypeRApp.plugins.commandIds().includes("Plugins:tool-plugin.tool-dot"));
  return log;
};
const toolUsed = async () => {
  const PS = window.TypeRPhotoshop;
  const log = [];
  const ok = (name, cond, extra) => log.push(`${cond ? "ok  " : "FAIL"} ${name}${extra ? "  " + extra : ""}`);
  const doc = PS.app.doc;
  ok("the pointer over the page is told to hover(), until the press", window.toolHovered === "50,40", window.toolHovered);
  ok("a press, a drag and a release reach the tool, in the page's pixels", window.toolLog.join("|") === "selected|down 50,40|up 80,60 false" && window.toolMoved === "80,60", `${window.toolLog.join("|")} moved ${window.toolMoved}`);
  ok("what they changed is one step of the history, under the tool's name", doc.history[doc.historyIndex].name === "Dot" && doc.state.layers.length === 3 && doc.historyIndex === 1, `${doc.history[doc.historyIndex].name}, step ${doc.historyIndex}, ${doc.state.layers.length} layers`);
  window.TypeRApp.setTool("move");
  ok("another tool taken, it is told it is left", window.toolLog[window.toolLog.length - 1] === "deselected" && window.toolApi.active === false && !document.querySelector(".tool--plugin").classList.contains("is-on"));
  window.toolApi.select();
  ok("select() takes it again", window.toolApi.active === true);
  await window.TypeRPlugins.remove("tool-plugin");
  await new Promise((done) => setTimeout(done, 50));
  ok("its plugin gone, its button is too, and the Move tool is in hand", !document.querySelector(".tool--plugin") && window.TypeRApp.plugins.tool() === "move");
  return log;
};

/* ------------------------------- the hub ------------------------------ */

// A hub of this test's own, served next to the page: its list signed with a key made here,
// which the page is told to trust (?hub=, ?hubkey=: only a page on this computer can be).
const crc32 = (bytes) => {
  let crc = -1;
  for (const byte of bytes) {
    crc ^= byte;
    for (let k = 0; k < 8; k++) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
  }
  return (crc ^ -1) >>> 0;
};
// A zip of { name: text }, stored as they are
const zipOf = (files) => {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text);
    const encoded = Buffer.from(name);
    const fields = (buffer, at) => {
      buffer.writeUInt16LE(20, at);
      buffer.writeUInt16LE(0x0800, at + 2);
      buffer.writeUInt16LE(0x21, at + 8);
      buffer.writeUInt32LE(crc32(data), at + 10);
      buffer.writeUInt32LE(data.length, at + 14);
      buffer.writeUInt32LE(data.length, at + 18);
      buffer.writeUInt16LE(encoded.length, at + 22);
    };
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    fields(local, 4);
    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt16LE(20, 4);
    fields(header, 6);
    header.writeUInt32LE(offset, 42);
    parts.push(local, encoded, data);
    central.push(header, encoded);
    offset += 30 + encoded.length + data.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(central.length / 2, 8);
  end.writeUInt16LE(central.length / 2, 10);
  end.writeUInt32LE(central.reduce((size, part) => size + part.length, 0), 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, ...central, end]);
};
const keys = crypto.generateKeyPairSync("ed25519");
const others = crypto.generateKeyPairSync("ed25519");
const HUB_KEY = keys.publicKey.export({ type: "spki", format: "der" }).toString("base64");
// What the test hub serves now: { "index.json": …, "packages/…": … }
let hubFiles = {};
const hubPlugin = (id, version, more) => {
  const manifest = Object.assign({ id, name: "Hub Plugin", version, author: "Someone", description: "A plugin of the test hub.", category: "other", license: "MIT", api: 1 }, more);
  const archive = zipOf({
    "manifest.json": JSON.stringify(manifest),
    "main.js": `window.hubPlugin = ${JSON.stringify(version)}; typer.commands.add({ id: "hello", label: "Hub Hello", run() {} });`,
    "locales/fr.json": JSON.stringify({ "Hub Plugin": "Plugin du hub" }),
  });
  const file = `packages/${id}-${version}.typerplugin`;
  return { file, archive, entry: { id, name: manifest.name, version, author: manifest.author, description: manifest.description, category: "other", api: manifest.api, network: manifest.network || [], internals: Boolean(manifest.internals), locales: { fr: { name: "Plugin du hub" } }, icon: "", pictures: [], video: "", package: file, size: archive.length, sha256: crypto.createHash("sha256").update(archive).digest("hex"), added: "2026-12-01", updated: "2026-12-02" } };
};
// The hub as it is from now on: these plugins, these ids taken down, signed by `key`
const setHub = (builtAt, plugins, removed = [], key = keys.privateKey) => {
  const payload = JSON.stringify({ hub: 1, builtAt, plugins: plugins.map((plugin) => plugin.entry), removed });
  hubFiles = { "index.json": Buffer.from(JSON.stringify({ payload, signature: crypto.sign(null, Buffer.from(`typer-plugins-index\n${payload}`), key).toString("base64") })) };
  plugins.forEach((plugin) => { hubFiles[plugin.file] = plugin.archive; });
};

const hubFirst = async () => {
  const Plugins = window.TypeRPlugins;
  const log = [];
  const ok = (name, cond, extra) => log.push(`${cond ? "ok  " : "FAIL"} ${name}${extra ? "  " + extra : ""}`);
  const wait = (ms) => new Promise((done) => setTimeout(done, ms));
  await Plugins.ready;
  const developer = window.TypeRApp.plugins.commandById("Plugins:Developer Mode");
  await developer.action();
  ok("leaving developer mode stops every folder", Plugins.list().some((row) => row.source === "folder") && Plugins.list().every((row) => row.source !== "folder" || (!row.enabled && !row.running)));
  await developer.action();
  for (const plugin of Plugins.list()) await Plugins.remove(plugin.id);
  const index = await Plugins.hub.list().catch((error) => ({ error: error.message }));
  ok("the hub's list is read once its signature is checked", index.plugins && index.plugins.length === 2, index.error);
  Plugins.showHub();
  await wait(300);
  document.querySelector(".hub__card .hub__act").click();
  ok("the card shows access before installation", !Plugins.list().length && /API keys/.test(document.querySelector(".hub__facts").textContent));
  document.querySelector(".hub__act").click();
  await wait(250);
  ok("a plugin is installed from the hub and runs", window.hubPlugin === "1.0.0" && Plugins.list().some((one) => one.id === "hub-plugin" && one.source === "hub" && one.running));
  document.querySelector(".hub__back").click();
  document.querySelectorAll(".hub__card")[1].click();
  document.querySelector(".hub__act").click();
  await wait(200);
  const bad = document.getElementById("toast").textContent;
  ok("an archive that isn't the one the list names is refused", /isn't the file the hub's list names/.test(bad) && !Plugins.list().some((one) => one.id === "other-plugin"), bad);
  document.querySelector(".hub__back").click();
  const cards = Array.from(document.querySelectorAll(".hub__card"));
  ok("Browse Plugins shows the hub's plugins", cards.length === 2 && document.querySelector("dialog[open].modal--hub"), String(cards.length));
  const mine = cards.find((card) => /Hub Plugin/.test(card.textContent));
  ok("one already installed says so", mine && mine.querySelector(".hub__act").textContent === "Installed" && mine.querySelector(".hub__act").disabled, mine && mine.querySelector(".hub__act").textContent);
  ok("the editorial pick comes first", cards[0].querySelector(".hub__pick") && cards[0] === mine);
  document.querySelector('[data-sort="popular"]').click();
  ok("popularity follows install counts", /100 installs/.test(document.querySelector(".hub__card").textContent));
  document.querySelector('[data-sort="recommended"]').click();
  document.querySelector(".hub__star").click();
  document.querySelector(".hub__only").click();
  ok("star filters the list", document.querySelectorAll(".hub__card").length === 1);
  const find = document.querySelector(".hub__find");
  find.value = "zzz";
  find.dispatchEvent(new Event("input"));
  ok("searching narrows the list", document.querySelectorAll(".hub__card").length === 0 && /No plugin matches/.test(document.querySelector(".hub__list").textContent));
  find.value = "";
  find.dispatchEvent(new Event("input"));
  Array.from(document.querySelectorAll(".hub__card")).find((card) => /Hub Plugin/.test(card.textContent)).click();
  await wait(50);
  const sheet = document.querySelector(".hub");
  ok("signed version history includes release notes", /Adds lettering/.test(sheet.querySelector(".hub__history").textContent) && sheet.querySelectorAll(".hub__release").length === 2);
  ok("report opens a draft for this version", new URL(sheet.querySelector(".hub__report").href).searchParams.get("title").includes("[hub-plugin] 1.0.0"));
  ok("a plugin's page says what it connects to and who read it", /No sites declared\./.test(sheet.textContent) && /Read by TypeR Studio's team/.test(sheet.textContent) && /Version 1\.0\.0/.test(sheet.textContent), sheet.textContent.slice(0, 200));
  document.querySelector("dialog[open] .modal__foot .btn--main").click();
  return log;
};
const hubLinked = async () => {
  const log = [];
  const ok = (name, cond, extra) => log.push(`${cond ? "ok  " : "FAIL"} ${name}${extra ? "  " + extra : ""}`);
  await window.TypeRPlugins.ready;
  await new Promise((done) => setTimeout(done, 400));
  const name = document.querySelector("dialog[open].modal--hub .hub__head .hub__name");
  ok("favourites persist", document.querySelector(".hub__star").getAttribute("aria-pressed") === "true");
  ok("a plugin's link opens its page", name && name.textContent === "Hub Plugin", name && name.textContent);
  ok("and is taken out of the address", !/plugin=/.test(window.location.search) && /hubkey=/.test(window.location.search), window.location.search);
  document.querySelector("dialog[open] .modal__foot .btn--main").click();
  return log;
};
const hubPaused = async () => {
  const plugins = window.TypeRPlugins;
  await plugins.ready;
  await plugins.hub.followed();
  plugins.showInstalled();
  const auto = document.querySelector(".plugins__auto");
  const kept = !auto.checked && window.hubPlugin === "1.0.0";
  auto.click();
  await new Promise((done) => setTimeout(done, 100));
  return [(kept ? "ok   " : "FAIL ") + "automatic updates can be paused for one plugin across restarts"];
};
const hubUpdated = async () => {
  const Plugins = window.TypeRPlugins;
  const log = [];
  const ok = (name, cond, extra) => log.push(`${cond ? "ok  " : "FAIL"} ${name}${extra ? "  " + extra : ""}`);
  await Plugins.ready;
  await Plugins.hub.followed();
  await new Promise((done) => setTimeout(done, 100));
  const now = Plugins.list().find((one) => one.id === "hub-plugin");
  ok("a newer version on the hub is installed at the start", now && now.version === "1.1.0" && now.running && window.hubPlugin === "1.1.0", JSON.stringify(now));
  return log;
};
const hubExpanded = async () => {
  const plugins = window.TypeRPlugins;
  await plugins.ready;
  await plugins.hub.followed();
  const log = [];
  const check = (name, value) => log.push((value ? "ok   " : "FAIL ") + name);
  check("expanded access suspends automatic updates", window.hubPlugin === "1.1.0");
  plugins.showHub("hub-plugin");
  await new Promise((done) => setTimeout(done, 300));
  const consent = document.querySelector(".hub__act");
  check("new sites need explicit consent", consent.textContent === "Allow and Update" && /api.example.com/.test(document.querySelector(".hub__facts").textContent));
  consent.click();
  await new Promise((done) => setTimeout(done, 250));
  check("approval installs the new version", window.hubPlugin === "1.2.0");
  return log;
};
const hubRemoved = async () => {
  const Plugins = window.TypeRPlugins;
  const log = [];
  const ok = (name, cond, extra) => log.push(`${cond ? "ok  " : "FAIL"} ${name}${extra ? "  " + extra : ""}`);
  await Plugins.ready;
  await Plugins.hub.followed();
  await new Promise((done) => setTimeout(done, 100));
  const now = Plugins.list().find((one) => one.id === "hub-plugin");
  ok("withdrawn code never ran during this boot", window.hubPlugin === undefined);
  ok("a plugin the hub took down is turned off", now && !now.enabled && !now.running && /taken down/.test(now.failed), JSON.stringify(now));
  Plugins.showInstalled();
  await new Promise((done) => setTimeout(done, 50));
  const box = document.querySelector(".plugins__row input[type=checkbox]");
  ok("and can't be turned back on", box && box.disabled && !box.checked);
  document.querySelector("dialog[open] .modal__foot .btn--main").click();
  return log;
};
const hubRefused = async () => {
  const error = await window.TypeRPlugins.hub.list().then(() => "read", (failed) => failed.message);
  return error;
};

(async () => {
  const server = http.createServer((req, res) => {
    const asked = decodeURIComponent(new URL(req.url, "http://x").pathname);
    if (asked.startsWith("/__hub/")) {
      const bytes = hubFiles[asked.slice(7)];
      res.statusCode = bytes ? 200 : 404;
      res.setHeader("Cache-Control", "no-store");
      return res.end(bytes);
    }
    const file = path.join(REPO, asked);
    if (!file.startsWith(REPO) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.statusCode = 404;
      return res.end();
    }
    res.setHeader("Content-Type", MIME[path.extname(file)] || "application/octet-stream");
    res.setHeader("Cache-Control", "no-store");
    fs.createReadStream(file).pipe(res);
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 1, locale: "en-US" });
  await context.addInitScript(() => {
    try {
      ["typer.web.onboarding=done", "typer.web.betaNotice=1", "typer.web.whatsNew.off=1", "typer.web.flowOffered=1", "typer-lang=en"].forEach((pair) => localStorage.setItem(...pair.split("=")));
    } catch (error) {}
  });
  // Nothing but this repository's own files
  await context.route((url) => !/^(http:\/\/127\.0\.0\.1|data:|blob:|about:)/.test(url.href), (route) => route.abort());
  await context.route("https://stats.teamscanr.fr/plugins", (route) => route.fulfill({ json: { "other-plugin": 100, "hub-plugin": 5 }, headers: { "Access-Control-Allow-Origin": "*" } }));
  const page = await context.newPage();
  const errors = [];
  // The errors the test plugins throw on purpose are theirs
  page.on("pageerror", (error) => { if (!/on purpose|noSuchThing|Unexpected token|Unexpected identifier/.test(String(error))) errors.push(String((error && error.stack) || error)); });
  const address = `http://127.0.0.1:${server.address().port}/web/index.html`;
  const log = [];
  const run = async (inPage, query = "") => {
    await page.goto(address + query);
    await page.waitForFunction(() => window.TypeRApp && window.TypeRPhotoshop && window.TypeRApp.booted, null, { timeout: 30000 });
    await page.waitForTimeout(300);
    try {
      log.push(...await page.evaluate(inPage));
    } catch (error) {
      errors.push(String((error && error.stack) || error));
    }
  };
  await run(first);
  await run(second);
  await run(third);
  await Promise.all([page.waitForNavigation(), page.evaluate(() => window.TypeRApp.plugins.commandById("Plugins:Restart without plugins").action())]);
  await page.waitForFunction(() => window.TypeRPlugins && window.TypeRApp.booted);
  log.push(...await page.evaluate(fourth));
  await Promise.all([page.waitForNavigation(), page.evaluate(() => window.TypeRApp.plugins.commandById("Plugins:Restart with plugins").action())]);
  await page.waitForFunction(() => window.TypeRPlugins && window.TypeRApp.booted);
  log.push((await page.evaluate(async () => { await window.TypeRPlugins.ready; return window.TypeRPlugins.list().every((item) => item.running === (item.id === "shared-plugin")); }) ? "ok   " : "FAIL ") + "normal restart loads enabled plugins again");
  // A plugin's tool, with the mouse
  await page.goto(address);
  await page.waitForFunction(() => window.TypeRApp && window.TypeRPhotoshop && window.TypeRApp.booted, null, { timeout: 30000 });
  await page.waitForTimeout(300);
  try {
    const spots = await page.evaluate(toolSetup);
    await page.click('.tool--plugin[data-tool="plugin:tool-plugin.dot"]');
    log.push(...await page.evaluate(toolChosen));
    await page.mouse.move(spots.over[0], spots.over[1]);
    await page.mouse.move(spots.from[0], spots.from[1]);
    await page.mouse.down();
    await page.mouse.move((spots.from[0] + spots.to[0]) / 2, (spots.from[1] + spots.to[1]) / 2);
    await page.mouse.move(spots.to[0], spots.to[1]);
    await page.mouse.up();
    await page.waitForTimeout(100);
    log.push(...await page.evaluate(toolUsed));
  } catch (error) {
    errors.push(String((error && error.stack) || error));
  }
  // The hub: installing, following its updates, and what it takes down
  const hub = `?hub=${encodeURIComponent(`http://127.0.0.1:${server.address().port}/__hub/`)}&hubkey=${encodeURIComponent(HUB_KEY)}`;
  const other = hubPlugin("other-plugin", "1.0.0");
  other.entry.sha256 = "0".repeat(64);
  const featured = hubPlugin("hub-plugin", "1.0.0");
  featured.entry.recommended = true;
  featured.entry.history = [{ version: "1.0.0", date: "2026-12-02", notes: { en: "Adds lettering." } }, { version: "0.9.0", date: "2026-12-01" }];
  setHub(1000, [featured, other]);
  await run(hubFirst, hub);
  await run(hubLinked, `${hub}&plugin=hub-plugin`);
  await page.evaluate(async () => {
    window.TypeRPlugins.showInstalled();
    document.querySelector(".plugins__auto").click();
    await new Promise((done) => setTimeout(done, 100));
  });
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByText("Export list…", { exact: true }).click(),
  ]);
  const exported = JSON.parse(fs.readFileSync(await download.path(), "utf8"));
  log.push((exported.plugins.length === 1 && exported.plugins[0].autoUpdate === false && !exported.plugins[0].files ? "ok   " : "FAIL ") + "export contains preferences without code");
  await page.evaluate(async () => { await window.TypeRPlugins.remove("hub-plugin"); });
  exported.plugins.push({ id: "local-only", source: "file", enabled: true, autoUpdate: false });
  const [picker] = await Promise.all([page.waitForEvent("filechooser"), page.getByText("Import list…", { exact: true }).click()]);
  await picker.setFiles({ name: "list.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(exported)) });
  await page.waitForSelector(".plugins__apply");
  const preview = await page.locator(".plugins").textContent();
  log.push((/Install separately/.test(preview) && /No sites declared/.test(preview) && await page.evaluate(() => !window.TypeRPlugins.list().length) ? "ok   " : "FAIL ") + "import previews access and skips external code");
  await page.click(".plugins__apply");
  await page.waitForFunction(() => window.TypeRPlugins.list().some((item) => item.running));
  setHub(2000, [hubPlugin("hub-plugin", "1.1.0")]);
  await run(hubPaused, hub);
  await run(hubUpdated, hub);
  setHub(2500, [hubPlugin("hub-plugin", "1.2.0", { network: ["api.example.com"] })]);
  await run(hubExpanded, hub);
  setHub(3000, [], ["hub-plugin"]);
  await run(hubRemoved, hub);
  hubFiles = {};
  await run(async () => {
    const plugins = window.TypeRPlugins;
    await plugins.ready;
    await plugins.remove("hub-plugin");
    const denied = await plugins.loadFiles({ "manifest.json": JSON.stringify({ id: "hub-plugin", name: "Blocked", version: "1.0.0" }), "main.js": "window.hubPlugin = true;" }).then(() => false, (error) => /taken down/.test(error.message));
    return [(denied && !window.hubPlugin ? "ok   " : "FAIL ") + "offline withdrawals survive uninstall and block reinstallation"];
  }, hub);
  const said = (name, cond, extra) => log.push(`${cond ? "ok  " : "FAIL"} ${name}${extra ? "  " + extra : ""}`);
  setHub(4000, [hubPlugin("hub-plugin", "2.0.0")], [], others.privateKey);
  await page.goto(address + hub);
  await page.waitForFunction(() => window.TypeRPlugins && window.TypeRApp.booted, null, { timeout: 30000 });
  let refused = await page.evaluate(hubRefused);
  said("a list signed by another key is refused", /isn't signed by TypeR Studio/.test(refused), refused);
  setHub(1000, [hubPlugin("hub-plugin", "1.0.0")]);
  refused = await page.evaluate(hubRefused);
  said("an older list than the last one read is refused", /being updated/.test(refused), refused);
  await browser.close();
  server.close();
  const failed = log.filter((line) => line.startsWith("FAIL"));
  console.log((process.argv.includes("-v") ? log : failed).join("\n"));
  if (errors.length) console.log(errors.join("\n"));
  console.log(failed.length || errors.length ? `${failed.length} of ${log.length} checks failed` : `ok: ${log.length} checks`);
  process.exit(failed.length || errors.length ? 1 : 0);
})();
