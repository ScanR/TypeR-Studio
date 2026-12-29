# Comparer Electron et Rust sur Mac et Linux

## Sur Mac

Créer la référence Electron avant de modifier le code du site. L’application de référence n’est jamais modifiée sur place. L’instrumentation s’applique à une copie opérant exclusivement dans un profil temporaire. Aucun test ne lance le logiciel installé dans Applications.

```sh
cd desktop
npm ci
node scripts/build-content.js
CSC_IDENTITY_AUTO_DISCOVERY=false ./node_modules/.bin/electron-builder \
  --mac --dir --arm64 -c.directories.output=test-output/rust/electron \
  -c.mac.identity=- -c.mac.notarize=false -c.mac.hardenedRuntime=false --publish never
cd rust
node benchmarks/instrument-electron.cjs "../test-output/rust/electron/mac-arm64/TypeR Studio.app"
node scripts/bundle-mac.cjs --production --bench
```

Pour utiliser un paquet déjà construit, passer son chemin absolu à `instrument-electron.cjs`. Sur Intel, adapter `--arm64` et le chemin du répertoire au processeur. La construction de mesure Rust ajoute le pilote à la même configuration d’optimisation que la version distribuable. Pour le poids sur disque, utiliser la version de production **sans** `--bench` et le paquet Electron d’origine.

## Sous Linux

Utiliser la même session graphique pour les deux applications. Sur une machine avec systemd et cgroup v2, préparer le paquet Electron depuis la révision de référence, puis le pilote et le binaire Rust depuis la branche du port. Passer le chemin absolu du répertoire dépaqueté à `instrument-electron.cjs` si la référence se trouve dans un autre répertoire de travail.

```sh
cd desktop
npm ci
node scripts/build-content.js
./node_modules/.bin/electron-builder --linux --dir -c.directories.output=test-output/rust/electron --publish never
cd rust
node benchmarks/instrument-electron.cjs
cargo build --locked --profile production --features automation
bash benchmarks/linux.sh node benchmarks/suite.cjs 3 reports/linux
```

`linux.sh` crée un groupe temporaire dans la session de l’utilisateur. Le pilote crée un sous-groupe par lancement avant d’exécuter le binaire. Les processus auxiliaires de l’application héritent de ce groupe. Le relevé du temps CPU (`cpu.stat`) comprend donc aussi les processus enfants déjà terminés. La mémoire additionne les pages anonymes et la mémoire partagée (`anon` et `shmem` de `memory.stat`). Le pic est échantillonné toutes les 10 ms. Cette mesure exclut les caches de fichiers, les exécutables mappés et les allocations du noyau. Comparer les deux applications sur le même système et conserver un répertoire de rapports par système. Les empreintes macOS et Linux ne sont pas directement comparables.

Pour le banc complet, installer `unzip` et `unrar` pour le contrôle indépendant des archives réécrites. Le test `columns` active les faces Noto Sans CJK JP, Noto Sans CJK SC et Noto Serif CJK JP du paquet `fonts-noto-cjk` sous Debian. Sur Mac, il garde Hiragino Sans, PingFang SC et Hiragino Mincho ProN. L’absence d’une des polices demandées fait échouer la mesure. Comparer les résultats de ce scénario sur une même plateforme.

Pour des essais sans carte graphique avec Xvfb, lancer par exemple `LIBGL_ALWAYS_SOFTWARE=1 bash benchmarks/linux.sh xvfb-run -a -s '-screen 0 1440x960x24' dbus-run-session -- node benchmarks/suite.cjs 3 reports/linux-xvfb launch layers`. Garder la mention du rendu logiciel dans le compte rendu. Ce mode mesure une configuration distincte d’un bureau avec accélération matérielle.

## Lire les résultats

Sur Mac, cette commande lance tous les scénarios. Sous Linux, faire précéder la première ligne de `bash benchmarks/linux.sh`.

```sh
node benchmarks/suite.cjs 3 reports/suite
node benchmarks/verdict.cjs reports/suite --all
```

`verdict.cjs` compare les médianes de chaque indicateur, y compris les p50 et p95 des interactions, les images lentes, chaque révision de la session et les anciens chronomètres sans suffixe `Ms` (niveaux, trames, coupures de ligne…). Un gain (`+`) ou un retard (`-`) doit dépasser 3 % et, pour les durées, une milliseconde (la résolution de l’horloge de WebKit). Pour la mémoire, l’écart doit dépasser 3 % et 4 Mio. Les résultats dans cette marge (`=`) sont comptés séparément. Une étape plus lente est marquée `~` quand l’opération entière reste dans la marge ou gagne du temps. Le supplément de mémoire `deltaMiB`, déjà compris dans le pic, et le temps processeur des scénarios de `editor.cjs`, qui inclut la fabrication des images, sont aussi indicatifs.

La commande renvoie 0 si aucune mesure principale ne recule, 1 si au moins une recule et 2 en cas de comparaison incomplète. Les deux applications doivent fournir les mêmes mesures à chaque passage, avec au moins une durée ou une cadence par tâche de l’éditeur. Un temps absent des deux côtés lors d’un seul passage invalide aussi la série. La suite vérifie aussi le nombre de répétitions par scénario et les codes de sortie des processus. Elle ne relit que les rapports du lancement en cours, même si le dossier en contient d’autres.

Les comparaisons de rendu du groupe `editor` sont rejouées quand on ouvre un nouveau rapport. Un écart laisse les mesures dans le JSON d’origine, les écarte des scores et signale le cas dans le bilan. Les autres cas restent vérifiés. Les deux tests de transformation partagent leur référence et sont écartés ensemble en cas d’écart. Les anciens rapports gardent les contrôles de leur version.

On peut limiter la comparaison aux filtres sur une photo couleur, une page grise et une page encrée. Chaque essai vérifie l’empreinte des cinq images produites.

```sh
node benchmarks/suite.cjs 3 reports/filters filters grayFilters inkFilters
```

Laisser l’écran allumé pendant toute la durée. Lancer les mesures en série. Garder la même résolution, le même facteur d’échelle et le même mode d’alimentation. Ne pas exécuter d’autre build ou d’essai graphique pendant les relevés. Le premier argument est le nombre de répétitions par application. Le deuxième est le fichier de résultats.

```sh
node benchmarks/launch.cjs 15 reports/launch.json
node benchmarks/cadence.cjs 5 reports/cadence.json
node benchmarks/chapter.cjs 7 reports/chapter.json
node benchmarks/open.cjs 5 reports/open.json
node benchmarks/pictures.cjs 5 reports/pictures.json
node benchmarks/scan.cjs 5 reports/scan.json
node benchmarks/panel.cjs 5 reports/panel.json
node benchmarks/reading.cjs 5 reports/reading.json
node benchmarks/save.cjs 5 reports/save.json
node benchmarks/batch.cjs 5 reports/batch.json
node benchmarks/archive.cjs 5 reports/archive.json
node benchmarks/archive.cjs 5 reports/rar.json --rar
node benchmarks/session.cjs 5 reports/session.json
node benchmarks/tabs.cjs 5 reports/tabs.json
node benchmarks/editor.cjs 5 reports/editor.json
```

Pour cibler un problème, ajouter les noms de scénarios à la dernière commande, par exemple `node benchmarks/editor.cjs 3 reports/brush.json brush preset psd`. Les fichiers de `reports` sont des sorties locales. Ils peuvent contenir des identifiants de processus et ne sont pas inclus dans le dépôt.

### Comparatif interactif

```sh
node benchmarks/report.cjs reports/suite reports/comparatif.html
```

Ouvrir le fichier HTML local pour filtrer les mesures et dérouler les essais. Les compteurs reprennent les règles de `verdict.cjs`. Les valeurs de mémoire avant essai sont isolées pour éviter de compter plusieurs fois le repos de l’application. Les totaux avec ces valeurs figurent dans « Méthode et limites ». Un rapport incomplet reste consultable avec un avertissement et un code de sortie 2.

La suite enregistre la liste des scénarios demandés dans `suite.index` dès le lancement. Garder ce fichier avec les résultats JSON. Une nouvelle lecture du dossier exclut les autres campagnes et signale tout fichier manquant ou issu d’une exécution précédente. Un ancien dossier sans identifiant de campagne reste lisible. Si des fichiers récents portent un identifiant mais que leur index a disparu, la comparaison les signale. Pour isoler une seule opération, passer le fichier JSON voulu à la place du dossier.

Un troisième argument facultatif indique un fichier JSON de présentation, placé hors du dossier des mesures. Les champs `source` et `description` identifient la machine et les deux révisions. Le champ `packages` accepte des lignes de trois valeurs, le type (`installed`, `zip` ou `dmg`), la taille en octets d’Electron et celle de Rust. Utiliser les paquets sans instrumentation et la même méthode de comptage pour les deux. Ces tailles restent hors du verdict.

## Mesures

* Chaque couple inverse l’ordre des applications à la répétition suivante. Les deux éditeurs signalent `alive` puis `ready` sur leur sortie standard. Le chronomètre part au lancement du processus. La visite guidée et les annonces sont désactivées. Le pilote refuse une fenêtre masquée, un document initial ou une taille différente de 1 280 × 800.
* Les lancements sont des créations de processus. `fresh` utilise un nouveau profil, `reopen` le même profil après une ouverture de chauffe exclue des médianes. Les caches disque du système restent chauds. `launch.cjs` attend 2,3 secondes après `ready` pour mesurer la mémoire au repos et le temps CPU cumulé.
* `memory.py` relève l’empreinte physique macOS, y compris les pages compressées, et le temps CPU utilisateur et système. Il tient compte des processus auxiliaires Chromium ou WebKit, y compris les services XPC de contenu, réseau et GPU. La sélection recoupe l’arbre de processus, les responsabilités et les créations observées pendant le lancement. Un échantillon ambigu est rejeté. Les pics sont échantillonnés et peuvent ignorer des pointes très brèves.
* `cadence.cjs` compare 240 intervalles d’affichage avec la cadence du système et l’option rapide. Les tests `brush` et `preset` mesurent des tracés réels, leurs intervalles d’affichage et les fins de trait. Un intervalle ne mesure pas à lui seul la latence entre le stylet et l’écran.
* `sparse` trace 232 traits aux quatre coins et au centre d’une page de 2 400 × 3 500 pixels, puis recule et avance de 40 étapes. La mesure sépare le tracé, l’annulation et le rétablissement. Elle vérifie la couverture, l’alpha et la stabilité des empreintes. Le rendu Rust doit retrouver chaque octet après le rétablissement. Chromium peut arrondir une composante prémultipliée à un niveau près.
* `liveBrush` suit cinq types de traits de 2 400 points chacun sur une page de 1 800 × 2 400 pixels. Un aperçu est demandé tous les six points, sans attente de la synchronisation verticale. Les durées du premier et du dernier quart révèlent si le tracé ralentit en s’allongeant. Le total inclut la lecture finale des pixels. Le test exige quatre aperçus non vides et vérifie la stabilité de leurs empreintes et de l’image finale par moteur. La somme des opacités doit rester à moins de 0,1 % entre moteurs.
* `feather` adoucit les bords de dix-huit rectangles. `denseFeather` reprend la même page de 1 800 × 2 400 pixels et remplit le masque de niveaux de gris pseudo-aléatoires. Dix rayons de 0,55 à 55 px couvrent les petits contours et le passage au sous-échantillonnage. La mesure inclut la relecture des pixels. Après le chronométrage, le test compare la somme des opacités et le nombre de pixels sélectionnés entre les moteurs, puis vérifie la stabilité des empreintes sur chaque moteur.
* Pour les 400 calques, le même script de l’éditeur tourne par lots huit fois plus longs dans les deux applications. Cela réduit l’effet de l’horloge de WebKit, graduée à la milliseconde. Chaque action de la liste force une mise en page, comme dans le script d’origine.
* Le cas `spreads` ouvre un IDML de 24 pages en vis-à-vis, reconstruit 480 blocs et vérifie leur texte, leur visibilité, leur position, leurs dimensions et leurs 2 240 plages de style par empreinte. Les colonnes `read` et `pages` incluent la résolution des styles à des étapes différentes selon le moteur. Comparer leur somme. Puis le test modifie, déplace, masque, supprime et ajoute un bloc par page. Il mesure l’enregistrement (`save`), la réouverture (`reopen`) et contrôle aussi le texte, la couleur et la visibilité après réouverture.
* `fontRefresh` mesure la médiane de sept actualisations de la liste des polices déjà chargées. À chaque passage, le test compare le nom PostScript, la famille, le style et le nom complet des polices disponibles. Seule leur empreinte triée est conservée et comparée entre les deux applications.
* Le cas `stems` recrée six fois le cache de mesures des quatre polices livrées, comme après un changement du catalogue. Il relève la hauteur de deux lettres, l’épaisseur médiane des fûts et les surfaces temporaires créées par le code de l’éditeur.
* Le cas `packets` modifie puis relit trois fois les huit propriétés XMP du lettrage et des ressources du document. La taille et l’empreinte couvrent tout le paquet XML, dont une sélection enregistrée dans les ressources.
* Le cas `metadata` réattribue 19 545 propriétés de lettrage sur cinq documents de 900 textes chacun. La mesure commence avec les propriétés lues. Elle inclut les groupes SFX renommés et la recherche du point d’ancrage pour les doublons. Le contrôle final compare les correspondances et les styles obtenus.
* Le test de charge `captions` affiche 144 textes de deux lignes sur une page de 1 800 × 2 400 à 300 ppp. Il mesure quatre rendus complets, avec lecture des pixels, à la première composition, à la suivante, après correction du dernier texte puis après annulation. Le chronomètre exclut la préparation des calques, la commande de modification et les empreintes. Celles-ci doivent rester stables dans chaque moteur, y compris d’un lancement à l’autre. Le lissage peut différer entre Chromium et WebKit.
* Le cas `textblock` de `editor.cjs` écrit puis lit les modèles de 240 calques de texte dans le bloc de document PSD. Chaque exécution prend la moyenne de deux passages. Le test vérifie l’empreinte des octets entre les deux applications. Toutes deux choisissent la langue du système, qui détermine aussi les réglages des textes sans langue explicite.
* `chapter.cjs` ouvre un dossier de 300 pages, avec un PNG et 299 liens physiques vers un PSD de 1 536 × 2 048. `scan.cjs` parcourt deux fois 48 pages de 1 800 × 2 400 et douze dialogues chacune. Les liens réduisent l’espace nécessaire et rendent la lecture répétée favorable au cache. `archive.cjs` teste l’ouverture, la lecture brute et la mise à jour d’une archive de 24 pages. Après la sauvegarde, il chronomètre séparément le passage au deuxième puis au dernier PSD et compare les pixels prémultipliés de la dernière page entre les deux applications. `open.cjs` mesure les ouvertures de fichiers indépendants.
* `clip` importe un document Clip Studio par le même chemin que la bibliothèque de matériaux. Ses 14 calques vectoriels contiennent chacun 90 tracés et 18 bulles. Le chronomètre inclut le démarrage du worker, la lecture de la base, le recadrage et la création des 28 PNG. Après les mesures de mémoire et de CPU, le pilote vérifie les CRC, les dimensions et l’empreinte des pixels RGBA décodés, des noms et des groupes. Le cas `vectors` isole le tracé avant le recadrage et l’encodage.
* `pictures.cjs` mesure sept images couleur, grises ou transparentes de 1 800 × 2 400 produites une seule fois dans Electron. Pour chaque entrée, `ms` s’arrête à la création du document et `displayMs` à la relecture du calque. La référence JPEG inclut le rendu CPU de Chromium et l’écart avec son rendu écran. La validation du décodeur Rust exige la même empreinte que le rendu CPU.
* `reading.cjs` tourne six pages encore fermées dans le mode Lecture. Chaque application reçoit les mêmes PSD et PSB annotés de 1 432 × 1 941, en dossier, en ZIP compressé, puis en RAR sans compression. `turnMs` cumule les six attentes entre le clic et l’affichage de la page. `totalMs` inclut l’ouverture et la fermeture du dialogue, la vérification des notes et la comparaison de tous les pixels. Une note absente, une page ouverte par erreur ou une empreinte différente font échouer le contrôle.
* `panel.cjs` fait analyser par le panneau les polices et les textes de dix pages fermées, cinq PSD et cinq PSB de 1 600 × 2 111. Il ouvre ensuite quatre pages. Le même jeu de fichiers est lu depuis un dossier, un ZIP sans compression et un RAR sans compression. `scanMs` mesure les vingt analyses et `openMs` cumule les quatre ouvertures. `totalMs` inclut les fermetures et les contrôles d’intégrité, dont la relecture des pixels. Chaque essai doit retrouver les mêmes textes, polices, noms de calques et pixels du calque de scan.
* `save.cjs` mesure trois écritures successives sur le même fichier PSD de 2 400 × 3 500, avec une image, un fond et 60 dialogues. Trois scénarios distincts couvrent l’image couleur, l’image monochrome dans un document RVB et les niveaux de gris. Le premier temps comprend l’encodage et l’écriture. Le second fait la moyenne de deux sauvegardes après modification d’un dialogue. Le contrôle relit le scan entier et le dernier dialogue hors chronomètre. En cas d’échec, le rapport conserve le numéro d’écriture, l’état de l’historique et le dernier message de l’éditeur. Les octets de l’ensemble du document peuvent différer car les deux moteurs de rendu dessinent le texte différemment.
* `batch.cjs` copie 24 fichiers distincts, dont huit PSB, avec la commande Enregistrement par lots. L’horloge part à la validation du dialogue et s’arrête quand l’éditeur signale la fin. La comparaison de tous les octets d’entrée et de sortie a lieu ensuite. Les copies peuvent utiliser le partage des blocs du système de fichiers.
* `session.cjs` produit quatre calques de 1 800 × 2 400 pixels, un masque et 64 traits de pinceau. Les deux applications déclenchent la sauvegarde juste après la dernière action et interrogent le même indicateur de fin avec un délai de 2 ms entre deux lectures. Le premier temps comprend le travail d’affichage encore en attente. Six ajouts de calque vides mesurent ensuite le coût incrémental. Une seconde ouverture du profil mesure le temps du lancement jusqu’au retour du document. Le contrôle porte sur les empreintes des calques et de la sélection, la position dans l’historique et le partage des traits entre états.
* `tabs.cjs` enregistre une session de 48 pages de 130 × 192 pixels, chacune avec du texte. Il ferme un onglet sur deux, puis tous les onglets sauf le dernier. Après chaque fermeture, il ajoute une réplique dans la page active et attend que toutes les pages soient sauvegardées. Il mesure le délai de sauvegarde initial, le temps total de chaque opération et la part de ce temps passée à attendre la sauvegarde. Il vérifie l’ordre à chaque étape, puis relance chaque application et contrôle la page active et ses trois textes.
* `scale` et `transform` laissent la page affichée 650 ms avant la commande, comme après une ouverture réelle. Sans cela, la mesure contient la fin de l’envoi de la page au processus graphique.
* `scale` chronomètre la commande Taille de l’image jusqu’à la lecture des pixels et précise la durée de la commande seule (`submitMs`). Une réduction peut s’écarter d’un niveau d’arrondi. Le banc vérifie les dimensions et la couverture d’encre (écart maximal de 0,01 %). Le test dédié mesure les écarts locaux sur chaque composante.
* Les benchmarks de traitement calculent des empreintes SHA-256 hors des intervalles de calcul. Le détail de chaque scénario détermine ce qui est comparé, par exemple les pixels, le masque ou le texte. Les exportations avec compression destructive et les PSD contenant des métadonnées peuvent avoir des tailles différentes. Les tests de décodage et d’interopérabilité sont détaillés dans [TESTS.md](../TESTS.md).
* La résolution de l’horloge de WebKit est souvent d’une milliseconde. Une valeur nulle signifie que l’opération se situe sous le seuil de mesure. Le résultat ne permet pas de calculer un facteur d’accélération pour cette opération.
* `localLayers` mesure 210 changements d’opacité sur cinq groupes de petites retouches, de 54 × 98 à 739 × 441 pixels. Chaque déplacement inclut le rendu de la zone visible et sa relecture. Le test vérifie les pixels après un rafraîchissement complet, la stabilité de l’empreinte sur chaque moteur, puis la couleur des aperçus et de la page entre moteurs.
* Les charges `layers` et `imported` distinguent deux usages de la même page de 1 280 × 1 704 pixels. `layers` compose des canevas en mémoire et change l’opacité. `imported` rouvre deux fois un PSD comportant six calques avec cinq modes de fusion. Le chronomètre part du tampon PSD et s’arrête à la lecture des pixels affichés. La préparation du fichier et le délai jusqu’à la deuxième image sont indiqués séparément. Chaque série comprend vingt rafraîchissements partiels, avec vérification des pixels.
* `decoded` mesure séparément la décompression en mémoire de trois calques PSD et PSB après une première lecture. Les trois temps suivants sont conservés avec leur médiane. Le test vérifie l’empreinte RGBA après chaque passage et confirme que les quatre lectures par calque ont utilisé le décodeur Rust dans la nouvelle application.
* `bounds` chronomètre la position des poignées de transformation sur neuf calques de 1 800 × 2 400 par motif après échauffement. Chaque calque est neuf, sa préparation et sa libération sont exclues. Les quatre côtés et la réponse pour les surfaces vides doivent être identiques.
* `transform` applique immédiatement quatre matrices au calque en mémoire. `drag` les atteint en 20 étapes à partir d’une page préparée comme une image importée. Les temps de calcul de la sélection, de prévisualisation et de validation sont distincts. `submitMs` s’arrête au retour de la commande et `ms` après la relecture de tous les pixels. Les deux parcours contrôlent les dimensions, l’encre et les pixels du quart de tour.
