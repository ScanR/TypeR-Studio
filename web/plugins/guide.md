# Writing a TypeR Studio plugin

A plugin adds something of yours to TypeR Studio: a command in a menu, a panel, a tool, a
kind of file. This guide takes you from nothing to a plugin that everyone can install.

You don't need to be a developer. A plugin is a folder with two small text files, and an AI
assistant can write most of the code if you give it the reference that comes with every new
plugin.

> Plugins are in beta. What is described here works today, and a detail can still change
> before the beta ends. After that, a plugin that uses `typer` keeps working when TypeR
> Studio is updated.

## What you need

- TypeR Studio in the desktop app, in Chrome or in Edge. They load your plugin again each
  time you save a file. Safari and Firefox work too, with one more click.
- A text editor: Visual Studio Code, Notepad, TextEdit in plain text mode. Anything that
  saves plain text.

Plugins are for the desktop app and for browsers on a computer, not for phones and tablets.

## Your first plugin, in two minutes

1. Turn on **Plugins > Developer Mode**, then choose **Plugins > New Plugin…**.
2. Give it a name and choose where its folder goes.

That is all. TypeR Studio created a folder with these files, and loaded it:

```
my-plugin/
  manifest.json     what the plugin is: its name, its version, its author
  main.js           its code
  typer-api.md      everything a plugin can do, with examples
  typer.d.ts        the same for your editor, which then completes what you type
```

Look in the **Plugins** menu: **Say Hello** is there. It is your plugin's first command.

Now open `main.js` in your text editor. Change `"Say Hello"` to something else and save.
The menu changes at once: each time you save, TypeR Studio loads the plugin again.

## Making it do what you want

### With an AI assistant

Give your assistant two things:

1. the file `typer-api.md` from your plugin's folder;
2. what you want, in your own words.

For example:

> Here is the API of TypeR Studio plugins. Write me the main.js of a plugin that adds a
> command "Uppercase Text" to the Layer menu: it puts the text of the selected text layers
> in capitals. Its keys are Alt+Shift+U.

Paste what it answers in `main.js`, save, and try it. When something is wrong, TypeR Studio
shows the error with its line: give that message back to the assistant.

### By hand

Here is that same plugin. Replace what is in `main.js` with this:

```js
typer.commands.add({
  id: "upper",
  label: "Uppercase Text",
  menu: "Layer",
  keys: "Alt+Shift+U",
  when: "text",
  run() {
    typer.document.activeLayers
      .filter((layer) => layer.kind === "text")
      .forEach((layer) => layer.set({ text: layer.text.toUpperCase() }));
  },
});
```

Line by line:

- `typer.commands.add` adds a command. `typer` is everything TypeR Studio offers a plugin.
- `id` is the command's name for the plugin; `label` is what the menu shows.
- `menu: "Layer"` puts it in the Layer menu. Without it, it goes in the Plugins menu.
- `keys` gives it a keyboard shortcut. The user can change it in the settings.
- `when: "text"` greys the command unless a text layer is selected.
- `run` is what happens. `typer.document` is the page in front, `activeLayers` the layers
  selected in the Layers panel, and `layer.set` changes a layer.

Undo normally reverses a command in one step. If you edit the page while the command
runs, each edit stays separate so you can undo them in order.

## What a plugin can add

| | What it is | The example to read |
|---|---|---|
| A command | A row in a menu, with its keys. It can read and change the page: layers, text, pixels, selection. | [Pixelate](https://github.com/ScanR/TypeR-Plugins/tree/main/plugins/pixelate) |
| A panel | A panel like Layers or Character, that you fill as you like. | [Text List](https://github.com/ScanR/TypeR-Plugins/tree/main/plugins/text-list) |
| A tool | A button in the toolbar, told what the pointer does on the page. | [Line Tool](https://github.com/ScanR/TypeR-Plugins/tree/main/plugins/line-tool) |
| A kind of file | A format to open, to export, or both. | [Comic Archive](https://github.com/ScanR/TypeR-Plugins/tree/main/plugins/comic-archive) |

A plugin can also call an online service, keep settings, speak several languages, and open
its own dialogs. The [reference](#api) lists everything, with an example each time.

Each example is short and commented. Copying one and changing it is a good way to start.

## Managing plugins

In **Plugins > Installed Plugins…**, choose automatic updates for each hub plugin.
Withdrawals still apply. Removing a plugin asks before deleting its data and settings.

**Export list…** saves the names, versions, sources and activation and update preferences.
**Import list…** lets you review the sites and select missing plugins before installing
the current signed versions. Existing installations are left alone. Install local plugins
separately. The list contains no plugin code, preferences stored by plugins or API keys.

In **Browse Plugins…**, use the star to save favourites on this device. Popularity uses
install counts. Open a plugin to see its version history. **Report plugin…** opens a
GitHub draft. You decide what to send.

## When something goes wrong

- **Plugins > Restart without plugins** skips plugins once. A normal reload restores them.
- In **Installed Plugins…**, open **Error log** to see the last 20 errors for a plugin.
  Review the text before sharing a copy. Plugin messages may contain private information.

- **An error message appears.** It names the file and the line, such as `main.js:12`. The
  browser's console has more: F12, or Alt+Cmd+I on a Mac.
- **Nothing happens after saving.** Check that the folder is still loaded: Plugins >
  Installed Plugins…. In Safari and Firefox, choose the folder again with Plugins > Load
  Plugin Folder….
- **The plugin was turned off.** A plugin that fails when it starts is turned off so that
  TypeR Studio still opens. Fix it, then turn it back on in Plugins > Installed Plugins….
- **TypeR Studio doesn't open any more.** Add `?plugins=off` at the end of its address to
  open it without any plugin, and remove the one in the way.

## In several languages

Write your plugin in English, with each text inside `typer.t(...)`:

```js
label: typer.t("Uppercase Text"),
```

Then add a file per language in a folder named `locales`, such as `locales/fr.json`:

```json
{
  "My Plugin": "Mon plugin",
  "Uppercase Text": "Texte en capitales"
}
```

Each English text is followed by its translation. A text with no translation stays in
English.

## Sharing it

### With someone

**Plugins > Installed Plugins… > Export…** saves your plugin as one `.typerplugin` file.
Whoever receives it drops it on TypeR Studio. TypeR Studio warns them that nobody reviewed
it: a plugin can do anything TypeR Studio can.

### With everyone: the hub

The hub is the list in **Plugins > Browse Plugins…**. It shows the declared sites before
installation. Updates that add a site or start using Studio internals need fresh consent.

1. In `manifest.json`, fill in `author`, `description` and `category`, and keep
   `"license": "MIT"`.
2. Optional: add a folder named `hub` with screenshots (`1.png`, `2.png`…), a short video
   (`demo.mp4`) and an icon (`icon.png`). They are shown on your plugin's page.
3. Choose **Plugins > Installed Plugins… > Send to the Hub…** TypeR Studio saves a `.zip`
   and opens the hub's form: drop the `.zip` in it.

The hub checks your plugin at once and tells you in the form what to fix. Then someone of
TypeR Studio's team reads it, and it appears in TypeR Studio.

To publish a new version, raise `version` in `manifest.json` and send it again.

The hub's rules are short:

- Everything on the hub is free and under the MIT licence: no payment, no donation link.
- The code is the code you write, readable, all of it in the folder.
- Every site the plugin talks to is listed in `network`, in `manifest.json`.

If you use git, you can open a pull request on
[github.com/ScanR/TypeR-Plugins](https://github.com/ScanR/TypeR-Plugins) instead of using
the form.

## When a plugin becomes part of TypeR Studio

A plugin that many people rely on can be rewritten into TypeR Studio itself. Its author is
credited in TypeR Studio's What's New, and the plugin then leaves the hub.
