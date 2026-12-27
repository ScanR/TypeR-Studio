"use strict";
// Include faces without Latin punctuation and faces whose kerning pairs
// cross a word boundary. Their joined-script tracking differs.
const {pairs}=require("./type-pairs.cjs");
const assert=require("node:assert/strict");
async function measure({names,texts,styles}){
 const PS=TypeRPhotoshop,{ops}=PS,F=TypeRFonts;
 await F.ready(names);
 const fonts=names.map(n=>F.get(n)).filter(Boolean).map(f=>[f.family,f.postScriptName,f.style]);
 const doc=ops.newDocument({name:"Dialogues",width:1600,height:2100,resolution:72,background:"#ffffff"});
 const results=[];
 const sample=ops.newText(200,640,"A");
 for(const [fontName,fontPostScriptName,fontStyleName]of fonts)for(const text of texts){
   const rec={pos:[fontName,fontPostScriptName,text],metrics:[]};
   for(const patch of styles)for(const size of [38]){
     const layer=structuredClone(sample),lt=layer.params.layerText;
     lt.textKey=text;lt.textStyleRange[0].to=text.length+1;lt.paragraphStyleRange[0].to=text.length+1;
     const style=lt.textStyleRange[0].textStyle;
     Object.assign(style,{size,impliedFontSize:size,fontName,fontPostScriptName,fontStyleName,ligature:true,contextualLigatures:true,fontCaps:"normal",syntheticBold:false,syntheticItalic:false,tracking:0},patch);
     const {relative}=PS.layoutLayer(layer,doc);
     const m=relative.lines[0].m;
     rec.metrics.push([size,m.advance,m.inkLeft,m.inkRight,m.ascent,m.descent]);
   }
   results.push(rec);
 }
 ops.closeDoc(doc);return results;
}
(async()=>{
 const common={names:["GeezaPro","ArialMT","Tahoma","Damascus","Bangers-Regular","WildjessNormal","Thonburi","ArialHebrew","KohinoorDevanagari-Regular","DevanagariMT","SukhumvitSet-Text"]};
 const groups=[
  {...common,texts:["م!","!م","م ؟","م !","(م)","[م]","م?",",م","م:","م؟","٢؟","م123","م13.","م#","م - ج","م . م","م3!","ك،","أين (لا)؟","بسم الله الرحمن الرحيم","الله","مَا","ني","هيا بنا.","م-م","م~","م+","م*","م!م","سبحان","سلام","#سبحان","لماذا (لا)؟","(نعم)","ز.ز","م...","م!؟","(א)","מ!","เ!","नमस्ते","दुनिया","मैं ठीक हूँ","ฟอนต์","สวัสดี","กุ้ง","أكبر","شئ","محبوبتي","قوة","بسم","12 - 34"],
   styles:[{},{tracking:40},{ligature:false},{syntheticItalic:true}]},
  {...common,texts:["م م","مم","م-م","م -م","م- م","م - م","م . م","م. م","م .م","م! م","م !م","م ! م","م!م","م+ م","م +م","م + م","م?م","م ? م","م … م","م — م","م, م","م,م","م ، م","م،،م","م ؛ م","م ،م","(م)","(م م)","م (م) م","م(م)م","م - آ","م - ١","م1م","م 1 م","م1","م 1","م 123","م ١٢٣","م ١٢٣ م","م أ م","م م م","م   م","م A م","م А م","م به!","صبح بخیر!","سَلاَم","آب... حي","م...","م...م","م ... م","A م . م B","م + ء","מ - א","מ . א","ا - س","ب - ج","س - ت","أهلاً - وسهلاً","ســلام","السلام  ـ  عليكم","€ م €","م/م","م / م","لا لا","لا - لا","ت ح","ت-ح","ت - ح","ت , ح","ت . ح","ت،ح","ت ، ح"],
   styles:[{textLanguage:"arabicLanguage"},{textLanguage:"arabicLanguage",tracking:40}]},
  {names:["GeezaPro","ArialMT","Bangers-Regular","WildjessNormal","Thonburi","ArialHebrew","KohinoorDevanagari-Regular","DevanagariMT","SukhumvitSet-Text","Georgia","TimesNewRomanPSMT"],texts:["م!","(א)","מ!","เ!","म!","עברית","אני כאן!","سلم מ!","أنا هنا...","१، २","مرحبا Latin!","שלום Arabic!","ภาษาไทย","क्यों?","שלום 1234","café ไทย!","العربية עברית","م - ج","م . م","م~","א ب ت","עَدَن","نحن здесь","מ ! م","א 12 ه","م 12 א","हैलो กุ้ง","ไทย ต่าง: מה?","ขอบคุณ, नमस्ते!","Shh... أَهْلاً שָׁלוֹם 123","Ajá! Ты здесь?!","נהדר! كيف حالك؟","すごい ! مرحبا","जय भारत!","世界, мир!","ไทย こんにちは!","你好 سلام!","בואו, やった!","A♥B","Ω∆→≈","❤❤","すごい...","Свет в конце!","فارسی ساده","م+","م*","م!م"],
   styles:[{},{tracking:40},{ligature:false},{syntheticItalic:true}]},
  {names:["LucidaGrande","Helvetica","ArialMT","TimesNewRomanPSMT","GeezaPro","ArialHebrew","WildjessNormal","Thonburi","AvenirNext-Regular","Bangers-Regular","SukhumvitSet-Text"],
   texts:["ע","עַ","עَ","عَ","עَד","דَ","עַדَ","עַد","עَدَن","عدن","عَدَن","َدَن","دَن","دن","د","ن","َ","َד","הּ","שָׁלוֹם","aַ","Aَ","AَB","עַ,","עَ,","אَ","עَA","عַ","وֹ","بּ","עَا","פּَאר","לَ","קَ","بּٌ","שֶׁب","نֵה","بּּّ","عא","עَالم","שלום!","ברוך הבא","نُوْر","مَاء"],
   styles:[{},{tracking:40},{syntheticItalic:true}]}
 ];
 let count=0;
 for(const options of groups){
   const scores=await pairs(measure,options);
   count+=scores.count;
   console.log(scores);
   assert.ok(scores.width<.002);
 }
 assert.equal(count,7414);
})().catch(err=>{console.error(err);process.exitCode=1;});
