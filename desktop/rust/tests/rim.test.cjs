"use strict";
// A large layer is turned by WebKit and only its sides are computed. Every
// pixel must stay within the rounding of the kernel, also once the page has
// been displayed, when WebKit could switch to another filter.
const {launch,workspace}=require("./driver.cjs");
const test=require("node:test"),assert=require("node:assert/strict");
const cases=[
  [.182,1,1,0],[.004,1,1,0],[1.2,.6,.6,0],[-.7,.65,.9,0],[2.5,.8,.8,.3],[0,1,1,.2],[-3,.97,.97,-.4],
  [.3,.9,.9,0,[40,3,1100,1500]],[.05,.5,.5,0]
];
const setup=async()=>{
  const PS=TypeRPhotoshop,D=TypeRDesktop;
  await D.rasterReady;
  const api=new WebAssembly.Instance(await WebAssembly.compile(await __typerTestCall("raster",{})),{math:Math}).exports;
  const bytes=(at,n)=>new Uint8Array(api.memory.buffer,at,n);
  // The largest distance to the kernel, in associated colours.
  window.distance=(from,got,[sx,sy,w,h],m,fill)=>{
    const {width,height}=got,n=from.width*from.height;
    const src=api.plane(0,n),dst=api.plane(1,width*height);
    if(fill==="scale"){
      bytes(src,4*n).set(from.getContext("2d").getImageData(0,0,from.width,from.height).data);
      if(!api.scale_pixels(from.width,from.height,width,height,0,0,width,height))throw Error("Refused");
    }else{
      bytes(src,4*n).set(from.getContext("2d").getImageData(0,0,from.width,from.height).data);
      if(!api.transform_pixels(from.width,from.height,width,height,sx,sy,w,h,...m,fill==="#fff"?2:fill==="#000"?1:0))throw Error("Refused");
    }
    const exact=bytes(dst,4*width*height),data=got.getContext("2d").getImageData(0,0,width,height).data;
    let most=0,far=0;
    for(let i=0;i<data.length;i+=4){
      const a=data[i+3],b=exact[i+3];
      let d=Math.abs(a-b);
      for(let k=0;k<3;k++)d=Math.max(d,Math.abs(data[i+k]*a-exact[i+k]*b)/255);
      if(d>most)most=d;
      if(d>1.01)far++;
    }
    return [most,far/(width*height)];
  };
  window.page=(w,h,alpha,cpu)=>{
    const canvas=cpu?PS.pixelCanvas(w,h):PS.newCanvas(w,h),ctx=canvas.getContext("2d");
    const image=ctx.createImageData(w,h),words=new Uint32Array(image.data.buffer);
    let seed=9;
    for(let i=0;i<words.length;i++){
      seed=(Math.imul(seed,1664525)+1013904223)>>>0;
      words[i]=alpha?seed:seed|0xff000000;
    }
    ctx.putImageData(image,0,0);
    return canvas;
  };
  window.shown=async bitmap=>{
    const layer={id:PS.newId(),kind:"raster",name:"Scan",visible:true,opacity:1,blend:"normal",isBackground:false,bitmap,dx:0,dy:0};
    const doc=PS.ops.addDoc({name:"Scan",path:"new://"+layer.id,width:bitmap.width,height:bitmap.height,resolution:72,layers:[layer]});
    await new Promise(resolve=>requestAnimationFrame(()=>setTimeout(resolve,700)));
    return doc;
  };
};
test("Turned layers and reduced pages keep the kernel's pixels",{skip:process.platform!=="darwin"},async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  await app.evaluate(setup);
  for(const [alpha,cpu]of [[false,false],[true,false],[false,true],[true,true]]){
    const rows=await app.evaluate(async({cases,alpha,cpu})=>{
      const PS=TypeRPhotoshop,D=TypeRDesktop,bitmap=page(1300,1840,alpha,cpu),doc=await shown(bitmap),rows=[];
      let bands=0,sheet=0;
      const get=CanvasRenderingContext2D.prototype.getImageData;
      const gpu=WebGL2RenderingContext.prototype,draw=gpu.drawArrays;
      for(const [angle,sx,sy,shear,box=[0,0,1300,1840]]of cases)for(const fill of [undefined,"#fff","#000"]){
        const cos=Math.cos(angle),sin=Math.sin(angle),[x,y,w,h]=box;
        const m=[cos*sx,sin*sx,(-sin+shear*cos)*sy,(cos+shear*sin)*sy];
        const xs=[0,w*m[0],h*m[2],w*m[0]+h*m[2]],ys=[0,w*m[1],h*m[3],w*m[1]+h*m[3]];
        const left=Math.floor(Math.min(...xs)),top=Math.floor(Math.min(...ys));
        const out=PS.newCanvas(Math.ceil(Math.max(...xs))-left,Math.ceil(Math.max(...ys))-top);
        bands=sheet=0;
        gpu.drawArrays=function(...args){
          sheet=Math.max(sheet,this.canvas.width*this.canvas.height);
          return draw.apply(this,args);
        };
        CanvasRenderingContext2D.prototype.getImageData=function(a,b,c,d){bands+=c*d;return get.apply(this,arguments);};
        try{
          if(!D.transformPicture(bitmap,out,x,y,0,0,w,h,[...m,-left-m[0]*x-m[2]*y,-top-m[1]*x-m[3]*y],fill))throw Error("Refused");
        }finally{CanvasRenderingContext2D.prototype.getImageData=get;gpu.drawArrays=draw;}
        rows.push([...distance(bitmap,out,box,[...m,-left,-top],fill),bands,sheet/(out.width*out.height)]);
        out.width=0;
      }
      PS.ops.closeDoc(doc);
      return rows;
    },{cases,alpha,cpu},90000);
    assert.equal(rows.length,27);
    for(const [i,[most,far,read,area]]of rows.entries()){
      const name=JSON.stringify({alpha,cpu,case:cases[Math.floor(i/3)],fill:i%3,most,far,read,area});
      if(i<3)assert.ok(area>0&&area<.5,"Oversized or missing edge surface "+name);
      assert.ok(most<=3.01,name);
      assert.ok(far<=(alpha&&i%3===0?.6:.01),name);
      assert.ok(read<200000,"The whole page was read back "+name);
    }
    t.diagnostic(JSON.stringify({alpha,cpu,most:Math.max(...rows.map(r=>r[0])),far:Math.max(...rows.map(r=>r[1]))}));
  }
  const sizes=await app.evaluate(async()=>{
    const PS=TypeRPhotoshop,D=TypeRDesktop,out=[];
    for(const alpha of [false,true])for(const cpu of [false,true]){
      const bitmap=page(1500,2100,alpha,cpu),doc=await shown(bitmap);
      for(const [w,h]of [[750,1050],[1155,1617],[300,420],[1499,2099],[1500,700],[1800,900]]){
        const to=PS.newCanvas(w,h);
        if(!D.scalePicture(bitmap,to,0,0,w,h))throw Error("Refused");
        out.push([alpha,cpu,w,h,...distance(bitmap,to,[],[],"scale")]);
        to.width=0;
      }
      PS.ops.closeDoc(doc);
    }
    return out;
  },null,90000);
  for(const row of sizes)assert.ok(row[4]<=(row[0]?3.01:2.01)&&row[5]<(row[0]?.6:.00002),JSON.stringify(row));
  assert.deepEqual(app.problems,[]);
});
