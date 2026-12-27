"use strict";
// Compare the real paragraph layout in the frozen Electron build and
// the offline Rust host. Require installed system faces on macOS.
const assert=require("node:assert/strict");
const {pairs}=require("./type-pairs.cjs");
async function measure({names,texts,styles}){
 const PS=TypeRPhotoshop,{ops}=PS,F=TypeRFonts;
 await F.ready(names);
 const fonts=names.map(n=>F.get(n)).filter(Boolean).map(f=>[f.family,f.postScriptName,f.style]);
 const doc=ops.newDocument({name:"Dialogues",width:1600,height:2100,resolution:72,background:"#ffffff"});
 const results=[];
 const sample=ops.newText(200,640,"A");
 for(const [fontName,fontPostScriptName,fontStyleName]of fonts)for(const text of texts){
   const rec={pos:[fontName,fontPostScriptName,text],metrics:[]};
   for(const patch of styles)for(const size of [50]){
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
 const options=[{}, {autoKern:"manual"},{tracking:40},{ligature:false}].map(s=>({textLanguage:"japaneseLanguage",...s}));
 const phrases=await pairs(measure,{
  names:["WildjessNormal","WildjessItalic","Bangers-Regular","ArialMT","AvenirNext-Regular","GillSans","HiraginoSans-W3","PingFangSC-Regular","Helvetica","TimesNewRomanPSMT"],
  texts:["ここですか","「ここですか？」","ここ","です","すか","こで","「こ","か？","？」","ですか？","かな","ひらがな","かな？","どうした","バカッ","スタジオ","あいうえお","アイウエオ","こんにちは","きょう","って","行って","やった！","漫画だな！","行ってみよう","日本の先生","先生…そう言った。","うそでしょう","雪が降ってる","なんでやねん！","ごめんね","待って…！！","オートマティック","とうきょう","……","…」「…","やった！？","キュウリ","ティ","「お？」「えっ」","静かな町","だよね～","です。","「はい」","ッ…！","あああ","駅前の大きい店で","（こんにちは）","えーっと","ヴァイオリン","僕は友達が少ない"],
  styles:options
 });
 const chars=Array.from(" ！？。、,：）」】（「【漢アィウエォテバツクカキェッー・モオャラュぁえきょうだつのにねてっろすこかがとい");
 const adjacent=await pairs(measure,{
  names:["HiraginoSans-W3","ArialMT"],
  texts:chars.flatMap(a=>chars.map(b=>a+b)),
  styles:options.slice(0,2)
 });
 const symbols=Array.from("」。「、：；！？…‥（）【】『』〈〉《》・，．⋯—～⋮［］｛｝“”‘’＂‧／|･·﹐–％«»!?\"〘〙〚〛〖〗〔〕｟｠＠￥→•");
 const punctuation=await pairs(measure,{
  names:["HiraginoSans-W3","PingFangSC-Regular","PingFangTC-Regular","AppleSDGothicNeo-Regular"],
  texts:[...new Set(symbols.flatMap(s=>["」"+s,s+"「","。「"+s,"「"+s,"「"+s+"」",s+"、",s+"。","。"+s,s+s]))],
  styles:["japaneseLanguage","simplifiedChineseLanguage","traditionalChineseLanguage","koreanLanguage"].map(textLanguage=>({textLanguage}))
 });
 console.log({phrases,adjacent,punctuation});
 assert.equal(phrases.count,2040);
 assert.equal(adjacent.count,11236);
 for(const item of [phrases,adjacent,punctuation])assert.ok(item.width<.001);
 assert.equal(punctuation.count,8864);
 for(const item of [phrases,adjacent,punctuation])assert.ok(item.ink<.001);
})().catch(err=>{console.error(err);process.exitCode=1;});
