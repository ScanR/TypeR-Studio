"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const crypto=require("node:crypto");
const {launch,workspace}=require("./driver.cjs");
const measure=require("./ink-grid.cjs");

test("WebKitGTK keeps the Linux Chromium ink bounds for the four local typefaces",
  {skip:process.platform!=="linux"},async t=>{
  const work=workspace();let app;
  try{
    app=await launch(work);
    // Recorded in Electron on the same fonts with light hinting. The
    // standalone comparison also checks all unrounded distances.
    for(const [style,digest] of [
      [{},"06b6387314de3feccd7d20ab37cf24236ac6b881da0dc7566b0dde3a60e17f30"],
      [{fontCaps:"smallCaps"},"17fd91c710cde979151c5fea352fc3635e78ea1aca147484c7de403ed63363ff"],
      [{syntheticItalic:true},"b7b5e1285ec133f4b03f0b4d21fae5857960bfb128e18b7ee5ab542e549e0a64"]
    ]){
      const rows=await app.evaluate(measure,style);
      assert.equal(rows.length,256);
      const all=rows.flatMap(r=>r.metrics.flatMap(s=>s.slice(1).map(n=>Math.round(n*2))));
      assert.equal(all.length,20480);
      assert.equal(crypto.createHash("sha256").update(JSON.stringify(all)).digest("hex"),digest,JSON.stringify(style));
    }
    assert.deepEqual(app.problems,[]);
    t.diagnostic("12,288 lines at integer and fractional sizes");
  }finally{await app?.close();work.remove();}
});
