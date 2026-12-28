"use strict";
const path=require("node:path"),test=require("node:test");
const assert=require("node:assert/strict");
const {launch,workspace}=require("./driver.cjs");
function art(){
  const {PNG}=require(path.resolve(path.dirname(require.resolve("playwright-core/package.json")),"lib/utilsBundle.js"));
  const png=new PNG({width:347,height:821});
  for(let i=0;i<png.data.length;i++)png.data[i]=i%4===3?255:(i*17+(i>>>8))&255;
  return PNG.sync.write(png).toString("base64");
}

async function emit({count,n,art}){
  const PS=TypeRPhotoshop,ops=PS.ops,api=TypeRDesktop,ID=TypeRInDesign;
  const original=api.exportLayout;
  const input=[],styles=["WildjessNormal","WildjessBold","WildjessItalic","Bangers-Regular"];
  const image=Uint8Array.from(atob(art),b=>b.charCodeAt(0));
  const results={};
  try{
    await TypeRFonts.ready(styles);
    Object.assign(PS.app.textDefaults,{font:styles[0],family:"Wildjess",style:"Normal",size:17.125});
    for(let i=0;i<count;i++){
      const doc=ops.newDocument({name:"Été & soirée "+i+".png",width:347,height:821,resolution:[72,168,300,224.75][i%4]});
      input.push({doc,picture:i%2?null:image});
      for(let j=0;j<n;j++){
        const samples=["Bingo ! Ça a marché.\rSacré réveil !","« 今 12 !? »\rA 99 ?","Grr…\r\r7/12/33",'"AB < > & β café"',"Un mot très long\r!?\r\r","🍿 很好！𠮷 12","AAAAA","A\tB"];
        const text=samples[(i*n+j)%samples.length];
        const id=ops.newText(170,54+j*32,text,j%3===0?null:{width:154,height:97,verticalAlign:j%4?"center":"top",autoHeight:j%3===2},j%2?"vertical":"horizontal");
        ops.setTextStyle([id],{fontPostScriptName:styles[(j+i)%4],tracking:12.5-2*j,
          underline:j%3?"underlineOff":"underlineOnLeftInVertical",strikethrough:j%4?"strikethroughOff":"xHeightStrikethroughOn",
          baselineShift:-.5,syntheticBold:!!(j%2),syntheticItalic:!!(j%3),extraBold:j%3===1,
          color:{red:i,green:j+15,blue:245-j},fontCaps:["allCaps","smallCaps","normal"][j%3],
          autoLeading:false,leading:21.75,ligature:!!(j%4),autoKern:j%2?"manual":"metrics",baseline:j%2?"subScript":"superScript"},
          {alignment:["left","center","right"][j%3],autoLeadingPercentage:1.425,hangingRoman:!!(j%2)});
        if(j%2&&text.length>=4)ops.setTextStyle([id],{baselineDirection:j%3===1?"rotated":"cross",color:{red:35,green:30,blue:15}},null,false,[0,2]);
        if(j%3===2)ops.setTextStroke([id],()=>({enabled:true,size:3.4,opacity:57,outer:{size:2},...[{},{more:[{size:1.5},{size:2.25}]},{third:{size:9}}][i%3],color:{r:177,g:22,b:48},position:"outer"}));
        if(j%4===1)ops.turnText(doc.state.layers.find(t=>t.id===id),.31,[133,85]);
      }
    }
    const compare=async native=>{
      api.exportLayout=native?async(...args)=>{
        const output=await original(...args);
        if(!output)throw Error("Writer rejected the IDML document");
        results.native=(results.native||0)+1;
        return output;
      }:null;
      const start=performance.now(),out=await ID.exportPackage('「Me & you」.idml',input);
      const time=performance.now()-start,zip=TypeRKit.zipEntries(await out.arrayBuffer());
      const files=new Map();
      for(const entry of zip.entries){
        const bytes=await zip.read(entry);
        files.set(entry.name,new TextDecoder().decode(bytes));
      }
      return {files,time};
    };
    const a=await compare(true),b=await compare(false),diff=[];
    for(const key of new Set([...a.files.keys(),...b.files.keys()])){
      const x=a.files.get(key),y=b.files.get(key);
      if(x===y)continue;
      let at=0;
      while(x&&y&&x[at]===y[at])at++;
      const snippet=t=>t?.slice(Math.max(0,at-45),at+100);
      diff.push([key,at,x?.length,y?.length,snippet(x),snippet(y)]);
    }
    return {...results,ms:[a.time,b.time],parts:a.files.size,diffs:diff.length,diff:diff.slice(0,4)};
  }finally{api.exportLayout=original;for(const {doc} of input)ops.closeDoc(doc);}
}
test("Each XML member of new InDesign files matches the editor, including artwork",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const picture=art();
  for(const [count,n] of [[1,0],[4,14],...(process.env.TYPER_LARGE_TESTS?[[24,18]]:[])]){
    await t.test(count+" pages of "+n+" dialogues",async t=>{
      const r=await app.evaluate(emit,{count,n,art:picture},90000);
      t.diagnostic(JSON.stringify(r));assert.equal(r.native,1);
      assert.equal(r.parts,7+count+count*n);
      assert.deepEqual(r.diff,[]);
    });
  }
  assert.deepEqual(app.problems,[]);
});
