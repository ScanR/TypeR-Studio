"use strict";
const fs=require("node:fs");
const word=value=>{ const x=Buffer.alloc(4);x.writeUInt32BE(value);return x; };
const short=value=>{const x=Buffer.alloc(2);x.writeUInt16BE(value);return x;};
const long=value=>{const x=Buffer.alloc(8);x.writeBigUInt64BE(BigInt(value));return x;};
const xmp=Buffer.from("<xmpmeta>ひらがな &amp; Français</xmpmeta>");
const resource=(id,b)=>Buffer.concat([Buffer.from("8BIM"),short(id),short(0),word(b.length),b,Buffer.alloc(b.length%2)]);
// A real merged section independent of TypeR's writer. Some PSBs have a
// completely sparse layers section, which must never fit into a JS File.
function sample(file,{w,h,mode=3,depth=8,pack=false,big=false,hidden=false,layers=0,metadata=xmp}) {
  const count=mode+1;
  const rsc=Buffer.concat([resource(1057,Buffer.from([0,0,0,1,hidden?0:1])),resource(1060,metadata)]);
  const header=Buffer.concat([Buffer.from("8BPS"),short(big?2:1),Buffer.alloc(6),short(count),word(h),word(w),short(depth),short(mode),
    word(0),word(rsc.length),rsc,big?long(layers):word(layers)]);
  const fd=fs.openSync(file,"w");
  try{
    fs.writeSync(fd,header);
    const rows=[],sizes=[];
    for (let c=0;c<count;c++){
      for(let y=0;y<h;y++) {
        const d=Buffer.alloc(w*depth/8);
        for(let x=0;x<w;x++){
          const clear=x<w*.1||x>w*.74||y<h*.14||y>h*.87;
          d[x*depth/8]=clear?255:c===3?223:(x*3+c*53+(y%3===0?0:105)+(x^y)%48)&255;
          if(depth===16)d[x*2+1]=x&255;
        }
        let row=d;
        if(pack){
          const pieces=[];
          for(let offset=0;offset<d.length;){
            const len=Math.min(128,d.length-offset);
            const view=d.subarray(offset,offset+len);
            if(len>1&&view.every(v=>v===view[0]))pieces.push(Buffer.from([257-len,view[0]]));
            else pieces.push(Buffer.from([len-1]),view);
            offset+=len;
          }
          row=Buffer.concat(pieces);
          sizes.push(big?word(row.length):short(row.length));
        }
        rows.push(row);
      }
    }
    const tail=Buffer.concat([short(+pack),...sizes,...rows]);
    fs.writeSync(fd,tail,0,tail.length,header.length+layers);
  }finally{fs.closeSync(fd);}
}

module.exports={sample,xmp};
// Independent layer records so the writer and the reader cannot both
// interpret the same wrong table. One color layer, with an optional mask.
function layered({w,h,mode=3,depth=8,compression:format=1,big=false,mask=false,alpha=true,flat=false}){
  const u64=big?long:word;
  const unit=depth/8;
  const mw=Math.ceil(w/2),mh=Math.ceil(h/3);
  const channel=(id,width,height)=>{
    const compression=typeof format==="function"?format(id):format;
    const data=Buffer.alloc(width*height*unit);
    for(let i=0;i<width*height;i++){
      const v=(flat?((i%width>>4)+(i/width>>3))*17:(i*59+Math.floor(i/width)*71)^(i>>>4))+(id+3)*11;
      if(unit===1)data[i]=v;
      else if(unit===2)data.writeUInt16BE((v*251+19)&65535,i*unit);
      else data.writeFloatBE((v&32767)/32767,i*unit);
    }
    let bytes=data;
    if(compression===1){
      const sizes=[],rows=[],counts=big?word:short;
      for(let y=0;y<height;y++){
        const raw=data.subarray(y*width*unit,(y+1)*width*unit),pieces=[];
        for(let i=0;i<raw.length;){
          let run=1;
          while(run<128&&raw[i+run]===raw[i])run++;
          if(run>=3){
            pieces.push(Buffer.from([257-run,raw[i]]));
            i+=run;
          }else{
            run=Math.min(128,raw.length-i);
            pieces.push(Buffer.from([run-1]),raw.subarray(i,i+run));i+=run;
          }
        }
        const packed=Buffer.concat(pieces);sizes.push(counts(packed.length));rows.push(packed);
      }
      bytes=Buffer.concat([...sizes,...rows]);
    }
    if(compression===3){
      const stride=width*unit;
      for(let y=0;y<height;y++){
        const line=data.subarray(y*stride,(y+1)*stride);
        if(unit===4){
          const copy=Buffer.from(line);
          for(let x=0;x<width;x++)for(let c=0;c<unit;c++)line[c*width+x]=copy[x*unit+c];
        }
        if(unit===2){
          for(let x=stride-2;x>=2;x-=2)line.writeUInt16BE((line.readUInt16BE(x)-line.readUInt16BE(x-2))&65535,x);
        }else for(let x=stride-1;x>0;x--)line[x]-=line[x-1];
      }
    }
    if(compression>=2)bytes=require("node:zlib").deflateSync(data);
    return {id,data:Buffer.concat([short(compression),bytes])};
  };
  const ids=[...(alpha?[-1]:[]),...(mode===1?[0]:[0,1,2]),...(mask?[-2]:[])];
  const channels=ids.map(id=>id===-2?channel(id,mw,mh):channel(id,w,h));
  const maskBytes=mask?Buffer.concat([word(20),word(2),word(4),word(mh+2),word(mw+4),Buffer.from([255,0,0,0])]):word(0);
  const extra=Buffer.concat([maskBytes,word(0),Buffer.from([3,73,110,107])]);
  const record=Buffer.concat([word(0),word(0),word(h),word(w),short(channels.length),
    ...channels.flatMap(c=>[short(c.id&65535),u64(c.data.length)]),
    Buffer.from("8BIMnorm"),Buffer.from([255,0,0,0]),word(extra.length),extra]);
  const layers=Buffer.concat([short(1),record,...channels.map(c=>c.data)]);
  const padding=layers.length%2;
  const section=Buffer.concat([u64(layers.length+padding),layers,Buffer.alloc(padding),word(0)]);
  const head=Buffer.concat([Buffer.from("8BPS"),short(big?2:1),Buffer.alloc(6),short(mode),word(h),word(w),short(depth),short(mode),word(0),word(0),u64(section.length)]);
  return Buffer.concat([head,section,short(0),Buffer.alloc(w*h*mode*unit)]);
}
module.exports.layered=layered;
