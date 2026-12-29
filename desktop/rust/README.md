# TypeR Studio pour ordinateur, édition Rust

Cette édition remplace Electron, Node et le navigateur embarqué par un exécutable Rust. L’éditeur utilise WKWebView sur Mac, WebView2 sur Windows et WebKitGTK sur Linux. L’application fonctionne hors ligne dès la première ouverture. Les modèles et les services en ligne gardent leurs propres exigences de connexion.

Le code du bureau et une partie du traitement d’image sont écrits en Rust. L’interface, le panneau Photoshop, les commandes, les formats de document et les outils encore partagés avec le site contiennent du JavaScript. Le site et l’édition Electron continuent de fonctionner indépendamment.

## Lancer depuis les sources

Installer Rust stable avec `rustup` (1.94 au minimum pour les dépendances), Git et Node 24 ou plus récent. La compilation utilise Node pour préparer les fichiers du site. L’exécutable distribué n’en a pas besoin. Les tests, la migration depuis Electron et la présentation du DMG utilisent les dépendances de `desktop`.

```sh
cd desktop
rustup target add wasm32-unknown-unknown
npm ci
npm run start:rust
```

Dans une compilation avec `--features automation`, `TYPER_TEST_EDITOR` (produit par `node scripts/editor.cjs <fichier>`), `TYPER_TEST_RASTER` et `TYPER_TEST_SITE` remplacent le pont, le module de dessin et les fichiers du site sans nouvelle édition de liens.

Pour une compilation rapide avec symboles de développement, utiliser `cd desktop/rust && cargo run --locked` depuis la racine du dépôt. La version optimisée destinée à la distribution est compilée avec `npm run dist:rust` depuis `desktop`. Les résultats se trouvent dans `desktop/rust/dist`. Le script ne publie rien.

| Système | Prérequis et résultat |
| --- | --- |
| macOS 13 et plus récent | Installer les outils de ligne de commande Xcode. Le script crée une application, un ZIP de mise à jour et un DMG. Pour Intel depuis Apple Silicon, ajouter la cible `x86_64-apple-darwin` avec rustup puis lancer `npm run dist:rust -- --arch x64`. |
| Windows x64 | Utiliser Visual Studio Build Tools pour C++, le SDK Windows et NSIS dans le PATH. L’installateur par utilisateur détecte le [runtime WebView2](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution). Lorsqu’il manque, il télécharge le programme d’installation Microsoft et vérifie sa signature. |
| Linux Debian et Ubuntu | Installer les paquets ci-dessous. Le script crée un `.deb`, une archive `.tar.gz` portable, un binaire et une [AppImage de type 2](https://docs.appimage.org/reference/architecture.html). Les trois formats utilisent les bibliothèques WebKitGTK du système. La commande `dpkg-deb -I` donne les versions minimales du paquet. |

```sh
sudo apt-get install build-essential pkg-config libwebkit2gtk-4.1-dev libgtk-3-dev \
  libssl-dev libxdo-dev libayatana-appindicator3-dev xdg-utils ca-certificates \
  desktop-file-utils squashfs-tools curl fonts-liberation fontconfig
# Pour les tests sans écran
sudo apt-get install xvfb xauth dbus-x11 libgl1-mesa-dri libarchive-tools
```

Sur Linux, `--no-appimage` évite le téléchargement du [lanceur AppImage](https://github.com/AppImage/type2-runtime). Sa version et son empreinte sont fixées dans `scripts/appimage.cjs`. Un cache local est accepté via `TYPER_RUNTIME_DIR`. Sur Mac, `--plain` génère un DMG classique sans la dépendance de mise en page. Sans `TYPER_CODESIGN_IDENTITY`, la signature Mac est locale. La notarisation et la publication sont des opérations distinctes.

L’option `--licenses` affiche les mentions des bibliothèques Rust et de leurs dépendances sans lancer l’éditeur. Pour les enregistrer dans un fichier, utiliser par exemple `target/production/typer-studio --licenses > notices.txt` après compilation.

## Reprendre un travail interrompu

L’application conserve les pages ouvertes dans le dossier `Recovery-v1` du profil Rust. Les pixels sont écrits et vérifiés par blocs de 8 Mio au plus. Les états d’un même historique partagent leurs calques inchangés. Chaque page devient récupérable à la publication atomique de sa nouvelle version. Une fermeture brutale pendant l’écriture laisse la dernière version validée disponible. Les changements effectués depuis peuvent être perdus. L’enregistrement de session ne remplace donc pas la commande Enregistrer.

À la réouverture, l’éditeur charge d’abord l’onglet actif. Il signale les pages illisibles et conserve leurs blocs. Une ancienne page importée reste dans IndexedDB jusqu’à sa fermeture. La mise à jour des fichiers web exige que la nouvelle version du lecteur de session puisse encore accéder au format du profil Rust.

## Reprendre un espace Electron

La [mise à jour de transition](../README.md#préparer-la-transition-vers-rust-hors-ligne) importe automatiquement l’espace au redémarrage depuis Electron et conserve l’ancien raccourci. Si une installation ou un profil Rust existe déjà, elle rouvre Electron pour éviter tout écrasement. Le DMG Rust seul ne déclenche aucun import.

Les profils « TypeR Studio » et « TypeR Studio Rust » sont séparés. Pour tester l’édition Rust sans modifier le profil Electron, ouvrir l’application Rust normalement. Pour importer les données Electron, fermer les deux éditions et lancer la commande suivante **avant le premier lancement de Rust**. Une destination déjà remplie est refusée.

```sh
cd desktop/rust
node scripts/migrate.cjs --app "dist/arm64/TypeR Studio Rust.app"
```

Sur une autre plateforme, passer le chemin de l’exécutable Rust installé au lieu du chemin de l’application Mac. `--from` et `--to` acceptent deux dossiers distincts. L’importateur travaille sur une copie temporaire des bases Electron. Il reprend les préférences locales, les polices, les bibliothèques et les documents conservés avec leur historique. Les documents restaurés sont marqués modifiés et détachés de leur emplacement d’origine pour permettre « Enregistrer sous ». Il faut sélectionner à nouveau les fichiers liés et reconnecter les comptes. Les permissions de fichiers, les clés des services, les cookies, les téléchargements de modèles et les sessions de connexion ne sont pas transférés.

Les deux éditions comprennent le même lien `typer-studio:` et le même protocole du panneau. L’édition lancée peut actualiser le chemin de l’application dans `TypeR/Studio/app.json`. Pour isoler un test, définir les deux variables `TYPER_USER_DATA` et `TYPER_EXCHANGE_DIR` avec des chemins absolus distincts des profils habituels. Le pilote de test intégré réalise cette isolation automatiquement.

## Organisation

| Partie | Rôle |
| --- | --- |
| `src/main.rs`, `window.rs`, `menu.rs`, `scroll.rs`, `clipboard.rs`, `sampler/` | Fenêtre, clavier, menus, défilement, presse-papiers, pipette système, glisser-déposer et fermeture avec sauvegarde. |
| `src/assets.rs`, `src/protocol.rs`, `bridge/` | Fichiers embarqués, requêtes locales authentifiées, autorisations, échanges binaires et adaptation aux interfaces de l’éditeur. Aucun serveur local n’est nécessaire pour ouvrir Studio. |
| `src/files.rs`, `src/archive/`, `src/flow.rs`, `src/psd/`, `src/picture/`, `src/tiff/`, `src/export.rs` | Fichiers, sauvegardes atomiques, ZIP, [RAR](https://www.rarlab.com/technote.htm), aperçus et analyses partielles de PSD et PSB, TIFF, PNG, JPEG, WebP. |
| `engine/` | Calculs natifs sur CPU avec Rayon. Filtres, alignement, trames, sélection rapide, correcteur, reconstruction du fond, correspondance des tons et détail. |
| `channels/`, `src/psd/write.rs` | Compression PackBits en Rust natif et WebAssembly. Pour les fichiers locaux, le processus natif assemble les canaux et les calques dans le fichier temporaire, avec contrôle du fichier de destination avant remplacement. |
| `src/indesign/` | Lecture et création des planches, blocs, styles et liens IDML. La réécriture ciblée conserve les éléments XML, images et fichiers privés qui n’ont pas été modifiés. |
| `layout/` | Césure, retours à la ligne, écriture verticale, sens de lecture, position des caractères et des curseurs. Le calcul du texte vertical est également utilisé par le lecteur IDML natif. |
| `raster/` | Rust compilé en WebAssembly pour les opérations synchrones en plein tracé ou dans un worker. Pinceaux, retouche, effets, couleurs, lettrage, tracés et placement des onomatopées, déformations, bulles, perspective, masques de texte, redimensionnement, détection des trames, pixels PSD et matériaux Clip Studio. Les deux versions avec et sans SIMD partagent un même flux compressé. |
| `bridge/crew.js` | Quatre threads Rust au plus, appelés de façon synchrone par l’éditeur. Le fil de la page lit et écrit les bandes du canevas pendant que les threads calculent. Ils démarrent avec la première page et s’arrêtent après six secondes sans travail. Sans mémoire partagée, les mêmes noyaux restent sur un seul fil et donnent les mêmes pixels. |
| `glyphs/` | Mise en forme, mesures et tracé des lettres en Rust et WebAssembly sur Mac et Linux. Les quatre polices livrées sont disponibles hors ligne. Les styles et alphabets non pris en charge passent par le moteur de texte de la plateforme. |
| `src/presets/` | Lecture et écriture des actions Photoshop, des styles et des nuanciers. Les bibliothèques de styles s’ouvrent sans charger les pixels des motifs intégrés. |
| `src/fonts/fixer/system.rs` | Certaines variantes de PingFang n’exposent pas de contours TrueType ou CFF. Dans ce cas, le moteur conserve les tables de mise en page et demande à [Core Text](https://developer.apple.com/documentation/coretext/ctfontcreatepathforglyph%28_%3A_%3A_%3A%29) le tracé des glyphes utilisés. Le cache reste en mémoire. |
| `src/fonts/fixer/` | Font FixeR ouvre les contours TrueType et CFF, y compris les polices WOFF et WOFF2. Il exporte une TTF statique en conservant les indices des glyphes, les tables de substitution et le crénage. Les autres variantes gardent le lecteur de secours de la version web. |
| `src/fonts.rs`, `src/photoshop.rs`, `src/presence.rs` | Polices système et variables, installation, communication avec le panneau et présence Discord. |
| `src/recovery/`, `bridge/recovery.js`, `src/transfer.rs` | Versions atomiques de la session, restauration des calques, historique partagé et import depuis Electron. |
| `src/accounts.rs`, `src/local_ai.rs`, `src/accelerator.rs`, `src/upscale.rs` | Connexions isolées, FLUX, UpscaleR et moteurs locaux. Les poids sont téléchargés à la demande. Sur macOS 13 les connexions aux services utilisent un stockage temporaire. |
| `src/updates.rs`, `src/release.rs` | Mises à jour du site et de l’exécutable, validation de signature, reprise et retour à la dernière version de contenu confirmée. |

Le chargement des assets suit la liste de `desktop/scripts/site-files.js`. Le build vérifie la version commune dans `package.json` et `Cargo.toml`, compresse les ressources avec Brotli et compile les bibliothèques WebAssembly avec le verrou Cargo du projet. Les options de la version de production activent l’optimisation entre modules, une seule unité de génération de code et le retrait des symboles.

L’éditeur envoie le minimum de données nécessaire à chaque opération. Les traitements longs s’exécutent sur des fils de calcul séparés. Pour les gestes synchrones, les modules WebAssembly utilisent des tuiles et des buffers réutilisables. Le site conserve ses implémentations de référence pour les formats et les tailles non pris en charge par une accélération. Le fichier du fournisseur ag-psd reste intact. L’adaptation de son écriture au contenu comprimé par Rust est limitée à une empreinte connue. Un changement de version désactive cette optimisation jusqu’à sa revalidation.

Un scan JPEG est décodé par bandes. Chaque bande part vers la page dès qu’elle est prête, avec ses seuls canaux utiles, et s’affiche pendant le décodage des suivantes. Sur Mac, les grandes rotations et réductions peuvent rester dans le processus graphique. Après vérification du filtre de WebKit, l’éditeur lui confie l’intérieur et recalcule les bords à partir de bandes de seize pixels. L’agrandissement utilise un filtre cubique. En cas d’erreur WebGL pendant une composition ou une transformation, l’éditeur abandonne le résultat graphique et recalcule l’image avant de l’ajouter à l’historique.

Pour éditer une page PSD ou PSB d’au moins 1 Mio dans un ZIP ou un RAR, Rust vérifie puis indexe le fichier extrait. La page conserve ses propres données, y compris si l’enregistrement d’une autre page remplace le chapitre. Les fichiers indexés du chapitre se partagent 64 Mio de mémoire vive. Au-delà, les suivants restent dans des fichiers temporaires anonymes. La limite cumulée de ces copies est de 512 Mio. Le lecteur garde au plus 128 sources indexées, fichiers autonomes compris. Si une limite est atteinte ou si la structure du PSD n’est pas prise en charge, l’éditeur reçoit le fichier complet.

Sur un calque de dessin initialement vide, les points de reprise du pinceau regroupent les tuiles peintes pour éviter une nouvelle copie de toute la page. Lorsque le calque a déjà une image de fond, ou que la liste des tuiles n’est plus disponible, la copie reste complète.

Le chemin rapide des enregistrements locaux commence à 262 144 pixels. L’éditeur utilise une transaction exclusive et retient jusqu’à 256 Mio de données compressées dans le processus natif, toutes fenêtres confondues. Les blocs supplémentaires sont renvoyés au code de l’éditeur. Un montage qui ne tient pas dans le budget ou un document incompatible repasse par l’encodeur en mémoire. Les copies d’originaux non modifiés par lots conservent les octets du fichier, y compris les ressources inconnues. Le contrôle direct des lignes se limite aux formats bruts et PackBits pris en charge.

Lors d’une recompilation, le dossier Cargo contient deux versions du moteur de dessin, avec et sans SIMD. Le cache de compression dans le dossier de compilation peut réutiliser les blocs déjà présents dans l’archive précédente. Chaque bloc réutilisé est décompressé et comparé octet par octet aux sources actuelles avant d’être incorporé.

Sur Linux, TypeR surveille aussi les répertoires fournis par [Fontconfig](https://fontconfig.pages.freedesktop.org/fontconfig/fontconfig-devel/). L’ajout, le remplacement ou le retrait d’une police déclenche une nouvelle lecture des noms. Un fichier déjà remplacé ne peut plus être lu avec l’ancien identifiant de révision.

Sur Windows, le relevé des deux dossiers de polices est complété par la [collection locale de DirectWrite](https://learn.microsoft.com/en-us/windows/win32/api/dwrite_3/nf-dwrite_3-idwritefactory3-getsystemfontcollection). L’actualisation explicite redemande la liste au système, y compris si la notification d’installation n’est pas encore arrivée. Seules les références locales sont consultées.

La commande de prélèvement à l’écran utilise [NSColorSampler](https://developer.apple.com/documentation/appkit/nscolorsampler) sur Mac et [PickColor](https://flatpak.github.io/xdg-desktop-portal/docs/doc-org.freedesktop.portal.Screenshot.html#pickcolor) sous Linux. Sur X11 sans portail, la sélection peut aussi être faite directement avec le curseur. L’éditeur ne reçoit que la couleur choisie en sRGB. Sous Windows, le bouton utilise la pipette du moteur WebView2 lorsqu’elle est disponible.

### Options de fonctionnement

* `TYPER_NO_UPDATE=1` suspend les vérifications automatiques. `TYPER_UPDATE_SITE` permet de choisir un miroir HTTPS du contenu signé ou une origine HTTP de boucle locale. La clé publique reste celle de Studio.
* `TYPER_SYSTEM_REFRESH=1` garde la cadence de WebKit sur Mac. Par défaut, l’éditeur cherche une préférence privée de WebKit pour utiliser les écrans rapides. Les sélecteurs sont vérifiés avant utilisation et le réglage reste limité à la fenêtre d’édition. Pour exclure ce code de la compilation, passer `--no-default-features` à Cargo. La présence d’une API privée doit être prise en compte avant toute distribution par un store.
* Trois réglages de JavaScriptCore sont transmis au démarrage de la page (`ENGINE` dans `src/main.rs`). Ils autorisent la mémoire partagée entre threads, limitent les déchets conservés entre deux nettoyages et gardent tous les noyaux WebAssembly sur leur chemin rapide. Le Finder les lit dans `Info.plist`. L’exécutable lancé directement se relance une fois avec eux. Une version de WebKit qui les ignore perd seulement ces gains. `TYPER_ONE_THREAD=1` les désactive pour un essai.
* `TYPER_LOCAL_AI_DIR` déplace le stockage du moteur local. `TYPER_PHOTOSHOP_DIRS` limite la recherche des réglages du panneau à des répertoires absolus et `TYPER_DISCORD_ID` change l’identifiant public de l’application Discord.

### Mises à jour

L’édition Rust vérifie le manifeste signé du site et refuse les révisions antérieures au binaire. Elle contrôle d’abord que le lecteur de session de la nouvelle version gère le format de récupération Rust. Si cette vérification échoue, elle conserve le contenu actuel. Tant que Studio reste ouvert, un manifeste qui désigne le même lecteur incompatible n’entraîne plus de téléchargement de fichiers. Pour une révision compatible, seuls les fichiers absents ou différents du contenu intégré sont stockés sur disque.

Lors d’une mise à jour de l’exécutable, le client cherche uniquement les paquets `TypeR-Studio-Rust-<plateforme>-<architecture>` et leur manifeste signé. La signature est créée séparément par `scripts/manifest.cjs`. Le build local et la CI ne possèdent aucune clé privée.

Le remplacement automatique du binaire concerne le paquet Mac, l’installation NSIS par utilisateur, l’archive portable Linux extraite et l’AppImage. Pour le `.deb`, utiliser le gestionnaire de paquets. L’AppImage conserve son nom local, même après un renommage. Son manifeste distinct (`linux-x64-appimage` ou `linux-arm64-appimage` pour `scripts/manifest.cjs`) se termine par `.AppImage.json`. L’éditeur remplace le fichier à la fermeture seulement si l’installation est restée en place et si son répertoire est accessible en écriture. Une mise à jour depuis une version publiée suppose qu’un paquet Rust compatible et son manifeste aient effectivement été publiés.

Les contrôles à exécuter sont décrits dans [TESTS.md](TESTS.md). Le [protocole des mesures](benchmarks/README.md) permet de reproduire la comparaison avec Electron.
