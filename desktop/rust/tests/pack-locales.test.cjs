"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const split=require("../scripts/pack-locales.cjs");
function verify(files,properties){
  const entries=files.map(s=>({bytes:Buffer.from(s)}));
  const {shared,parts}=split(entries,properties);
  const words=shared.toString().split("\0");
  assert.ok(words.length>=2);
  assert.equal(parts.length,entries.length);
  parts.forEach((v,i)=>{
    const pieces=v.toString().split("\0");
    assert.equal(pieces.length,words.length+1);
    const decoded=pieces.map((p,j)=>(words[j-1]||"")+p).join("");
    assert.deepEqual(Buffer.from(decoded),entries[i].bytes);
  });
}
test("Shared wording is lossless across comments, moved and duplicate labels, CRLF and non-BMP text",()=>{
  const snippets=[
    '    "Full English label with \\"escaped quotes\\"": "😀",',
    '    "Otra línea muy larga": "a",',
    '    "Another original key": "b",',
    '    "The final shared line": "c"'
  ];
  verify([snippets.join("\r\n"),"// テスト\n"+[2,0,1,3].map(i=>snippets[i]).join("\n")+"\n",
    [0,1,1,3].map(i=>snippets[i].replace("😀","Œil")).join("\n")],false);
  verify(["# One\nPanel.shared=✔\nTool.label=発\nTool.end=fin\n",
    "## Δ\r\nPanel.shared=😺\r\nIgnore=🗂\r\nTool.end=終",
    "Panel.shared=é\nTool.end=ъ"],true);
});
test("An unsuitable locale family uses the ordinary bytes",()=>{
  const entry=text=>({bytes:Buffer.from(text)});
  const a=entry("label.long=test\n");
  for(const rows of [[],[a],[a,entry("other=help")],[a,entry("label.long=\0")],
    [a,entry([0xc3,0x28])],[entry("x=1"),entry("x=é")]]){
    assert.equal(split(rows,true),undefined);
  }
});
