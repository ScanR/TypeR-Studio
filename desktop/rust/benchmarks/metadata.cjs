"use strict";
// Compare the public web implementations against the Rust-backed ones
// with identical layer objects, including malformed and ambiguous records.
module.exports=async function metadata(options){
  const check=!!options?.check;
  const src=await(await fetch("./psd.js")).text();
  const a=src.indexOf("  const sfxOfXmp ="),b=src.indexOf("smart objects ---",a);
  if(a<0||b<=a)throw Error("PSD helpers moved");
  const compile=Function("window","PS","saidByBlock","listOfXmp","blockStyles",src.slice(a,src.lastIndexOf("/*",b))+
    "\nreturn {attachLetters,attachStrokes,attachWarps,attachOffSurface,attachAcross,attachSfx};");
  let seed=660091,matched=0,properties=0;
  const pick=n=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)>>>8)%n;
  const one=rows=>rows[pick(rows.length)];
  const atom=()=>one([" a","É","é","â","Ù","م","日","\r","\u2001","\t"," ","😃",
    "\ud800","\udfff","\ufeff","\u2028","一","a\u0301","e","OC::","1"]);
  const line=()=>Array.from({length:pick(12)+1},atom).join("");
  const raw={r:255,g:56,b:29};
  const counts={};
  if(window.TypeRDesktop)await window.TypeRDesktop.layoutReady;
  const desktop=window.TypeRDesktop?.psdAssignments?{
    psdAssignments(layers,entries,kind,optional){
      const ids=window.TypeRDesktop.psdAssignments(layers,entries,kind,optional);
      if(!ids&&layers.length&&entries.length)throw Error("Unclaimed "+kind);
      if(ids){
        matched+=ids.reduce((n,id)=>n+!!id,0);
        properties+=ids.length;
        counts[kind]=(counts[kind]||0)+ids.length;
      }
      return ids;
    }
  }:null;
  function apply(data,api){
    const {layers,groups,xmp}=data;
    const block=new WeakSet(layers.filter(l=>l.block).map(l=>l.params.layerText.textStyleRange));
    const psd=compile({TypeRDesktop:api},()=>TypeRPhotoshop,block,(values,key)=>values[key],
      (runs,_,changes)=>{for(const r of runs)r.saved=changes;});
    for(const key of ["attachLetters","attachStrokes","attachWarps","attachOffSurface","attachAcross"]){
      psd[key](layers,xmp);
    }
    psd.attachSfx(groups,layers,xmp);
    return data;
  }
  function page(count){
    const layers=[],groups=[],xmp={sfx:[],warps:[],letters:[],strokes:[],across:[],offsurface:[]};
    for(let i=0;i<Math.floor(count/5);i++){
      groups.push({id:i+1,name:i%3?"FOOM "+i:"Effet"});
    }
    for(let i=0;i<count;i++){
      const group=i%groups.length+1;
      const text=i%6===0?"Oui":check?one([line(),"Ha","Ha","Ok","Oui",line()]):"Regarde ! "+i;
      const name=i%6===0?"Bulle":check?one([line(),"A",text,"Test",undefined]):"Dialogue "+i;
      const xy={horizontal:pick(9)/3,vertical:pick(193)/7};
      const pair=i%7===1?String(name)+" (text)":name;
      const layer={id:i,name:pair,block:i%11===1,kind:"text",group,visible:i%7!==1,
        stroke:i%11?{size:1}:null,raster:true,
        params:{layerText:{textKey:text,textClickPoint:xy,textStyleRange:[{from:0,to:text.length,textStyle:{tracking:i}}]}}};
      layers.push(layer);
      const entry={name,text,id:i};
      if(i%7===1){
        layers.push({id:"r"+i,kind:"raster",group:check&&!pick(8)?group+1:group,
          name,visible:true,opacity:.94});
        xmp.warps.push({...entry,warp:{source:[i],corners:[]}});
      }
      if(check&&!pick(8))continue;
      xmp.offsurface.push(entry);
      xmp.letters.push({...entry,runs:[[text.length,2,0,i+1]]});
      xmp.strokes.push({...entry,runs:[[text.length,{...raw,r:i%256},0]]});
      const at=[xy.horizontal,xy.vertical];
      xmp.across.push({...entry,at:check?one([at,null,at,at,[0,0],[2,1],[pick(34)/6,2],[],[3.5,3.8]]):at,
        part:i%2?"top":"bottom",rev:i+3,key:"Spread "+i});
    }
    const letters=new Map();
    for(const l of layers)if(l.kind==="text"){
      letters.set(l.group,(letters.get(l.group)||"")+l.params.layerText.textKey);
    }
    for(const g of groups)xmp.sfx.push({name:g.id%5?g.name:"Old "+g.id,recipe:{id:g.id,
      text:Array.from(letters.get(g.id)||"").reverse().join(" ")}});
    for(const list of Object.values(xmp)){
      list.reverse();
      if(check){
        for(let i=0;i<list.length;i++){
          const j=pick(list.length);
          [list[i],list[j]]=[list[j],list[i]];
        }
        list.splice(1,0,null,{},false,{name:"Bulle",text:"Oui",part:"wrong",recipe:{}},
          {name:"Bulle",text:"Ha",runs:{}},{name:"A",text:"Ok",at:[1,"5.38"],part:"top",key:"near"});
      }
    }
    return {layers,groups,xmp};
  }
  const pages=Array.from({length:check?320:5},()=>page(check?5+pick(97):900));
  let sum=0;
  const time=performance.now();
  for(const [i,data]of pages.entries()){
    if(check){
      const expected=apply(structuredClone(data),null);
      const actual=apply(data,desktop);
      if(JSON.stringify(actual)!==JSON.stringify(expected)){
        for(const kind of ["layers","groups"])for(let j=0;j<actual[kind].length;j++){
          const one=actual[kind][j],other=expected[kind][j];
          if(JSON.stringify(one)!==JSON.stringify(other))throw Error(JSON.stringify({i,kind,j,one,other}));
        }
        throw Error("page "+i);
      }
    }else apply(data,desktop);
  }
  const ms=performance.now()-time;
  const add=value=>{sum=(Math.imul(sum,31)+(value||0))>>>0;};
  for(const {layers,groups}of pages){
    for(const layer of layers){
      add(layer.across?.rev);
      add(layer.offSurface?2:1);
      add(layer.warp?.source[0]);
      const run=layer.params?.layerText.textStyleRange[0];
      add(run?.saved?.runs[0]?.language);
      add(run?.textStyle.strokeTint?.r);
    }
    for(const group of groups)add(group.sfx?.id);
  }
  return {ms,hash:sum,properties,matched,counts,pages:pages.length};
};
