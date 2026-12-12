# Écrire un plugin TypeR Studio

Un plugin ajoute à TypeR Studio quelque chose qui vient de vous : une commande dans un menu,
un panneau, un outil, un type de fichier. Ce guide vous mène de zéro à un plugin que tout le
monde peut installer.

Pas besoin d'être développeur. Un plugin est un dossier avec deux petits fichiers texte, et
un assistant IA peut écrire l'essentiel du code si vous lui donnez la référence fournie avec
chaque nouveau plugin.

> Les plugins sont en bêta. Ce qui est décrit ici fonctionne aujourd'hui, et un détail peut
> encore changer avant la fin de la bêta. Ensuite, un plugin qui utilise `typer` continue de
> fonctionner quand TypeR Studio est mis à jour.

## Ce qu'il vous faut

- TypeR Studio dans l'app de bureau, dans Chrome ou dans Edge. Ils rechargent votre plugin
  chaque fois que vous enregistrez un fichier. Safari et Firefox conviennent aussi, avec un
  clic de plus.
- Un éditeur de texte : Visual Studio Code, le Bloc-notes, TextEdit en mode texte brut. Tout
  ce qui enregistre du texte brut convient.

Les plugins sont faits pour l'app de bureau et pour les navigateurs sur ordinateur, pas pour
les téléphones ni les tablettes.

## Votre premier plugin, en deux minutes

1. Activez **Plugins > Mode développeur**, puis choisissez **Plugins > Nouveau plugin…**
2. Donnez-lui un nom et choisissez l'emplacement de son dossier.

C'est tout. TypeR Studio a créé un dossier avec ces fichiers, et l'a chargé :

```
my-plugin/
  manifest.json     ce qu'est le plugin : son nom, sa version, son auteur
  main.js           son code
  typer-api.md      tout ce qu'un plugin peut faire, avec des exemples
  typer.d.ts        la même chose pour votre éditeur, qui complète alors ce que vous tapez
```

Regardez dans le menu **Plugins** : **Dire bonjour** s'y trouve. C'est la première commande
de votre plugin.

Ouvrez maintenant `main.js` dans votre éditeur de texte. Remplacez `"Say Hello"` par autre
chose et enregistrez. Le menu change aussitôt : à chaque enregistrement, TypeR Studio
recharge le plugin.

## Lui faire faire ce que vous voulez

### Avec un assistant IA

Donnez deux choses à votre assistant :

1. le fichier `typer-api.md` du dossier de votre plugin ;
2. ce que vous voulez, avec vos mots.

Par exemple :

> Voici l'API des plugins de TypeR Studio. Écris-moi le main.js d'un plugin qui ajoute une
> commande "Uppercase Text" au menu Calque : elle met en capitales le texte des calques de
> texte sélectionnés. Son raccourci est Alt+Shift+U.

Collez sa réponse dans `main.js`, enregistrez, et essayez. Quand quelque chose ne va pas,
TypeR Studio affiche l'erreur avec sa ligne : redonnez ce message à l'assistant.

### À la main

Voici ce même plugin. Remplacez le contenu de `main.js` par ceci :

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

Ligne par ligne :

- `typer.commands.add` ajoute une commande. `typer` est tout ce que TypeR Studio offre à un
  plugin.
- `id` est le nom de la commande pour le plugin ; `label` est ce que le menu affiche.
- `menu: "Layer"` la place dans le menu Calque. Sans lui, elle va dans le menu Plugins.
- `keys` lui donne un raccourci clavier. L'utilisateur peut le changer dans les
  paramètres.
- `when: "text"` grise la commande tant qu'aucun calque de texte n'est sélectionné.
- `run` est ce qui se passe. `typer.document` est la page au premier plan, `activeLayers` les
  calques sélectionnés dans le panneau Calques, et `layer.set` modifie un calque.

Une commande se défait en une seule fois. Si vous modifiez la page pendant son exécution,
les étapes restent séparées pour que vous puissiez annuler chaque retouche dans l’ordre.

## Ce qu'un plugin peut ajouter

| | Ce que c'est | L'exemple à lire |
|---|---|---|
| Une commande | Une ligne dans un menu, avec son raccourci. Elle peut lire et modifier la page : calques, texte, pixels, sélection. | [Pixelate](https://github.com/ScanR/TypeR-Plugins/tree/main/plugins/pixelate) |
| Un panneau | Un panneau comme Calques ou Caractère, que vous remplissez comme vous voulez. | [Text List](https://github.com/ScanR/TypeR-Plugins/tree/main/plugins/text-list) |
| Un outil | Un bouton dans la barre d'outils, informé de ce que fait le pointeur sur la page. | [Line Tool](https://github.com/ScanR/TypeR-Plugins/tree/main/plugins/line-tool) |
| Un type de fichier | Un format à ouvrir, à exporter, ou les deux. | [Comic Archive](https://github.com/ScanR/TypeR-Plugins/tree/main/plugins/comic-archive) |

Un plugin peut aussi appeler un service en ligne, garder des réglages, parler plusieurs
langues et ouvrir ses propres boîtes de dialogue. La [référence](#api) liste tout, avec un
exemple à chaque fois.

Chaque exemple est court et commenté. En copier un puis le modifier est une bonne façon de
commencer.

## Gérer les plugins

Dans **Plugins > Plugins installés…**, choisissez les mises à jour automatiques pour chaque
plugin du hub. Les retraits restent actifs. Studio demande confirmation avant de supprimer
les réglages et les données d’un plugin.

**Exporter la liste…** conserve les noms, versions, sources et choix d’activation et de mise
à jour. Avec **Importer la liste…**, vérifiez les sites déclarés et choisissez les plugins
manquants à installer dans leur dernière version signée. Les plugins déjà présents restent
inchangés. Réinstallez les plugins locaux séparément. La liste ne contient ni code, ni
réglages internes des plugins, ni clés d’API.

Dans **Parcourir les plugins…**, cliquez sur l’étoile pour garder un favori sur cet appareil.
Le classement par popularité suit le nombre d’installations. Ouvrez la fiche pour lire
l’historique des versions. **Signaler le plugin…** ouvre un brouillon sur GitHub que vous
pouvez compléter avant de l’envoyer.

## Quand quelque chose ne va pas

- **Plugins > Redémarrer sans plugins** suspend les plugins pour une session. Un
  redémarrage normal les rétablit.
- Dans **Plugins installés…**, le **Journal des erreurs** conserve les 20 dernières erreurs
  de chaque plugin. Relisez le diagnostic avant de le partager. Les messages du plugin
  peuvent contenir des informations privées.

- **Un message d'erreur apparaît.** Il indique le fichier et la ligne, par exemple
  `main.js:12`. La console du navigateur en dit plus : F12, ou Alt+Cmd+I sur un Mac.
- **Rien ne se passe après l'enregistrement.** Vérifiez que le dossier est toujours chargé :
  Plugins > Plugins installés…. Dans Safari et Firefox, choisissez à nouveau le dossier avec
  Plugins > Charger un dossier de plugin….
- **Le plugin a été désactivé.** Un plugin qui échoue au démarrage est désactivé pour que
  TypeR Studio s'ouvre quand même. Corrigez-le, puis réactivez-le dans Plugins > Plugins
  installés….
- **TypeR Studio ne s'ouvre plus.** Ajoutez `?plugins=off` à la fin de son adresse pour
  l'ouvrir sans aucun plugin, et retirez celui qui pose problème.

## En plusieurs langues

Écrivez votre plugin en anglais, avec chaque texte dans `typer.t(...)` :

```js
label: typer.t("Uppercase Text"),
```

Ajoutez ensuite un fichier par langue dans un dossier nommé `locales`, par exemple
`locales/fr.json` :

```json
{
  "My Plugin": "Mon plugin",
  "Uppercase Text": "Texte en capitales"
}
```

Chaque texte anglais est suivi de sa traduction. Un texte sans traduction reste en anglais.

## Le partager

### Avec quelqu'un

**Plugins > Plugins installés… > Exporter…** enregistre votre plugin dans un seul fichier
`.typerplugin`. La personne qui le reçoit le dépose sur TypeR Studio. TypeR Studio la
prévient que personne ne l'a relu : un plugin peut faire tout ce que fait TypeR Studio.

### Avec tout le monde : le hub

Le hub est la liste de **Plugins > Parcourir les plugins…**. Un plugin qui s'y trouve
présente les sites déclarés avant l’installation. Une mise à jour qui ajoute un site ou
commence à utiliser les fonctions internes de Studio demande un nouvel accord.

1. Dans `manifest.json`, renseignez `author`, `description` et `category`, et gardez
   `"license": "MIT"`.
2. Facultatif : ajoutez un dossier nommé `hub` avec des captures d'écran (`1.png`,
   `2.png`…), une courte vidéo (`demo.mp4`) et une icône (`icon.png`). Elles s'affichent
   sur la page de votre plugin.
3. Choisissez **Plugins > Plugins installés… > Envoyer au hub…** TypeR Studio enregistre un
   `.zip` et ouvre le formulaire du hub : déposez-y le `.zip`.

Le hub contrôle aussitôt votre plugin et vous indique dans le formulaire ce qu'il faut
corriger. Ensuite, quelqu'un de l'équipe de TypeR Studio le relit, et il apparaît dans TypeR
Studio.

Pour publier une nouvelle version, augmentez `version` dans `manifest.json` et envoyez-le à
nouveau.

Les règles du hub sont courtes :

- Tout ce qui est sur le hub est gratuit et sous licence MIT : pas de paiement, pas de lien
  de don.
- Le code est celui que vous écrivez, lisible, et tout entier dans le dossier.
- Chaque site avec lequel le plugin communique est listé dans `network`, dans
  `manifest.json`.

Si vous utilisez git, vous pouvez ouvrir une pull request sur
[github.com/ScanR/TypeR-Plugins](https://github.com/ScanR/TypeR-Plugins) au lieu de passer
par le formulaire.

## Quand un plugin est intégré à TypeR Studio

Un plugin sur lequel beaucoup de monde compte peut être réécrit dans TypeR Studio lui-même.
Son auteur est crédité dans les Nouveautés de TypeR Studio, et le plugin quitte alors le
hub.
