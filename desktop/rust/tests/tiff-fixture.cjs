"use strict";
const z=require("node:zlib");
// Independent classic TIFF writer for orientation, planar, tile, grayscale,
// palette, color, predictor and byte order combinations.
module.exports=function makeTiff({w=81,h=53,depth=8,photo=2,alpha=0,extra=false,planar=false,
  big=false,orientation=1,tiled=false,compression=8,predict=true,preview=false,step=16}={}){
  const u16=(b,v,o=0)=>big?b.writeUInt16BE(v&65535,o):b.writeUInt16LE(v&65535,o);
  const u32=(b,v,o=0)=>big?b.writeUInt32BE(v>>>0,o):b.writeUInt32LE(v>>>0,o);
  const colors=[1,1,3,1,0,4][photo],samples=colors+(alpha?1:0)+(extra?1:0);
  const tw=tiled?step:w,th=step,per=planar?1:samples;
  const blocks=[];
  const maximum=depth===16?65535:255;
  for(let plane=0;plane<(planar?samples:1);plane++){
    for(let top=0;top<h;top+=th)for(let left=0;left<w;left+=tw){
      const rows=tiled?th:Math.min(th,h-top),stride=Math.ceil(tw*per*depth/8);
      const data=Buffer.alloc(rows*stride);
      for(let y=0;y<rows;y++){
        const last=new Array(per).fill(0);
        for(let x=0;x<tw;x++){
          const a=x+left,b=y+top;
          if(depth===1){if(((a*19+b*57)>>2)&1)data[stride*y+(x>>3)]|=128>>(x%8);continue;}
          for(let c=0;c<per;c++){
            const channel=planar?plane:c;
            const coverage=(a*211+b*157+(a+b)*7)&maximum;
            let value=(a*183+b*151+channel*79+(a*b)%347)&maximum;
            if(alpha&&channel===colors)value=coverage;
            else if(alpha===1&&channel<colors)value=Math.round(value*coverage/maximum);
            const stored=predict?(value-last[c])&maximum:value;last[c]=value;
            const at=(x*per+c)*depth/8+stride*y;
            if(depth===16)u16(data,stored,at);else data[at]=stored;
          }
        }
      }
      if(compression===1)blocks.push(data);
      else if(compression===32773){
        const pieces=[];
        for(let i=0;i<data.length;i+=128){
          const bytes=data.subarray(i,i+128);pieces.push(Buffer.from([bytes.length-1]),bytes);
        }
        blocks.push(Buffer.concat(pieces));
      }else blocks.push(z.deflateSync(data));
    }
  }
  const first=preview?62:8;
  const starts=blocks.map(()=>0);
  const tags=[[256,4,[w]],[257,4,[h]],[258,3,new Array(samples).fill(depth)],[259,3,[compression]],
    [262,3,[photo]],[274,3,[orientation]],[277,3,[samples]],[282,5,[[600,2]]],[283,5,[[1200,2]]],
    [284,3,[planar?2:1]],[296,3,[3]],[317,3,[predict&&depth!==1?2:1]],
    [tiled?324:273,4,starts],[tiled?325:279,4,blocks.map(b=>b.length)]];
  if(tiled)tags.push([322,4,[tw]],[323,4,[th]]);else tags.push([278,4,[th]]);
  if(alpha||extra)tags.push([338,3,[alpha,...(alpha&&extra?[0]:[])]]);
  if(photo===3)tags.push([320,3,Array.from({length:768},(_,i)=>(i*713+8)&65535)]);
  tags.sort((a,b)=>a[0]-b[0]);
  const head=Buffer.alloc(first+6+tags.length*12);
  head.write(big?"MM":"II");u16(head,42,2);u32(head,8,4);
  if(preview){
    u16(head,4,8);
    for(const [i,[tag,v]]of [[254,1],[256,11],[257,9],[262,1]].entries()){
      const at=10+12*i;u16(head,tag,at);u16(head,3,at+2);u32(head,1,at+4);u16(head,v,at+8);
    }
    u32(head,first,58);
  }
  u16(head,tags.length,first);
  let at=head.length;
  for(const [,type,vals]of tags){const bytes=vals.length*(type===5?8:type===4?4:2);if(bytes>4)at+=bytes;}
  blocks.forEach((v,i)=>{starts[i]=at;at+=v.length;});
  let pos=head.length;const fields=[];
  tags.forEach(([tag,type,vals],i)=>{
    const at=first+2+12*i,unit=type===5?8:type===4?4:2;
    u16(head,tag,at);u16(head,type,at+2);u32(head,vals.length,at+4);
    const bytes=Buffer.alloc(unit*vals.length);
    vals.forEach((v,j)=>{
      const p=unit*j;
      if(type===5){u32(bytes,v[0],p);u32(bytes,v[1],p+4);}
      else if(type===4)u32(bytes,v,p);else u16(bytes,v,p);
    });
    if(bytes.length<=4)bytes.copy(head,at+8);
    else{u32(head,pos,at+8);pos+=bytes.length;fields.push(bytes);}
  });
  return Buffer.concat([head,...fields,...blocks]);
};
