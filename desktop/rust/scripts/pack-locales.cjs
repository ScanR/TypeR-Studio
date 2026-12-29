"use strict";
// A locale has a large amount of identical English wording and identifiers.
// Keep those byte ranges in one shared stream. Each translated file retains
// its exact punctuation, comments, line endings and any out-of-order lines.
function anchors(rows) {
  let keys = [...rows[0].keys.keys()];
  for (const {keys: positions} of rows) {
    // Longest increasing subsequence of source offsets. A moved or missing
    // entry stays literal without excluding the rest of the translations.
    const tails = [], parent = [];
    for (let i=0;i<keys.length;i++) {
      const start = positions.get(keys[i]);
      if (start === undefined) continue;
      let lo = 0, hi = tails.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (positions.get(keys[tails[mid]]) < start) lo = mid + 1;
        else hi = mid;
      }
      parent[i] = tails[lo-1];
      tails[lo] = i;
    }
    const kept = [];
    for (let i=tails.at(-1);i!==undefined;i=parent[i]) kept.push(keys[i]);
    keys = kept.reverse();
  }
  return keys;
}

module.exports=function splitLocales(entries,properties) {
  if (entries.length < 2) return;
  const rows=[];
  for (const {bytes} of entries) {
    const text=bytes.toString("utf8");
    // Reserve NUL only inside this representation. Other inputs use the
    // ordinary packer, including a non-UTF-8 properties file.
    if (text.includes("\0") || !Buffer.from(text).equals(bytes)) return;
    const pattern=properties ? /^[\w.$\[\]-]+=/gm : /^[ \t]*"(?:[^"\\\r\n]|\\[^\r\n])+"[ \t]*:[ \t]*/gm;
    const keys=new Map();
    for (const hit of text.matchAll(pattern)) keys.set(hit[0], hit.index);
    rows.push({text,keys});
  }
  const keys=anchors(rows);
  if (!keys.length) return;
  const shared=Buffer.from(keys.join("\0"));
  const parts=rows.map(({text,keys:positions})=>{
    const pieces=[];
    let cursor=0;
    for (const key of keys) {
      const next=positions.get(key);
      pieces.push(text.slice(cursor,next));
      cursor=next+key.length;
    }
    pieces.push(text.slice(cursor));
    return Buffer.from(pieces.join("\0"));
  });
  const raw=entries.reduce((n,e)=>n+e.bytes.length,0);
  if (shared.length+parts.reduce((n,b)=>n+b.length,0) >= raw*.9) return;
  return {shared,parts};
};
