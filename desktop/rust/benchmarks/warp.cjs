"use strict";
// During a drag Studio evaluates the grid including overscan, then chooses
// the sampling density from the longest edge. No font rasterization here.
module.exports=async function warp(){
  const TW=TypeRTextWarp;
  const box={left:-322.41,top:17.2,width:514.31,height:124.01};
  const pad=17,x0=box.left-pad,y0=box.top-pad,w=box.width+2*pad,h=box.height+2*pad;
  const cols=96,rows=Math.ceil(h/5);
  const frames=TW.STYLES.length*8,length=2*(rows+1)*(cols+1);
  const result=new Int32Array(frames*(length+1));
  let elapsed=0;
  for(let i=0;i<frames;i++){
    const warp={style:TW.STYLES[i%TW.STYLES.length],rotate:i%2?"vertical":"horizontal",bend:-55.5+i*.9,horizontal:i%47-23,vertical:i%29-14};
    const start=performance.now();
    const map=TW.mapOf(warp,box);
    let mesh,stretch=1;
    if(map.grid){
      ({mesh,stretch}=map.grid(x0,y0,w,h,cols,rows));
    }else{
      mesh=new Float64Array(length);
      let at=0;
      for(let y=0;y<=rows;y++)for(let x=0;x<=cols;x++){
        const point=map(x0+w*x/cols,y0+h*y/rows);
        mesh[at++]=point[0];mesh[at++]=point[1];
      }
      for(let y=0;y<=rows;y++)for(let x=0;x<=cols;x++){
        const k=2*(y*(cols+1)+x);
        if(x<cols)stretch=Math.max(stretch,Math.hypot(mesh[k+2]-mesh[k],mesh[k+3]-mesh[k+1])/(w/cols));
        if(y<rows)stretch=Math.max(stretch,Math.hypot(mesh[k+2*(cols+1)]-mesh[k],mesh[k+2*(cols+1)+1]-mesh[k+1])/(h/rows));
      }
    }
    elapsed+=performance.now()-start;
    const base=i*(length+1);
    result[base]=Math.round(stretch*1e4);
    for(let k=0;k<length;k++)result[base+1+k]=Math.round(mesh[k]*1e4);
  }
  const bytes=new Uint8Array(await crypto.subtle.digest("SHA-256",result));
  return {ms:elapsed,points:frames*length/2,hash:Array.from(bytes,v=>v.toString(16).padStart(2,"0")).join("")};
};
