# TypeR Studio plugins: the `typer` API (version 1, beta)

This file describes everything a TypeR Studio plugin can use. It is written to be read by a
person or handed as it is to an AI assistant, along with a sentence saying what the plugin
should do.

TypeR Studio is an image editor for typesetters of manga, manhwa and comics. A plugin adds
to it: commands in the menus, with their keyboard shortcuts, panels, tools on the page, and
kinds of files to open and export, that read and change the pages, their layers, their text
and their pixels.

> The API is in beta: it can still change.

## What a plugin is

A folder with at least two files:

```
my-plugin/
  manifest.json     what the plugin is
  main.js           its code
  locales/fr.json   optional: its texts in another language
  ...               optional: other scripts, images, anything it needs
```

No build step, no npm, no `import`: `main.js` is plain JavaScript that TypeR Studio runs as
it is. A variable named `typer` is already there when it runs. `await` works at the top of
the file.

### manifest.json

```json
{
  "id": "my-plugin",
  "name": "My Plugin",
  "version": "1.0.0",
  "author": "Your name",
  "description": "One sentence that says what it does.",
  "category": "other",
  "license": "MIT",
  "api": 1,
  "main": "main.js",
  "network": []
}
```

- `id`: lowercase letters, digits and dashes, 3 to 50 characters. It never changes: it is
  what the plugin is known by.
- `version`: three numbers, `1.0.0`. Raise it each time a new version is published.
- `category`: where the plugin is on the hub. One of `text` (text and lettering),
  `cleaning` (cleaning and redraw), `effects` (filters and effects), `files` (files and
  formats), `workflow`, `services` (online services), `other`.
- `license`: `MIT`, the licence of every plugin on the hub.
- `api`: the version of this API the plugin was written for, `1`.
- `main`: the first script to run. `main.js` when left out.
- `network`: the sites the plugin talks to, such as `["api.example.com"]`. Empty when it
  talks to none. Users see this list before they install the plugin.

### A complete first plugin

`main.js`:

```js
typer.commands.add({
  id: "hello",
  label: "Say Hello",
  keys: "Alt+Shift+H",
  run() {
    const page = typer.document;
    typer.ui.toast(page ? `Hello from ${page.name}!` : "Hello!");
  },
});
```

That is the whole plugin: Plugins > Say Hello appears in the menus, with its shortcut.

## Trying a plugin

- Turn on **Plugins > Developer Mode**. Turning it off stops all folder plugins.
  To approve a new site in `network`, choose **Load Plugin Folder…** again.
  This declaration is informational. Plugins can contact other sites and read
  Studio data, including API keys.
- **Plugins > New Plugin…** creates the folder with a first command, and loads it.
- **Plugins > Load Plugin Folder…** loads a folder that already exists.
- In the desktop app, Chrome and Edge, the plugin is loaded again each time one of its files
  is saved. In other browsers, choose the folder again.
- **Plugins > Installed Plugins…** turns a plugin off, removes it, shows its last error, and
  exports it as a `.typerplugin` file to share.

When the code throws an error, TypeR Studio shows its message with the file and the line,
and the browser's console (F12, or Alt+Cmd+I on a Mac) has the details.

## Rules that make a plugin behave

- Everything added through `typer` is taken back when the plugin is turned off or loaded
  again. Anything added another way (a DOM element, a timer, a listener on `window`) must be
  undone in `typer.onUnload(...)`.
- Do not load code from the internet (`eval` of downloaded text, remote `<script>`). All the
  code is in the plugin's folder.
- Say what the plugin connects to in `network`.

## Reference

### `typer.plugin`, `typer.api`, `typer.language`, `typer.platform`, `typer.mac`

```js
typer.plugin    // { id: "my-plugin", name: "My Plugin", version: "1.0.0" }
typer.api       // 1
typer.language  // "en", "fr", "es", "ja"… : the language of TypeR Studio's interface
typer.platform  // "web" or "desktop"
typer.mac       // true on a Mac
```

### `typer.commands`

A command is something the user runs: from the menus, with its keys, from Edit > Search…
(Cmd+F), or as a step of an action recorded in the Actions panel.

```js
const command = typer.commands.add({
  id: "upper",                  // letters, digits, dashes, underscores; unique in the plugin
  label: "Uppercase Text",      // what the menus show
  keys: "Alt+Shift+U",          // optional
  menu: "Layer",                // optional: another menu than Plugins
  after: "Merge Down",          // optional, with `menu`: the row to come after
  when: "text",                 // optional: when the command can be used
  enabled: () => true,          // optional: a finer test, called often, must be fast
  run() { /* … */ },            // may be async
});
command.remove();               // rarely needed: done by itself when the plugin stops
```

- `keys`: `Alt`, `Shift` and `Cmd` followed by one key, such as `"Shift+Cmd+K"` or `"F6"`.
  `Cmd` is ⌘ on a Mac and Ctrl elsewhere (`Ctrl` can be written instead). Keys that a
  command of TypeR Studio already uses are not given to the plugin: the user can give the
  command other keys in Edit > Settings… > Keyboard Shortcuts.
- `menu`: one of `File`, `Edit`, `Image`, `Layer`, `Select`, `Filter`, `View`, `Window`,
  `Help`, by its English name. Without it the command is in the Plugins menu. `after` is the
  English label of a row of that menu (not of one of its submenus); without it, or when no
  row has that label, the command goes at the end of the menu.
- `when`: `"document"` (a page is open), `"layer"` (a layer is selected), `"text"` (a text
  layer is selected) or `"selection"` (there is a selection). The command is greyed
  otherwise.
- Everything `run` changes on the page is a single step of the history, named after the
  command. If another edit intervenes, the steps stay separate. This also applies
  to tools and `page.batch`.
- An error thrown by `run` is shown to the user and stops nothing else.

```js
typer.commands.run("upper");             // a command of this plugin
typer.commands.run("Layer:Merge Down");  // a command of TypeR Studio
typer.commands.list();                   // every command id there is
```

`run` gives `false` when the command is unknown or greyed. A command of TypeR Studio is
named `Menu:Label` in English, as in `typer.commands.list()`.

### `typer.panels`: a panel of the plugin's

A panel sits among TypeR Studio's own (Layers, Character…): the user drags it, docks it in
a column, groups it with others as tabs, closes it, and finds it where it was left. Its name
is in the Plugins menu, to show and hide it.

```js
const panel = typer.panels.add({
  id: "count",            // letters, digits, dashes, underscores; unique in the plugin
  title: "Word Count",    // on its title bar and in the Plugins menu
  width: 260,             // optional: its size the first time, in pixels
  height: 160,
  keys: "Alt+Shift+W",    // optional: keys to show and hide it
});

panel.element;   // an empty <div>: put anything in it
panel.visible;   // true when the user can see it
panel.show();
panel.hide();
```

The panel is filled with ordinary DOM. It keeps TypeR Studio's look with its buttons
(`class="btn"`, `"btn btn--main"` for the main one, `"btn btn--small"` for a small one) and
its colours (`var(--text)`, `var(--muted)`, `var(--ui)`, `var(--ui-dark)`, `var(--line)`,
`var(--blue)`), which follow the user's theme.

A complete panel that counts the words of the page:

```js
const panel = typer.panels.add({ id: "count", title: "Word Count", width: 240, height: 120 });

function show() {
  const page = typer.document;
  const texts = page ? page.layers.filter((layer) => layer.kind === "text") : [];
  const words = texts.reduce((total, layer) => total + layer.text.split(/\s+/).filter(Boolean).length, 0);
  panel.element.textContent = page ? `${texts.length} text layers, ${words} words` : "No page open.";
}

typer.on("change", show);     // the page changed
typer.on("document", show);   // another page is in front
show();
```

### `typer.tools`: a tool on the page

A tool has its button in the toolbar, after TypeR Studio's own, and is told what the
pointer does on the page while it is the tool in hand.

```js
const tool = typer.tools.add({
  id: "dot",                 // letters, digits, dashes, underscores; unique in the plugin
  label: "Dot",              // its name, on its button and in the Plugins menu
  keys: "Shift+D",           // optional: the keys that take it
  icon: '<circle cx="12" cy="12" r="5"/>',   // optional: what is inside a 24 × 24 <svg>, drawn with strokes
  cursor: "crosshair",       // optional: any CSS cursor

  down(point, event) {},     // the button is pressed on the page
  move(point, event) {},     // the pointer moves while it is pressed
  up(point, event, cancelled) {},   // it is released
  hover(point, event) {},    // the pointer moves over the page, not pressed

  options(bar) {},           // fill the options bar, above the page: `bar` is an empty <div>
  selected() {},             // the tool was taken
  deselected() {},           // another tool was taken
});

tool.active;     // true while it is the tool in hand
tool.select();   // take it
tool.refresh();  // draw its options again
```

- `point` is where the pointer is on the page, `{ x, y }` in the page's pixels, whatever the
  zoom. It can be outside the page.
- `event` is the browser's own pointer event: `event.shiftKey`, `event.altKey`,
  `event.pressure`…
- Everything the tool changes between `down` and `up` is one step of the history, named
  after the tool.
- All the functions are optional.

A complete tool that stamps a small black square where the page is clicked:

```js
typer.tools.add({
  id: "stamp",
  label: "Square Stamp",
  up(point) {
    const size = 24;
    const image = new ImageData(size, size);
    for (let i = 0; i < image.data.length; i += 4) image.data.set([0, 0, 0, 255], i);
    typer.document.addLayer({ name: "Square", image, left: point.x - size / 2, top: point.y - size / 2 });
  },
});
```

### `typer.formats`: a kind of file

A plugin can teach TypeR Studio to open a kind of file, to export the page as one, or both.

```js
typer.formats.add({
  id: "cbz",                  // letters, digits, dashes, underscores; unique in the plugin
  name: "Comic Archive",      // what the Open and Save windows call it
  extensions: ["cbz"],

  // Optional. A file with one of the extensions was opened or dropped: give its pictures,
  // and each one opens as a page.
  async open(file) {
    const pictures = await unpack(file);   // the plugin's own work
    return pictures.map((picture) => ({ name: picture.name, image: picture.blob }));
  },

  // Optional. File > Export as Comic Archive… was chosen: give the file made from the page.
  async save(page) {
    const { image } = page.pixels();
    return await pack(image);   // the plugin's own work
  },
});
```

- `open(file)` gets a `File` and gives one picture or a list of them. A picture is
  `{ name, image, resolution }` or the image alone; `image` is a `Blob` of a PNG, JPEG or
  WebP, an `ImageData`, a canvas or an `ImageBitmap`. `name` and `resolution` (pixels per
  inch) are optional.
- `save(page)` gets the page in front (see `typer.document`) and gives a `Blob`, a
  `Uint8Array`, an `ArrayBuffer` or a text. TypeR Studio asks where to save it.
- `label` and `keys` can be given too: the menu row's text when "Export as <name>…" doesn't
  suit, and its keys.
- TypeR Studio's own formats (PSD, PNG, JPEG, WebP, InDesign) stay its own.

### Talking to a service

A plugin calls a service with the browser's own `fetch`. Say which sites it talks to in
`network`, in `manifest.json`, and keep the user's key with `typer.storage`.

```js
typer.commands.add({
  id: "translate",
  label: "Translate Text…",
  when: "text",
  async run() {
    let key = typer.storage.get("key", "");
    if (!key) {
      const asked = await typer.ui.dialog({ title: "Translation service", fields: [{ id: "key", label: "API key", type: "text", value: "" }] });
      if (!asked || !asked.key) return;
      key = asked.key;
      typer.storage.set("key", key);
    }
    const task = typer.ui.task("Translating…");
    try {
      for (const layer of typer.document.activeLayers.filter((one) => one.kind === "text")) {
        const response = await fetch("https://api.example.com/translate", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
          body: JSON.stringify({ text: layer.text, to: "en" }),
        });
        if (!response.ok) throw new Error(`The service answered ${response.status}`);
        layer.set({ text: (await response.json()).text });
      }
    } finally {
      task.done();
    }
  },
});
```

In a browser, a service must allow calls from web pages (CORS), or the call fails.

### `typer.ui`

```js
typer.ui.toast("Done.");                      // a short notice
typer.ui.toast("A longer notice.", { long: true });

await typer.ui.alert("Something to read.");
await typer.ui.alert({ title: "My Plugin", text: "Something to read." });

if (await typer.ui.confirm({ title: "Flatten?", text: "This merges every layer.", ok: "Flatten" })) {
  // the user agreed
}

const values = await typer.ui.dialog({
  title: "Resize",
  text: "Optional sentence above the fields.",
  fields: [
    { id: "width", label: "Width", type: "number", value: 800, min: 1, max: 20000, step: 1 },
    { id: "name", label: "Name", type: "text", value: "", placeholder: "Page 1" },
    { id: "keep", label: "Keep the proportions", type: "checkbox", value: true },
    { id: "mode", label: "Method", options: [["fast", "Fast"], ["best", "Best"]], value: "best" },
    { id: "amount", label: "Amount", type: "range", value: 50, min: 0, max: 100 },
    { id: "ink", label: "Colour", type: "color", value: "#000000" },
  ],
  ok: "Resize",
});
if (values) {
  // { width: 800, name: "", keep: true, mode: "best", amount: 50, ink: "#000000" }
}
// null when the user cancelled
```

Numbers come back as numbers, checkboxes as `true` or `false`, the rest as text.

```js
typer.ui.working("Reading the page…");   // TypeR Studio shows it is busy
typer.ui.working(null);                  // …until this

const task = typer.ui.task("Translating…");  // long work that blocks nothing
task.say("Translating… 3 of 12");
task.done();

typer.ui.style(".my-plugin-box { padding: 8px; }");  // CSS, there while the plugin runs
```

### `typer.t`: the plugin in several languages

Write the plugin in English, and give the other languages in `locales/<language>.json`,
each English text with its translation:

```json
{
  "My Plugin": "Mon plugin",
  "Say Hello": "Dire bonjour",
  "Hello from {name}!": "Bonjour de la part de {name} !"
}
```

```js
typer.t("Say Hello");                                // "Dire bonjour" in French
typer.t("Hello from {name}!", { name: page.name });  // {name} is replaced
```

A text with no translation stays in English. The plugin's `name` and `description` are
translated the same way. The languages are those of TypeR Studio: `ar`, `de`, `es`, `fr`,
`id`, `it`, `ja`, `ko`, `nl`, `pl`, `pt`, `ru`, `th`, `tr`, `uk`, `vi`, `zh`.

### `typer.storage`: what the plugin remembers

Kept on the user's device, from one session to the next. Anything JSON can hold.

```js
typer.storage.set("amount", 50);
typer.storage.get("amount", 25);   // 50; 25 is what comes back when nothing was kept
typer.storage.remove("amount");
```

### `typer.settings`: the plugin's settings

Say what the settings are, and TypeR Studio makes their dialog and keeps their values. The
dialog is in Plugins > *the plugin's name* Settings…, and in Plugins > Installed Plugins….

```js
typer.settings.add([
  { id: "size", label: "Square size", type: "number", value: 12, min: 2, max: 500 },
  { id: "key", label: "API key", type: "text", value: "" },
  { id: "soft", label: "Soften the edges", type: "checkbox", value: false },
], (values) => {
  // optional: the user just saved them
});

typer.settings.get("size");      // what the user chose, or 12
typer.settings.set("size", 20);
await typer.settings.show();     // opens the dialog; true when the user saved
```

The fields are those of `typer.ui.dialog`. `value` is what a setting is until the user
changes it. `typer.settings.add` is called once, when the plugin starts.

### `typer.files`: the plugin's own files

```js
typer.files.list();                          // ["main.js", "manifest.json", "data/words.json"]
typer.files.has("data/words.json");          // true
await typer.files.text("data/notes.txt");    // a string
await typer.files.json("data/words.json");   // parsed JSON
await typer.files.bytes("data/table.bin");   // a Uint8Array
await typer.files.blob("images/icon.png");   // a Blob
typer.files.url("images/icon.png");          // an address for an <img>, a font, a worker
```

### `typer.load`: more than one script

```js
// lib.js
return { double: (value) => value * 2 };

// main.js
const lib = await typer.load("lib.js");
lib.double(4);   // 8
```

A loaded script runs like `main.js`, with `typer` in scope. What it returns is what
`typer.load` gives.

### `typer.document` and `typer.documents`: the pages

`typer.document` is the page in front, or `null` when none is open. `typer.documents` is
every open page. Any page can be read; only the page in front can be changed, and each change
is a step of its history, as if the user had made it (inside a command, all the steps become
one).

```js
const page = typer.document;
if (!page) return;

page.name;          // "page-01.psd"
page.width;         // pixels
page.height;
page.resolution;    // pixels per inch
page.active;        // true: it is the page in front
page.layers;        // every layer, from the top of the Layers panel to its bottom
page.activeLayers;  // the layers chosen in the Layers panel
page.layer(id);     // a layer by its id, or null
page.selection;     // { left, top, width, height }, or null without a selection
```

```js
// The page as it looks: an ImageData the size of the page
const { image } = page.pixels();
// The same without its text layers: the artwork alone, as the cleaning tools see it
const art = page.pixels({ text: false }).image;

page.select({ left: 10, top: 10, width: 200, height: 120 });  // at least 4 pixels each way
page.selectAll();
page.deselect();

// A new pixel layer above the chosen one. Everything is optional.
const layer = page.addLayer({ name: "Clean", image: imageData, left: 0, top: 0 });

// A new text layer, in the style the Type tool would give it. (x, y) is where its first
// line starts.
const text = page.addText({ text: "Hello\nthere", x: 120, y: 300, size: 24, color: "#000000", align: "center" });

// Outside a command: several changes as one step of the history
page.batch("Tidy Up", () => {
  layer.set({ name: "Cleaning" });
  text.move(0, 12);
});
```

`image` can be an `ImageData`, a canvas, an `ImageBitmap` or an `<img>`.

### Layers

A layer object stays the same from one call to the next, and always says what the layer is
now.

```js
const layer = page.activeLayers[0];

layer.id;        // a number, the same as long as the page is open
layer.exists;    // false once the layer is gone; anything else then throws an error
layer.name;
layer.kind;      // "pixels", "text" or "group"
layer.visible;   // true or false
layer.opacity;   // 0 to 100
layer.blend;     // "normal", "multiply", "screen", "color dodge"…: Photoshop's names, in lowercase
layer.locked;
layer.parent;    // the group it is in, or null
layer.bounds;    // { left, top, width, height } on the page

layer.set({ name: "Bubbles", visible: true, opacity: 80, blend: "multiply" });
layer.select();              // chosen alone in the Layers panel
layer.select({ add: true }); // …or with those that already are
layer.move(10, -4);          // pixels to the right and down
layer.remove();
```

#### Pixels

```js
const pixels = layer.pixels();   // null when the layer is empty
if (pixels) {
  const { image, left, top } = pixels;   // an ImageData, and where its corner is on the page
  for (let i = 0; i < image.data.length; i += 4) {
    image.data[i] = 255 - image.data[i];           // red
    image.data[i + 1] = 255 - image.data[i + 1];   // green
    image.data[i + 2] = 255 - image.data[i + 2];   // blue
  }
  layer.setPixels(image, { left, top });
}
```

`pixels()` gives a pixel layer's own pixels, without its mask. For a text layer or a group
it gives what the layer looks like. `setPixels` is for pixel layers; it throws when the
layer is locked.

#### Text

```js
if (layer.kind === "text") {
  layer.text;    // "Hello\nthere": the lines apart by "\n"
  layer.style;   // { font, family, size, color, tracking, leading, align }

  layer.set({ text: layer.text.toUpperCase() });
  layer.set({ size: 28, color: "#1a1a1a", tracking: 20, leading: 30, align: "center" });
  layer.set({ leading: "auto" });
}
```

- `size` and `leading` are in points; `leading` is `null` when it is Auto.
- `color` is `"#rrggbb"`.
- `align` is `"left"`, `"center"`, `"right"`, `"justifyLeft"`, `"justifyCenter"`,
  `"justifyRight"` or `"justifyAll"`.
- `font` is the font's id and `family` its family. They are changed with `setFont`, below.
- `style` is the style of the first letter: a text can hold several.
- For another kind of layer, `text` and `style` are `null`.

The fonts are those TypeR Studio has: its own, and the ones the user added.

```js
typer.fonts.list();   // [{ id: "CCWildWords-Roman", name: "CC Wild Words Roman", family: "CC Wild Words", style: "Roman" }, …]

if (!(await layer.setFont("CCWildWords-Roman"))) {
  typer.ui.toast("This font isn't installed.");
}
```

`setFont` takes a font's `id`, waits for the font to be ready, and gives `false` when TypeR
Studio doesn't have it.

A complete command, "Uppercase Text":

```js
typer.commands.add({
  id: "upper",
  label: "Uppercase Text",
  when: "text",
  run() {
    typer.document.activeLayers
      .filter((layer) => layer.kind === "text")
      .forEach((layer) => layer.set({ text: layer.text.toUpperCase() }));
  },
});
```

### `typer.on`: when something happens

```js
const stop = typer.on("change", () => { /* the page changed */ });
stop();   // rarely needed: done by itself when the plugin stops
```

- `"document"`: another page is in front, or none.
- `"change"`: the page changed (undo and redo too).
- `"selection"`: the selection changed.
- `"save"`: the page was saved.

### `typer.onUnload`

```js
const timer = setInterval(check, 1000);
typer.onUnload(() => clearInterval(timer));
```

### `typer.internals`: everything else, without promises

```js
typer.internals.App         // TypeR Studio's interface code
typer.internals.Photoshop   // its engine: documents, layers, selections, history
```

These are TypeR Studio's own parts, as its own code uses them. Everything is reachable, and
nothing there is promised to stay the same: a plugin that uses them can stop working when
TypeR Studio is updated. Use `typer` whenever it can do the job.

## Sharing a plugin

### With a file

Plugins > Installed Plugins… > Export… saves the folder as a `.typerplugin` file. Whoever
receives it drops it on TypeR Studio, or uses Plugins > Install Plugin from File…. TypeR
Studio warns them that nobody reviewed it.

### On the hub

The hub is where everyone finds plugins: Plugins > Browse Plugins…. Each plugin there was
read by TypeR Studio's team first, is free, and is under the MIT licence. Updates install automatically
unless they add a site or start using internals, in which case users must approve them.
Studio checks withdrawals before running plugins at startup. If the hub fails to respond
within four seconds, Studio uses the withdrawals already known on this device.

To publish, or to update: Plugins > Installed Plugins… > Send to the Hub…. TypeR Studio
saves a `.zip` and opens the hub's form, where the `.zip` is dropped. The hub checks the
plugin at once and says in the form what to fix; then a person reviews it. (Those who use
git can open a pull request instead: github.com/ScanR/TypeR-Plugins.)

What the hub checks:

- `manifest.json` has `author`, `description`, `category` and `"license": "MIT"`, and for
  an update a higher `version`.
- The code is the code its author writes: not minified, not generated, in `.js` files.
- All the code is in the folder: no `eval`, no `new Function`, no `import()`, no script
  loaded from an address.
- Every site the code names is in `network`, and is reached with `https`.
- The folder holds at most 200 files and 5 MB: scripts, JSON, CSS, HTML, SVG, pictures,
  fonts, text.
- Only who published a plugin can update it.

A plugin that uses `typer.internals` is accepted: its page says that an update of TypeR
Studio may break it.

A folder named `hub`, in the plugin's folder, holds what its page on the hub shows. It is
not installed with the plugin.

```
my-plugin/
  hub/
    icon.png          optional: a square picture, 300 KB at most
    1.png, 2.png…     up to 6 screenshots (png, jpg, webp), 2 MB each at most
    demo.mp4          optional: one short video (mp4, webm), 20 MB at most
```

The plugin's `name` and `description` are shown in the user's language when
`locales/<language>.json` translates them.
