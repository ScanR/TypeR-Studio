"use strict";
module.exports=function recipe(S,kind,text,i){
  const curves=["flat","grow","shrink","peak"];
  const points=kind!=="free"?null:Array.from({length:i===3?2:i===4?3000:65},(_,j)=>{
    if(i===3)return [100,100];
    const x=i===4?j/48:j;
    return [12*(x-32)+Math.cos(x)*3,74*Math.sin(x/5)+2*x];
  });
  const r=S.normal({
    angle:-56.25+i*21.35,scale:0.31+i/5,origin:[907.3,684.75],size:45+i*6.37,spacing:i===2?-120:6-i*8,
    path:{kind,bend:i===2?0:i%2?54:-31,amp:43,waves:1.75,step:-24,length:i===1?700:i===3?3:0,points},
    curve:{kind:curves[i%4],amount:96+i*6,peak:4},seed:9511*i-907,
    perspective:-50+i*29,bulge:i*-25,turn:i*10.15,follow:i%3!==0,
    source:i%3===0?null:{at:[36.8,107.1],amount:60+i*21,radial:i*19},
    chaos:i===1?0:170,zigzag:18.75,slant:-11,noPunctuation:i===4,
    jitter:{size:39,stretch:28,rotate:30,shift:33.7,skew:13,warp:67},
  });
  S.relink(r,text);
  if(r.letters[1])r.letters[1].o={dx:0.41,dy:-60,rot:30.3,sx:1.52,scale:1.24,color:{red:1,green:2,blue:3}};
  if(r.letters[2])r.letters[2].lock={x:22.3,y:-18,rot:15,sx:0.71,sy:1.45,skew:3.47,size:49};
  if(r.letters[3])r.letters[3].shape={n:4,p:Array.from({length:16},(_,j)=>[j*0.01,-j*0.002])};
  if(r.letters[5])r.letters[5].lock={x:0,y:0,font:r.font,color:{red:40,green:5,blue:0}};
  return r;
};
