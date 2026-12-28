"use strict";
const path=require("node:path"),fs=require("node:fs");
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
const recipe=require("./sfx-fixture.cjs");
test("Reflow and placement of SFX letters",async t=>{
  const work=workspace(),dir=path.join(work.profile,"fixtures");
  fs.mkdirSync(dir,{recursive:true});
  const source=fs.readFileSync(path.resolve(__dirname,"../../../web/sfx.js"),"utf8");
  fs.writeFileSync(path.join(dir,"sfx.js"),source.replace("    startingLook:", "    axisOf, simplify, laidLayers, readRecipe:settled,\n    startingLook:"));
  const app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  assert.ok(await app.evaluate(()=>TypeRDesktop.rasterReady));
  await app.evaluate("window.sfxRecipe="+recipe+";true");
  await app.evaluate(()=>{
    const PS=TypeRPhotoshop;
    const doc=PS.ops.addDoc({name:"Letters",path:"new://sfx",width:1120,height:1536,resolution:203,layers:[]});
    if(PS.app.doc!==doc)throw Error("Not the active document");
    window.checkSfx=(method,args)=>{
      const s=TypeRSFX,native=TypeRDesktop.sfx,api=native[method];
      let times=0;
      const run=()=>{
        if(method==="layout")return s.layoutOf(window.sfxRecipe(s,...args));
        if(method==="settle"){
          const r=window.sfxRecipe(s,"arc",args==="one"?"B":"BOOOM!!",2);
          const fresh={name:"SFX",id:909,kind:"group",visible:true};
          const layers=s.laidLayers(doc,fresh,r,[]);
          const group=layers.find(l=>l.id===909),word=layers.filter(l=>l.sfxPart?.role==="letter");
          for(let k=0;k<word.length;k++){
            const layer=word[k],lt=layer.params.layerText,point=lt.textClickPoint;
            const style=lt.textStyleRange[0].textStyle;
            if(args==="some"&&k===1||args==="lock"&&layer.sfxPart.key===3){
              point.horizontal+=2.4;point.vertical-=2.7;
              style.horizontalScale=127;
            }
            if(args==="translate"||args==="one"||args==="stripped"){
              point.horizontal+=2.5;point.vertical-=5;
            }
            if(args==="color"||args==="choice"&&k===3)style.color={red:121,green:46,blue:94};
            if(args==="stripped")delete layer.sfxPart;
            if(args==="retype"&&k===1)lt.textKey="A";
            if(args==="delete"&&k===1)layers.splice(layers.indexOf(layer),1);
            if(args==="tilt"){
              const a=point.horizontal*doc.width/100,b=point.vertical*doc.height/100;
              point.horizontal=(doc.width-b)/doc.width*100;
              point.vertical=a/doc.height*100;
              const [m,n,o,p]=layer.spin||[1,0,0,1];
              layer.rotated=true;layer.spin=[-n,m,-p,o];
            }
          }
          return s.readRecipe({...doc,state:{...doc.state,layers}},group).recipe;
        }
        if(method==="relink"){
          const r=s.normal({});const series=[];
          for(const text of args){
            s.relink(r,text);
            for(const l of r.letters)if(l.key%3===0&&!l.lock)l.lock={x:l.key*2,y:-l.key};
            series.push(JSON.parse(JSON.stringify(r.letters)));
          }
          return {series,text:r.text,next:r.next};
        }
        let v=Array.from({length:args.count},(_,i)=>args.kind==="point"?[73,41]:args.kind==="vertical"?[43,17+i*4]:
          [80+Math.cos(i*.02)*37+i*0.28,27+Math.sin(i*.02)*41-i*0.16]);
        if(method==="simplify")return s.simplify(v,args.tolerance);
        return s.axisOf({rings:[v.slice(0,20),[],v.slice(20)]});
      };
      try{
        TypeRDesktop.sfx=null;
        const reference=run();
        TypeRDesktop.sfx=native;
        native[method]=(...arg)=>{
          const got=api(...arg);
          if(got!=null)times++;
          return got;
        };
        const actual=run();
        const check=(a,b,key)=>{
          if(typeof a==="number"&&typeof b==="number"&&Number.isFinite(a)&&Math.abs(a-b)<1e-10)return;
          if(a===b)return;
          if(!a||!b||typeof a!=="object"||typeof b!=="object"||Object.keys(a).sort().join()!==Object.keys(b).sort().join())
            throw Error(key+" "+JSON.stringify(a)?.slice(0,90)+" vs "+JSON.stringify(b)?.slice(0,90));
          for(const k of Object.keys(a))check(a[k],b[k],key+"."+k);
        };
        check(actual,reference,method);
        return times;
      }finally{native[method]=api;TypeRDesktop.sfx=native;}
    };
  });
  const check=(method,args,title)=>t.test(title||method+" "+JSON.stringify(args),async()=>{
    assert.ok(await app.evaluate(([method,args])=>checkSfx(method,args),[method,args])>0,"Rust did not process the case");
  });
  const words=["BOOOOOM !","ばっ ばっ…","الطريقُ!","", "בום !!!", "PȘШ🎶e\u0301?","A","B".repeat(75),"zip,\tZAAP!"];
  for(const path of ["line","arc","wave","free","circle","vertical","stairs"]){
    for(let i=0;i<words.length;i++)await check("layout",[path,words[i],i],path+" case "+i);
  }
  await t.test("Hand-drawn paths remain private and match imported recipe normalization",async()=>{
    assert.deepEqual(await app.evaluate(()=>{
      const S=TypeRSFX,engine=TypeRDesktop.sfx;
      const r=window.sfxRecipe(S,"free","A\u0651بب A\u200dA",2);
      const first=JSON.stringify(S.layoutOf(r)),tip=r.path.points[0][0];
      const next=S.normal(r);
      next.path.points[0][0]+=470;
      if(r.path.points[0][0]!==tip||first!==JSON.stringify(S.layoutOf(r)))throw Error("Path changed outside the editor");
      if(first===JSON.stringify(S.layoutOf(next)))throw Error("Stale path");
      const samples=[[[0,-0],[.5,2.7]],[[NaN,Infinity]],[[1,2,3]],[[null,1]],[,[0,1]],[[1,"2"]]];
      const rs=samples.map(points=>S.normal({path:{kind:"free",points}}).path.points);
      if(Object.is(rs[0][0][1],-0))throw Error("Unnormalized -0");
      return rs;
    }),[[[0,0],[.5,2.7]],[[null,null]],[[1,2,3]],[[null,1]],[null,[0,1]],[[1,"2"]]]);
  });
  await check("layout",["wave","A\u0651بب A\u200dA لا!!!",2],"Joined and separate letters in one word");
  for(const edit of [
    ["BOM","BOOM","BAAM","BAM","BOOM","VOOM","VROOM"],
    ["NO","ON","NO","O","NNNN","NN"],
    ["Z".repeat(84),"Z".repeat(48)+"F","y".repeat(63),""],
    ["مَرحبًا","مرحباً","مرحبًا","مَرْحَباً بِكُمْ"],
    ["切る","切った","カット","か\u3099","\u200dかが","e\u0301e\u0301"],
    ["a b","a b!","A  !","A !","a!","abc","zbx","ABC  TAB\tEND"],
  ])await check("relink",edit);
  for(const kind of ["unchanged","some","lock","one","translate","tilt","color","choice","retype","stripped","delete"]){
    await check("settle",kind);
  }
  for(const method of ["simplify","axis"]){
    for(const kind of ["line","vertical","point"]){
      for(const count of [3,65,9011])await check(method,{kind,count,tolerance:count===3?0:2.56});
    }
  }
  assert.deepEqual(app.problems,[]);
});
