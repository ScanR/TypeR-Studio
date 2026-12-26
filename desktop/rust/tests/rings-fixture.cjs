"use strict";
module.exports=function ringFixture({w,h,kind="comic",seed=99}){
  const mask=new Uint8Array(w*h);
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    let on;
    switch(kind){
      case "dots":on=(x%9-4)**2+(y%9-4)**2<=7;break;
      case "ladder":on=(y%3!==0||x===2)&&x%37!==0;break;
      case "saddle":on=(Math.floor(x/4)+Math.floor(y/5))%2;break;
      case "cross":on=x===y||x+y===w-1||x===y+1||x+y===w;break;
      case "star": {
        const a=x-w/2,b=y-h/2,theta=Math.atan2(a,b);
        on=Math.hypot(a,b)<(.31+.117*Math.cos(88*theta))*Math.min(w,h);
        break;
      }
      case "noise":seed=Math.imul(seed,1664525)+1013904223>>>0;on=(seed>>>24)<141;break;
      case "full":on=1;break;
      case "empty":on=0;break;
      default:{
        const a=x%191-90,b=y%149-68;
        const r2=a*a*.63+b*b;
        on=r2<60*60&&(r2>54*54||r2<48*48&&(b%17>11||(x%17>=8||y%23<=12)));
        if(y%149>92&&a>0&&a<31&&y%149<135+a*.32)on=1;
      }
    }
    mask[y*w+x]=on?1:0;
  }
  return mask;
};
