"use strict";
const fs=require("node:fs"),path=require("node:path");
// Run in the real renderer and its writer. Keep the fixture local. The
// benchmark builds this document once and gives both apps the same bytes.
async function makeSource({name,w,h,n}){
  const PS=TypeRPhotoshop,{ops}=PS;
  const doc=ops.newDocument({name,width:w,height:h,resolution:300,background:"#ffffff"});
  const canvas=PS.newCanvas(w,h),ctx=canvas.getContext("2d");
  const map=ctx.createImageData(w,h),pixels=new Uint32Array(map.data.buffer);
  for(let i=0;i<pixels.length;i++){
    const c=((i%w>>3)*137+(i/w>>2)*173)&255;
    pixels[i]=0xff000000|c*0x010101;
  }
  ctx.putImageData(map,0,0);
  const base=ops.newText(200,150,"Une page\nn° 1");
  const texts=Array.from({length:n},(_,i)=>{
    const l=structuredClone(base);
    l.name="Dialogue "+(i+1);
    l.params.layerText.textKey="Une page\rn° "+(i+1);
    l.id=PS.newId();l.visible=i!==3;
    l.params.layerText.textClickPoint={horizontal:12+i%4*21,vertical:10+Math.floor(i/4)*24};
    return l;
  });
  ops.setLayers([doc.state.layers[0],PS.newRaster("Scan",{bitmap:canvas}),...texts],"Add",{activeIds:[texts[0].id]});
  await document.fonts.ready;
  try{
    const out=await TypeRPSD.write(doc,name);
    const target=await benchDirectory.getFileHandle(name,{create:true});
    const writer=await target.createWritable();
    await writer.write(out);await writer.close();
    return out.byteLength;
  }finally{ops.closeDoc(doc);}
}
// Put a hole inside the first PSB channel, without touching any TypeR
// metadata. Rebase all three lengths. No test reader should touch the pixels.
function enlarge(folder,name,other){
  const bytes=fs.readFileSync(path.join(folder,name));
  const size=5*1024**3;
  const resource=30+bytes.readUInt32BE(26),outer=resource+4+bytes.readUInt32BE(resource),layer=outer+8;
  const first=layer+8+2,channel=first+18+2;
  const offset=layer+8+Number(bytes.readBigUInt64BE(layer))-2;
  if(bytes.readUInt16BE(4)!==2||!bytes.readUInt16BE(first+16)||offset<=channel+8)throw Error("Not a layered PSB");
  for(const at of [outer,layer,channel])bytes.writeBigUInt64BE(bytes.readBigUInt64BE(at)+BigInt(size),at);
  const fd=fs.openSync(path.join(folder,other),"wx");
  try{
    fs.writeSync(fd,bytes,0,offset,0);
    fs.writeSync(fd,bytes,offset,bytes.length-offset,offset+size);
  }finally{fs.closeSync(fd);}
}
module.exports={makeSource,enlarge};
