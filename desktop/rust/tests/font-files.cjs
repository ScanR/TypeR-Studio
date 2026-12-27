"use strict";
function collection(faces){
  const header=Buffer.alloc(12+4*faces.length);
  header.write("ttcf");
  header.writeUInt32BE(0x10000,4);
  header.writeUInt32BE(faces.length,8);
  let at=header.length;
  const parts=[header];
  for(const [i,b]of faces.entries()){
    const data=Buffer.from(b);
    const count=data.readUInt16BE(4);
    header.writeUInt32BE(at,12+i*4);
    for(let k=0;k<count;k++){
      const index=12+k*16+8;
      data.writeUInt32BE(data.readUInt32BE(index)+at,index);
    }
    parts.push(data);
    at+=data.length;
  }
  return Buffer.concat(parts);
}
async function createFaces(){
  const data=await(await fetch("../assets/fonts/bangers-400.woff2")).arrayBuffer();
  const writer=TypeRDesktop.createFontFixerWorker();
  const ask=data=>new Promise((resolve,reject)=>{
    writer.onmessage=e=>e.data?.error?reject(Error(e.data.error)):resolve(e.data);
    writer.onerror=e=>reject(Error(e.message));
    writer.postMessage(data);
  });
  const result={};
  try{
    const original=await ask({buffer:data});
    for(const family of ["Regular","Bold","New","Other"]){
      const ps="TStudioTest"+family;
      const name={...original.name,fontFamily:ps,fontSubFamily:"Regular",postScriptName:ps};
      const {buffer}=await ask({name,edits:new Map()});
      if(!buffer)throw Error("TTF generation failed");
      const bytes=new Uint8Array(buffer);
      let packed="";
      for(let i=0;i<bytes.length;i+=16384)packed+=String.fromCharCode(...bytes.subarray(i,i+16384));
      result[ps]=btoa(packed);
    }
    return result;
  }finally{writer.terminate();}
}
module.exports={collection,createFaces};
