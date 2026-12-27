"use strict";
// 64 phrases at 16 sizes. Compare all sides of each measured line,
// including the transition to the strike used above 256 px.
module.exports=async function measure(overrides){
  const PS=TypeRPhotoshop,{ops}=PS;
  const texts=[
    "C'", "'E", "ES", "ST", "T ", " T", "TO", "OU",
    "UT", " ?", "?!", "C'EST", "TOUT", "TOUT ?!", "C'EST TOUT", "T T",
    "L’A", "V A", " A", "A ", "V ", " A ", "W ", " W",
    " F", "MAIS…", "Tu sais quoi ?", "GARE !", "PAM", "ENCORE ?", "LES DEUX.", "C'EST ÇA !",
    "VRAIMENT ?", "POURQUOI", "OK.", "Clic !", "DÉJÀ ?", "ÉTÉ…", "… ÉÈ", "Hopla !",
    "BAM! PÉTÉ", "Que se passe-t-il ?", "Fifi fi", "AV", "Sakushi", "Hé ?", "C'EST TOUT ?!", "Hello!",
    "SANS", "?!", "…", "C'est fait.", "Le retour", "Pfiou…", "Quoi ?!", "KRRR",
    "Ouais ?", "<abc>", "SFX", "À CE MOMENT…", "8", "O",  "Épée", "Super…"
  ];
  const fonts=TypeRFonts.BUILTIN.map(f=>[f.family,f.postScriptName,f.style]);
  await TypeRFonts.ready(fonts.map(f=>f[1]));
  await document.fonts.ready;

  const doc=ops.newDocument({name:"Dialogues",width:1600,height:2100,resolution:72,background:"#ffffff"});
  const results=[];
  const base=ops.newText(200,640,"A");
  for(const [fontName,fontPostScriptName,fontStyleName]of fonts)for(const text of texts){
    const sample={pos:[fontName,fontPostScriptName,text],metrics:[]};
    for(const size of [13,24,31,38,49,89,6.501,13.21,17.355,24.5,31.76,38.125,49.12,89.999,249.63,294.4444]){
      const layer=structuredClone(base);
      const lt=layer.params.layerText;
      lt.textKey=text;lt.textStyleRange[0].to=text.length+1;lt.paragraphStyleRange[0].to=text.length+1;
      const style=lt.textStyleRange[0].textStyle;
      Object.assign(style,{size,impliedFontSize:size,fontName,fontPostScriptName,fontStyleName,...overrides});
      const {relative}=PS.layoutLayer(layer,doc);
      const m=relative.lines[0].m;
      sample.metrics.push([size,m.advance,m.inkLeft,m.inkRight,m.ascent,m.descent]);
    }
    results.push(sample);
  }
  ops.closeDoc(doc);
  return results;
};
