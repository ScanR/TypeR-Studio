"use strict";
async function exercise({factory,compare=false,stress=0,repeat=1}){
  const [source,worker]=await Promise.all(["csp.js","csp-worker.js"].map(path=>fetch(path).then(r=>r.text())));
  const native=typeof __typerTestCall==="function"&&worker.includes("const vectorReader = ");
  let run;
  if(native){
    const reader=worker.slice(worker.indexOf("const vectorReader = "),worker.indexOf("const materialReader = "));
    const module=await WebAssembly.compile(await __typerTestCall("raster",{}));
    run=Function("module",reader+"\nreturn vectorReader(module)")(module);
  }
  const module={exports:{}};
  const api=Function("module",source.replace("return { kindOf, readSut","return { vectorObjects,vectorPicture,kindOf,readSut")+"\nreturn module.exports;")(module);
  const generate=Function("return ("+factory+")")();
  const {styles,graphs,pages}=generate({stress});
  const old=lists=>{
    const [fills,balloons,strokes]=lists.map(v=>v?api.vectorObjects(v):null);
    return api.vectorPicture({fills,balloons,strokes},styles,graphs);
  };
  if(compare&&!run)throw Error("Clip Studio renderer absent");
  const rows=[];
  let pixels=0,ms=0;
  for(let n=0;n<repeat;n++)for(const {name,lists}of pages){
    const start=performance.now();
    const art=run?run(lists,styles,graphs):old(lists);
    ms+=performance.now()-start;
    if(!art)throw Error(name);
    if(compare){
      const other=old(lists);
      for(const field of ["width","height","bits"])if(art[field]!==other[field])throw Error(name+" "+field);
      for(const field of ["alpha","gray"]){
        const index=art[field].findIndex((value,i)=>value!==other[field][i]);
        if(index!==-1)throw Error(name+" "+field+"["+index+"] "+art[field][index]+" vs "+other[field][index]);
      }
    }
    if(!n){
      const {width,height,bits,alpha,gray}=art;
      rows.push(new TextEncoder().encode(JSON.stringify([name,width,height,bits])),alpha,gray);
      pixels+=alpha.length;
    }
  }
  if(compare){
    const trial=pages[0].lists.find(Boolean);
    const broken=trial.slice(0,81);
    new DataView(broken.buffer).setUint32(24,0xffffffff);
    if(run([broken,null,null],styles,graphs)!==undefined)throw Error("invalid point count accepted");
    const shape=trial.slice();
    const view=new DataView(shape.buffer),base=view.getUint32(0)===0?8:0;
    view.setFloat64(base+view.getUint32(base),NaN);
    if(run([shape,null,null],styles,graphs)!==undefined)throw Error("invalid vector accepted");
  }
  const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",await new Blob(rows).arrayBuffer())),n=>n.toString(16).padStart(2,"0")).join("");
  return {hash,ms,pixels,layers:pages.length,repeat};
}
module.exports=exercise;
