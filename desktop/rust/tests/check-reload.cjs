"use strict";
// This runs only inside photoshop.rs's Node child, using simulated objects.
// No files are opened and no installed editor is contacted.
const assert=require("node:assert/strict");
const vm=require("node:vm");
const names=JSON.parse(process.env.CHECK_PATHS);
for(const dirty of [true,false])for(const confirm of [true,false]){
  const closed=[];
  function File(name){this.fsName=name;}
  const SaveOptions={DONOTSAVECHANGES:1};
  const documents=names.map((name,i)=>({
    name:"page "+i,fullName:new File(name),saved:!dirty||i===0,
    close(option){assert.equal(option,1);closed.push(i);}
  }));
  documents.splice(1,0,{get fullName(){throw Error("Not saved yet");}});
  const source=confirm?process.env.CHECK_CONFIRM:process.env.CHECK_RELOAD;
  const result=vm.runInNewContext(source,{app:{documents},File,SaveOptions},{timeout:2000});
  assert.equal(result,dirty&&!confirm?"page 1":"");
  assert.deepEqual(closed,dirty&&!confirm?[]:[0,1]);
}
console.log("OK");
