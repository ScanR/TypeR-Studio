"use strict";
const path=require("node:path"),fs=require("node:fs");
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
const {build}=require("./indesign-spreads.cjs");

async function scenario({mode}){
  const [handle]=await showOpenFilePicker(),file=await handle.getFile(),ID=TypeRInDesign;
  const reader=await ID.read(file),{pages}=await ID.pages(reader,null);
  const pkg=reader.pkg,api=TypeRDesktop,writer=api.updateLayout;
  const docs=pages.map(({idml,width,height,resolution,layers})=>({idml,width,height,resolution,state:{layers:layers.slice()}}));
  await TypeRFonts.ready(["WildjessNormal","WildjessBold","WildjessItalic","Bangers-Regular"]);
  const initial=pkg.files;
  const decode=part=>new TextDecoder().decode(part);
  const encode=s=>new TextEncoder().encode(s);
  // A metadata-only plug-in entry, namespace, comment and CDATA.
  const part="Spreads/Double0.xml";
  const untouched='<!-- A: # & -->  <custom:meta xmlns:custom="urn:example" id="x"><![CDATA[<kept>]]></custom:meta>';
  initial[part]=encode(decode(initial[part]).replace("</Spread>",untouched+"</Spread>"));
  initial["META-INF/extensions.dat"]=Uint8Array.of(0,255,1,2,128,255);
  if(mode==="thread"){
    initial[part]=encode(decode(initial[part]).replace('Self="f2"','Self="f2" NextTextFrame="f3"'));
  }
  const doc=docs[0],items=doc.state.layers;
  const [base,text,off,drop,move]=items;
  if(mode!=="clean"){
    text.params.layerText.textKey="Une jolie soirée !";
    const lt=text.params.layerText;
    const style={...lt.textStyleRange[0].textStyle,color:{red:71,green:132,blue:174},
      fontPostScriptName:"Bangers-Regular",fontName:"Bangers",fontStyleName:"Regular",impliedFontSize:9};
    lt.textStyleRange=[{from:0,to:lt.textKey.length,textStyle:style}];
    text.stroke={...text.stroke,enabled:true,color:{r:231,g:139,b:45},size:1.75,opacity:38,position:"outer"};
    off.visible=!off.visible;
    items.splice(items.indexOf(drop),1);
    move.params.layerText.textClickPoint.horizontal+=3.255;
    const duplicate={...text,id:999901,name:"Copie & dérivée"};
    items.push(duplicate);
    const fresh={...text,id:999902,name:"Sans nom",idml:null};
    items.push(fresh);
  }
  const findings=[];
  const parse=async blob=>{
    const z=TypeRKit.zipEntries(await blob.arrayBuffer());
    if(z.entries[0].name!=="mimetype"||z.entries[0].method!==0)throw Error("MIME must be first and uncompressed");
    const result=new Map();
    for(const entry of z.entries){
      const bytes=new Uint8Array(await z.read(entry));
      result.set(entry.name,bytes);
    }
    return result;
  };
  const rep=node=>{
    if(node.nodeType===Node.ELEMENT_NODE){
      const attrs=Array.from(node.attributes,a=>[a.name,a.value]).sort((a,b)=>a[0].localeCompare(b[0]));
      return [node.tagName,attrs,Array.from(node.childNodes,rep).filter(v=>v!==null)];
    }
    return node.textContent.trim()?node.textContent:null;
  };
  const normalized=data=>{
    const xml=new DOMParser().parseFromString(decode(data),"text/xml");
    if(xml.querySelector("parsererror"))throw Error("Invalid XML");
    return JSON.stringify(rep(xml.documentElement));
  };
  const bytesEqual=(x,y)=>x.length===y.length&&x.every((v,i)=>y[i]===v);
  let passes=0;
  let changed=[];
  try{
    for(const round of [1,2]){
      api.updateLayout=null;
      const slow=await ID.build(pkg,docs);
      api.updateLayout=async(...args)=>{
        const fast=await writer(...args);
        if(!fast)throw Error("Native update returned no files");
        passes++;
        return fast;
      };
      const before=pkg.files;
      const link=text.idml;
      const fast=await ID.build(pkg,docs);
      if(pkg.files!==before||text.idml!==link||pkg.saves!==undefined&&pkg.saves!==round-1)throw Error("Premature save");
      const a=await parse(fast.blob),b=await parse(slow.blob);
      for(const path of new Set([...a.keys(),...b.keys()])){
        if(!a.has(path)||!b.has(path)){findings.push([round,path,"missing",a.has(path),b.has(path)]);continue;}
        if(bytesEqual(a.get(path),b.get(path)))continue;
        if(!path.endsWith(".xml"))throw Error("Changed non XML member "+path);
        const x=normalized(a.get(path)),y=normalized(b.get(path));
        if(x===y)continue;
        let i=0;
        while(x[i]===y[i])i++;
        findings.push([round,path,i,x.slice(Math.max(0,i-26),i+78),y.slice(Math.max(0,i-26),i+78)]);
      }
      if(!decode(a.get(part)).includes(untouched))throw Error("Foreign metadata was reserialized");
      if(!bytesEqual(a.get("META-INF/extensions.dat"),initial["META-INF/extensions.dat"]))throw Error("Plug-in data lost");
      fast.commit();
      if(pkg.files===before||pkg.saves!==round||text.idml===link)throw Error("Commit lost");
      for(const name of new Set([...Object.keys(pkg.files),...a.keys()])){
        if(!a.has(name)||!pkg.files[name]||!bytesEqual(a.get(name),pkg.files[name]))throw Error("Stale package at "+name);
      }
      const dirty=Object.keys(pkg.files).filter(f=>!before[f]||!bytesEqual(before[f],pkg.files[f]));
      if(round===1)changed=dirty;
      if(round===2&&dirty.length)throw Error("Unchanged resave rewrote "+dirty.join(","));
      if(mode==="thread"&&!pkg.frames[doc.idml.page].includes("f2"))throw Error("Threaded frame dropped");
      if(mode==="edit"&&pkg.frames[doc.idml.page].includes("f2"))throw Error("Deleted frame reappeared");
    }
  }finally{api.updateLayout=writer;}
  return {passes,changed,findings:findings.slice(0,6),count:findings.length};
}
test("InDesign incremental save preserves unchanged members until commit",async t=>{
  const work=workspace(),app=await launch(work);t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const file=path.join(work.dir,"Swatches.idml");
  fs.writeFileSync(file,build({spreads:2,art:true,linked:false,columns:6}));
  for(const mode of ["clean","edit","thread"])await t.test(mode,async t=>{
    await app.pick(file);
    const result=await app.evaluate(scenario,{mode},90000);
    t.diagnostic(JSON.stringify(result));
    assert.deepEqual(result.findings,[]);
    assert.equal(result.passes,2);
    if(mode==="clean")assert.deepEqual(result.changed,[]);
    else assert.ok(result.changed.length>=4);
  });
  assert.deepEqual(app.problems,[]);
});
