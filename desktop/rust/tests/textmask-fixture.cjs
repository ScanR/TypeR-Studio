"use strict";
module.exports=function pageOf(w,h,mode="print",seed=83){
  const n=w*h;
  const data=new Uint8ClampedArray(n*4);
  const detected=new Uint8Array(n),selection=new Uint8Array(n);
  const blocks=[];
  const rand=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)>>>24);
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const i=y*w+x;
    const c=mode==="noise"?rand():mode==="screen"&&x%6<2&&y%6<2?21:mode==="gray"?190:255;
    data[4*i]=c;data[4*i+1]=mode==="noise"?rand():c;data[4*i+2]=mode==="noise"?rand():c;data[4*i+3]=255;
    if(mode==="noise"&&rand()<8)detected[i]=1;
    selection[i]=+(rand()>=20&&x>=3&&y>=1&&y%29!==6);
  }
  const rectangle=(x,y,width,height,gray,bit)=>{
    for(let b=Math.max(0,y);b<Math.min(h,y+height);b++)for(let a=Math.max(0,x);a<Math.min(w,x+width);a++){
      const i=b*w+a;
      data[4*i]=data[4*i+1]=data[4*i+2]=gray;
      if(bit!=null)detected[i]=bit;
    }
  };
  if(mode!=="noise"){
    for(let y=136;y<h;y+=237)for(let x=36;x<w;x+=213){
      const kind=blocks.length%3;
      const left=x,top=y,right=Math.min(x+153,w),bottom=Math.min(y+82,h);
      rectangle(left-9,top-12,170,103,10);
      rectangle(left-7,top-10,166,99,kind===0?255:37);
      for(let j=0;j<3;j++)for(let k=0;k<8;k++){
        if(kind!==0){
          rectangle(x+5+k*17,y+3+j*25,16,24,189);
          rectangle(x+6+k*17,y+4+j*25,14,22,233);
        }
        rectangle(x+9+k*17,y+7+j*25,3,14,14,1);
        rectangle(x+12+k*17,y+6+j*25,5,4,14,1);
      }
      const specific=new Uint8Array((right-left)*(bottom-top));
      for(let b=top;b<bottom;b++)specific.set(detected.subarray(b*w+left,b*w+right),(b-top)*(right-left));
      blocks.push({left,top,right,bottom,type:kind,mask:specific});
    }
    for(let i=0;i<5;i++){
      rectangle(11+i*12,24,5,5,17);
      rectangle(128,11+i*10,4,4,3);
      rectangle(31+i*12,68+i%2,5,5,18);
    }
    rectangle(32,73,3,6,6);
    for(let i=0;i<13;i++)rectangle(172+9*i,31,4,4,0);
  }
  if(!blocks.length)blocks.push({left:0,top:0,right:w,bottom:h,type:0,mask:detected.slice()});
  return {page:{data,width:w,height:h},detected,blocks,scope:{left:11,top:22,width:w,height:h,mask:selection}};
};
