# TypeR Studio

L'application de bureau de TypeR, pour Mac, Windows et Linux. Elle embarque le même code que la version
web (`web/`) et ajoute ce qu'un onglet ne peut pas faire : barre de menus du Mac, raccourcis de
Photoshop, ouverture depuis le système, hors-ligne dès le premier lancement, mises à jour signées.

L’[édition Rust](rust/README.md) utilise la vue web du système et conserve un profil séparé.
Pour la lancer après avoir installé la cible Rust WebAssembly, utiliser `npm run start:rust`.
Les vérifications et les builds de cette édition passent par `npm run test:rust` et
`npm run dist:rust`. Les commandes ci-dessous restent celles de l’édition Electron.

## Au quotidien

```sh
npm install          # une seule fois
npm start            # lance l'app depuis les sources
npm test             # vérifications sur l'app réelle, sans connexion
```

### Adobe Firefly, connexion expérimentale

Dans cette version de bureau lancée depuis les sources, ouvrir **Paramètres →
Remplissage génératif**, choisir **Adobe Firefly**, puis **Se connecter à Adobe**.
La fenêtre Firefly permet de se connecter au compte habituel. Une fois connecté,
enregistrer les réglages, sélectionner une zone et lancer le Remplissage génératif.
Photoshop n'a pas besoin d'être ouvert. Les droits et les crédits sont ceux du compte Adobe.

La carte Adobe affiche les **crédits restants / total**, une jauge et la **prochaine
réinitialisation** lorsque cette date est fournie par Adobe. Le solde est relu à
la connexion, à l'ouverture des réglages (cache d'une minute maximum), après chaque
tentative de génération et avec **Actualiser les crédits**. Il inclut l'utilisation
du compte dans les autres applications Adobe. Un échec de lecture affiche un solde
indisponible, sans empêcher de générer ni afficher un faux zéro.

Le choix **Firefly Image 5** utilise explicitement le modèle `image5` d'Adobe.
Il retouche l'image selon la consigne ; sans consigne, TypeR lui demande d'effacer
le lettrage. TypeR aligne le résultat et ne le réinsère que dans la sélection.
Ce modèle utilise les crédits premium Adobe. **Firefly Fill & Expand** reste un
choix distinct, avec son masque et son protocole. Aucun échec ne déclenche de
bascule automatique vers un autre modèle.

La même connexion donne aussi accès aux modèles partenaires **GPT Image 2**,
**GPT Image 2.5 Flare / Sunburst**, **GPT Image 2.6 Flare / Sunburst**,
**Gemini Nano Banana 2.1**, **Gemini 3.1 (Nano Banana 2)** et
**Gemini 3.0 (Nano Banana Pro)**, selon les droits du compte Adobe. Ils utilisent
les crédits premium Adobe et le même alignement dans la sélection. Les modèles
GPT reçoivent également le masque de sélection. Firefly Image 4 et HUMAIN Image 1
ne sont pas proposés ici : leur protocole actuel ne fournit pas la retouche
d'une image source nécessaire à ce remplissage.

La session Adobe est isolée de l'éditeur. Le bouton **Déconnecter Adobe** annule les
travaux en cours et efface la session locale. Les images et masques vont directement
à Adobe ; les jetons ne sont pas exposés à l'éditeur ni stockés dans ses réglages.
Cette connexion utilise l'interface interne de Firefly web, susceptible de changer.
Le fournisseur n'apparaît pas dans la version navigateur ni dans les anciennes
versions de bureau qui n'embarquent pas le connecteur.

Validation du connecteur :

```sh
node --test scripts/test-firefly.js scripts/test-firefly-credits.js
npm run content
node scripts/test-firefly-e2e.js --login
```

Les tests de génération utilisent un transport simulé, y compris pour Image 5 et
les modèles partenaires ; ils vérifient les requêtes distinctes, les liens Adobe
de suivi des générations, le décodage JPEG, le respect de la sélection et
l'annulation. `--login` vérifie aussi le
chargement réel de la fenêtre Adobe et l'annulation de la connexion. Ils ne prouvent
pas qu'un compte dispose des droits requis ni qu'une génération Adobe a réussi.
Voir [le protocole et l'état de validation](../docs/research/firefly-personal-account.md).

`npm start` et `npm test` copient d'abord les fichiers du site dans `content/`. Les fichiers
compressibles y sont stockés en Brotli et décompressés à la lecture. Les mises à jour
réutilisent les octets d’origine et conservent leurs empreintes. Git décide de ce
qui est copié : les polices commerciales ignorées restent donc hors de l'app.

## Publier une mise à jour du site vers les apps installées

```sh
npm run publish-web  # écrit web/desktop-update.json, signé
```

À lancer juste avant de committer ce qu'on publie, puis pousser le tout sur `main`. Le hook
pre-push le fait de lui-même.

Le site typer.hayasaku.fr est publié depuis [ScanR/TypeR-Site](https://github.com/ScanR/TypeR-Site),
avec les fichiers de ce dépôt à côté. Un push de `main` lui demande de se republier
(`.github/workflows/site.yml`, avec le secret `SITE_DISPATCH_TOKEN`). Il vérifie que les fichiers
mis en ligne sont bien ceux de la mise à jour signée, et refuse de publier sinon.

- Les apps regardent ce fichier au lancement, puis toutes les 6 heures. Elles téléchargent seulement
  les fichiers changés, les vérifient, puis basculent au lancement suivant, ou tout de suite si
  aucune page n'est ouverte.
- Sans cette commande, rien ne casse : les apps restent sur leur version.
- Une version qui ne démarre pas est abandonnée pour la précédente.
- La clé privée est dans `~/.config/typer-studio/update-signing.pem`, hors du dépôt. **Il faut la
  sauvegarder** : sans elle, les apps installées ne pourront plus suivre le site, seulement un nouvel
  installateur. La clé publique est dans `src/update-key.pub.pem`.
- Si une mise à jour de `web/` a besoin d'une app plus récente, monter `minContentShell` dans
  `package.json` : les apps plus anciennes attendront leur propre mise à jour.

## Les nouveautés affichées au démarrage

Au lancement, l'app (bureau et web) montre ce qui est arrivé depuis la dernière ouverture, à partir
de `web/whats-new.json`. Le hook pre-push écrit ce fichier depuis les commits `feat(web)` et
`fix(web)`, le commite avec la signature, dans un seul commit `chore`. Rien à faire de plus.

- La note, c'est le sujet du commit, en anglais. Pour le français, une ligne dans le corps :
  `Note-fr: Nouvelle Gomme magique (Maj+E)`. `Note-en:` remplace le sujet s'il est trop technique.
- Pour un commit déjà fait : `desktop/scripts/whats-new-translations.json`, par les 12 premiers
  caractères du hash. À commiter avant de pousser.
- Un premier lancement ne montre rien. Aide → Nouveautés remontre les 7 derniers jours.
- « Ne plus afficher » coupe la fenêtre au démarrage ; la décocher depuis Aide → Nouveautés la remet.
- Une note claire : une phrase courte, les mots de l'interface, le résultat plutôt que la cause,
  aucun nom de fichier ni jargon.

## Construire les installateurs

### Mac, signé et notarisé

Une seule préparation, sur le Mac qui construit :

1. Créer le certificat **Developer ID Application** : Xcode, Réglages, Comptes, Gérer les certificats,
   bouton +. Seul le titulaire du compte Apple Developer peut le créer. Les certificats « Apple
   Development » ne suffisent pas pour distribuer hors de l'App Store.
2. Enregistrer les identifiants de notarisation, avec un mot de passe d'application créé sur
   account.apple.com :

   ```sh
   xcrun notarytool store-credentials typer-studio --apple-id <email> --team-id <équipe>
   ```

Ensuite :

```sh
CSC_NAME="Adrien Devoe (4A2K68QQ82)" APPLE_KEYCHAIN_PROFILE=typer-studio npm run dist:mac
```

Le certificat actuel a été émis par l'ancienne autorité d'Apple et **expire le 1er février 2027**. Les
apps déjà notarisées continuent de s'ouvrir après cette date, mais il en faudra un nouveau pour signer
les versions suivantes. Sur la page des certificats Apple Developer, choisir alors **G2 Sub-CA**, qui
tient bien plus longtemps.

Pour un essai sur ce Mac seulement, sans certificat :

```sh
npm run content && npx electron-builder --mac dmg --arm64 -c.mac.identity=- -c.mac.notarize=false -c.mac.hardenedRuntime=false --publish never
```

La fenêtre du `.dmg` (deux cases de manga) est dessinée par `node scripts/dmg-background.js`, qui écrit
`build/background.png` et `build/background@2x.png` ; la place des icônes est dans `build.dmg.contents`
de `package.json`.

### Windows

```sh
npm run dist:win     # fonctionne aussi depuis un Mac
```

Sans certificat de signature, Windows affiche l'avertissement SmartScreen à l'installation.

### Linux

```sh
npm run dist:linux   # fonctionne aussi depuis un Mac
```

Deux fichiers, pour x64 : `TypeR-Studio-x86_64.AppImage` (toutes les distributions, se met à jour
toute seule) et `TypeR-Studio-amd64.deb` (Ubuntu, Debian ; se met à jour en redemandant le mot de
passe administrateur).

- Le `.deb` s'installe dans `/opt/TypeR-Studio`, sans espace : le script passe
  `-c.productName=TypeR-Studio` pour ça. Avec une espace dans ce chemin, Chromium coupe le chemin
  au démarrage et l'app ne s'ouvre pas sur les systèmes qui utilisent le bac à sable SUID (Electron
  #41066). Le nom de l'app, son dossier de réglages et le raccourci restent « TypeR Studio ».
- Pas de Photoshop sous Linux : « Ouvrir dans Photoshop » ne trouve rien, et les réglages du
  plugin ne sont pas cherchés. Les polices du Font FindeR vont dans `~/.local/share/fonts`.
- Le Remplissage génératif local n'est pas proposé : le moteur Linux de stable-diffusion.cpp est
  compilé pour Ubuntu 26.04 et ne s'ouvrirait pas sur les distributions plus anciennes.
- Pour essayer sur un Mac à puce Apple, Docker (colima) lance l'app dans Ubuntu, avec un `.deb`
  `--arm64` : l'émulation x64 ne démarre pas Chromium. Le bac à sable ne marche pas dans un
  conteneur : y lancer l'app avec `--no-sandbox`.

### Publier l'app elle-même

Les installateurs dépassent la limite de 100 Mo par fichier de GitHub : ils vont dans les Releases de
`ScanR/TypeR-Studio`, où `electron-updater` les cherche. Les apps publiées avant le renommage du
dépôt (0.1.1 et avant) cherchent encore `ScanR/TypeR-Web` : GitHub les redirige. Ne jamais recréer
de dépôt `ScanR/TypeR-Web`, sinon ces apps ne trouveraient plus leurs mises à jour.

1. Monter `version` dans `package.json`, commiter, pousser `main` (le hook signe la mise à jour du
   site : relancer le push).
2. Construire depuis une copie propre de ce commit : `npm run content` copie `web/` tel qu'il est
   sur le disque, avec ce qui n'est pas commité.

   ```sh
   git worktree add --detach /tmp/typer-release HEAD && cd /tmp/typer-release/desktop && npm ci
   npm run content
   CSC_NAME="Adrien Devoe (4A2K68QQ82)" APPLE_KEYCHAIN_PROFILE=typer-studio npx electron-builder --mac --arm64 --x64 --publish never
   npx electron-builder --win --x64 --publish never
   npx electron-builder --linux --x64 -c.productName=TypeR-Studio --publish never
   ```

   Toujours nommer les architectures : sans elles, un Mac à puce Apple ne construit que pour arm64,
   Windows compris, et cet installateur ne s'ouvre pas sur un PC ordinaire. Linux à part, pour son
   nom de dossier sans espace (voir plus haut).
3. Publier une seule Release avec tous les fichiers de `dist/` (les `.dmg`, `.zip`, `.blockmap`,
   `TypeR-Studio-Setup.exe`, `.AppImage`, `.deb` et les trois `latest*.yml`) :

   ```sh
   gh release create v<version> --target $(git rev-parse HEAD) --title "TypeR Studio <version>" --notes-file notes.md dist/...
   ```

   Pas de `--publish always` : quand plusieurs plateformes envoient en même temps, chacune crée son
   propre brouillon de Release et les fichiers se partagent entre les deux.

Sur Mac, la mise à jour automatique de l'app ne marche que si elle est signée.

## Tests sur machine réelle

- `node scripts/test-mac-native.js "dist/mac-arm64/TypeR Studio.app"` : vraies frappes clavier et vrais
  sélecteurs de fichiers. Demande la permission Accessibilité et prend le focus.
- `node scripts/test-windows.js "<chemin de TypeR Studio.exe>"` : la même chose sur l'app installée sous
  Windows, plus une comparaison de mémoire et de fluidité avec Chrome. Demande `playwright-core`.

## Changer le nom

Tout est à faire avant la première publication, car `appId` identifie l'app sur le système et
ses données :

- `productName`, `build.productName` et `build.appId` dans `package.json`
- `TypeR Studio` dans `web/desktop.js`
- `TypeRStudio.psd` et `typer-studio-updater` dans `build/installer.nsh`

## Préparer la transition vers Rust hors ligne

Le site sert directement les fichiers de `web/`. Après une modification de `desktop/rust/raster` ou de `desktop/rust/channels`, installer la cible avec `rustup target add wasm32-unknown-unknown`, puis exécuter `npm run build:web-raster` dans `desktop`. Commiter les deux modules WebAssembly générés. Tester avec `node ../scripts/test-web-raster.js`. Le navigateur essaie le module SIMD puis le module portable. L’éditeur garde ses traitements JavaScript si les deux échouent. La version Rust embarque son propre moteur et utilise les mêmes fonctions dans `web/raster-kernels.js`.

La dernière mise à jour Electron garde son identifiant et son mécanisme de distribution habituels. Son numéro de version doit dépasser celui de la dernière Electron publiée et être identique à celui de Rust. Pour préparer les fichiers localement, sur chaque plateforme et architecture concernée, depuis `desktop` sur la branche Rust, par exemple pour Mac Apple Silicon :

```sh
npm run dist:rust
export TYPER_UPDATE_KEY="$HOME/.config/typer-studio/update-signing.pem"
node rust/scripts/manifest.cjs mac-arm64 rust/dist/arm64
npm run dist:transition -- rust/dist/arm64 arm64 --zip
```

Utiliser le dossier de sortie et le nom de cible correspondants pour Windows et Linux (`win-x64`, `linux-x64`). Pour l’AppImage autonome, signer aussi `linux-x64-appimage`. Sans `--zip`, le lanceur utilise les formats Electron habituels. `--dir` ne construit que l’application. Le script impose `--publish never` et désactive la notarisation automatique. Avant une éventuelle distribution Mac, signer et notariser les deux applications, puis régénérer les manifestes et les archives à partir des fichiers finaux. Conserver les fichiers de mise à jour Electron avec les paquets Rust et leurs manifestes signés pour les utilisateurs qui n’ont pas encore migré. Tester le lanceur Mac avec `node rust/tests/transition.cjs "/chemin/TypeR Studio.app/Contents/MacOS/TypeR Studio"` après préparation de la référence Electron instrumentée.

Au premier redémarrage, le lanceur vérifie le paquet embarqué et installe Rust pour l’utilisateur. Il lit une copie des bases Electron et importe les documents mémorisés avec leur historique, les préférences, les polices et les bibliothèques. Il garde le profil Electron et ne remplace jamais une installation Rust ni un profil Rust déjà rempli. Les fichiers liés restent à resélectionner, les pages importées nécessitent « Enregistrer sous » et les comptes une nouvelle connexion. Les clés des services, cookies et modèles téléchargés ne sont pas copiés.

Après l’import, le raccourci Electron ouvre Rust. En cas d’échec, le lanceur note l’erreur dans `transition.log` du profil Electron et rouvre Electron. L’option `--typer-electron` permet aussi d’ouvrir l’ancien éditeur. Les deux profils évoluent séparément. La mise à jour du site seule ne migre aucun utilisateur. Le paquet Linux système reste géré par le gestionnaire de paquets.
