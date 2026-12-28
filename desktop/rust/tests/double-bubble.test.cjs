"use strict";
// One Magic Wand click in a double bubble, with the outline traced in Rust
const test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
const {PANEL,checkBubbles}=require("../../../scripts/test-double-bubble.js");
test("Click paste fills both parts of a double bubble",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  await app.evaluate(panel=>{localStorage.setItem("typer.web.storage",panel);},PANEL);
  await app.reload();
  await checkBubbles(app);
});
