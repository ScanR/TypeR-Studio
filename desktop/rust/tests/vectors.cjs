"use strict";
// Build complete vector-only .clip documents without relying on Clip
// Studio, TypeR's importer or any user artwork.
function vectors({stress=0}={}){
  const u32=(bytes,at,value)=>new DataView(bytes.buffer).setUint32(at,value);
  const decimal=(bytes,at,value)=>new DataView(bytes.buffer).setFloat64(at,value);
  const f32=(bytes,at,value)=>new DataView(bytes.buffer).setFloat32(at,value);
  const object=({points,main=[0,0,0],sub=[255,255,255],flags=0x40,radius=3.25,style=1,opacity=1,header=96,stride=120,kind=1,alternative=false})=>{
    const data=new Uint8Array(header+stride*points.length);
    u32(data,0,header);u32(data,8,stride);u32(data,16,points.length);u32(data,20,flags);
    main.forEach((v,i)=>data[40+i*4]=v);
    sub.forEach((v,i)=>data[52+i*4]=v);
    decimal(data,64,opacity);
    if(header===96)u32(data,72,kind);
    if(header>=88){
      u32(data,header-16-(alternative&&header>88?4:0),style);
      decimal(data,header-12,radius);
    }
    for(let i=0;i<points.length;i++){
      const [x,y]=points[i],at=header+i*stride;
      const [a,b]=points[(i+1)%points.length];
      decimal(data,at,x);decimal(data,at+8,y);
      u32(data,at+32,i%3===2?1:0);
      f32(data,at+36,(i*31+1)%12/9);f32(data,at+52,1.15-(i%7)/5);
      if(stride>=104){
        decimal(data,at+88,x+(a-x)*0.4+5);
        decimal(data,at+96,y+(b-y)*0.2-15);
      }
      if(stride>=120){
        decimal(data,at+104,x+(a-x)*0.72-4);
        decimal(data,at+112,y+(b-y)*0.85+10);
      }
    }
    return data;
  };
  const group=(list,gap=true)=>{
    if(!list)return null;
    const blocks=list.map(object);
    let at=gap?8:0;
    const data=new Uint8Array(blocks.reduce((n,b)=>n+b.length,at));
    for(const entry of blocks){data.set(entry,at);at+=entry.length;}
    return data;
  };
  const styles=new Map(),graphs=new Map();
  for(let id=1;id<=8;id++){
    const effector=new Uint8Array(24);
    const flags=[0,0,0x10,0x110,0x1d0,0x180,0x50,0x10,0x10][id];
    u32(effector,0,flags);
    let pos=4;
    if(flags&16){
      f32(effector,pos,id/10);u32(effector,pos+4,id);pos+=8;
      const knots=[[0,0.2],[0.12,0.05],[0.35,0.91],[0.61,1.2],[0.7,0.23],[1,1]].slice(0,id===7?0:id===8?1:id);
      const points=new Uint8Array(knots.length*16);
      knots.forEach(([x,y],i)=>{decimal(points,16*i,x);decimal(points,16*i+8,y);});
      graphs.set(id,{ControlNumber:knots.length,ControlPoints:points});
    }
    if(flags&64)pos+=4;
    if(flags&128)pos+=4;
    if(flags&256)f32(effector,pos,0.12);
    styles.set(id,{SizeEffector:effector,AntiAlias:+(id%3!==1)});
  }
  const pages=[];
  const add=(name,fills,balloons,strokes)=>pages.push({name,lists:[group(fills),group(balloons,false),group(strokes)]});
  const box=(x,y,w,h)=>[[x,y],[x+w,y],[x+w,y+h],[x,y+h]];
  const points=[[-22.3,-1.7],[112.7,0.44],[37.25,70],[89,13.2],[29,41.25],[-3.14,83],[13,44]];
  const red=[233,40,18],green=[31,203,98];
  if(!stress){
    add("square",[{points:box(-1,4,125,132),header:72,stride:88,flags:0}],null,null);
    add("winding",[{points,flags:0x80,main:green},{points:box(20,19,70,23),main:red}],null,null);
    add("single",null,null,[{points:[[0.75,2.1]],flags:0}]);
    add("overlap",null,[
      {points:box(-15,-8,127,99),style:4,radius:5},
      {kind:0x111,points:[[15,81],[63,148],[38,70]],radius:16,style:1,main:red},
      {points:box(81,-32,145,115),radius:3,style:2,main:green,sub:[197,125,203]},
      {kind:0x311,points:[[154,58],[127,133],[78,60]],style:3,opacity:0.54}
    ],[{points:box(13,25,196,94),main:red,style:3,flags:0x1020}]);
    for(const header of[88,92,96])for(const style of[1,2,3,4,5,6,7,8]){
      const stride=[88,104,120][style%3];
      const flags=[0x80,0x20,0x40][style%3]|(style%2?0x1000:0);
      const rows=Array.from({length:5},(_,i)=>({points:points.map(([x,y])=>[x+i*29,y+i*7]),style,header,stride,radius:0.5+i*1.6,
        alternative:i%2===0,flags,main:i%2?red:green,opacity:i===2?0:0.6}));
      add("stroke "+header+"/"+style,null,null,rows);
    }
  }else{
    for(let k=0;k<stress;k++){
      const strokes=[];
      for(let j=0;j<90;j++){
        const remap=points.map(([x,y])=>[x+165*(j%10)+0.01*k,y+128*Math.floor(j/10)+0.5]);
        strokes.push({points:remap,opacity:0.64,main:j%2?red:green,radius:3+j%3,style:1+j%6,flags:j%7?0x40:0x80});
      }
      const balloons=Array.from({length:18},(_,j)=>({points:box((j%6)*275,350*Math.floor(j/6),215,315),style:4,flags:0x80,radius:6}));
      add("panels "+k,null,balloons,strokes);
    }
  }
  return {pages,styles,graphs};
}
function write(file,stress){
  const fs=require("node:fs"),{DatabaseSync}=require("node:sqlite");
  const {pages,styles,graphs}=vectors({stress});
  const db=new DatabaseSync(file);
  const long=n=>{const b=Buffer.alloc(8);b.writeBigUInt64BE(BigInt(n));return b;};
  const chunk=(tag,bytes)=>Buffer.concat([Buffer.from(tag),long(bytes.length),bytes]);
  const records=[];
  try{
    db.exec("CREATE TABLE Canvas(MainId,CanvasWidth,CanvasHeight,CanvasResolution,CanvasRootFolder);"+
      "CREATE TABLE Layer(MainId,LayerName,LayerType,LayerFolder,LayerNextIndex,LayerFirstChildIndex,VectorNormalFillIndex,VectorNormalBalloonIndex,VectorNormalStrokeIndex);"+
      "CREATE TABLE Offscreen(MainId,Attribute,BlockData);CREATE TABLE Mipmap(MainId,BaseMipmapInfo);CREATE TABLE MipmapInfo(MainId,Offscreen);"+
      "CREATE TABLE VectorObjectList(MainId,LayerId,VectorData);CREATE TABLE BrushStyle(MainId,SizeEffector,AntiAlias);"+
      "CREATE TABLE BrushEffectorGraphData(MainId,ControlNumber,ControlPoints);"+
      "INSERT INTO Canvas VALUES(1,2050,3000,350,1);INSERT INTO Layer VALUES(1,'Vecteurs',0,1,0,2,NULL,NULL,NULL)");
    const add=db.prepare("INSERT INTO Layer VALUES(?,?,12,0,?,0,?,?,?)");
    const save=db.prepare("INSERT INTO VectorObjectList VALUES(?,?,?)");
    for(const [id,{SizeEffector,AntiAlias}]of styles)db.prepare("INSERT INTO BrushStyle VALUES(?,?,?)").run(id,SizeEffector,AntiAlias);
    for(const [id,{ControlNumber,ControlPoints}]of graphs)db.prepare("INSERT INTO BrushEffectorGraphData VALUES(?,?,?)").run(id,ControlNumber,ControlPoints);
    pages.forEach(({name,lists},i)=>{
      const ids=lists.map(value=>{
        if(!value)return null;
        const id=records.length+1,ref=Buffer.from("vector"+id);
        save.run(id,i+2,ref);
        records.push(chunk("CHNKExta",Buffer.concat([long(ref.length),ref,long(value.length),value])));
        return id;
      });
      add.run(i+2,name,i+1===pages.length?0:i+3,...ids);
    });
  }finally{db.close();}
  return Buffer.concat([Buffer.from("CSFCHUNK"),Buffer.alloc(16),chunk("CHNKSQLi",fs.readFileSync(file)),...records]);
}
module.exports={vectors,write};
