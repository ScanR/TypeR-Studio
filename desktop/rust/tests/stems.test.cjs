"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {launch,workspace}=require("./driver.cjs");
const benchmark=require("../benchmarks/stems.cjs");

// Fractional coverage in the locally bundled files, recorded in Chromium
// at the measurement resolution of 1024 px. Permit at most 0.016 px
// difference at 100 px text size.
const refs=[
  [97.259,796.745,784.471,830.494,797.745,806,803.741,974.231],
  [104.937,781.247,785.463,764,778.224,791.467,806,967],
  [152.18,826.247,826.227,809,819.235,835.486,839.745,1023.482],
  [153.278,742.416,753.616,757.69,767.894,746.176,758.647,1144.173],
];
test("Cap height and the first upright use only the selected font program",
  {skip:process.platform==="win32"},async t=>{
  const work=workspace();let app;
  try{
    app=await launch(work);
    const samples=await app.evaluate(async()=>{
      const F=TypeRFonts,D=TypeRDesktop;
      await D.glyphReady;
      await F.ready(F.BUILTIN.map(f=>f.postScriptName));
      const read=(font,style)=>[null,..."IlHnxAÉ"].map(ch=>1024*D.typeProbe(font,style,ch));
      const fonts=F.BUILTIN.map(f=>F.get(f.postScriptName));
      const faces=fonts.map(f=>[read(f,{}),read(f,{syntheticBold:true}),read(f,{ligature:false})]);
      return {faces,italic:read(fonts[0],{syntheticItalic:true}),
        capped:D.typeProbe(fonts[0],{fontCaps:"smallCaps"},"l")==null,
        missing:D.typeProbe(fonts[1],{},"字")==null,
        none:D.typeProbe({source:"unknown"},{},"l")==null};
    });
    let worst=0;
    for(const [i,row] of refs.entries())for(const [j,value]of row.entries()){
      for(const face of samples.faces[i]){
        assert.ok(Number.isFinite(face[j]));
        const error=Math.abs(face[j]-value);
        assert.ok(error<=.16,JSON.stringify({i,j,value,got:face[j]}));
        worst=Math.max(worst,error);
      }
    }
    assert.deepEqual(samples.italic,samples.faces[1][0]);
    assert.ok(samples.missing&&samples.capped&&samples.none);
    const b=await app.evaluate(benchmark);
    assert.equal(b.allocated,0);
    assert.equal(b.requests,72);
    assert.ok(b.checksum>30);
    assert.deepEqual(app.problems,[]);
    t.diagnostic(JSON.stringify({worst,allocated:b.allocated,requests:b.requests}));
  }finally{await app?.close();work.remove();}
});
