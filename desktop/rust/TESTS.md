# Vérifier l’édition Rust

À la racine du dépôt, effectuer une fois la [préparation](README.md) puis utiliser les commandes suivantes.

```sh
cd desktop
npm run test:rust
npm run test:rust -- --large
```

Le premier lancement normal suffit pour une vérification standard. L’option `--large` ajoute les grandes images aux suites qui en proposent. Utiliser `--kernels` pour limiter le passage à Rust, `--app` pour exécuter uniquement les tests d’intégration. `--no-build` suppose l’exécutable de test déjà construit. Pour Linux sans session graphique, utiliser `xvfb-run -a -s '-screen 0 1440x960x24' dbus-run-session -- npm run test:rust` avec `LIBGL_ALWAYS_SOFTWARE=1`. La CI construit aussi la version de production.

La compilation `--features automation` accepte des commandes de test dans deux tubes locaux, sur un profil dédié. Le pilote crée un espace de travail privé par test et ne se connecte à aucun éditeur déjà ouvert. Il démarre le véritable binaire, attend que l’éditeur soit prêt, transmet les actions, puis vérifie leurs conséquences dans le document et sur disque. Le binaire de distribution n’expose pas ce pilote. `TYPER_RUST_BIN` permet de tester un binaire d’automatisation d’une autre architecture. Les fenêtres Mac de test sont transparentes aux clics et restent rendues sans devenir l’application active.

Après la construction des paquets, `node tests/package-mac.cjs` vérifie la signature, les fichiers de l’application et ses licences à partir du ZIP et du DMG. Ajouter `--launch` sous macOS 14 ou plus récent pour tester aussi l’import et le démarrage dans un profil de test. L’option `--arch x64` sert à contrôler la version Intel sur Apple Silicon.

La commande `node tests/package-windows.cjs` extrait l’installateur NSIS et compare l’exécutable à celui du répertoire de production. Il vérifie aussi la DLL WebView2Loader pour les builds GNU et son absence pour les builds MSVC. `xvfb-run -a dbus-run-session -- node tests/package-linux.cjs` contrôle les paquets Linux. Sur leur système d’origine, les tests de démarrage lisent les licences, importent des réglages Electron de synthèse puis attendent que l’éditeur de production signale sa disponibilité dans un dossier d’échange isolé. Un contrôle de l’installateur Windows depuis un autre système s’arrête à l’extraction et à la vérification des fichiers.

## Ce que les suites comparent

| Suites dans `tests/` | Référence et contrôles |
| --- | --- |
| `recovery`, `fade` | Arrêt forcé et réouverture, onglets InDesign partageant des fichiers, écriture pendant une fermeture, vues partagées au-delà de 8 Mio, pixels avec transparence, trait semi-transparent rejoué en entier et à chaque aperçu avec masques et effacement. |
| `contract`, `desktop`, `chapter`, `restore`, `streams` | Contrat public du preload Electron, panneau, droits, annulation d’écriture, modifications externes, dossier de 36 pages, PSD rouvert dans un nouveau processus, positions au-delà de 4 Gio. |
| `fontconfig` | Sous Linux, démarre avec un dossier supplémentaire déclaré dans un fichier de configuration temporaire. Vérifie les sous-dossiers, l’exclusion des liens symboliques, l’ajout, le remplacement et le retrait pendant que l’éditeur est ouvert. |
| `windows-fonts` | Vérifie le chargement après un démarrage masqué, l’échec temporaire d’une police, une collection ajoutée en cours de session et le cache de la liste. Sur Mac et Linux, le test utilise l’index Rust du profil temporaire et simule le comportement du navigateur Windows. La lecture de DirectWrite est un test Rust réservé à Windows. |
| `accounts`, `discord`, `photoshop` | Échanges locaux simulés avec les services, comptes séparés, déconnexion, annulation, trames fragmentées, protection des modifications Photoshop, ouverture par une seconde instance réelle. |
| `updates`, `release` | Clés éphémères, contenus valides et corrompus, signature refusée, téléchargement incrémental, arrêt avant les autres fichiers si le lecteur de session est incompatible, mise à jour interrompue, retour arrière. Les cibles sont des dossiers de test. Sous Linux, le binaire portable et l’AppImage ont des canaux signés distincts. Vérifie aussi une installation manuelle concurrente et un lien symbolique à la place du fichier d’origine. |
| `round`, `fade`, `mask-stroke`, `compare-round` | Tracés de 1 à 1 033 px, calques décalés ou transparents, sélections, gomme, opacité, aperçus intermédiaires de longs traits de duretés différentes, annulations et relecture. Le moteur compare aussi les tuiles d’opacité aux limites de sa réserve de 4 Mio. Le comparateur confronte la couleur prémultipliée et la quantité d’encre de 153 tracés aux tracés Electron, puis chaque valeur de gris de 96 masques de calque et masques rapides. |
| `brush-replay`, `thumbnail`, `rows` | Superposition du pinceau, gomme et verrou de transparence, miniatures par couverture de chaque pixel, annulation et rétablissement dans la liste des calques. Avec `--large`, le test des 750 traits contrôle aussi le nombre de lectures de l’image dans WebKit. |
| `paint-checkpoints` | Contrôle les octets sauvegardés et les pixels après un saut dans l’historique, une bifurcation et des traits aux quatre coins. Les deux cas couvrent un calque vide et une image existante. |
| `gpu-fallback` | Simule un échec du rendu WebGL lors de la composition de calques, d’une rotation et d’un agrandissement. Vérifie le résultat après une modification supplémentaire pour détecter les corrections tardives. |
| `sampler` | Contrôle l’activation par clic, l’annulation, le choix d’une couleur et la validation ou l’abandon du dialogue. Les réponses natives sont simulées dans l’éditeur. Sous Linux, un test Rust utilise un bus de session de test et un autre lit la couleur d’un carré peint sur l’écran virtuel de la CI avec `TYPER_TEST_XVFB=1`. |
| `clipboard`, `tiles`, `brush`, `raster`, `retouch` | Gestes et presse-papiers privés selon la plateforme, pinceaux avec pression, bords, textures, déplacement du calque, opacité, cinq outils de retouche, annulation et rétablissement, comparaison du tracé avec les références JavaScript. |
| `engine`, `selection`, `patch`, `inpaint`, `healing`, `screentone`, `tones`, `detail`, `align` | Comparaison des pixels, des masques, des transformations et des états intermédiaires avec les workers et les algorithmes existants. Pour le bruit non déterministe, vérification des contraintes statistiques. |
| `sfx` | Placement des lettres, tracés manuels, arcs, cercles, sens de lecture, ancrages, réédition, relecture des calques, mouvement collectif et retouches séparées. |
| `range`, `rings` | Plages de couleurs RVB et Lab, points localisés, contours, limites des tracés Photoshop et annulation. Avec `--large`, le test passe sur les 16 777 216 couleurs et les 65 536 masques binaires 4 × 4. |
| `hyphens` | Dix dictionnaires et leurs exceptions, césures automatiques, syllabes françaises et langues qui ont des règles de casse particulières. |
| `spans` | Compare chaque largeur réutilisée avec une composition indépendante. Vérifie les paires crénées, les ligatures, les accents et l’invalidation à la mesure suivante. Alterne corps et approche sur 3 600 paragraphes en mode étendu pour exercer le chemin optimisé de WebKitGTK. |
| `layout` | Coupures de paragraphes sur 20 textes, tabulations, retrait de première ligne, césures, colonnes, équilibrage, ordre de lecture et cases du curseur, y compris les groupes d’émojis. |
| `screen` | Trames copiées à six pas et trois angles, dégradés, pinceau sur papier et encre seule, pixels verrouillés et masques. |
| `bubble` | Détection des contours, pointes, doubles traits, couleurs, halos et fonds de page. Comparaison des coordonnées et pixels pendant le déplacement des poignées, avec angle, changement de forme et tractions successives. |
| `rooms`, `leak`, `clean` | Position du texte et marges des bulles simples et doubles, bords ouverts, restauration du papier au clic, au rectangle et au lasso, historique et conservation du dessin. |
| `ink-bounds` | Vérifie les poignées de transformation sur les quatre bords, les dernières valeurs d’alpha non nulles, les marges de 1 à 20 px, les lignes de 3 ou 4 px et les surfaces vides. Limite la lecture directe à quatre bandes de 8 px. |
| `warp-scan` | Compare les projections et l’alpha de 1 024 transformations sous les deux moteurs Wasm et vérifie que les trames réduites pendant le glissement gardent le rendu obtenu à la validation. |
| `transform` | Transformation manuelle des pixels, du calque détaché et de son masque lié. Réexécute les deux couleurs de masque, les marges transparentes et l’enregistrement PSD. Le comparatif avec Electron vérifie les limites, le contenu visible et la transparence sur 298 transformations, puis six grandes images avec `--large`. |
| `scale-strips` | Redimensionnement par bandes de pages avec transparence, trames et demi-pixels. Compare tous les octets à la version pleine page et vérifie aussi le plafond des lectures pour un webtoon de 60 mégapixels. |
| `crew` | Bandes calculées par plusieurs threads, dans le désordre, sur 40 redimensionnements et transformations. Compare tous les octets au noyau sur un seul fil, interrompt une lecture au milieu d’une page et vérifie l’application sans mémoire partagée. |
| `rim` | Sur Mac, 108 rotations et 24 réductions de pages de bruit, déjà affichées, opaques ou transparentes, avec les trois fonds de masque. L’écart au noyau reste sous 3 niveaux sur 255, bords compris, et la page entière n’est jamais relue. |
| `scale` | Taille de l’image, transparence, position du masque, annulation et trames dans les aperçus. La comparaison interapplications contrôle le RVB prémultiplié et l’alpha séparément. |
| `fixer` | Comparaison des courbes et des largeurs de tous les caractères avec le lecteur web, puis ajout d’une lettre hors du plan multilingue de base, export TTF et relecture indépendante. Comprend les polices du dépôt et plusieurs polices système quand elles sont présentes. |
| `presets`, `swatches` | Actions Photoshop 12 et 16, palettes, hiérarchie des styles, nuanciers ACO et ASE. Comparaison des descripteurs et des octets réexportés. Si Photoshop 2026 est présent sur Mac, les préréglages livrés sont aussi lus depuis des copies temporaires. |
| `reorder` | Déplacements collectifs et par liaison, dépose dans le dossier, duplication, référence à un calque écrêté, aperçu, annulation et rétablissement. Les copies dans un descendant du même dossier sont rejetées. |
| `actions` | Vérifie la lecture de fichiers ATN, la détection des étapes impossibles, les appels imbriqués, les cycles, les pauses, l’arrêt avec Échap et une série de 288 commandes sur trois pages. Le contrôle parcourt aussi 32 768 actions imbriquées. |
| `action-values` | Compare les tailles, les unités, les recadrages, les transformations, cinq formats de couleur et les seuils des filtres. Un fichier ATN change la résolution en cours de lecture, puis modifie la taille en points et en millimètres. |
| `action-history` | Contrôle l’annulation après 190 étapes, la conservation de l’historique sur trois pages et les actions qui annulent puis rétablissent leurs propres commandes. Vérifie aussi le mode qui conserve chaque commande séparément. |
| `glyph-strokes` | Contours extérieurs, centrés ou intérieurs avec des couleurs par lettre, tracé horizontal et vertical, opacités et incrustations, annulation et rétablissement. Compare chaque canal après recoloration à un nouveau rendu des glyphes. |
| `strokes-around` | Cinq contours superposés, leur ordre et leur largeur à l’écran, puis leur relecture depuis un PSD par le lecteur natif et le lecteur web. |
| `links` | Colle les bulles, retrouve leurs lignes après un déplacement, refuse les doublons ambigus et vérifie les corrections locales du script. Le test étendu compare 62 788 destinations au comportement du site. |
| `script` | Compare les lignes numérotées après changements de page, de filtre et de texte. Lance le vrai panneau, sélectionne un en-tête puis lit le dialogue sélectionné par TypeR et le libellé de la barre d’état. |
| `line-breaks` | Conserve l’empreinte des dialogues d’Electron et vérifie 16 200 déplacements de coupure, accents, émojis, khmer, birman, honorifiques et séries de points. Vérifie le style des séparateurs après deux annulations et rétablissements. |
| `frames` | Compare la taille des cadres, les styles conservés à chaque retour à la ligne, les espaces et les traits d’union rétablis depuis le script. Convertit un texte horizontal et un texte vertical, puis vérifie annulation et rétablissement. |
| `edits` | Compare les styles après frappe, sélection, scission et remplacement de mots sur des milliers de dialogues. Applique aussi 9 067 corrections de script en mode étendu et vérifie quand la mise en page doit être recalculée. Vérifie le crénage manuel, les plages superposées, les positions UTF-16, les styles de paragraphe, l’annulation et les données de style privées. |
| `history` | Compare les octets retenus et les étapes annulables pour des masques, des tableaux typés aliasés, des calques partagés, les branches après annulation, les gestes continus, plusieurs pages et le renouvellement du catalogue. |
| `hierarchy` | Compare les descendants, le cumul des opacités, les masques d’écrêtage, les positions des actions Photoshop et le rendu des dossiers avec le parcours d’origine. Le test Rust couvre une hiérarchie de 65 536 niveaux sans récursion. |
| `hit` | Calque visé par le pointeur dans une pile mixte, y compris les bordures, un calque écrêté, une rotation, une modification de la page, un dossier masqué et l’historique. |
| `rows` | Déplacements, édition, visibilité, groupes, masques, effets et historique. Compare la liste des calques à une reconstruction complète et vérifie que le double clic et le glisser utilisent le dernier texte. |
| `rar` | RAR 4 et 5, compression solide, réécriture après une modification en milieu de chaîne, commentaires et index d’accès rapide avec 5 000 entrées, lecture sélective et détection de données tronquées. Les mêmes archives de synthèse sont vérifiées avec le lecteur web et, si disponibles, avec `rar` et `unrar`. |
| `file-bytes`, `archive-psd` | Contrôle les lectures successives et le transfert du premier tampon. Vérifie que le PSD édité dans un ZIP ou un RAR reste lisible après la réécriture du chapitre, après la fermeture puis après la réouverture. Refuse un CRC incorrect avant indexation. |
| `stylus` | Courbes de pression, inclinaison, délais, vitesse, dispersion, ruban et fin de trait sur 72 recettes et 180 en mode étendu. Compare les rectangles et les canaux flottants à chaque étape, y compris les pointes monochromes et RVB dans un même tracé. |
| `catalog` | Sous-outils Clip Studio sur quatre tailles de pages SQLite, trois encodages, 47 pinceaux et 1 317 lignes par fichier. Vérifie lecture sélective, colonnes volumineuses, courbes, vignettes et ordre des entrées. |
| `material-pack` | Lecture des ZIP et des 7z de la bibliothèque, LZMA et LZMA2, archives imbriquées, tailles et groupes de matériaux. Vérifie les sommes de contrôle des flux compressés, des blocs décompressés et des fichiers extraits, y compris les blocs où seuls certains fichiers sont importés. Si `bsdtar` est installé, import d’une archive créée par libarchive. |
| `indesign-edit` | Ouvre un IDML existant, ajoute et retire des blocs, protège les blocs chaînés, vérifie les liens, les couleurs et les polices. Contrôle les données privées d’extensions octet par octet, l’absence d’effet avant confirmation d’écriture et le second enregistrement sans changement. |
| `indesign-write` | Compare les fichiers XML décompressés un à un, y compris les images incorporées, les couleurs des contours et les polices ajoutées. Avec `--large`, ajoute 24 pages et 432 dialogues. |
| `indesign-spreads` | Compare les pages IDML natives à l’ouverture XML complète. Calques verrouillés ou masqués, pages en vis-à-vis, styles hérités, paires verticales, transparence, images manquantes et intégrées, aplats Lab, RVB et CMJN. Empreinte du fond et chaque propriété des textes. |
| `package`, `indesign` | ZIP de styles et polices, transfert DOCX dans le panneau, fermetures de paragraphes, espaces et emphases, 313 vérifications des textes et de la mise en page InDesign, entrée `mimetype` non compressée, contrôle des commentaires. |
| `groups`, `textmask` | Détection, ponctuation, masques reliés, attribution des pixels par proximité et regroupement des textes à l’intérieur des bulles, jusqu’à 928 voisines. |
| `paper` | Nettoyage des bulles et des cartouches sur papier uni ou dégradé. Vérification des hachures, des trames, des bordures et des traits qui traversent la zone. |
| `ground` | Placement des images générées avec déplacement et zoom, ordre des candidats ex æquo, correction par histogramme, application et annulation hors ligne. |
| `coverage`, `stencil` | Sélections combinées et déplacées hors page, tracés de travail avec contour progressif, transparence, masque rapide, échantillonnage de Smart Paste et marges des masques PSD. |
| `compact` | Contrôle les versions avec et sans SIMD du transfert des images. Compare tous les échantillons, les PNG complets, la transparence et les changements de couleur ou d’opacité au dernier pixel. |
| `contrast` | Mesure la luminosité de bulles rectangulaires et détourées, les bords inclus et les silhouettes de sélection. Vérifie le collage de texte avec et sans contour, puis Annuler et Rétablir. |
| `vectors` | Importe des fichiers Clip Studio Paint dont les calques ne contiennent que des tracés. Compare les pixels avant encodage, les vignettes et toutes les images. Les cas couvrent trois tailles d’en-tête, les pointes des bulles, le tracé à pression variable, les courbes et les lignes superposées et deux encodages simultanés. |
| `tile-io`, `upscale-save` | UpscaleR, entrées et sorties FP16/FP32 des modèles, pas de 1 à 8, RGBA et plans séparés, images étroites et bordures réfléchies. Contrôle les échantillons des PNG enregistrés avec un décodeur indépendant. Avec `TYPER_TEST_UPSCALE_DIR`, `upscale` utilise les modèles ONNX sur un chapitre gris et couleur via le dialogue de l’éditeur et vérifie aussi le redimensionnement à 150 %. |
| `vision` | Moji et SafInk sur sorties de modèles déterministes, traitement des doublons, recadrage des zones, conversion des canaux par bandes avec et sans masque et restauration LaMa, seconde lecture des trames dans le worker. |
| `feather` | Bords de sélection progressifs, pixels transparents hors page, annulation et rétablissement du masque. `node tests/compare-feather.cjs` mesure les écarts avec le rendu Electron accéléré de macOS. |
| `asian` | Règles des coupures japonaises et chinoises, chiffres côte à côte, styles mélangés et indices UTF-16. `--large` vérifie les 1 114 112 valeurs de code, y compris les paires et les unités isolées. |
| `pixel-lines` | Reconstruction des lignes d’un calque de texte Photoshop à partir de la largeur de l’encre, blancs, débordements, césures, décalages et 20 000 lignes sans récursion. |
| `system-fonts` | Sur macOS avec PingFang sans contours TrueType, vérifie les graisses partagées, les tailles variables, la ponctuation, les kana et l’invalidation à chaud. Aucun fichier complet dans ce chemin de rendu. |
| `columns` | Ouvre un PSD vertical dans un second profil vierge, puis vérifie dès la première image la police de remplacement et les formes verticales. Vérifie aussi les mesures d’un collage immédiat en chinois, japonais et coréen avant et après le chargement de la police. |
| `compare-column-layout.cjs`, `compare-columns.cjs` | Comparaison macOS contre la copie Electron instrumentée, avant puis après les variantes OpenType. Dix polices, trois orientations, sept tailles. Les 168 rendus finaux contrôlent ancrage, boîte, couverture et différences d’anticrénelage. Les scripts lisent les polices installées sur le Mac. |
| `row` | Mesure horizontale et verticale, crénage, soulèvement, paires de chiffres, segments vides, tabulations et positions du curseur. Contrôle le nombre d’instances WebAssembly quand un retour à la ligne relance une mesure. |
| `frame` | Placement du texte, 20 écritures et échantillons, 1 660 compositions avec `--large`. Compare coordonnées, césures, justification, retraits, tabulations, rotation, alignement, sauts et coupures de cadre avec le moteur du site. |
| `large` | Avec `--large`, lecture et clonage d’un PSD de 101 Mio, aperçu dans un worker, UTF-8 traversant des blocs de 16 Mio et lectures successives. |
| `color-text`, `compare-color-text.cjs` | Sur Mac, couvre 9 576 placements face à Electron, dont les drapeaux et les séquences avec sélecteur de variante, peau et liaison. Vérifie également 65 rendus avec des chiffres, des lettres et des écritures de droite à gauche. |
| `ink-grid`, `compare-ink-grid.cjs` | Sous Linux, mesure les 4 polices intégrées, les tailles fractionnaires et le passage au rendu à grande taille. Le second script reçoit le chemin d’Electron instrumenté et ses éventuels arguments. |
| `paragraph-ink`, `compare-print.cjs` | Paragraphes jusqu’à 32 lignes avec changements de police, de couleur et de contour. Le second script compare les pixels et les ancrages à Electron sur macOS. |
| `dialogues` et `compare-dialogues.cjs` | Textes modifiables, dialogue multicolore, export avec ou sans contour, mise en correspondance du PNG et du composite PSD. Le second script ouvre chaque PSD dans l’autre application, modifie le texte et réenregistre le résultat. |
| `compare-mixed.cjs`, `alternate` | Lignes qui associent plusieurs écritures, liaisons, chiffres et signes composés dans des polices différentes. Teste le dessin après un changement de catalogue survenu entre la mesure et le rendu. |
| `compare-kana.cjs` | Sur Mac, 2 040 phrases, 11 236 paires et 8 864 combinaisons de signes en japonais, chinois et coréen. Compare chaque largeur et les limites des glyphes visibles. |
| `compare-scripts.cjs` et `compare-writing.cjs` | Sur Mac, composition dès le premier collage, puis une fois les variantes chargées. Le second compare aussi le rendu des liaisons et des accents en arabe, hébreu, thaï, hindi et alphabet latin, avec cinq réglages de style. |
| `typecases` | Petites capitales, ligatures, chasse, italique, faux gras, accent et échelle par caractère. Compare le dessin CSS des caractères au fichier de la police, y compris avec une famille absente du système. |
| `typemeta` | Hauteur des capitales, limite des descendantes CFF, paires de crénage avant un retour et substitution des variantes. Avec `--large`, compare chaque octet des copies OpenType de toutes les polices de 24 Mio ou moins. Les fichiers plus grands gardent la lecture partagée. |
| `compare-fonts.cjs` | Sur macOS, compare les noms PostScript et les libellés de tout le catalogue actif avec Electron. Avec `TYPER_LARGE_TESTS=1`, relit chaque police et compare les empreintes des tables de glyphes, de mesures et de composition. Les résultats restent agrégés. |
| `pen` | Plume sur 8 niveaux de zoom, déplacement et sélection de points, tracés ouverts, fermés, contours SVG, peinture, annulation et réouverture au format PSD. |
| `patch-layers` | Compare des piles de calques peints par petites zones avec le calcul sur toute la page. Contrôle les 18 modes, les décalages, les sélections, l’alpha et les rafraîchissements partiels sur les deux types de canevas. |
| `layer-data` | Vérifie 41 compositions à partir de pixels PSD avec ou sans alpha prémultiplié, la modification du canevas et le retour à l’image fixe. En mode étendu, rouvre un PSD de 50,7 Mo avec six calques puis contrôle les 20 zones redessinées. |
| `layers` | Composition de 18 modes, décalages et opacités, zones partielles, sélection du fond, invalidation des textures et comparaison GPU avec le calcul Rust. |
| `levels`, `blur`, `styles`, `mesh`, `warp`, `pixels` | Niveaux, histogrammes de la zone sélectionnée, luminosité et contraste, conversion en gris, flous de calques, styles, modes de fusion, transparence, déformation de texte, sélections et dégradés. Les contrôles portent sur le résultat en mémoire et sur la présence effective du chemin Rust. |
| `textmask`, `lettering`, `perspective`, `outline`, `glyphs` | Lettres et ponctuation, césures, dimensions, détection et modification des bulles, trames, inclinaison, perspective, grilles et pages sans texte. |
| `batch-local` | Enregistrement par lots de PSD, PSB et PNG. Compare tous les octets des fichiers réutilisés, les pixels de la nouvelle page et les droits des deux emplacements. |
| `save-while-editing` | Modifie le texte pendant ou juste après la sauvegarde, vérifie le voyant de modification, relit la version enregistrée sur disque, annule et rétablit avant d’enregistrer la suivante. |
| `save-local` | Enregistre puis modifie de vrais PSD et PSB dans le dossier de test. Contrôle les octets du fichier, les canaux repris de l’original, la prise en charge d’un flux personnalisé et le refus d’écraser une modification externe. |
| `stream-psd` | Compare des PSD et PSB enregistrés pendant la compression native des dernières images. Contrôle la durée de vie des octets transmis et des originaux réutilisables. Simule des réponses inversées, des erreurs, des messages incomplets et un seul pixel différent sur une page grise. |
| `gray-scan` | Vérifie la conservation de la couleur du dernier pixel, le seuil de visibilité pour toutes les opacités et le retour du RVB aux niveaux de gris. |
| `smart-filter` | Restaure les pixels d’origine d’un texte avec filtres dynamiques et contrôle deux sauvegardes après déplacement et modification. Compare les canaux, y compris les 16 777 216 couleurs converties en gris. |
| `channels`, `scan-cache` | Compare des PSD et PSB entiers avec leur version produite par le code partagé de l’éditeur. Les cas couvrent les couches de gris, les calques groupés, deux masques, la découpe des marges transparentes et la réutilisation des données après deux retouches. Vérifie aussi les limites de l’encre sur 350 images. Avec `--large`, le test de sauvegarde répétée dépasse 24 Mio. |
| `packets` | Compare les huit propriétés XMP sur 640 paquets. Les attributs inconnus, les espaces et les caractères Unicode doivent être conservés. Une sélection intégrée porte le plus gros paquet à 3 433 611 octets, vérifiés par empreinte. |
| `stems` | Contrôle l’épaisseur des fûts et la hauteur des lettres des quatre polices livrées sur des mesures Chromium à 1 024 px. Les mesures de texte courant n’allouent aucune surface de dessin temporaire. |
| `metadata` | Vérifie le rattachement de 66 398 propriétés XMP sur 320 documents, avec homonymes, torsions, calques masqués, texte sur deux pages et groupes d’onomatopées renommés. Contrôle les objets reconstruits et leur ordre face au code web. |
| `psd-layer` | Compare les résultats du panneau au lecteur PSD intégral sur les calques groupés, masqués ou verticaux, les changements de police, les retraits et les contours multiples ou en dégradé. Pour ajouter un PSD de référence local avec du texte éditable, définir `TYPER_TEST_PSD`. Le test le copie dans le profil temporaire. |
| `psd-type` | Compare chaque octet du bloc de texte du document avec le lecteur et le rédacteur web. Inclut jusqu’à 310 calques, les plages en UTF-16, le crénage manuel et optique, les tracés partagés, les styles inconnus et les calques que l’on n’a pas touchés. |
| `worker-rle` | Compare les canaux bruts et PackBits du lecteur PSD et PSB, avec et sans SIMD, au lecteur web. Les 27 fichiers couvrent entre autres le gris, l’alpha, des canaux de compressions différentes, les dernières bandes, les masques et les colonnes d’un pixel. |
| `archive`, `flow`, `reader`, `psd-index`, `packbits`, `scan`, `tiff`, `indesign`, `material` | Archives avec membres inchangés, sauvegardes volumineuses, PSD et PSB avec canaux et masques, fichiers creux de 5 Gio, polices et TextShapeR, TIFF, IDML vertical, matériaux CLIP avec et sans transparence. |
| `pictures` | Décodage de PNG, JPEG et WebP, bandes d’un JPEG réassemblées dans l’ordre, résolution Photoshop et EXIF, orientation, couleur, transparence, dernier pixel coloré d’un scan presque gris, fichiers modifiés et entrées tronquées. |
| `export`, `upscale`, `local-ai` | Décodage indépendant des images, transmission binaire, profils, réglages, vérification du catalogue et du stockage des modèles, erreurs d’installation, arrêt et reprise. |

Les tests qui comparent les anciens et nouveaux traitements à l’intérieur de la même vue web isolent le calcul du moteur d’affichage. Les tests qui démarrent les deux applications vérifient en plus les différences entre Chromium et WebKit. Les résultats des modèles locaux et des tests de fichiers ne permettent pas de conclure à la disponibilité de services distants.

## Parcours complets de l’éditeur

Les commandes suivantes se lancent depuis `desktop/rust` après `cargo build --locked --features automation`. Les gestes de test utilisent AppKit sur Mac, GDK sous Linux et les commandes de saisie de WebView2 sous Windows. L’application de production ne contient pas ce pilote. Le script `tests/edge-commands.cjs` peut aussi être lancé avec l’exécutable Electron de développement pour contrôler les événements sur Chromium. Ce contrôle ne remplace pas l’essai sur Windows. Sur WebKitGTK sans stockage de fichiers privé du navigateur, le pilote ouvre un dossier temporaire via le sélecteur de l’application. Les scénarios y créent de vrais fichiers, conservés entre les rechargements et supprimés à la fin du test. Après la compilation de production Linux, `xvfb-run -a dbus-run-session -- node tests/package-linux.cjs` extrait le DEB, l’archive portable et l’AppImage. Il compare les exécutables et les licences, puis démarre chaque édition jusqu’au signal d’ouverture dans trois profils temporaires. Pour la mise à jour, la variable `TYPER_TEST_IMAGE_FILE` accepte le chemin de l’AppImage à signer avec une clé éphémère pendant `tests/release.test.cjs`.

Le test `input` vérifie dix clics dans un script importé, puis le remplacement d’une sélection, l’annulation et le rétablissement au clavier.

```sh
node tests/editor.cjs
node tests/scenarios.cjs studio-psd studio-psd-performance studio-performance \
  studio-tools studio-workflows studio-shortcuts brush-performance \
  grayscale-levels hidden-export overlay-stroke style-orientation corner-join \
  chapter-handles chapter-archives new-document tiff perspective-box \
  lettering lettering-panel lettering-controls quick-lettering panel-edits \
  line-punctuation rtl-editing library define-pattern pattern-overlay \
  detection-selection paint-bucket discord-rendering wheel-gesture mouse-buttons \
  generation-detail generation-queue gemini-parallel one-generation flux-queue
node -r ./tests/desktop-harness.cjs ../scripts/test-script-sync.js
node -r ./tests/desktop-harness.cjs ../scripts/test-color-mode.js
node -r ./tests/desktop-harness.cjs ../scripts/test-fixed-font.js
cargo build -p typer-engine --example fill
node -r ./tests/compare-fill.cjs ../scripts/test-screentone.js
```

`tests/editor.cjs` reprend les groupes de gestes de `desktop/scripts/test-e2e.js`. Chaque groupe s’exécute dans un profil neuf. `tests/scenarios.cjs` adapte les scripts de `scripts/` et écrit un journal par scénario sous `desktop/test-output/rust/scenarios`. Les essais de typographie variable et d’installation à chaud requièrent des polices locales. `TYPER_OSWALD` peut pointer sur une copie de la police de test. Les parcours propres au site mobile restent dans le navigateur. Les tests du JPEG et du PNG utilisent un décodeur externe à WebKit afin d’éviter la prémultiplication et les conversions de couleurs de sa lecture WebCodecs.

## Interopérabilité et modèles

Après la préparation des [applications de mesure](benchmarks/README.md), les commandes suivantes lisent des données synthétiques dans des profils jetables. Le dernier test utilise `dwebp`.

```sh
node tests/transfer.cjs
node tests/compare-blends.cjs
node tests/compare-layers.cjs
node tests/compare-round.cjs
node tests/compare-feather.cjs
node tests/compare-sfx.cjs
node tests/compare-typography.cjs
node tests/compare-glyphs.cjs
node tests/compare-contours.cjs
node tests/compare-runs.cjs
node tests/compare-ink.cjs
node tests/compare-color-text.cjs
node tests/compare-print.cjs
node tests/compare-pictures.cjs
TYPER_LARGE_TESTS=1 node tests/compare-scale.cjs
TYPER_LARGE_TESTS=1 node tests/compare-transforms.cjs
node tests/compare-jpeg.cjs
node tests/compare-webp.cjs
```

### Comparer deux machines sur les mêmes pixels

Electron peut choisir d’autres filtres de rendu quand il ne dispose pas de GPU, par exemple sous Xvfb. Pour isoler cette différence, enregistrer les résultats d’Electron sur la machine de référence puis copier le répertoire produit sur la machine à tester. Conserver les mêmes versions des scénarios et les mêmes options, y compris `TYPER_LARGE_TESTS`. La comparaison locale sans option reste utile pour mesurer ce que voient les utilisateurs de cette machine.

```sh
# Sur la machine de référence
TYPER_LARGE_TESTS=1 node tests/compare-transforms.cjs --record reports/rotations
# Sur la machine à tester
TYPER_LARGE_TESTS=1 node tests/compare-transforms.cjs --compare reports/rotations
```

Les comparateurs `transforms`, `layers`, `round` et `feather` demandent chacun un répertoire neuf sous un dossier existant. Ils vérifient les empreintes des données, du code de rendu du scénario et de ses paramètres, puis les mêmes seuils que lors du test local. Le comparateur `scale` accepte les mêmes options avec un fichier compressé à la place du répertoire. Toutes ces commandes exécutent réellement la version Rust. Pour utiliser le paquet de mesure, définir `TYPER_BENCH_RELEASE=1` et, sous Linux, lancer la commande via `bash benchmarks/linux.sh`.

Les essais ci-dessous sont volontaires. Prévoir le réseau et plusieurs gigaoctets d’espace libre pour les poids et les moteurs. Ils sont séparés de la CI et n’appellent pas de génération payante.

```sh
node tests/onnx.cjs
node tests/torch.cjs
node tests/flux.cjs flux2-klein-4b
node tests/flux.cjs flux3-klein
TYPER_TEST_UPSCALE_DIR=/chemin/TypeR-MangaJaNai node --test tests/upscale.test.cjs
```

Le test PyTorch fabrique deux petits réseaux de référence avec des poids résiduels nuls. Il contrôle le moteur, le format et les valeurs des pixels. L’évaluation qualitative d’un modèle entraîné est une autre opération. Les deux tests FLUX lancent réellement les modèles sélectionnés. Les classes de GPU, les versions de système, les accès aux comptes, les pilotes de tablette et les fichiers métier non exercés restent à vérifier sur leurs configurations respectives.
