"use strict";
const assert=require("node:assert/strict");
const {pairs}=require("./type-pairs.cjs");
const {words,languages}=require("./writing.cjs");
async function measure({words,languages,warm}){
 const PS=TypeRPhotoshop,{ops}=PS,F=TypeRFonts;
 const groups={"ar":["GeezaPro","GeezaPro-Bold","ArialMT","Tahoma","Damascus","Baghdad","AlBayan","DiwanKufi"],"he":["ArialHebrew","ArialMT","ArialHebrew-Bold","TimesNewRomanPSMT","Raanana","NewPeninimMT"],"th":["Thonburi","Thonburi-Bold","Ayuthaya","SukhumvitSet-Text","Krungthep","Tahoma"],"hi":["DevanagariSangamMN","KohinoorDevanagari-Regular","DevanagariMT","NotoSansDevanagari-Regular"],"latin":["WildjessNormal","ArialMT","Helvetica","Bangers-Regular","TimesNewRomanPSMT"]};
 const names=Object.values(groups).flat();
 await F.ready(names);
 const styles=[{},{tracking:40},{ligature:false},{syntheticBold:true},{syntheticItalic:true}],sizes=[15,31.76,67];
 if(warm){
  for(let i=0;i<5;i++){
   for(const name of names)for(const opt of styles)
    F.variantOf(F.get(name),opt.ligature!==false,opt.contextualLigatures!==false,!!(opt.tracking||opt.syntheticBold));
   await document.fonts.ready;await new Promise(r=>setTimeout(r,110));
  }
 }
 const doc=ops.newDocument({name:"Dialogues",width:1600,height:2100,resolution:72,background:"#ffffff"});
 const results=[];
 const sample=ops.newText(200,640,"A");
 for(const [key,programs] of Object.entries(groups))for(const name of programs){
   const f=F.get(name);if(!f)continue;
   const font={fontName:f.family,fontPostScriptName:f.postScriptName,fontStyleName:f.style};
   for(const text of words[key]){
     const rec={pos:[key,name,text],metrics:[]};
     for(const patch of styles)for(const size of sizes){
       const layer=structuredClone(sample),lt=layer.params.layerText;
       lt.textKey=text;lt.textStyleRange[0].to=text.length+1;lt.paragraphStyleRange[0].to=text.length+1;
       const style=lt.textStyleRange[0].textStyle;
       Object.assign(style,{size,impliedFontSize:size,...font,ligature:true,contextualLigatures:true,fontCaps:"normal",syntheticBold:false,syntheticItalic:false,tracking:0,textLanguage:languages[key]},patch);
       const {relative}=PS.layoutLayer(layer,doc);
       const m=relative.lines[0].m;
       rec.metrics.push([size,m.advance,m.inkLeft,m.inkRight,m.ascent,m.descent]);
     }
     results.push(rec);
   }
 }
 ops.closeDoc(doc);return results;
}
(async()=>{
 for(const warm of [false,true]){
   const stats=await pairs(measure,{words,languages,warm});
   console.log(warm?"After loading alternate faces":"On first paste",stats);
   assert.ok(stats.count>=9000);
   assert.ok(stats.width<.002,JSON.stringify(stats));
   assert.ok(stats.ink<1);
 }
})().catch(err=>{console.error(err);process.exitCode=1;});
