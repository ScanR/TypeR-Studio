"use strict";
const assert=require("node:assert/strict"),test=require("node:test");
const fs=require("node:fs"),path=require("node:path");
const {launch,workspace}=require("./driver.cjs");
test("Photoshop action operands use the current document",async t=>{
  const work=workspace(),root=path.join(work.profile,"fixtures");
  fs.mkdirSync(root,{recursive:true});
  const code=fs.readFileSync(path.resolve(__dirname,"../../../web/actions.js"),"utf8");
  fs.writeFileSync(path.join(root,"actions.js"),code.replace("window.TypeRActions = {",
    "window.TypeRActions = { actionSize, actionRect, actionTransform, colorOf, pixels, points, filterPlan,"));
  const app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  await t.test("native operands match the web reader in every colour, unit and command",async t=>{
    const report=await app.evaluate(async()=>{
      const PS=TypeRPhotoshop,{ops}=PS,D=TypeRDesktop,A=TypeRActions,ATN=TypeRATN;
      await D.layoutReady;
      const keys=["actionGeometry","actionLength","actionColour","actionFilter"];
      const hooks=Object.fromEntries(keys.map(k=>[k,D[k]]));
      const hits={};
      const enabled=Object.fromEntries(keys.map(k=>[k,(...args)=>{
        hits[k]=(hits[k]||0)+1;
        const result=hooks[k](...args);
        if(result===undefined)throw Error(k+" rejected an operand");
        return result;
      }]));
      const off=Object.fromEntries(keys.map(k=>[k,null]));
      const counts={},failures=[];
      const check=(name,read)=>{
        Object.assign(D,off);
        const before=read();
        Object.assign(D,enabled);
        const now=read();
        counts[name]=(counts[name]||0)+1;
        const equal=(x,y)=>x===y||(typeof x==="number"&&typeof y==="number"&&Number.isNaN(x)&&Number.isNaN(y))||
          !!(x&&y&&typeof x==="object"&&Object.keys(x).length===Object.keys(y).length&&Object.keys(x).every(k=>equal(x[k],y[k])));
        if(!equal(before,now)&&failures.length<4)failures.push({name,before,now});
      };
      const doc=ops.newDocument({name:"Units.psd",width:65,height:80,resolution:178.25,background:"#ffffff"});
      let seed=81243;
      const next=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296);
      const n=(scale=100)=>next()*scale*1.6-scale*.2;
      const tags=["#Pxl","#Rlt","#Pnt","#Mlm","#Prc","#Ang"];
      const unit=i=>ATN.unit(tags[i%tags.length],n());
      for(let i=0;i<720;i++){
        const page={width:1+Math.floor(next()*35000),height:1+Math.floor(next()*25000),resolution:[72,96,144,167.5,300,600,1200][i%7]};
        const w=i%4?unit(i):undefined,h=i%3?unit(i+1):undefined;
        const sample=unit(i);
        check("pixels",()=>A.pixels(sample,page.width,page));
        check("points",()=>A.points(sample));
        const values={Wdth:w,Hght:h,Rslt:i%2?ATN.unit("#Rsl",n(240)+60):undefined,
          CnsP:!!(i&2),Rltv:!!(i&4),Intr:i%5?ATN.bool(true):undefined};
        const d=ATN.obj("ImgS",values);
        const fit=ATN.obj("ImgS",{width:unit(i+3),height:unit(i),limit:ATN.bool(!!(i&1))});
        check("image",()=>A.actionSize("image",d,page));
        check("fit",()=>A.actionSize("fit",fit,page));
        check("canvas",()=>A.actionSize("canvas",d,page));
        const move=ATN.obj("Trnf",{...values,angle:ATN.num(n(360)),Skew:ATN.obj("Pnt ",{Hrzn:unit(i),Vrtc:unit(i+1)}),
          Ofst:i%6?ATN.obj("Ofst",{Hrzn:w,Vrtc:h}):undefined});
        for(const placing of [true,false])check("transform",()=>A.actionTransform(move,page,placing));
        const box=ATN.obj("Rctn",{Left:ATN.unit("#Pxl",i%2?-.5:-1.5),"Top ":unit(i),Rght:unit(i+1),Btom:unit(i+2)});
        for(const crop of [true,false])check("sides",()=>A.actionRect(box,page,crop));
        const num=(scale=100)=>ATN.num(n(scale));
        for(const [id,entries]of [
          ["RGBC",{"Rd  ":num(255),"Grn ":num(255),"Bl  ":num(255)}],
          ["RGBC",{redFloat:num(1),greenFloat:num(1),blueFloat:num(1)}],
          ["Grsc",{"Gry ":num()}],["HSBC",{"H   ":num(360),Strt:num(),Brgh:num()}],
          ["CMYC",{"Cyn ":num(),Mgnt:num(),"Ylw ":num(),Blck:num()}],["Lab ",{}]
        ]){
          const colour=ATN.obj(id,entries);
          if(i%2)colour.type="GlbO";
          check("colours",()=>A.colorOf(colour));
        }
      }
      for(const mode of ["dust","median","noise","sharp"])for(const r of [0,.1,1,1.1,14,32,33,99,100,101])
      for(const s of [-1,0,1,44,100,101,500,501])for(const thr of [-1,0,255,256])for(const dist of ["Unfr","Gsn "]){
        const item={descriptor:ATN.obj("Fltr",{"Rds ":ATN.unit("px",r),Amnt:ATN.num(s),Thsh:ATN.int(thr),Dstr:{type:"enum",value:dist}})};
        check("filters",()=>!!A.filterPlan(item,mode));
      }
      Object.assign(D,hooks);
      ops.closeDoc(doc);
      return {counts,hits,failures};
    },null,60000);
    t.diagnostic(JSON.stringify(report));
    assert.deepEqual(report.failures,[]);
    assert.deepEqual(report.counts,{pixels:720,points:720,image:720,fit:720,canvas:720,transform:1440,sides:1440,colours:4320,filters:2560});
    assert.equal(report.hits.actionGeometry,5040);
    assert.equal(report.hits.actionFilter,2560);
    assert.equal(report.hits.actionColour,4320);
    assert.ok(report.hits.actionLength>=1440);
  });
  await t.test("an ATN file changes resolution before selecting and resizing in other units",async t=>{
    const result=await app.evaluate(async()=>{
      const {ops}=TypeRPhotoshop,D=TypeRDesktop,A=TypeRActions,ATN=TypeRATN,M=ATN.make;
      const a=ATN.action("Resolution",[
        M.imageSize({resolution:144}),
        M.imageSize({width:36,unit:"#Pnt"}),
        M.canvasSize({width:5,height:-1,unit:"#Mlm",relative:true}),
        M.selectRect({left:11,top:21,right:35,bottom:39}),M.fill({color:{red:151,green:77,blue:200}}),M.deselect()
      ]);
      const [set]=A.loadBytes(ATN.write(ATN.file("Dynamic",[a])),"Dynamic.atn");
      const geometry=D.actionGeometry,output=[];
      for(const native of [false,true]){
        const reads=[];
        D.actionGeometry=native?(kind,d,page,atn)=>{
          reads.push([kind,page.width,page.height,page.resolution]);
          return geometry(kind,d,page,atn);
        }:null;
        const doc=ops.newDocument({name:"Scale.psd",width:100,height:150,resolution:72,background:"#ffffff"});
        ops.newLayer("Base");
        const done=await A.playForBatch(set.actions[0],doc);
        const snapshot=()=>{
          const c=TypeRPhotoshop.newCanvas(doc.width,doc.height).getContext("2d");
          TypeRPhotoshop.paintDoc(doc,c);
          return [doc.width,doc.height,doc.resolution,doc.historyIndex,...c.getImageData(20,25,1,1).data];
        };
        const after=snapshot();
        ops.undo();const before=snapshot();ops.redo();const redo=snapshot();
        ops.closeDoc(doc);
        output.push({done,reads,after,redo,before});
      }
      D.actionGeometry=geometry;
      return output;
    });
    t.diagnostic(JSON.stringify(result));
    const [old,now]=result;
    assert.equal(now.done.error,null);
    assert.equal(now.done.summary.played,6);
    assert.deepEqual(now.reads,[["image",100,150,72],["image",200,300,144],["canvas",72,108,144],["select",100,102,144]]);
    assert.deepEqual({...now,reads:[]},old);
    assert.deepEqual(now.after,now.redo);
    assert.deepEqual(now.before.slice(0,4),[100,150,72,1]);
    assert.deepEqual(now.after,[100,102,144,2,151,77,200,255]);
  });
  assert.deepEqual(app.problems,[]);
});
