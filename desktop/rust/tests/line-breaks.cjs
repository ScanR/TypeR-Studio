"use strict";
async function cases({total,reference=false}){
  const PS=TypeRPhotoshop,D=TypeRDesktop;
  await D.layoutReady;
  const src=await (await fetch("./photoshop.js")).text();
  const part=(name,next)=>{
    const a=src.indexOf("  const "+name+" = "),b=src.indexOf("  const "+next+" = ",a);
    if(a<0||b<=a)throw Error("Line helper moved: "+name);
    return src.slice(a,b);
  };
  // Evaluate the helper shipped in each editor. The original implementation
  // combined range construction and visual positioning in a single function.
  const newer=src.includes("  const textWithBreaks = ");
  let source=part("hyphenKey",newer?"scriptContains":"spaceLost");
  if(newer)source+=part("textWithBreaks","layerWithBreaks");
  else{
    const a=src.indexOf("  const layerWithBreaks = "),b=src.indexOf("    const params = clone(layer.params);",a);
    const c=src.indexOf("    const ranges = [];",b),d=src.indexOf("    lt.textStyleRange = ranges.",c);
    if(a<0||b<=a||c<b||d<c)throw Error("Legacy break helper moved");
    source+=src.slice(a,b).replace("layerWithBreaks = (layer, doc, ","textWithBreaks = (")+
      src.slice(c,d).replace("lt.textKey =","const textKey =")+"return {textKey,ranges,cuts};};\n";
  }
  const make=Function("breaksBare","betweenDots",source+"return textWithBreaks;")(PS.breaksBare,PS.betweenDots);
  const names=reference?[]:["graphemes","lineModel","applyBreaks"],counts={},hooks={},off={},enabled={};
  for(const name of names){
    // The local WebKit Unicode version can predate the one in Electron.
    // Isolate break logic here. Compare segmentation and the complete results
    // separately against Electron below.
    off[name]=name==="graphemes"?D[name]:null;
    const fn=hooks[name]=D[name];
    enabled[name]=(...args)=>{
      const value=fn(...args);
      if(value)counts[name]=(counts[name]||0)+1;
      return value;
    };
  }
  let seed=4886431;
  const pick=n=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)>>>8)%n;
  const alphabet=[""," ","  ","\t","-","-","bon","un","hy-","ton","chan","ce","e\u0301",".","...","…","...","a",
    "e\u0301\u0327","Ж","й","हिन्दी","क्ष","لا","سَمَاء","ก","กำ","ไป","ນີ້","မြန်မာ","ខ្មែរ","안","テ","き","壹",
    "Ａ","、","」","「","日","。","カ\u3099","𠮷","文","字","☕️","🇯🇵","🧑🏽‍🚀","𐐒","¿","!\u0301","Å","\ufeff","\u00a0"];
  const word=()=>alphabet[pick(alphabet.length)];
  const faces=Array.from({length:6},(_,n)=>({size:23+n%4,extra:[n%4,"private"]}));
  const fixed=[
    ["sou-","ve-","nir"],["Ryou-","chan","…",".",".."],["Thai",""],["僕","です！"],["あい","う","えお"],
    ["👩‍👩‍👧‍👧…",".é","字"],[""],[],["","-","","a"],["a\u0301-","la"],["國 字","次"],["x","  ","-","…"],
    ["　","\t","a"],["بِسْمِ","الله"],["దా","వా"],["Était-","il"],["...","..."],["a","𠮷","🖋️","e\u0301"]
  ];
  const errors=[];
  const rendered=[];
  let comparisons=0,chars=0,markers=0;
  try{
    for(let i=0;i<total;i++){
      const rows=fixed[i]?.map((text,j)=>[{text,style:faces[j%6]}])||
        Array.from({length:pick(12)},()=>{
          const row=Array.from({length:pick(5)},()=>({text:word()+word()+word(),style:faces[pick(6)],vertical:!pick(3)}));
          if(!pick(10))row.hyphenated=true;
          if(!pick(5))row.bare=true;
          return row;
        });
      const value=rows.map(row=>row.map(r=>r.text).join("")).join("\r");
      const layer={params:{layerText:{textKey:value,textStyleRange:[{textStyle:faces[5]}]}},
        source:i%3===0?value.replace(/-\r/g,"").replace(/\r/g," "):i%2?value.replace(/\r/g,""):"",
        cuts:i%2?["dots:3","dots:9","sou-ve","co-op"," あい-う"]:null};
      const read=toggle=>{
        Object.assign(D,toggle);
        const model=PS.lineModel(layer,null,rows);
        const {breaks,chars:letters}=model;
        const pickStyle=(s)=>faces.indexOf(s);
        const plans=[breaks,[0,1,1,letters.length],letters.flatMap((_,k)=>k%3===i%3?[k]:[])];
        const writes=plans.map(plan=>{
          const {textKey,ranges,cuts}=make(model,plan);
          return [textKey,ranges.map(r=>[r.from,r.to,pickStyle(r.textStyle)]),cuts];
        });
        return [letters.map(l=>[l.ch,pickStyle(l.style),!!l.vertical]),breaks,writes];
      };
      const a=read(off),b=reference?a:read(enabled);
      rendered.push(JSON.stringify(b));
      const old=JSON.stringify(a),now=JSON.stringify(b);
      if(old!==now&&errors.length<4){
        let at=0;while(old[at]===now[at])at++;
        errors.push({i,value,at,expected:old.slice(Math.max(0,at-20),at+80),actual:now.slice(Math.max(0,at-20),at+80)});
      }
      comparisons+=a[2].length;
      chars+=a[0].length;
      markers+=a[2].reduce((n,t)=>n+t[2].length,0);
    }
  }finally{Object.assign(D,hooks);}
  const buffer=new TextEncoder().encode(rendered.join("\n"));
  const sha=await crypto.subtle.digest("SHA-256",buffer);
  const digest=Array.from(new Uint8Array(sha),v=>v.toString(16).padStart(2,"0")).join("");
  return {counts,comparisons,chars,markers,errors,digest};
}

module.exports=cases;
