# TypeR Studio plugins: the `typer` API (version 1, beta)

This file describes everything a TypeR Studio plugin can use. It is written to be read by a
person or handed as it is to an AI assistant, along with a sentence saying what the plugin
should do.

TypeR Studio is an image editor for typesetters of manga, manhwa and comics. A plugin adds
to it: commands in the menus, with their keyboard shortcuts.

> The API is in beta: it can still change. More is coming (layers and pixels, panels, tools,
> file formats).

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
  "api": 1,
  "main": "main.js",
  "network": []
}
```

- `id`: lowercase letters, digits and dashes, 3 to 50 characters. It never changes: it is
  what the plugin is known by.
- `version`: three numbers, `1.0.0`.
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
  command: one Undo takes it all back.
- An error thrown by `run` is shown to the user and stops nothing else.

```js
typer.commands.run("upper");             // a command of this plugin
typer.commands.run("Layer:Merge Down");  // a command of TypeR Studio
typer.commands.list();                   // every command id there is
```

`run` gives `false` when the command is unknown or greyed. A command of TypeR Studio is
named `Menu:Label` in English, as in `typer.commands.list()`.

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

### `typer.document` and `typer.documents`

The page in front, or `null` when none is open; and every open page.

```js
const page = typer.document;
if (page) {
  page.name;        // "page-01.psd"
  page.width;       // pixels
  page.height;
  page.resolution;  // pixels per inch
}
typer.documents.length;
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

Plugins > Installed Plugins… > Export… saves the folder as a `.typerplugin` file. Whoever
receives it drops it on TypeR Studio, or uses Plugins > Install Plugin from File…. TypeR
Studio warns them that nobody reviewed it.
