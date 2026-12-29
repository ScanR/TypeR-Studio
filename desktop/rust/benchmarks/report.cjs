"use strict";
const path=require("node:path"),fs=require("node:fs");
// Emit a self-contained comparison. The verdict owns the plan, pairing,
// medians, thresholds and diagnostics. Do not copy fixture hashes, paths
// or raw exception messages from a measurement into a shareable report.
const {collect,judge}=require("./verdict.cjs");
const selected=[
  ["package installed","Application installée"],
  ["launch/fresh ready","Démarrage sur profil neuf"],
  ["editor/imported first.ms","PSD à six calques, première image"],
  ["save/color firstMs","Premier enregistrement, 62 calques"],
  ["editor/liveBrush hard.ms","Pinceau dur, 2 400 points"],
  ["batch ms","Enregistrement de 24 pages en série"],
  ["session firstMs","Première sauvegarde de session"],
  ["editor/layers stack.firstMs","Six calques, premier rendu"],
  ["session readyMs","Session restaurée"],
  ["editor/export png.ms","Export PNG"],
  ["launch/reopen ready","Réouverture de l’application"],
  ["rar lastMs","Dernière page du RAR"],
  ["rar cpuTurnMs","Temps processeur, pages du RAR"],
  ["editor/decoded peakMiB","Mémoire au décodage PSD / PSB"],
  ["launch/reopen memoryMiB","Mémoire au repos"],
  ["package zip","Archive ZIP"],
  ["package dmg","Image disque DMG"]
];
const label=Object.fromEntries(selected.concat([
  ["launch/fresh memoryMiB","Mémoire sur profil neuf"],
  ["launch/fresh cpuMs","Démarrage sur profil neuf, processeur"],
  ["launch/reopen cpuMs","Réouverture, processeur"],
  ["editor/export jpeg.ms","Export JPEG"],
  ["editor/export webp.ms","Export WebP"],
  ["editor/export peakMiB","Mémoire à l’export"],
  ["editor/imported peakMiB","Mémoire à l’import du PSD à six calques"],
  ["editor/imported second.ms","PSD à six calques, deuxième ouverture"],
  ["editor/layers stack.ms","Six calques, nouvel affichage"],
  ["editor/layers stack.previewMs","Six calques, cinq changements d’opacité"],
  ["editor/liveBrush peakMiB","Mémoire pendant les tracés"],
  ["editor/liveBrush soft.ms","Pinceau doux, 2 400 points"],
  ["editor/vision duration","Projection des masques de texte"],
  ["editor/vision peakMiB","Mémoire des masques de texte"],
  ["editor/vectors peakMiB","Mémoire des vecteurs Clip Studio"],
  ["editor/materials peakMiB","Mémoire des matériaux Clip Studio"],
  ["editor/paper peakMiB","Mémoire de détection des bulles"],
  ["editor/upscaled peakMiB","Mémoire de l’image agrandie"],
  ["editor/channels peakMiB","Mémoire des couches PSD"],
  ["editor/manual preview","Aperçu des sauts de ligne"],
  ["editor/brush p95Ms","Pinceau, intervalle au 95ᵉ percentile"],
  ["editor/brush maxMs","Pinceau, intervalle le plus long"],
  ["editor/brush endP95Ms","Fin de tracé, 95ᵉ percentile"],
  ["cadence fps","Cadence de la fenêtre"],
  ["cadence p95Ms","Intervalle entre images, 95ᵉ percentile"],
  ["cadence maxMs","Intervalle le plus long"],
  ["archive openMs","Ouverture du ZIP"],
  ["archive cpuTurnMs","Temps processeur, pages du ZIP"],
  ["rar nextMs","Deuxième page du RAR"],
  ["rar readMs","Lecture brute du RAR"],
  ["rar openMs","Ouverture du RAR"],
  ["rar saveMs","Enregistrement du RAR"],
  ["chapter readMs","Lecture brute du chapitre"],
  ["chapter openMs","Ouverture du chapitre"],
  ["save/color againMs","Nouvel enregistrement du PSD en couleur"],
  ["save/gray firstMs","PSD en niveaux de gris, première sauvegarde"],
  ["pictures cpuMs","Traitement des images, processeur"]
]));
const tasks={
  "localLayers":"Opacité locale", "archive":"Chapitre ZIP", "batch":"Enregistrement par lots",
  "cadence":"Cadence", "chapter":"Chapitre", "selection":"Sélection rapide", "inpaint":"Remplissage",
  "patch":"Pièce", "align":"Alignement", "psd":"PSD", "studio":"Édition", "smart":"Filtres dynamiques",
  "channels":"Couches PSD", "brush":"Pinceau et historique", "preset":"Forme prédéfinie",
  "sparse":"Tracés espacés", "liveBrush":"Pinceau continu", "composite":"Composition", "blur":"Flou",
  "detection":"Masque de texte", "clean":"Nettoyage de bulle", "folders":"Groupes de calques",
  "drop":"Déplacement de calques", "revisions":"Mise à jour du script", "links":"Liens du script",
  "stems":"Fûts des lettres", "metadata":"Métadonnées PSD", "packets":"Paquets XMP",
  "contours":"Contours du lettrage", "script":"Script", "manual":"Sauts de ligne",
  "captions":"144 textes", "frames":"Blocs de texte", "edits":"Rechercher et remplacer", "history":"Historique",
  "actions":"Actions du chapitre", "hit":"Ciblage des calques", "rooms":"Intérieur des bulles",
  "stylus":"Stylet", "screen":"Trames", "paragraph":"Paragraphe", "layers":"Fusion",
  "bounds":"Limites de la transformation", "imported":"PSD importé", "decoded":"Décodage PSD / PSB",
  "spreads":"Planches IDML", "layout":"Mise en page", "paper":"Détection sur papier",
  "ground":"Recherche de motif", "stencil":"Opérations de sélection", "rings":"Contours de sélection",
  "range":"Plage de couleurs", "asian":"Texte asiatique", "feather":"Contour progressif",
  "denseFeather":"Masque dense", "contrast":"Contraste", "vectors":"Vecteurs Clip Studio",
  "upscaled":"Image agrandie", "upscaler":"Agrandissement par tuiles", "vision":"Masques de texte",
  "pen":"Plume", "outline":"Contour", "round":"Arrondi du pinceau", "scale":"Redimensionnement",
  "transform":"Transformation", "drag":"Transformation à la souris", "sfx":"Onomatopées",
  "textblock":"Bloc de texte", "typography":"Typographie", "columns":"Colonnes", "lettering":"Lettrage",
  "styles":"Effets de calque", "warp":"Déformation", "healing":"Correcteur", "paint":"Retouche",
  "bubbles":"Bulles", "perspective":"Perspective", "fixer":"Réparation de police", "levels":"Niveaux",
  "filters":"Filtres RVB", "grayFilters":"Filtres en gris", "inkFilters":"Filtres sur encrage",
  "export":"Export", "fonts":"Polices", "fontRefresh":"Actualisation des polices", "detail":"Détails",
  "tones":"Trames", "hyphen":"Césure", "catalog":"Catalogue Clip Studio",
  "materials":"Matériaux Clip Studio", "clip":"Import Clip Studio",
  "resizeFile":"Redimensionnement du fichier", "launch/fresh":"Premier lancement",
  "launch/reopen":"Réouverture", "open":"Ouverture des fichiers", "pictures":"Import d’images",
  "rar":"Chapitre RAR", "save/color":"PSD en couleur", "save/mono":"PSD monochrome",
  "save/gray":"PSD en niveaux de gris", "scan":"Analyse des pages fermées", "session":"Récupération de session",
  "tabs":"Session de 48 onglets",
  "panel/folder":"Panneau sur un dossier", "panel/zip":"Panneau sur un ZIP", "panel/rar":"Panneau sur un RAR",
  "reading/folder":"Lecture depuis un dossier", "reading/zip":"Lecture dans un ZIP", "reading/rar":"Lecture dans un RAR"
};
const labels={
  "initialKeepMs":"première sauvegarde des 48 onglets",
  "closeHalfMs":"fermeture d’un onglet sur deux et modification", "closeHalfFlushMs":"sauvegarde des 24 onglets restants",
  "closeOthersMs":"fermeture des 23 autres onglets et modification", "closeOthersFlushMs":"sauvegarde du dernier onglet",
  "add":"ajout", "afterMiB":"mémoire après l’essai", "again":"deuxième essai", "againMs":"deuxième essai",
  "alive":"fenêtre active", "analyseMs":"analyse", "analyzeMs":"analyse", "applied":"application",
  "areasMs":"zones", "balanceMs":"équilibrage", "baselineMiB":"mémoire avant l’essai", "bindMs":"liaison",
  "blockMs":"blocs", "blocked":"blocage", "boxMs":"détection des limites", "branch":"bifurcation",
  "commit":"validation", "commitMs":"validation", "cpuIOMs":"processeur, lecture et écriture",
  "cpuMs":"processeur", "cpuOpenMs":"processeur à l’ouverture", "cpuSaveMs":"processeur à l’enregistrement",
  "cpuTurnMs":"processeur au changement de page", "decodeMs":"décodage", "deltaMiB":"variation de mémoire",
  "dense":"dense", "dirtyMs":"mises à jour partielles", "displayMs":"affichage", "dotsMs":"points",
  "dragMs":"déplacement", "draw":"dessin", "drawMs":"dessin", "duration":"durée", "each":"par opération",
  "editing":"édition", "encodeMs":"encodage", "endP95Ms":"fin de geste, 95ᵉ percentile",
  "fetchMs":"lecture", "finalMs":"finalisation", "first":"première fois", "firstMs":"premier passage",
  "flat":"aplat", "fontsMs":"polices", "fps":"cadence", "frameGapMs":"intervalle entre images",
  "frameMs":"intervalle entre images", "framesMs":"images", "gradient":"dégradé",
  "grayscale":"niveaux de gris", "growMs":"agrandissement", "hitMs":"ciblage",
  "importPeakMiB":"pic mémoire à l’import", "intersect":"intersection", "invert":"inversion",
  "ioPeakMiB":"pic mémoire, lecture et écriture", "lastMs":"dernier passage", "layoutMs":"mise en page",
  "loadMs":"chargement", "loadedMiB":"mémoire après chargement", "lookupMs":"recherche", "maxMs":"maximum",
  "medianMs":"médiane", "memoryMiB":"mémoire", "modelMs":"calcul", "ms":"", "nearestMs":"plus proche",
  "next":"suivant", "nextMs":"suivant", "opacityVisualMs":"aperçu de l’opacité", "open":"ouverture",
  "openMs":"ouverture", "otherMs":"autre", "over25ms":"images dépassant 25 ms", "p50Ms":"médiane",
  "p95":"95ᵉ percentile", "p95Ms":"95ᵉ percentile", "pageMs":"page", "pages":"pages", "paintMs":"dessin",
  "peakMiB":"pic mémoire", "point":"point", "prep":"préparation", "prepareMs":"préparation",
  "preview":"aperçu", "previewMs":"aperçu", "push":"ajout", "ranges":"plages", "read":"lecture",
  "readMs":"lecture", "ready":"prêt à utiliser", "readyMs":"prêt à utiliser", "recolorMs":"recoloration",
  "redoMs":"rétablissement", "renderMs":"rendu", "reopen":"réouverture", "repeatMs":"répétition",
  "replacing":"remplacement", "resizeMs":"redimensionnement", "rgbMs":"RVB", "save":"enregistrement",
  "saveMs":"enregistrement", "savePeakMiB":"pic mémoire à l’enregistrement", "scale":"taille",
  "secondMs":"deuxième passage", "selection":"sélection", "setMs":"réglage", "shapeMs":"forme", "scanMs":"analyse des polices et des textes",
  "slow":"images dépassant 25 ms", "startupCpuMs":"processeur au démarrage", "strokeMs":"tracé",
  "submitMs":"envoi du calcul", "subtract":"soustraction", "svgMs":"SVG", "total":"total",
  "totalMs":"total", "traceMs":"tracé", "turnPeakMiB":"pic mémoire au changement de page",
  "turnMs":"affichage des six pages",
  "undoMs":"annulation", "unwrap":"déroulement", "updateMs":"mise à jour", "warpMs":"déformation",
  "workerMs":"travail en arrière-plan", "wrapMs":"retours à la ligne", "write":"écriture",
  "writeMs":"écriture", "normal":"Normal", "multiply":"Produit", "dodge":"Densité couleur –",
  "tint":"Couleur", "stack":"six calques", "quarterTurn":"quart de tour", "inset":"réduction inclinée",
  "rotate":"rotation", "zoom":"agrandissement", "hard":"dur", "cross":"croisement", "soft":"doux",
  "natural":"naturel", "scribble":"gribouillage", "rgb":"RVB", "gray":"gris", "sheet":"planche",
  "scan":"scan", "panel":"case", "photo":"photo", "page":"page", "cover":"couverture", "rgba":"RVBA",
  "png":"PNG", "jpeg":"JPEG", "webp":"WebP", "sharp":"netteté", "dust":"poussière", "median":"médiane",
  "deform":"déformation", "channel":"couche", "quarter":"quart", "grow":"agrandissement",
  "fit":"ajustement", "times":"mesures", "rle":"RLE", "zip":"ZIP", "raw":"brut", "predict":"prédiction",
  "strip":"bande", "tile":"tuile", "arc":"arc", "wave":"vague", "longPath":"chemin long", "all":"tous",
  "linear":"linéaire", "radial":"radial", "regular":"normal", "ink":"encre", "regions":"zones",
  "masked":"masqué", "crop":"recadrage", "shaded":"ombré", "curves":"courbes", "hue":"teinte",
  "blank":"vide", "text":"texte", "grid":"grille", "comic":"bande dessinée", "empty":"vide",
  "margin":"marge", "blur":"flou", "smudge":"doigt", "sharpen":"netteté", "pattern":"motif", "round":"rond",
  "cyan":"cyan", "lab":"Lab", "local":"local", "skin":"peau", "tones":"tons", "angle":"angle",
  "airbrush":"aérographe", "transparent":"transparent", "samples":"échantillons",
  "gaussian2":"gaussien 2 px", "gaussian18":"gaussien 18 px", "motion":"directionnel",
  "dropShadow":"ombre portée", "outerGlow":"lueur externe", "bevel":"biseautage", "select":"sélection",
  "visibility":"visibilité", "nudge":"décalage", "type":"saisie", "undoRedo":"annulation et rétablissement",
  "hitTest":"ciblage", "selectRegion":"sélection d’une zone", "readPixels":"lecture des pixels",
  "blendIf":"fusion conditionnelle", "dissolve":"fondu"
};
function lookup(key){
  const [head,raw=""]=key.split(" ");
  const task=head.replace(/^editor\//,"");
  if(!Object.hasOwn(tasks,task))return "";
  if(raw.startsWith("updates.#"))return "Mise à jour de la session, révision "+(1+Number(raw.split("#")[1]));
  const parts=raw.replace(/(\w+)\.(png|webp|jpg)\./,(_s,a,b)=>a+"~"+b+".").split(".");
  const detail=parts.map(p=>{
      if(p.startsWith("#")){
          const i=Number(p.slice(1));
          if(task==="feather"||task==="denseFeather"){
              const radius=(task==="feather"?[1.5,4,36]:[.55,.75,1,1.5,4,4.1,7,9,36,55])[i];
              if(radius)return "rayon "+String(radius).replace(".",",")+" px";
          }
          return "essai "+(i+1);
      }
      if(task==="localLayers"&&["caption","speech","sfx","panel","overlays"].includes(p)){
          return {caption:"cartouche, 85 réglages",speech:"bulle, 42 réglages",sfx:"onomatopée, 28 réglages",panel:"case, 23 réglages",overlays:"calques superposés, 32 réglages"}[p];
      }
      if(task==="captions"&&["firstMs","repeatMs","editMs","undoMs"].includes(p))
          return {firstMs:"premier rendu",repeatMs:"nouvel affichage",editMs:"après correction",undoMs:"après annulation"}[p];
      if(task==="layers"&&p==="previewMs")return "cinq opacités";
      if(task==="paint"&&p==="dodge")return "Densité –";
      return Object.hasOwn(labels,p)?labels[p]:p.replace("~",".").replace(/([a-z])([A-Z])/g,"$1 $2");
  });
  return [tasks[task],...detail].filter(Boolean).join(" · ");
}
function data(folder,meta={}){
  const {table,failures}=collect([folder]);
  const rows=judge(table).map(r=>{
    const samples=table.get(r.key);
    const name=label[r.key]||lookup(r.key);
    return {
      key:r.key,name,unit:r.measure,state:r.better?"better":r.worse?"worse":"near",
      step:r.indicative,e:r.electron,r:r.rust,n:r.runs,es:samples.electron,rs:samples.rust
    };
  });
  const featured=selected.map(t=>t[0]),sizes=new Set();
  for(const [key,e,r]of meta.packages||[]){
    if(!["installed","zip","dmg"].includes(key)||sizes.has(key)||
      ![e,r].every(v=>Number.isSafeInteger(v)&&v>0))throw Error("Invalid package size");
    sizes.add(key);
    const bytes=1024**2;
    rows.push({key:"package "+key,name:label["package "+key],unit:"MiB",file:true,
      state:r<e?"better":r>e?"worse":"near",e:e/bytes,r:r/bytes,n:1,es:[e/bytes],rs:[r/bytes]});
  }
  const raw=rows.filter(v=>!v.step&&!v.file);
  const primary=raw.filter(v=>!v.key.endsWith("baselineMiB"));
  const count=list=>["better","near","worse"].map(t=>list.filter(r=>r.state===t).length);
  return {
    source:meta.source||"TypeR Studio · Comparatif Electron et Rust",
    description:meta.description||"",rows,featured,
    counts:count(primary),total:primary.length,baselines:raw.length-primary.length,
    withBaselines:count(raw),errors:failures.map(v=>v.slice(0,2).join(" · "))
  };
}
function write(folder,file,meta){
  if(path.extname(file).toLowerCase()!==".html")throw Error("Expected an HTML output path");
  const stats=data(folder,meta);
  const template=fs.readFileSync(path.join(__dirname,"report.html"),"utf8");
  const input=JSON.stringify(stats).replaceAll("<","\\u003c");
  fs.writeFileSync(file,template.replace("/*DATA*/null",()=>input));
  return stats;
}
module.exports={data,write};
if(require.main===module){
  const [folder,file,opts]=process.argv.slice(2);
  if(!folder||!file)throw Error("Usage: node benchmarks/report.cjs reports/suite result.html [options.json]");
  const stats=write(folder,file,opts?JSON.parse(fs.readFileSync(opts,"utf8")):{});
  console.log(file,stats.total+" measures,",stats.errors.length+" errors");
  if(stats.errors.length)process.exitCode=2;
}
