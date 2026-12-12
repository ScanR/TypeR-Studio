# Plugins TypeR Studio : l'API `typer` (version 1, bêta)

Ce fichier décrit tout ce qu'un plugin TypeR Studio peut utiliser. Il est écrit pour être lu
par une personne ou remis tel quel à un assistant IA, avec une phrase qui dit ce que le
plugin doit faire.

TypeR Studio est un éditeur d'images pour les typesetters de mangas, de manhwas et de
comics. Un plugin lui ajoute des commandes dans les menus, avec leurs raccourcis clavier,
des panneaux, des outils sur la page et des types de fichiers à ouvrir et à exporter, qui
lisent et modifient les pages, leurs calques, leur texte et leurs pixels.

> L'API est en bêta : elle peut encore changer.

## Ce qu'est un plugin

Un dossier avec au moins deux fichiers :

```
my-plugin/
  manifest.json     ce qu'est le plugin
  main.js           son code
  locales/fr.json   facultatif : ses textes dans une autre langue
  ...               facultatif : d'autres scripts, des images, tout ce qu'il lui faut
```

Pas d'étape de compilation, pas de npm, pas d'`import` : `main.js` est du JavaScript
ordinaire que TypeR Studio exécute tel quel. Une variable nommée `typer` existe déjà quand
il s'exécute. `await` fonctionne au premier niveau du fichier.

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

- `id` : lettres minuscules, chiffres et tirets, de 3 à 50 caractères. Il ne change jamais :
  c'est par lui que le plugin est reconnu.
- `version` : trois nombres, `1.0.0`. Augmentez-la à chaque nouvelle version publiée.
- `category` : la place du plugin sur le hub. Une valeur parmi `text` (texte et lettrage),
  `cleaning` (nettoyage et redessin), `effects` (filtres et effets), `files` (fichiers et
  formats), `workflow`, `services` (services en ligne), `other`.
- `license` : `MIT`, la licence de tous les plugins du hub.
- `api` : la version de cette API pour laquelle le plugin a été écrit, `1`.
- `main` : le premier script à exécuter. `main.js` s'il est omis.
- `network` : les sites avec lesquels le plugin communique, par exemple
  `["api.example.com"]`. Vide s'il ne communique avec aucun. Les utilisateurs voient cette
  liste avant d'installer le plugin.

### Un premier plugin complet

`main.js` :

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

C'est tout le plugin : Plugins > Say Hello apparaît dans les menus, avec son raccourci.

## Essayer un plugin

- Activez **Plugins > Mode développeur**. Le désactiver arrête tous les plugins chargés
  depuis un dossier. Pour accepter un nouveau site dans `network`, rechargez le dossier
  avec **Charger un dossier de plugin…**. Cette liste est déclarative. Le plugin peut
  contacter d’autres sites et lire les données de Studio, y compris les clés d’API.
- **Plugins > Nouveau plugin…** crée le dossier avec une première commande, et le charge.
- **Plugins > Charger un dossier de plugin…** charge un dossier qui existe déjà.
- Dans l'app de bureau, Chrome et Edge, le plugin est rechargé chaque fois qu'un de ses
  fichiers est enregistré. Dans les autres navigateurs, choisissez à nouveau le dossier.
- **Plugins > Plugins installés…** désactive un plugin, le retire, affiche sa dernière
  erreur et l'exporte dans un fichier `.typerplugin` à partager.

Quand le code lève une erreur, TypeR Studio affiche son message avec le fichier et la ligne,
et la console du navigateur (F12, ou Alt+Cmd+I sur un Mac) donne les détails.

## Les règles d'un plugin qui se tient bien

- Tout ce qui est ajouté par `typer` est retiré quand le plugin est désactivé ou rechargé.
  Tout ce qui est ajouté autrement (un élément du DOM, un minuteur, un écouteur sur
  `window`) doit être défait dans `typer.onUnload(...)`.
- Ne chargez pas de code depuis internet (`eval` d'un texte téléchargé, `<script>` distant).
  Tout le code est dans le dossier du plugin.
- Indiquez dans `network` ce à quoi le plugin se connecte.

## Référence

### `typer.plugin`, `typer.api`, `typer.language`, `typer.platform`, `typer.mac`

```js
typer.plugin    // { id: "my-plugin", name: "My Plugin", version: "1.0.0" }
typer.api       // 1
typer.language  // "en", "fr", "es", "ja"… : la langue de l'interface de TypeR Studio
typer.platform  // "web" ou "desktop"
typer.mac       // true sur un Mac
```

### `typer.commands`

Une commande est ce que l'utilisateur lance : depuis les menus, avec son raccourci, depuis
Édition > Rechercher… (Cmd+F), ou comme étape d'une action enregistrée dans le panneau
Actions.

```js
const command = typer.commands.add({
  id: "upper",                  // lettres, chiffres, tirets, tirets bas ; unique dans le plugin
  label: "Uppercase Text",      // ce que les menus affichent
  keys: "Alt+Shift+U",          // facultatif
  menu: "Layer",                // facultatif : un autre menu que Plugins
  after: "Merge Down",          // facultatif, avec `menu` : la ligne après laquelle se placer
  when: "text",                 // facultatif : quand la commande est utilisable
  enabled: () => true,          // facultatif : un test plus fin, appelé souvent, qui doit être rapide
  run() { /* … */ },            // peut être async
});
command.remove();               // rarement utile : fait automatiquement quand le plugin s'arrête
```

- `keys` : `Alt`, `Shift` et `Cmd` suivis d'une touche, comme `"Shift+Cmd+K"` ou `"F6"`.
  `Cmd` est ⌘ sur un Mac et Ctrl ailleurs (on peut écrire `Ctrl` à la place). Un raccourci
  déjà utilisé par une commande de TypeR Studio n'est pas donné au plugin : l'utilisateur
  peut donner un autre raccourci à la commande dans Édition > Paramètres… > Raccourcis
  clavier.
- `menu` : l'un de `File`, `Edit`, `Image`, `Layer`, `Select`, `Filter`, `View`, `Window`,
  `Help`, par son nom anglais (Fichier, Édition, Image, Calque, Sélection, Filtre,
  Affichage, Fenêtre, Aide). Sans lui, la commande est dans le menu Plugins. `after` est le
  libellé anglais d'une ligne de ce menu (pas d'un de ses sous-menus) ; sans lui, ou quand
  aucune ligne ne porte ce libellé, la commande va à la fin du menu.
- `when` : `"document"` (une page est ouverte), `"layer"` (un calque est sélectionné),
  `"text"` (un calque de texte est sélectionné) ou `"selection"` (il y a une sélection).
  Sinon, la commande est grisée.
- Tout ce que `run` modifie sur la page forme une seule étape de l'historique, qui porte le
  nom de la commande. Si une autre modification intervient, les étapes restent séparées.
  La même règle vaut pour les outils et `page.batch`.
- Une erreur levée par `run` est montrée à l'utilisateur et n'arrête rien d'autre.

```js
typer.commands.run("upper");             // une commande de ce plugin
typer.commands.run("Layer:Merge Down");  // une commande de TypeR Studio
typer.commands.list();                   // tous les id de commandes qui existent
```

`run` renvoie `false` quand la commande est inconnue ou grisée. Une commande de TypeR Studio
se nomme `Menu:Label` en anglais, comme dans `typer.commands.list()`.

### `typer.panels` : un panneau du plugin

Un panneau prend place parmi ceux de TypeR Studio (Calques, Caractère…) : l'utilisateur le
déplace, l'ancre dans une colonne, le regroupe en onglets avec d'autres, le ferme, et le
retrouve là où il l'avait laissé. Son nom est dans le menu Plugins, pour l'afficher et le
masquer.

```js
const panel = typer.panels.add({
  id: "count",            // lettres, chiffres, tirets, tirets bas ; unique dans le plugin
  title: "Word Count",    // sur sa barre de titre et dans le menu Plugins
  width: 260,             // facultatif : sa taille la première fois, en pixels
  height: 160,
  keys: "Alt+Shift+W",    // facultatif : le raccourci pour l'afficher et le masquer
});

panel.element;   // un <div> vide : mettez-y ce que vous voulez
panel.visible;   // true quand l'utilisateur peut le voir
panel.show();
panel.hide();
```

Le panneau se remplit avec du DOM ordinaire. Il garde l'allure de TypeR Studio avec ses
boutons (`class="btn"`, `"btn btn--main"` pour le bouton principal, `"btn btn--small"` pour
un petit) et ses couleurs (`var(--text)`, `var(--muted)`, `var(--ui)`, `var(--ui-dark)`,
`var(--line)`, `var(--blue)`), qui suivent le thème de l'utilisateur.

Un panneau complet qui compte les mots de la page :

```js
const panel = typer.panels.add({ id: "count", title: "Word Count", width: 240, height: 120 });

function show() {
  const page = typer.document;
  const texts = page ? page.layers.filter((layer) => layer.kind === "text") : [];
  const words = texts.reduce((total, layer) => total + layer.text.split(/\s+/).filter(Boolean).length, 0);
  panel.element.textContent = page ? `${texts.length} text layers, ${words} words` : "No page open.";
}

typer.on("change", show);     // la page a changé
typer.on("document", show);   // une autre page est au premier plan
show();
```

### `typer.tools` : un outil sur la page

Un outil a son bouton dans la barre d'outils, après ceux de TypeR Studio, et il est informé
de ce que fait le pointeur sur la page tant qu'il est l'outil en main.

```js
const tool = typer.tools.add({
  id: "dot",                 // lettres, chiffres, tirets, tirets bas ; unique dans le plugin
  label: "Dot",              // son nom, sur son bouton et dans le menu Plugins
  keys: "Shift+D",           // facultatif : le raccourci qui le prend
  icon: '<circle cx="12" cy="12" r="5"/>',   // facultatif : le contenu d'un <svg> de 24 × 24, dessiné au trait
  cursor: "crosshair",       // facultatif : n'importe quel curseur CSS

  down(point, event) {},     // le bouton est enfoncé sur la page
  move(point, event) {},     // le pointeur bouge pendant qu'il est enfoncé
  up(point, event, cancelled) {},   // il est relâché
  hover(point, event) {},    // le pointeur bouge au-dessus de la page, sans être enfoncé

  options(bar) {},           // remplir la barre d'options, au-dessus de la page : `bar` est un <div> vide
  selected() {},             // l'outil a été pris
  deselected() {},           // un autre outil a été pris
});

tool.active;     // true tant qu'il est l'outil en main
tool.select();   // le prendre
tool.refresh();  // redessiner ses options
```

- `point` est la position du pointeur sur la page, `{ x, y }` en pixels de la page, quel que
  soit le zoom. Il peut être en dehors de la page.
- `event` est l'événement de pointeur du navigateur : `event.shiftKey`, `event.altKey`,
  `event.pressure`…
- Tout ce que l'outil modifie entre `down` et `up` forme une seule étape de l'historique,
  qui porte le nom de l'outil.
- Toutes les fonctions sont facultatives.

Un outil complet qui tamponne un petit carré noir là où l'on clique sur la page :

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

### `typer.formats` : un type de fichier

Un plugin peut apprendre à TypeR Studio à ouvrir un type de fichier, à exporter la page sous
cette forme, ou les deux.

```js
typer.formats.add({
  id: "cbz",                  // lettres, chiffres, tirets, tirets bas ; unique dans le plugin
  name: "Comic Archive",      // le nom que lui donnent les fenêtres d'ouverture et d'enregistrement
  extensions: ["cbz"],

  // Facultatif. Un fichier portant l'une des extensions a été ouvert ou déposé : donnez ses
  // images, et chacune s'ouvre comme une page.
  async open(file) {
    const pictures = await unpack(file);   // le travail propre au plugin
    return pictures.map((picture) => ({ name: picture.name, image: picture.blob }));
  },

  // Facultatif. Fichier > Exporter en Comic Archive… a été choisi : donnez le fichier tiré de la page.
  async save(page) {
    const { image } = page.pixels();
    return await pack(image);   // le travail propre au plugin
  },
});
```

- `open(file)` reçoit un `File` et renvoie une image ou une liste d'images. Une image est
  `{ name, image, resolution }` ou l'image seule ; `image` est un `Blob` de PNG, JPEG ou
  WebP, un `ImageData`, un canvas ou un `ImageBitmap`. `name` et `resolution` (pixels par
  pouce) sont facultatifs.
- `save(page)` reçoit la page au premier plan (voir `typer.document`) et renvoie un `Blob`,
  un `Uint8Array`, un `ArrayBuffer` ou un texte. TypeR Studio demande où l'enregistrer.
- `label` et `keys` peuvent aussi être donnés : le texte de la ligne de menu quand
  « Exporter en <name>… » ne convient pas, et son raccourci.
- Les formats de TypeR Studio (PSD, PNG, JPEG, WebP, InDesign) restent les siens.

### Communiquer avec un service

Un plugin appelle un service avec le `fetch` du navigateur. Indiquez les sites avec lesquels
il communique dans `network`, dans `manifest.json`, et gardez la clé de l'utilisateur avec
`typer.storage`.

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

Dans un navigateur, un service doit autoriser les appels venant de pages web (CORS), sinon
l'appel échoue.

### `typer.ui`

```js
typer.ui.toast("Done.");                      // un court message
typer.ui.toast("A longer notice.", { long: true });

await typer.ui.alert("Something to read.");
await typer.ui.alert({ title: "My Plugin", text: "Something to read." });

if (await typer.ui.confirm({ title: "Flatten?", text: "This merges every layer.", ok: "Flatten" })) {
  // l'utilisateur a accepté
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
// null quand l'utilisateur a annulé
```

Les nombres reviennent sous forme de nombres, les cases à cocher sous forme de `true` ou
`false`, le reste sous forme de texte.

```js
typer.ui.working("Reading the page…");   // TypeR Studio montre qu'il est occupé
typer.ui.working(null);                  // …jusqu'à ceci

const task = typer.ui.task("Translating…");  // un long travail qui ne bloque rien
task.say("Translating… 3 of 12");
task.done();

typer.ui.style(".my-plugin-box { padding: 8px; }");  // du CSS, présent tant que le plugin tourne
```

### `typer.t` : le plugin en plusieurs langues

Écrivez le plugin en anglais, et donnez les autres langues dans `locales/<language>.json`,
chaque texte anglais avec sa traduction :

```json
{
  "My Plugin": "Mon plugin",
  "Say Hello": "Dire bonjour",
  "Hello from {name}!": "Bonjour de la part de {name} !"
}
```

```js
typer.t("Say Hello");                                // "Dire bonjour" en français
typer.t("Hello from {name}!", { name: page.name });  // {name} est remplacé
```

Un texte sans traduction reste en anglais. Le `name` et la `description` du plugin se
traduisent de la même façon. Les langues sont celles de TypeR Studio : `ar`, `de`, `es`,
`fr`, `id`, `it`, `ja`, `ko`, `nl`, `pl`, `pt`, `ru`, `th`, `tr`, `uk`, `vi`, `zh`.

### `typer.storage` : ce dont le plugin se souvient

Gardé sur l'appareil de l'utilisateur, d'une session à l'autre. Tout ce que JSON peut
contenir.

```js
typer.storage.set("amount", 50);
typer.storage.get("amount", 25);   // 50 ; 25 est ce qui revient quand rien n'a été gardé
typer.storage.remove("amount");
```

### `typer.settings` : les réglages du plugin

Indiquez quels sont les réglages, et TypeR Studio crée leur boîte de dialogue et garde leurs
valeurs. La boîte de dialogue est dans Plugins > Réglages de *nom du plugin*…, et dans
Plugins > Plugins installés….

```js
typer.settings.add([
  { id: "size", label: "Square size", type: "number", value: 12, min: 2, max: 500 },
  { id: "key", label: "API key", type: "text", value: "" },
  { id: "soft", label: "Soften the edges", type: "checkbox", value: false },
], (values) => {
  // facultatif : l'utilisateur vient de les enregistrer
});

typer.settings.get("size");      // ce que l'utilisateur a choisi, ou 12
typer.settings.set("size", 20);
await typer.settings.show();     // ouvre la boîte de dialogue ; true quand l'utilisateur a enregistré
```

Les champs sont ceux de `typer.ui.dialog`. `value` est la valeur d'un réglage tant que
l'utilisateur ne la change pas. `typer.settings.add` s'appelle une seule fois, au démarrage
du plugin.

### `typer.files` : les fichiers du plugin

```js
typer.files.list();                          // ["main.js", "manifest.json", "data/words.json"]
typer.files.has("data/words.json");          // true
await typer.files.text("data/notes.txt");    // une chaîne de caractères
await typer.files.json("data/words.json");   // du JSON analysé
await typer.files.bytes("data/table.bin");   // un Uint8Array
await typer.files.blob("images/icon.png");   // un Blob
typer.files.url("images/icon.png");          // une adresse pour un <img>, une police, un worker
```

### `typer.load` : plus d'un script

```js
// lib.js
return { double: (value) => value * 2 };

// main.js
const lib = await typer.load("lib.js");
lib.double(4);   // 8
```

Un script chargé s'exécute comme `main.js`, avec `typer` à sa portée. Ce qu'il renvoie est
ce que donne `typer.load`.

### `typer.document` et `typer.documents` : les pages

`typer.document` est la page au premier plan, ou `null` quand aucune n'est ouverte.
`typer.documents` contient toutes les pages ouvertes. Toute page peut être lue ; seule la
page au premier plan peut être modifiée, et chaque modification est une étape de son
historique, comme si l'utilisateur l'avait faite (dans une commande, toutes les étapes n'en
font qu'une).

```js
const page = typer.document;
if (!page) return;

page.name;          // "page-01.psd"
page.width;         // pixels
page.height;
page.resolution;    // pixels par pouce
page.active;        // true : c'est la page au premier plan
page.layers;        // tous les calques, du haut du panneau Calques jusqu'en bas
page.activeLayers;  // les calques choisis dans le panneau Calques
page.layer(id);     // un calque par son id, ou null
page.selection;     // { left, top, width, height }, ou null sans sélection
```

```js
// La page telle qu'on la voit : un ImageData de la taille de la page
const { image } = page.pixels();
// La même sans ses calques de texte : le dessin seul, tel que le voient les outils de nettoyage
const art = page.pixels({ text: false }).image;

page.select({ left: 10, top: 10, width: 200, height: 120 });  // au moins 4 pixels dans chaque sens
page.selectAll();
page.deselect();

// Un nouveau calque de pixels au-dessus du calque choisi. Tout est facultatif.
const layer = page.addLayer({ name: "Clean", image: imageData, left: 0, top: 0 });

// Un nouveau calque de texte, dans le style que lui donnerait l'outil Texte. (x, y) est le
// point où commence sa première ligne.
const text = page.addText({ text: "Hello\nthere", x: 120, y: 300, size: 24, color: "#000000", align: "center" });

// En dehors d'une commande : plusieurs modifications en une seule étape de l'historique
page.batch("Tidy Up", () => {
  layer.set({ name: "Cleaning" });
  text.move(0, 12);
});
```

`image` peut être un `ImageData`, un canvas, un `ImageBitmap` ou un `<img>`.

### Calques

Un objet calque reste le même d'un appel à l'autre, et dit toujours ce qu'est le calque à
cet instant.

```js
const layer = page.activeLayers[0];

layer.id;        // un nombre, le même tant que la page est ouverte
layer.exists;    // false une fois le calque disparu ; tout le reste lève alors une erreur
layer.name;
layer.kind;      // "pixels", "text" ou "group"
layer.visible;   // true ou false
layer.opacity;   // de 0 à 100
layer.blend;     // "normal", "multiply", "screen", "color dodge"… : les noms de Photoshop, en minuscules
layer.locked;
layer.parent;    // le groupe qui le contient, ou null
layer.bounds;    // { left, top, width, height } sur la page

layer.set({ name: "Bubbles", visible: true, opacity: 80, blend: "multiply" });
layer.select();              // choisi seul dans le panneau Calques
layer.select({ add: true }); // …ou avec ceux qui le sont déjà
layer.move(10, -4);          // en pixels, vers la droite et vers le bas
layer.remove();
```

#### Pixels

```js
const pixels = layer.pixels();   // null quand le calque est vide
if (pixels) {
  const { image, left, top } = pixels;   // un ImageData, et la position de son coin sur la page
  for (let i = 0; i < image.data.length; i += 4) {
    image.data[i] = 255 - image.data[i];           // rouge
    image.data[i + 1] = 255 - image.data[i + 1];   // vert
    image.data[i + 2] = 255 - image.data[i + 2];   // bleu
  }
  layer.setPixels(image, { left, top });
}
```

`pixels()` donne les pixels propres d'un calque de pixels, sans son masque. Pour un calque
de texte ou un groupe, il donne l'apparence du calque. `setPixels` sert aux calques de
pixels ; il lève une erreur quand le calque est verrouillé.

#### Texte

```js
if (layer.kind === "text") {
  layer.text;    // "Hello\nthere" : les lignes sont séparées par "\n"
  layer.style;   // { font, family, size, color, tracking, leading, align }

  layer.set({ text: layer.text.toUpperCase() });
  layer.set({ size: 28, color: "#1a1a1a", tracking: 20, leading: 30, align: "center" });
  layer.set({ leading: "auto" });
}
```

- `size` et `leading` sont en points ; `leading` vaut `null` quand il est sur Auto.
- `color` s'écrit `"#rrggbb"`.
- `align` vaut `"left"`, `"center"`, `"right"`, `"justifyLeft"`, `"justifyCenter"`,
  `"justifyRight"` ou `"justifyAll"`.
- `font` est l'id de la police et `family` sa famille. Ils se changent avec `setFont`,
  ci-dessous.
- `style` est le style de la première lettre : un texte peut en contenir plusieurs.
- Pour un autre type de calque, `text` et `style` valent `null`.

Les polices sont celles dont TypeR Studio dispose : les siennes, et celles que l'utilisateur
a ajoutées.

```js
typer.fonts.list();   // [{ id: "CCWildWords-Roman", name: "CC Wild Words Roman", family: "CC Wild Words", style: "Roman" }, …]

if (!(await layer.setFont("CCWildWords-Roman"))) {
  typer.ui.toast("This font isn't installed.");
}
```

`setFont` prend l'`id` d'une police, attend que la police soit prête, et renvoie `false`
quand TypeR Studio ne l'a pas.

Une commande complète, "Uppercase Text" :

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

### `typer.on` : quand quelque chose se passe

```js
const stop = typer.on("change", () => { /* la page a changé */ });
stop();   // rarement utile : fait automatiquement quand le plugin s'arrête
```

- `"document"` : une autre page est au premier plan, ou aucune.
- `"change"` : la page a changé (annuler et rétablir aussi).
- `"selection"` : la sélection a changé.
- `"save"` : la page a été enregistrée.

### `typer.onUnload`

```js
const timer = setInterval(check, 1000);
typer.onUnload(() => clearInterval(timer));
```

### `typer.internals` : tout le reste, sans garantie

```js
typer.internals.App         // le code de l'interface de TypeR Studio
typer.internals.Photoshop   // son moteur : documents, calques, sélections, historique
```

Ce sont les pièces internes de TypeR Studio, telles que son propre code les utilise. Tout y
est accessible, et rien n'y est garanti de rester pareil : un plugin qui les utilise peut
cesser de fonctionner quand TypeR Studio est mis à jour. Utilisez `typer` chaque fois qu'il
peut faire le travail.

## Partager un plugin

### Avec un fichier

Plugins > Plugins installés… > Exporter… enregistre le dossier dans un fichier
`.typerplugin`. La personne qui le reçoit le dépose sur TypeR Studio, ou utilise Plugins >
Installer un plugin depuis un fichier…. TypeR Studio la prévient que personne ne l'a relu.

### Sur le hub

Le hub est l'endroit où tout le monde trouve des plugins : Plugins > Parcourir les plugins….
Chaque plugin qui s'y trouve a d'abord été relu par l'équipe de TypeR Studio, est gratuit,
et est sous licence MIT. Les mises à jour sont automatiques sauf si elles ajoutent un site
ou commencent à utiliser les fonctions internes. L’utilisateur doit alors les autoriser.
Au démarrage, Studio vérifie les retraits avant toute exécution. Si le hub ne répond pas
sous quatre secondes, Studio utilise les retraits déjà connus sur cet appareil.

Pour publier, ou pour mettre à jour : Plugins > Plugins installés… > Envoyer au hub…. TypeR
Studio enregistre un `.zip` et ouvre le formulaire du hub, où l'on dépose le `.zip`. Le hub
contrôle aussitôt le plugin et indique dans le formulaire ce qu'il faut corriger ; ensuite,
une personne le relit. (Ceux qui utilisent git peuvent ouvrir une pull request à la place :
github.com/ScanR/TypeR-Plugins.)

Ce que le hub contrôle :

- `manifest.json` contient `author`, `description`, `category` et `"license": "MIT"`, et
  pour une mise à jour une `version` plus élevée.
- Le code est celui que son auteur écrit : ni minifié, ni généré, dans des fichiers `.js`.
- Tout le code est dans le dossier : pas d'`eval`, pas de `new Function`, pas d'`import()`,
  pas de script chargé depuis une adresse.
- Chaque site que le code nomme figure dans `network`, et est joint en `https`.
- Le dossier contient au plus 200 fichiers et 5 Mo : scripts, JSON, CSS, HTML, SVG, images,
  polices, texte.
- Seule la personne qui a publié un plugin peut le mettre à jour.

Un plugin qui utilise `typer.internals` est accepté : sa page indique qu'une mise à jour de
TypeR Studio peut le casser.

Un dossier nommé `hub`, dans le dossier du plugin, contient ce qu'affiche sa page sur le
hub. Il n'est pas installé avec le plugin.

```
my-plugin/
  hub/
    icon.png          facultatif : une image carrée, 300 Ko au plus
    1.png, 2.png…     jusqu'à 6 captures d'écran (png, jpg, webp), 2 Mo chacune au plus
    demo.mp4          facultatif : une courte vidéo (mp4, webm), 20 Mo au plus
```

Le `name` et la `description` du plugin s'affichent dans la langue de l'utilisateur quand
`locales/<language>.json` les traduit.
