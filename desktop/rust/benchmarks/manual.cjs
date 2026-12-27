"use strict";
// Include the layout reconstructed by the line-break panel, the visible
// styles, the saved cut markers and the resulting text with manual breaks.
module.exports=async function manual(){
  const PS=TypeRPhotoshop,{ops}=PS;
  const doc=ops.newDocument({name:"Dialogues.psd",width:800,height:1400,resolution:72,background:"#ffffff"});
  const layer=ops.newText(200,340,"…");
  const chars=["Un so-","leil jaune !","Qu’attends-tu ?","Là-bas","…","...","Pourquoi ?"];
  const scripts=["この扉を","開けるまでは。","Adèle e\u0301,","...","👨‍👨‍👧‍👦","ดังนั้น","私は、","本気です。","「はい」",
    "🧑🏽‍🚀","ខ្មែរ","لِلتَّجْرِبَةِ","क्ष","ဝတ္ထု","🇫🇷","Ryou-","chan"];
  const rows=Array.from({length:192},(_,i)=>{
    const words=i%4?chars:scripts;
    const runs=Array.from({length:3},(_,j)=>({text:words[(i*3+j)%words.length],
      style:{size:15.5+i%3,private:[j,i]},vertical:i%4===0}));
    if(i%11===5)runs.bare=true;
    return runs;
  });
  const base={...layer,source:"Le soleil jaune ! Elle est prête. 本気です。".repeat(48),cuts:["dots:12"]};
  const textKey=rows.map(r=>r.map(s=>s.text).join("")).join("\r");
  base.params={...base.params,layerText:{...base.params.layerText,textKey}};
  let view,letters=0,hash=1;
  function add(data){
    const s=JSON.stringify(data);
    for(let i=0;i<s.length;i++)hash=Math.imul(hash,33)+s.charCodeAt(i)>>>0;
  }
  const short=ops.newText(200,400,"Ce jour-là encore tu me racontais notre histoire…");
  const model=PS.lineModel(short,doc);
  const a=model.chars.map((v,i)=>v.ch===" "?i+1:0).filter(Boolean);
  await TypeRFonts.ready(["WildjessNormal"]);
  const t=performance.now();
  for(let i=0;i<96;i++){
    view=PS.lineModel(base,doc,rows);
    letters+=view.chars.length;
  }
  const modelMs=performance.now()-t;
  add(view.chars.map(r=>[r.ch,r.style.private,r.vertical||false]));
  add(view.breaks);
  const snapshots=[];
  const now=performance.now();
  for(let i=0;i<240;i++){
    const at=i%(model.chars.length-1)+1;
    const current=PS.layerWithBreaks(short,doc,model,a.concat(at));
    const lt=current.params.layerText;
    snapshots.push([lt.textKey,current.cuts,lt.textStyleRange.map(r=>[r.from,r.to])]);
  }
  const preview=performance.now()-now;
  add(snapshots);
  ops.closeDoc(doc);
  return {modelMs,preview,letters,hash:hash.toString(16)};
};
