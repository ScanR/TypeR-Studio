"use strict";
// The settings of tune_engine() in src/main.rs, as Launch Services sets
// them from Info.plist. The automation driver starts the executable itself.
const source=require("node:fs").readFileSync(require("node:path").join(__dirname,"../src/main.rs"),"utf8");
const list=source.match(/const ENGINE[^=]*= \[([\s\S]*?)\n\];/)?.[1];
module.exports=Object.fromEntries([...(list||"").matchAll(/\("(\w+)", "(\d+)"\)/g)].map(m=>["__XPC_"+m[1],m[2]]));
if(Object.keys(module.exports).length!==2)throw Error("Update the engine settings");
