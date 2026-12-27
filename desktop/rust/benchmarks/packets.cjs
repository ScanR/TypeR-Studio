"use strict";
// Compare UTF-8 bytes and the values reconstructed by the two readers.
module.exports=async function packets(options){
  const check=!!options?.check;
  const src=await(await fetch("./psd.js")).text();
  const a=src.indexOf("  const XMP_NS"),b=src.indexOf("  const sfxOfXmp",a);
  if(a<0||b<=a)throw Error("XMP helpers moved");
  const legacy=Function("window",src.slice(a,b)+"\nreturn {listOfXmp,xmpWithList,toBase64};")({});
  const keys=["sfx","warps","surfaces","offsurface","across","letters","strokes","studio"];
  const update=(xmp,settings)=>{
    for(const k of keys)xmp=legacy.xmpWithList(xmp,k,settings[k]);
    return xmp;
  };
  const decode=xmp=>Object.fromEntries(keys.map(k=>[k,legacy.listOfXmp(xmp,k)]));
  const D=window.TypeRDesktop;
  if(D)await D.layoutReady;
  let seed=105752;
  const pick=n=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)>>>8)%n;
  const one=rows=>rows[pick(rows.length)];
  const atom=()=>one([" a","É","é","â","Ù","م","日","\r","\u2001","\t"," ","😃",
    "\ud800","\udfff","\ufeff","\u2028","一","a\u0301","e","OC::","1"]);
  const line=()=>Array.from({length:pick(12)+1},atom).join("");
  const lists=()=>Object.fromEntries(keys.map(k=>[k,Array.from({length:pick(5)},(_,i)=>({
    name:line(),text:line(),data:[i,k,line(),line(),null,true,1e-8,"123<hello>",{}]
  }))]));
  if(check){
    let n=0,bytes=0,foreign=0;
    for(let i=0;i<640;i++){
      const before=lists(),after=lists();
      const prop=(k,element)=>{
        let value=legacy.toBase64(JSON.stringify(before[k]));
        if(!pick(3))value=value.replace(/(.{47})/g,"$1\n ");
        const pad=one(["\n","\n\t","\r\n ","  ","\u2000","\uFEFF"]);
        return pad+(element?"<typer:"+k+"> \n"+value+" </typer:"+k+">":'typer:'+k+'="'+value+'"');
      };
      const attrs=keys.map(k=>pick(3)?"":prop(k,false)).join("");
      const body=keys.map(k=>pick(3)?"":prop(k,true)).join("");
      const extra='<dc:description xml:lang="ja">é &amp; 字 🎨</dc:description>';
      const ns=one(["",' xmlns:typer="unchanged"',' xmlns:typer="http://typer.hayasaku.fr/ns/sfx/1.0/"']);
      const prefix=one(["","\ufeff"," \n",'<?xpacket begin="\ufeff"?>'])+"<x:xmpmeta><rdf:RDF>";
      const start='<rdf:Description xmlns:dc="example"'+attrs+ns;
      const tags=start+one(["/>"," />",">"+extra+body+"</rdf:Description>"]);
      const source=one([prefix+tags+"</rdf:RDF></x:xmpmeta>      ",prefix+tags+tags+"</rdf:RDF></x:xmpmeta>","#20","#","",undefined]);
      if(!source)after.studio.push({value:"empty template"});
      const expected=update(source,after);
      const actual=D.psdPacket(source,after);
      if(actual!==expected){
        let at=0;while(at<expected.length&&actual?.[at]===expected[at])at++;
        throw Error(JSON.stringify({i,at,actual:actual?.slice(Math.max(0,at-20),at+80),expected:expected.slice(Math.max(0,at-20),at+80)}));
      }
      n++;
      bytes+=actual.length;
      foreign+=+(actual.includes("xmlns:dc")||actual.includes("dc:description"));
      for(const sample of [source,expected])if(sample){
        const normal=decode(sample),read=D.psdProperties(sample);
        if(JSON.stringify(read)!==JSON.stringify(normal))throw Error("Read "+i+" "+JSON.stringify(sample).slice(0,103));
      }
    }
    const empty=Object.fromEntries(keys.map(k=>[k,[]]));
    if(D.psdPacket("\ud800",empty)!==undefined||D.psdPacket(undefined,empty)!==undefined)throw Error("Empty or ill-formed packet");
    for(const bad of ['typer:studio="??"','<typer:letters>test</other>','typer:warps="','<typer:across></typer:across>']){
      if(D.psdProperties(bad)!==undefined)throw Error("Invalid packet accepted");
    }
    return {n,bytes,foreign};
  }
  const settings=Object.fromEntries(keys.map(k=>[k,Array.from({length:1200},(_,i)=>({
    name:"Phrase "+i,text:"Un instant, ce n’est pas tout ! 日 "+i,
    data:{kind:k,position:[i,i+2.25],enabled:i%2===0,offset:31,words:["Un","instant","encore !"]}
  }))]));
  settings.studio.push({kind:"selections",data:{png:"data:image/png;base64,"+"w".repeat(768*1024)}});
  let xml=update('<rdf:Description extra:test="Original"/>',settings);
  const start=performance.now();
  let saveMs=0,readMs=0,total=0;
  for(let i=0;i<3;i++){
    settings.sfx[0].name="Text "+i;
    const t=performance.now();
    xml=D?.psdPacket?D.psdPacket(xml,settings):update(xml,settings);
    const written=performance.now();
    const result=D?.psdProperties?D.psdProperties(xml):decode(xml);
    total+=keys.reduce((n,k)=>n+result[k].length,0);
    saveMs+=written-t;readMs+=performance.now()-written;
    if(result.sfx[0].name!==settings.sfx[0].name)throw Error("Stale settings");
  }
  const ms=performance.now()-start;
  const bytes=new TextEncoder().encode(xml);
  const digest=new Uint8Array(await crypto.subtle.digest("SHA-256",bytes));
  const hash=Array.from(digest,x=>x.toString(16).padStart(2,"0")).join("");
  return {ms,saveMs,readMs,total,hash,bytes:bytes.length};
};
