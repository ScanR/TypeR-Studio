"use strict";
const zlib=require("node:zlib");
function word(n){const data=Buffer.alloc(4);data.writeUInt32BE(n);return data;}
function long(n){const data=Buffer.alloc(8);data.writeBigUInt64BE(BigInt(n));return data;}
const chunk=(kind,payload)=>Buffer.concat([Buffer.from(kind),long(payload.length),payload]);
function clip(filename,inputs){
  const {DatabaseSync}=require("node:sqlite");
  const db=new DatabaseSync(filename);
  const external=[];
  try{
    db.exec("CREATE TABLE Canvas(MainId,CanvasWidth,CanvasHeight,CanvasResolution,CanvasRootFolder);"+
      "CREATE TABLE Layer(MainId,LayerName,LayerType,LayerFolder,LayerNextIndex,LayerFirstChildIndex,LayerRenderMipmap,ResizableOriginalMipmap,ResizableImageInfo);"+
      "CREATE TABLE Offscreen(MainId,Attribute,BlockData);CREATE TABLE Mipmap(MainId,BaseMipmapInfo);CREATE TABLE MipmapInfo(MainId,Offscreen);"+
      "INSERT INTO Canvas VALUES (1,2050,3000,350,1);INSERT INTO Layer VALUES(1,'Motifs',0,1,0,2,NULL,NULL,NULL)");
    inputs.forEach(({w,h,colors=3,bits=false,empty=false,init=false,tile=true,render=false,invalid=false},k)=>{
      const element=(name,data)=>Buffer.concat([word(name.length),Buffer.from(name,"utf16le").swap16(),...data.map(word)]);
      const across=Math.ceil(w/256),down=Math.ceil(h/256),side=bits?32:256,offset=side*256;
      const imageStep=colors===3?4*side:side;
      const params=element("Parameter",[w,h,across,down,0,0,colors===3?4:colors,colors===3?4:1,offset,0,imageStep,0,side]);
      const initBlock=element("InitColor",[0,+init]),other=element("Other",[]);
      const attribute=Buffer.concat([word(16),word(params.length),word(initBlock.length),word(other.length),params,initBlock,other]);
      const pieces=[];
      for(let index=across*down-1;index>=0;--index){
        const raw=Buffer.alloc(offset+(colors?imageStep*256:0));
        for(let i=0;i<raw.length;i++)raw[i]=(i*119+(i>>3)*187+47*index+k*9)&255;
        const deflated=zlib.deflateSync(raw);
        if(invalid)deflated[deflated.length-1]^=1;
        const block=Buffer.alloc(deflated.length+104);
        block.writeUInt32BE(block.length);
        element("BlockDataBeginChunk",[index]).copy(block,4);
        block.writeUInt32BE(!empty&&index!==1?1:0,62);
        block.writeUInt32LE(deflated.length,70);
        deflated.copy(block,74);pieces.push(block);
      }
      const stream=Buffer.concat(pieces),id=k+2,ref=Buffer.from("Block"+id),placement=Buffer.alloc(24);
      placement.writeUInt32BE(+tile,16);
      db.prepare("INSERT INTO Layer VALUES(?,?,0,0,?,0,?,?,?)").run(id,"Plume "+id,k+1<inputs.length?id+1:0,render?id:null,render?null:id,placement);
      db.prepare("INSERT INTO Offscreen VALUES(?,?,?)").run(id,attribute,ref);
      db.prepare("INSERT INTO Mipmap VALUES(?,?)").run(id,id);
      db.prepare("INSERT INTO MipmapInfo VALUES(?,?)").run(id,id);
      external.push(chunk("CHNKExta",Buffer.concat([long(ref.length),ref,long(stream.length),stream])));
    });
  }finally{db.close();}
  return Buffer.concat([Buffer.from("CSFCHUNK"),Buffer.alloc(16),chunk("CHNKSQLi",require("node:fs").readFileSync(filename)),...external]);
}
module.exports={clip};
