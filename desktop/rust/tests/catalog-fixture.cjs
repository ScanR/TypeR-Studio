"use strict";
const fs=require("node:fs");
function curve(min){
  const n=4,b=Buffer.alloc(48+3*(12+n*16));
  b.writeUInt32BE(48);b.writeUInt32BE(240,8);
  for(let i=3;i<7;i++)b.writeInt32BE(min+i,4*i);
  b.writeUInt32BE(5000,40);
  for(const [index,field]of [32,36,44].entries()){
    const at=48+index*(12+16*n);
    b.writeUInt32BE(12+n*16,field);
    b.writeUInt32BE(12,at);b.writeUInt32BE(n,at+4);
    for(let i=0;i<n;i++){
      b.writeDoubleBE(i/(n-1),at+12+i*16);
      b.writeDoubleBE((i/(n-1))**(index+1),at+20+i*16);
    }
  }
  return b;
}
function taper(){
  const data=Buffer.alloc(12+4*12);
  data.writeUInt32BE(12);data.writeUInt32BE(4,4);data.writeUInt32BE(12,8);
  [1001,1021,1041,1051].forEach((id,i)=>{
    data.writeUInt32BE(id,12+i*12);data.writeUInt32BE(1,16+i*12);data.writeUInt32BE(i*20,20+i*12);
  });
  return data;
}
function sut(file,{n=18,size=512,encoding="UTF-8",huge=false}={}){
  const {DatabaseSync}=require("node:sqlite");
  const db=new DatabaseSync(file);
  const props=["VariantID","Opacity","AntiAlias","CompositeMode","BrushSize","BrushSizeUnit","BrushSizeEffector",
    "BrushFlow","BrushHardness","BrushInterval","BrushThickness","BrushRotation","BrushRotationEffector",
    "BrushRotationRandomScale","BrushAdjustFlowByInterval","BrushUseWaterColor2","BrushUseWaterEdge","BrushWaterEdgeRadius",
    "BrushWaterEdgeAlphaPower","BrushWaterEdgeValuePower","BrushUseIn","BrushUseOut","BrushInLength","BrushOutLength",
    "BrushInOutTarget","BrushUseSpray","BrushSpraySize","BrushSprayDensity","BrushSprayBias","BrushAutoIntervalType",
    "BrushUsePatternImage","BrushPatternImageArray","Unused"];
  try{
    db.exec("PRAGMA page_size="+size+";PRAGMA encoding='"+encoding+"';"+
      "CREATE TABLE Variant("+props.join(",")+");CREATE TABLE Node(NodeName TEXT,NodeVariantID, NodeInitVariantID);"+
      "CREATE TABLE MaterialFile(OriginalPath,CatalogPath,FileData);"+
      "CREATE TABLE Brushes(MainId INTEGER PRIMARY KEY, label TEXT, disabled INTEGER, id64 INTEGER, note, shade, payload BLOB);BEGIN;");
    const variant=db.prepare("INSERT INTO Variant VALUES("+props.map(()=>"?")+")");
    const node=db.prepare("INSERT INTO Node VALUES(?,?,?)");
    const set=db.prepare("INSERT INTO Brushes VALUES(?,?,?,?,?,?,?)");
    for(let i=0;i<n;i++){
      const id=80000+i;
      const name=["Étoile","Plume 漫画","ふきだし","מברשת","Звёзды","🌱"][i%6]+" "+(i+1);
      const values=[id,45+i%52,i%4,i%35,3.8+i%22,i%7?1:2,i%3===0?curve(-21):null,27+i%62,i%4?39:100,13,
        78+i%43,i*11,16*(i%13),50,i%2,i%15===0?1:0,i%5===1?1:0,1.8,31,42,i%4===0?1:0,i%3===0?1:0,13,7,taper(),
        i%9===1?1:0,1.5,8,7,i%4,0,null,huge?Buffer.alloc(51000,21):Buffer.alloc(475+i,100)];
      variant.run(...values);
      node.run(name,i%2?id:null,id);
    }
    const ids=[0,1,-1,125,-128,-32310,37282,-8388607,16777216,-0x7fffffff,4294967296,9e12,281474976710678];
    for(let i=0;i<1317;i++){
      set.run(80001+i,"été 漫字 №"+i,i%2,ids[i%ids.length],i%3?null:"Привет",i*1.217,Buffer.alloc(i%127===0?70011:i%51,11+i%123));
    }
    db.prepare("INSERT INTO MaterialFile VALUES(?,?,?)").run("paper","paper.bin",Buffer.alloc(110004,144));
    db.exec("COMMIT");
  }finally{db.close();}
  return fs.readFileSync(file);
}
module.exports={sut};
