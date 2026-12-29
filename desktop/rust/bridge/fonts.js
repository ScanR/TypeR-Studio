// The same face metadata as the Local Font Access API. An opaque id and a
// revision prevent a stale entry from resolving to an unrelated font.
const permissions = navigator.permissions;
if (permissions) {
  const query = permissions.query.bind(permissions);
  const local = Object.assign(new EventTarget(),{name:"local-fonts",state:"granted",onchange:null});
  permissions.query = options => options?.name==="local-fonts" ? Promise.resolve(local) : query(options);
}
// The native watch invalidates this snapshot as soon as the catalogue
// changes. Keep the opaque revisions in the closures, out of the web API.
let catalogue,catalogueSerial,windowsScan,windowsRevisions,columnFonts;
function windowsFontFiles(){
  if(windowsScan)return windowsScan;
  const scan=call("fonts/windows").then(entries=>{
    if(!windowsRevisions||windowsRevisions.size!==entries.length||
        entries.some(({id,revision})=>windowsRevisions.get(id)!==revision)){
      windowsRevisions=new Map(entries.map(({id,revision})=>[id,revision]));
      invalidateFaces();
    }
    return entries;
  });
  windowsScan=scan.finally(()=>{windowsScan=undefined;});
  return windowsScan;
}
const faceReaders=new WeakMap(),mapped=new WeakSet(),serifs=new Set();
desktop.installedFontBytes=entry=>faceReaders.get(entry.blob)?.();
const invalidateFaces=()=>{catalogue=catalogueSerial=undefined;serifs.clear();};
listen("fonts-changed",invalidateFaces);
window.queryLocalFonts = async function localFonts({postscriptNames}={}) {
  // The editor asks for both lists together. Do not publish the previous
  // list while the new file inventory is replacing its index, or the
  // chosen face can be mistaken for an uninstalled font on reload.
  if(windowsScan)await windowsScan.catch(()=>null);
  const names = postscriptNames && new Set(postscriptNames);
  const pending=catalogue ||= call("fonts/list").then(({list,serial,columns})=>{
    if(catalogue!==pending)return;
    catalogueSerial=serial;
    columnFonts=columns;
    return list.map(({id,revision,index,mapByName,serif,...meta})=>{
      if(serif)serifs.add(meta.postscriptName);
      const read=async()=>{
        const bytes=await call("fonts/read",{id,revision,index});
        if(!bytes)throw new DOMException(meta.fullName,"NotReadableError");
        return bytes.buffer;
      };
      // Preserve Blob snapshot semantics for the public font API. The
      // renderer needs the bytes directly and already has a per-face cache.
      const blob=async()=>new Blob([await read()]);
      faceReaders.set(blob,read);
      if(mapByName)mapped.add(blob);
      return {...meta,blob};
    });
  });
  let faces;
  try{faces=await pending;}
  catch(error){if(catalogue===pending)invalidateFaces();throw error;}
  if(catalogue!==pending)return localFonts({postscriptNames:names});
  // Keep the objects mutable like the old API, isolated between callers.
  return (names?faces.filter(f=>names.has(f.postscriptName)):faces).map(f=>({...f}));
};
// Font FixeR keeps a single immutable copy of the input. Regular
// TrueType outlines use a compact binary packet, including shared glyphs.
// A face with another outline format uses the existing codec worker.
desktop.createFontFixerWorker=()=>{
  let original,fallback,closed=false;
  const controller=new AbortController();
  const read=(bytes,writing)=>{
    const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    let at=0;
    const u16=()=>{at+=2;return view.getUint16(at-2,true);};
    const i16=()=>{at+=2;return view.getInt16(at-2,true);};
    const u32=()=>{at+=4;return view.getUint32(at-4,true);};
    const n=u32();
    const meta=JSON.parse(new TextDecoder().decode(bytes.subarray(at,at+n)));
    at+=n;
    if(writing)return {...meta,buffer:bytes.slice(at).buffer};
    const glyphs=new Map();
    while(at<bytes.length){
      const width=u16(),loops=u16(),aliases=u32(),first=at;
      at+=aliases*4;
      const contours=[];
      for(let j=0;j<loops;j++){
        const count=u16(),ring=[];
        for(let i=0;i<count;i++)ring.push({x:i16(),y:i16(),onCurve:!!bytes[at++]});
        contours.push(ring);
      }
      for(let i=0;i<aliases;i++)glyphs.set(view.getUint32(first+4*i,true),{width,contours});
    }
    return {...meta,glyphs};
  };
  const proxy={
    backend:"rust",
    async postMessage(data){
      if(closed)return;
      if(fallback){fallback.postMessage(data);return;}
      try{
        const writing=!data.buffer;
        if(!writing)original=data.buffer;
        let bytes;
        if(writing){
          const edits=new TextEncoder().encode(JSON.stringify({name:data.name,edits:[...data.edits]}));
          const body=new Uint8Array(4+edits.length+original.byteLength);
          new DataView(body.buffer).setUint32(0,edits.length);
          body.set(edits,4);body.set(new Uint8Array(original),4+edits.length);
          bytes=await call("fonts/fixer/write",{},body,controller.signal);
        }else{
          bytes=await call("fonts/fixer/read",{},original,controller.signal);
        }
        if(!closed)proxy.onmessage?.({data:read(bytes,writing)});
      }catch(error){
        if(closed)return;
        try{
          proxy.backend="worker";
          fallback=new Worker("font-fixer-worker.js");
          let replay=!data.buffer;
          fallback.onerror=e=>proxy.onerror?.(e);
          fallback.onmessage=e=>{
            if(replay&&!e.data.error){replay=false;fallback.postMessage(data);}
            else proxy.onmessage?.(e);
          };
          fallback.postMessage({buffer:original},[original]);
          original=null;
        }catch(e){proxy.onerror?.(e);}
      }
    },
    terminate(){closed=true;controller.abort();original=null;fallback?.terminate();}
  };
  return proxy;
};
Object.assign(desktop,{
  // Canvas in WebKit ignores a FontFace's variationSettings. Bake just
  // the named instance the document needs, including its metrics.
  instanceFont:async(buffer,settings)=>{
    if(!settings || !(buffer instanceof ArrayBuffer) || buffer.byteLength<12)return null;
    const table=new DataView(buffer);
    const count=table.getUint16(4);
    if(count>4096 || 12+16*count>buffer.byteLength)return null;
    for(let i=0;i<count;i++){
      if(table.getUint32(12+i*16)!==0x66766172)continue; // fvar
      const axes=Object.fromEntries(Array.from(settings.matchAll(/"([\w ]{4})" (-?[\d.]+)/g),m=>[m[1],Number(m[2])]));
      return call("fonts/instance",{axes},buffer).then(bytes=>bytes.buffer).catch(()=>null);
    }
    return null;
  },
  windowsFontFiles,
  readWindowsFont:(id,revision)=>call("fonts/read",{id,revision}),
  newFonts:async(full=false)=>{
    const {recent,serial}=await call("fonts/recent",{full:full===true});
    if(catalogue&&catalogueSerial!==serial)invalidateFaces();
    return recent;
  },
  readFont:id=>call("fonts/read",{id,recent:true}),
  onFontsChanged:fn=>listen("fonts-changed",fn),
  fixedFontInstall:true,
  installFonts:async fonts=>{
    if (!Array.isArray(fonts) || !fonts.length || fonts.length>200 || fonts.some(f=>!(f?.bytes instanceof Uint8Array)))
      return {ok:false,message:"Invalid font list"};
    const header = new TextEncoder().encode(JSON.stringify(fonts.map(({bytes,...meta})=>({...meta,length:bytes.byteLength}))));
    const length = new DataView(new ArrayBuffer(4));
    length.setUint32(0,header.length);
    const result=await call("fonts/install",{},await new Blob([length,header,...fonts.map(f=>f.bytes)]).arrayBuffer());
    if(result.ok)invalidateFaces();
    return result;
  },
  encodeWebp:async(canvas,quality)=>{
    const {width,height}=canvas;
    const {data}=canvas.getContext("2d").getImageData(0,0,width,height);
    const bytes=await call("encode/webp",{width,height,quality},data);
    return new Blob([bytes],{type:"image/webp"});
  }
});
// WebKit can include the side bearings in its ink bounds or round each
// letter before the next. Shape horizontal text from the same font program
// for line wrapping, caret movement, placing and rasterizing glyphs.
if(platform==="mac"||platform==="linux"){
  const programs=new WeakMap(),builtinPrograms=new Map(),accents=new WeakMap();
  let module,api,active,expires;
  // A registered face can have OpenType metrics and system-only outlines.
  // Keep the 2-D canvas mapped by name. Give the Rust shaper just its
  // layout tables and resolve the curves by glyph number, including GSUB.
  const systemSlots=new WeakMap(),systemPrograms=new Map();
  function installSystem(name,data){
    if(!data||data.length<16)return;
    const id=new DataView(data.buffer,data.byteOffset).getUint32(0,true);
    if(id===0||id>24)return;
    let bytes=systemPrograms.get(name);
    if(!bytes){
      bytes=data.slice(4);
      hasSystem=true;
      systemSlots.set(bytes.buffer,id);
      systemPrograms.set(name,bytes);
    }
    return bytes;
  }
  let pendingShapes,hasSystem=false;
  if(platform==="mac"){
    desktop.systemTables=font=>{
      const bytes=programs.get(font?.ink);
      if(bytes&&systemSlots.has(bytes.buffer))return Promise.resolve(bytes.slice().buffer);
    };
    desktop.systemFont=entry=>{
      const name=entry?.postscriptName;
      if(!entry?.blob||!faceReaders.has(entry.blob)||!/^PingFang(?:SC|TC|MO|HK)-/.test(name))return;
      return systemPrograms.get(name)?.buffer||
        call("fonts/system",{name}).then(data=>installSystem(name,data)?.buffer).catch(()=>null);
    };
  }
  function outlines(slot,ptr,count,target,room){
    try{
      if(!scriptFace||slot<1||slot>24||count<=0||count>512)return 0;
      const ids=new Uint16Array(api.memory.buffer,ptr,count);
      const data=pendingShapes||scriptFace(undefined,undefined,slot,Array.from(ids));
      pendingShapes=null;
      if(!data?.length||data.length>2*1024*1024)return 0;
      if(data.length>room)pendingShapes=data;
      else new Uint8Array(api.memory.buffer,target,data.length).set(data);
      return data.length;
    }catch{pendingShapes=null;return 0;}
  }
  // Retain a view, not another copy. Releasing a face releases its program.
  desktop.fontInk=buffer=>{
    if(!(buffer instanceof ArrayBuffer)||buffer.byteLength<12||buffer.byteLength>24*1024*1024)return;
    const token={};
    const view=tableViews.get(buffer)||new Uint8Array(buffer);
    tableViews.set(buffer,view);
    programs.set(token,view);
    return token;
  };
  // One explicit system face per script. FontFace(local(...)) may load
  // a regional UI font instead of the selected typeface, with blank kana.
  // Choose the actual collection member for the matching desktop font.
  const axes=new Map(),fallbacks=new Map();
  const asian=/[\u2027\u22ee\u22ef\u2e80-\u312f\u3190-\u9fff\uac00-\ud7af\uf900-\ufaff\ufe30-\ufe6f\uff01-\uffef\u{20000}-\u{3ffff}]/u;
  const languageCode=lang=>lang==="ja"?1:lang==="zh-Hans"?2:lang==="zh-Hant"?3:lang==="ko"?4:0;
  // In the macOS reference these Latin families retain pair kerning
  // when their kana come from Hiragino. True Japanese faces use the
  // square advance, while their own Latin pairs remain kerned.
  const proportionalKana=/^(?:Arial(?:-Bold|-Italic|-BoldItalic)?MT|AvenirNext-(?:Regular|Bold|Italic)|GillSans)$/;
  const regionalFlags=(font,lang)=>512|(font.italic?1024:0)|
    (lang==="ja"&&proportionalKana.test(font.postScriptName)?8192:0);
  const substitute=(font,lang)=>{
    const bold=font.weight>=600;
    if(platform==="linux")return columnFonts?.[lang]?.[bold?1:0];
    if(serifs.has(font.postScriptName)){
      if(lang==="jp-serif")return bold?"HiraMinProN-W6":"HiraMinProN-W3";
      if(lang==="kr-serif")return "AppleMyungjo";
      if(!languageCode(lang))return bold?"STSongti-SC-Bold":"STSongti-SC-Regular";
    }
    if(lang==="ja")return bold?"HiraginoSans-W6":"HiraginoSans-W3";
    if(lang==="ko")return bold?"AppleSDGothicNeo-Bold":"AppleSDGothicNeo-Regular";
    if(lang==="zh-Hant")return bold?"PingFangTC-Semibold":"PingFangTC-Regular";
    return bold?"PingFangSC-Semibold":"PingFangSC-Regular";
  };
  // WebKit may report success for a private font it won't use by name.
  // Load the same bytes as the shaper and the family preview. System
  // fonts which resolve correctly stay mapped from the OS.
  desktop.preferFontFile=(bytes,entry)=>bytes?.byteLength<=50*1024*1024&&!mapped.has(entry?.blob);
  if(platform==="mac"){
    desktop.ideographAxis=(font,lang)=>axes.get(substitute(font,lang));
    desktop.ideographFamily=(font,lang)=>{
      const name=substitute(font,lang);
      if(!fallbacks.has(name))return;
      return fallbacks.get(name)?.family;
    };
  }
  // A chapter export may request pixels before a second frame. Prepare
  // only the variants and regional substitutes that are used on this page.
  desktop.prepareType=async(layers,variant)=>{
    const fonts=window.TypeRFonts,ps=window.TypeRPhotoshop;
    if(!fonts||!ps)return;
    const pending=[],needed=new Map(),seenVertical=new Set();
    for(const layer of layers){
      const lt=layer?.params?.layerText;
      const text=lt?.textKey;
      if(!text)continue;
      const vertical=lt.textShape?.[0]?.orientation==="vertical";
      if(!vertical&&!asian.test(text))continue;
      for(const range of lt.textStyleRange||[]){
        const style=range.textStyle;
        if(!style)continue;
        const font=fonts.resolve(style);
        if(!font?.ready)continue;
        if(vertical&&!seenVertical.has(font)){
          seenVertical.add(font);
          const wait=variant(font);
          if(wait)pending.push(wait);
        }
        if(platform==="linux"&&!vertical)continue;
        const part=text.slice(range.from,range.to);
        if(!asian.test(part))continue;
        if(platform==="linux"&&!columnFonts&&!fonts.installedListed())await fonts.useInstalled();
        const lang=ps.languageTagOf(style),name=substitute(font,lang);
        if(!name||platform==="mac"&&!axes.has(name)||font.postScriptName===name||needed.has(name))continue;
        const bytes=program(font);
        try{
          engine();
          if(prepare(bytes,part)&&api.own_ideographs())continue;
        }catch{clearTimeout(expires);release();}
        needed.set(name,{lang,font});
      }
    }
    for(const [name,{lang,font}]of needed){
      pending.push((async()=>{
        if(!fonts.get(name)&&!fonts.installedListed())await fonts.useInstalled();
        if(!fonts.get(name)||!await fonts.ensure(name))return;
        if(regionalFace(font,lang))await fallbacks.get(name)?.face?.loaded;
      })());
    }
    await Promise.allSettled(pending);
  };
  // Resolve a missing script only after shaping with the selected face.
  // Punctuation and Latin fragments missing in a user face first consult
  // the editor's regular CSS fallback. A word can contain both programs.
  const scriptBytes=new Map();
  let selected=new WeakMap(),choiceCount=0;
  let scriptFace;
  function borrow(name){
    const loaded=window.TypeRFonts.get(name);
    if(loaded?.ready&&program(loaded))return program(loaded);
    if(!scriptBytes.has(name)){
      const b=scriptFace?.(name);
      scriptBytes.set(name,b);
    }
    return scriptBytes.get(name);
  }
  const FALLBACK=512,SLANT_ALTERNATE=1024;
  function remember(bytes,key,result){
    if(choiceCount>2*1024*1024){
      selected=new WeakMap();choiceCount=0;
      layouts=new WeakMap();measured=0;
    }
    let table=selected.get(bytes);
    if(!table)selected.set(bytes,table=new Map());
    table.set(key,result);
    choiceCount+=key.length*2+128;
  }
  // Keep the family's own punctuation wherever it exists. Try the
  // editor face for missing Latin fragments, then the system's normal
  // substitutes in script order. A cluster never spans multiple faces.
  const alternateKey=(style,shown,lang)=> (style.syntheticItalic?"i":"r")+
    (asian.test(shown)?languageCode(lang):0)+shown;
  function withScript(bytes,font,style,shown,lang,shape){
    const key=alternateKey(style,shown,lang);
    const seen=selected.get(bytes)?.get(key);
    if(seen)return seen.alias&&setRegional(seen.alias)&&shape(seen.bits);
    const list=[];
    const append=other=>{
      if(other&&other!==bytes&&!list.includes(other))list.push(other);
    };
    const strong=font.weight>=600,italic=font.italic||style.syntheticItalic;
    const serif=serifs.has(font.postScriptName);
    const add=name=>{if(name!==font.postScriptName)append(borrow(name));};
    const times=strong?italic?"TimesNewRomanPS-BoldItalicMT":"TimesNewRomanPS-BoldMT":
        italic?"TimesNewRomanPS-ItalicMT":"TimesNewRomanPSMT";
    const latin="Helvetica"+(strong?italic?"-BoldOblique":"-Bold":italic?"-Oblique":"");
    const bits=FALLBACK|(font.italic&&(complexScript.test(shown)||textSymbol.test(shown)||asian.test(shown))?SLANT_ALTERNATE:0);
    const use=()=>{
      if(!list.length||!setRegional(list))return;
      const result=shape(bits);
      if(result)remember(bytes,key,{alias:list,bits});
      return result;
    };
    const backup=builtinPrograms.get(italic?strong?"wildjess-bolditalic":"wildjess-italic":"wildjess-normal");
    append(backup);
    if(/[\u0600-\u08ff]/.test(shown))add(strong?"GeezaPro-Bold":"GeezaPro");
    if(/[\u0590-\u05ff]/.test(shown))add(serif?times:strong?"LucidaGrande-Bold":"LucidaGrande");
    if(/[\u0900-\u097f]/.test(shown))add(serif?strong?"ITFDevanagari-Bold":"ITFDevanagari-Book":
        strong?"KohinoorDevanagari-Bold":"KohinoorDevanagari-Regular");
    if(/[\u0e00-\u0e7f]/.test(shown))add(strong?"Thonburi-Bold":"Thonburi");
    if(shown.includes("→")){
      // Preserve Helvetica's Greek and mathematical operators. Lucida
      // supplies just the arrow missing from its cmap.
      add(latin);
      if(serif)add(times);
      add(strong?"LucidaGrande-Bold":"LucidaGrande");
    }
    if(textSymbol.test(shown)){
      add(latin);
      if(serif)add(times);
      if(shown.includes("❤"))add("ZapfDingbatsITC");
      const symbols="☀☁☂☃★☆☎☞☹☺♠♡♥♣♦♪♫";
      append(firstGlyphs?.(strong?"HiraginoSans-W6":"HiraginoSans-W3",shown+symbols));
    }
    if(asian.test(shown))for(const item of regionalPrograms(font,lang,shown).list)append(item);
    const first=use();
    if(first)return first;
    const count=list.length;
    add(latin);
    return list.length!==count&&use();
  }
  listen("fonts-changed",()=>{
    scriptBytes.clear();
    systemPrograms.clear();provisional.clear();
    clearTimeout(expires);release();
    selected=new WeakMap();choiceCount=0;
    layouts=new WeakMap();measured=0;
  });
  // Common punctuation can belong to a different script from the CJK
  // text around it. Find a system face for the complete run of signs.
  const extras=/[«»\u2000-\u2e7f\u3018-\u301b\ufe10-\ufe6f\uff5f\uff60\uff65]/;
  function punctuation(shown,lang,bytes){
    const system=systemSlots.has(bytes.buffer);
    // Fall through missing UI variants in script order. Older standard
    // Chinese desktop fonts have more characters than the UI set.
    if(system&&/[«»•]/.test(shown))return builtinPrograms.get("wildjess-normal");
    if(/[‧﹐｟｠→]/.test(shown)){
      let variants;
      if(/‧/.test(shown)){
        const face=borrow("Helvetica");
        if(face&&lang!=="zh-Hans")return face;
        variants=[firstGlyphs?.("PingFangSC-Regular",shown),face];
      }else if(/﹐/.test(shown))
        variants=[firstGlyphs?.("PingFangSC-Regular",shown),firstGlyphs?.("HiraginoSansGB-W3",shown)];
      else if(/[｟｠]/.test(shown))
        variants=[lang!=="ja"&&firstGlyphs?.("PingFangSC-Regular",shown),borrow("HiraginoSans-W3")||firstGlyphs?.("HiraginoSans-W3",shown)];
      else if(/→/.test(shown)&&!["ja","ko"].includes(lang))
        variants=[firstGlyphs?.("PingFangSC-Regular",shown),borrow("LucidaGrande")];
      if(variants){
        variants=variants.filter(b=>b&&b!==bytes&&systemSlots.get(b.buffer)===undefined);
        if(variants.length)return variants.length===1?variants[0]:variants;
      }
    }
    // Use the regional program first where it contains this class
    // of symbol, then the common system symbol fonts.
    let name;
    if(/[\u301a\u301b]/.test(shown))name="ArialUnicodeMS";
    else if(/[\u3018\u3019\u22ee\u22ef]/.test(shown)&&lang==="ko")name="AppleSDGothicNeo-Regular";
    else if(/[\u3018\u3019]/.test(shown))name="HiraginoSans-W3";
    else if(shown.includes("\uff65")&&lang==="ko")name="PingFangSC-Regular";
    else if(shown.includes("\u22ee"))name="AppleSymbols";
    else if(/[\u22ef\ufe10-\ufe6f]/.test(shown))name="PingFangSC-Regular";
    else return;
    const f=window.TypeRFonts.get(name);
    return f?.ready&&program(f)||firstGlyphs?.(name,shown);
  }
  // A text paste can ask for precise edges before FontFace loads. The
  // fallback file may be many megabytes. Obtain only the missing outlines
  // from Core Text locally, bounded to a few short requests per typeface.
  // Only the distinct, sorted CJK code points leave the renderer.
  const provisional=new Map();
  let firstGlyphs;
  if(platform==="mac"){
    let phrase="";
    desktop.textSample=text=>{phrase=text.length<=2048?text:"";};
    const XHR=window.XMLHttpRequest;
    const methods=XHR.prototype,invoke=Function.prototype.call.bind(Function.prototype.call);
    const open=methods.open,sendRequest=methods.send,set=methods.setRequestHeader;
    const result=Object.getOwnPropertyDescriptor(methods,"responseText").get;
    scriptFace=(name,text,slot,glyphs)=>{
      const req=new XHR();
      invoke(open,req,"POST","/__studio/fonts/preview",false);
      invoke(set,req,"X-TypeR-Session",credential);
      invoke(sendRequest,req,JSON.stringify({name,text,slot,glyphs}));
      const value=JSON.parse(invoke(result,req));
      if(typeof value!=="string"||value.length>4*1024*1024)return;
      if(Uint8Array.fromBase64)return Uint8Array.fromBase64(value);
      const raw=atob(value),bytes=new Uint8Array(raw.length);
      for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i);
      return bytes;
    };
    firstGlyphs=(name,text)=>{
      if((!axes.has(name)&&name!=="ArialUnicodeMS"&&name!=="AppleSymbols"&&name!=="HiraginoSansGB-W3")||!text||text.length>16384)return;
      if(systemPrograms.has(name))return systemPrograms.get(name);
      const seen=provisional.get(name);
      const points=new Set(seen?.points);
      for(const ch of text)if(asian.test(ch)||extras.test(ch)){
        points.add(ch);
        if(points.size>128)return;
      }
      if(!points.size)return;
      if(seen?.points.size===points.size)return seen.bytes;
      if(seen?.attempts>=6)return;
      // Include the other lines of this short dialogue in the same trip.
      if(phrase.includes(text))for(const ch of phrase){
        if(points.size>=128)break;
        if(asian.test(ch))points.add(ch);
      }
      const record={points,attempts:(seen?.attempts||0)+1};
      provisional.set(name,record);
      try{
        const result=scriptFace(name,[...points].sort().join(""));
        record.bytes=name.startsWith("PingFang")?installSystem(name,result)||result:result;
      }catch{ /* The regular asynchronous font request is already in flight. */ }
      return record.bytes;
    };
  }
  let watchingSubstitutes=false;
  function regionalFace(font,lang){
    const name=substitute(font,lang);
    if(!name||platform==="mac"&&!axes.has(name)||font.postScriptName===name)return;
    const fonts=window.TypeRFonts,found=fonts.get(name);
    if(!found||found.source!=="local")return;
    if(!watchingSubstitutes){
      watchingSubstitutes=true;
      fonts.onChange(()=>{
        for(const [ps,entry]of fallbacks){
          const current=fonts.get(ps);
          if(entry&&current?.ink===entry.ink)continue;
          if(!entry&&current&&!fonts.isMissing(ps))continue;
          if(entry?.face)document.fonts.delete(entry.face);
          fallbacks.delete(ps);
          layouts=new WeakMap();selected=new WeakMap();measured=choiceCount=0;
        }
      });
    }
    if(!found.ready){
      if(!fallbacks.has(name)){
        fallbacks.set(name,null);
        fonts.ensure(name).catch(()=>{fallbacks.delete(name);});
      }
      return;
    }
    const bytes=program(found);
    if(!bytes)return;
    if(provisional.delete(name)){
      layouts=new WeakMap();selected=new WeakMap();measured=choiceCount=0;
    }
    const existing=fallbacks.get(name);
    if(existing?.bytes!==bytes){
      // The selected Linux face is already available through Fontconfig.
      // Keep its bytes for shaping without installing a second CSS copy.
      if(platform==="linux"){
        fallbacks.set(name,{bytes,ink:found.ink});
        return bytes;
      }
      const family="TypeR-CJK-"+name;
      const face=new FontFace(family,found.src||bytes,{
        unicodeRange:"U+2E80-312F, U+3190-9FFF, U+AC00-D7AF, U+F900-FAFF, U+FE30-FE6F, U+FF01-FFEF, U+20000-3FFFF",
        weight:String(found.weight||400)
      });
      if(existing?.face)document.fonts.delete(existing.face);
      fallbacks.set(name,{bytes,face,family,ink:found.ink});
      document.fonts.add(face);
      face.load().catch(()=>{if(fallbacks.get(name)?.face===face)fallbacks.delete(name);});
    }
    return bytes;
  }
  // Some Chinese system faces have Han glyphs but no kana. The
  // neighbouring characters still use their selected Chinese face.
  const kana=/[\u3041-\u30ff\u31f0-\u31ff\uff65-\uff9f]/;
  function regionalPrograms(font,lang,shown){
    const list=[];
    let loaded=true;
    const add=(locale)=>{
      const name=substitute(font,locale);
      if(!name||name===font.postScriptName)return;
      const actual=regionalFace(font,locale);
      const bytes=actual||firstGlyphs?.(name,shown);
      if(!actual)loaded=false;
      if(bytes&&!list.includes(bytes))list.push(bytes);
    };
    add(lang);
    const serif=serifs.has(font.postScriptName);
    if(lang!=="ja"&&kana.test(shown))add(serif?"jp-serif":"ja");
    if(lang!=="ko"&&/[\uac00-\ud7af]/.test(shown))add(serif?"kr-serif":"ko");
    return {list,loaded};
  }
  let alternate,regional,nextProgram=0;
  const identifiers=new WeakMap();
  function identifier(bytes){
    let id=identifiers.get(bytes);
    if(!id){
      const slot=systemSlots.get(bytes.buffer)||0;
      identifiers.set(bytes,id=(++nextProgram&0xffffff)|(slot<<24));
    }
    return id;
  }
  function setRegional(bytes){
    if(regional===bytes)return true;
    const list=Array.isArray(bytes)?bytes:[bytes];
    if(Array.isArray(regional)&&regional.length===list.length&&list.every((v,i)=>regional[i]===v))return true;
    regional=undefined;
    for(const [index,item] of list.entries()){
      const p=api.regional_bytes(identifier(item),item.length,index);
      if(!p)return false;
      if(p!==1)new Uint8Array(api.memory.buffer,p,item.length).set(item);
    }
    // The caller can append a last resort if a first pass misses
    // punctuation. Preserve the exact list bound to the Rust programs.
    regional=Array.isArray(bytes)?bytes.slice():bytes;
    return true;
  }
  function setAlternate(bytes){
    if(alternate===bytes)return true;
    const p=api.fallback_bytes(bytes?.length||0);
    if(bytes){
      if(!p)return false;
      new Uint8Array(api.memory.buffer,p,bytes.length).set(bytes);
    }
    alternate=bytes;
    return true;
  }
  desktop.glyphReady=call("fonts/glyphs").then(async bytes=>{
    if(!bytes)return false;
    const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    for(let i=0;i<bytes.length;){
      const n=view.getUint16(i,true),length=view.getUint32(i+2,true);
      i+=6;
      const key=new TextDecoder().decode(bytes.subarray(i,i+n));
      i+=n;
      const data=bytes.subarray(i,i+length);
      i+=length;
      if(key==="shaper")module=await WebAssembly.compile(data);
      else if(key.startsWith("axis:"))axes.set(key.slice(5),new DataView(data.buffer,data.byteOffset).getFloat64(0,true));
      else builtinPrograms.set(key,data.slice());
    }
    for(const [name,bytes] of builtinPrograms){
      const backup=builtinPrograms.get(name+"-accents");
      if(backup)accents.set(bytes,backup);
    }
    return !!module;
  }).catch(()=>false);
  function release(){
    overlays.clear();overlayBytes=0;
    api=active=expires=null;alternate=regional=undefined;pendingShapes=null;
  }
  const encoder=new TextEncoder();
  const packed=colour=>colour.r|(colour.g<<8)|(colour.b<<16);
  const supported=colour=>[colour.r,colour.g,colour.b].every(v=>Number.isInteger(v)&&v>=0&&v<=255);

  function engine(){
    api ||= new WebAssembly.Instance(module,{system:{outlines}}).exports;
    clearTimeout(expires);
    expires=setTimeout(release,4000);
    return api;
  }
  function program(font){
    return font.source==="builtin"?builtinPrograms.get(font.file):programs.get(font.ink);
  }
  // Everything below uses the same immutable program as the shaper.
  // Never expose a mutable view of that program to a FontFace constructor.
  const tableViews=new WeakMap();
  function faceOf(buffer){
    if(!module||!(buffer instanceof ArrayBuffer)||buffer.byteLength<12||buffer.byteLength>24*1024*1024)return;
    const bytes=tableViews.get(buffer)||new Uint8Array(buffer);
    tableViews.set(buffer,bytes);
    engine();
    if(!activate(bytes))return;
    return api;
  }
  desktop.fontMeasures=buffer=>{
    try{
      const wasm=faceOf(buffer);
      const ptr=wasm?.type_measures();
      if(!ptr)return;
      const [cap,bottom,n]=new Float64Array(wasm.memory.buffer,ptr,3);
      let spaceKerns=null;
      if(n>=0){
        spaceKerns=new Map();
        const pairs=new Float64Array(wasm.memory.buffer,ptr+24,2*n);
        for(let i=0;i<pairs.length;i+=2)spaceKerns.set(String.fromCharCode(pairs[i]),pairs[i+1]);
      }
      return {cap:cap||null,bottom,spaceKerns};
    }catch{clearTimeout(expires);release();}
  };
  desktop.fontFeatures=buffer=>{
    try{
      const mask=faceOf(buffer)?.type_alternates();
      if(!mask)return;
      const calt=!!(mask&1);
      if(mask&8)return {calt,kept:null};
      if(!(mask&4))return {calt};
      return {calt,liga:!!(mask&2),kept(contextual,ligatures){
        let wasm,ptr;
        try{
          wasm=faceOf(buffer);
          ptr=wasm?.type_substitutions((contextual?1:0)|(ligatures?2:0));
        }catch{clearTimeout(expires);release();}
        // On memory pressure a plain twin still draws the original text.
        if(!ptr)return buffer.slice(0);
        const n=new Uint32Array(wasm.memory.buffer,ptr,1)[0];
        const patches=new Uint32Array(wasm.memory.buffer,ptr+4,2*n);
        const copy=buffer.slice(0),v=new DataView(copy);
        for(let i=0;i<patches.length;i+=2)v.setUint32(patches[i],patches[i+1]);
        return copy;
      }};
    }catch{clearTimeout(expires);release();}
  };
  function activate(bytes){
    if(active!==bytes){
      spanning++;
      const dst=api.font_bytes(identifier(bytes),bytes.length);
      if(!dst)return false;
      if(dst!==1)new Uint8Array(api.memory.buffer,dst,bytes.length).set(bytes);
      alternate=regional=undefined;
      active=bytes;
    }
    return true;
  }
  function prepare(bytes,text){
    if(!bytes||!text||text.length>16384||!activate(bytes))return false;
    if(!setAlternate(accents.get(bytes)))return false;
    // Resolve a missing combining sequence as one character when a
    // canonical precomposed form exists. Keep the editor's UTF-16 offsets.
    const src=encoder.encode(/[\u0300-\u036f]/.test(text)?text.normalize("NFC"):text);
    const ptr=api.text_bytes(src.length);
    if(!ptr)return false;
    new Uint8Array(api.memory.buffer,ptr,src.length).set(src);
    return true;
  }
  function styledFace(font,style){
    if(style.syntheticItalic&&font.postScriptName==="WildjessNormal"&&style.ligature!==false)
      return window.TypeRFonts.get("WildjessItalic")||font;
    return font;
  }
  // Probe only the same file we will draw with. A missing character,
  // small caps or a failed outline stays with the editor's canvas path.
  desktop.typeProbe=(font,style,ch)=>{
    if(!module||style.fontCaps==="smallCaps"||(ch&&ch.length!==1))return;
    font=styledFace(font,style);
    const bytes=program(font);
    if(!bytes)return;
    try{
      engine();
      if(!activate(bytes))return;
      const flags=features(style,!!style.tracking||style.syntheticBold,font);
      const n=api.type_probe(ch?ch.charCodeAt(0):0,flags);
      if(Number.isFinite(n))return n;
    }catch{clearTimeout(expires);release();}
  };
  function smallRatio(style,size,bytes){
    return style.fontCaps==="smallCaps"?Math.max(1,Math.round(size*.7))/pixels(size,bytes):1;
  }
  const alternatesByFace=new WeakMap();
  function keepsLigatures(font,context){
    const bytes=program(font);
    if(!bytes||font.source==="builtin")return false;
    let mask=alternatesByFace.get(bytes);
    if(mask==null){
      // A CSS twin can still be loading while the editor is measuring
      // the first frame. Use its source table, not a load completion race.
      engine();
      if(!activate(bytes))return false;
      mask=api.type_alternates();
      alternatesByFace.set(bytes,mask);
    }
    return !!(mask&4)&&!!(mask&(context?3:2));
  }
  function features(style,spacing,font){
    const liga=style.ligature!==false,context=style.contextualLigatures!==false;
    const kept=spacing&&liga&&keepsLigatures(font,context);
    const small=style.fontCaps==="smallCaps"?(1<<14)|(style.textLanguage==="turkishLanguage"?1<<16:0):0;
    const slant=style.syntheticItalic&&!font.italic?1<<15:0;
    return small|slant|(style.autoKern==="manual"?1:0)|(!liga||spacing&&!kept?2:0)|(!context?4:0)|(spacing&&!kept?8:0);
  }
  function scriptFlags(font,style,spacing){
    // CSS variants apply their change only after the twin loads. The
    // first frame uses the base substitutions of connected writing.
    const distinct=!spacing&&style.ligature===false;
    if((distinct||spacing&&style.ligature!==false)&&
       !window.TypeRFonts.variantOf(font,!distinct,style.contextualLigatures!==false,!!spacing)){
      return (1<<18)|(distinct?1<<23:10);
    }
    return 1<<18;
  }
  const complexScript=/[\u0300-\u036f\u0590-\u0fff\u1000-\u109f\u1780-\u17ff\u1e00-\u1eff]/;
  const textSymbol=/[☀☁☂☃★☆☎☞☹☺♠♡♥♣♦♪♫❤]/;
  const colorScript=/[\p{Emoji_Presentation}\u20e3\ufe0f]/u;
  const mixedEast=/[\u0370-\u052f]/;
  const contextual=/[\u0300-\u036f\u0590-\u1dff\u2060-\u20ff\u2e80-\uffff]/;
  // A canvas resolves the font size to hundredths of a CSS pixel. Match
  // its float precision before fitting the outline. Tiny differences are
  // amplified on circular SFX when negative tracking closes the entire path.
  const fp=Math.fround;
  const units=new WeakMap();
  function pixels(size,bytes,flags=0){
    const em=platform==="linux"&&units.get(bytes);
    if(em)return (api||engine()).strike_pixels(size,em,!!(flags&(1<<15)));
    return fp(Math.floor(fp(fp(size)*100))/100);
  }
  const extent=new Float32Array(1),bits=new Uint32Array(extent.buffer);
  function farEdge(start,end){
    extent[0]=end-start;
    // The box is stored as an origin and a nonnegative extent. Increase a
    // non-reversible subtraction by one float step to keep the far edge.
    if(extent[0]>0 && fp(start+extent[0])!==end)bits[0]++;
    return fp(start+extent[0]);
  }
  // A run can serve hundreds of candidate widths while finding a
  // balanced arrangement. Re-shape just the boundaries marked unsafe
  // by the font. Invalidate the handle on re-entry and on a font change.
  let spanning=0;
  desktop.glyphSpans=(font,style,shown,size,tracking)=>{
    if(!module||shown.length<8||style.syntheticItalic||style.fontCaps==="smallCaps"||
        !/^[\u0020-\u007e\u00a0-\u024f\u2000-\u206f]+$/.test(shown))return;
    const bytes=program(font);
    if(!bytes)return;
    if(systemSlots.has(bytes.buffer))return;
    ++spanning;
    try{
      engine();
      if(!prepare(bytes,shown))return;
      const generation=spanning;
      const em=api.prepare_spans(tracking,features(style,tracking,font),size,platform==="linux");
      if(!em)return;
      units.set(bytes,em);
      return (from,to)=>{
        if(generation!==spanning||active!==bytes)return NaN;
        return api.span_width(from,to);
      };
    }catch{clearTimeout(expires);release();return;}
  };
  let layouts=new WeakMap(),measured=0;
  function copyMetrics(ptr,color,text){
    if(!ptr)return null;
    const row=new Float64Array(api.memory.buffer,ptr,10).slice();
    if(color){
      const count=api.color_count();
      if(count){
        const src=encoder.encode(/[\u0300-\u036f]/.test(text)?text.normalize("NFC"):text);
        const decoder=new TextDecoder();
        const data=new Float64Array(api.memory.buffer,api.color_fragments(),count*4);
        const list=[];
        for(let i=0;i<data.length;i+=4){
          const start=data[i],end=start+data[i+1];
          if(end>src.length||start>=end)return row;
          list.push({text:decoder.decode(src.subarray(start,end)),x:data[i+2],flags:data[i+3]});
        }
        row.parts=list;
        measured+=count*128+src.length*2;
      }
    }
    return row;
  }
  // The text shaper already found visual positions and grapheme stops.
  // Request the bitmap strike at the resolution of the supersampled
  // layer, without shifting the next letter to its new advance.
  if(platform==="mac")desktop.colorText=(g,item,resolve,spacingOf,language,setFont)=>{
    if(item.upright||!colorScript.test(item.shown))return;
    const {size}=item,style=item.run.style,font=resolve(style);
    const m=desktop.measureGlyphs(font,style,item.shown,size,spacingOf(style),false,false,language(style),g.direction==="rtl");
    if(!m?.parts)return;
    const matrix=g.getTransform();
    const k=Math.min(64,Math.hypot(matrix.a,matrix.b));
    if(!(k>0))return;
    const write=(op,x,y)=>{
      for(const part of m.parts){
        const scale=part.flags&1&&k>1&&size<30?k:1;
        g.save();
        if("direction" in g)g.direction=part.flags&2?"rtl":"ltr";
        if(scale!==1){
          g.scale(1/scale,1/scale);
          setFont(g,style,size*scale,false);
          g.lineWidth*=scale;
        }
        g[op](part.text,(part.x*m.pixels+x)*scale,y*scale);
        g.restore();
      }
    };
    return {
      fillText(_s,x,y){write("fillText",x,y);},
      strokeText(_s,x,y){write("strokeText",x,y);}
    };
  };
  const cjkColumn=/^[\u0020-\u02ff\u2000-\u2fdf\u3000-\u312f\u3190-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff\ufe30-\ufe6f\uff01-\uff9f\uffe0-\uffe6\u{1b000}-\u{1b16f}\u{20000}-\u{3ffff}]+$/u;
  desktop.measureGlyphs=(font,style,shown,size,tracking,column=false,vertical=false,lang,rtl=false)=>{
    if(!module||!shown)return;
    font=styledFace(font,style);
    if(!column&&platform==="mac"&&(asian.test(shown)||shown.includes("→")))column="horizontal";
    const color=platform==="mac"&&(!column||column==="horizontal")&&(colorScript.test(shown)||textSymbol.test(shown));
    const scripts=(!column||column==="horizontal")&&(color||complexScript.test(shown)||column==="horizontal"&&(mixedEast.test(shown)||shown.includes("→")));
    if(!scripts&&contextual.test(shown)&&(!column||!cjkColumn.test(shown)))return;
    const bytes=program(font);
    if(!bytes)return;
    const langCode=column?languageCode(lang):0;
    const flags=features(style,tracking,font)|(scripts?scriptFlags(font,style,tracking):0)|(vertical?16:0)|(langCode<<5)|(column?256:0)|
      (color?(1<<29)|(rtl?1<<19:0)|((font.italic||style.syntheticItalic)?1<<30:0):0);
    let recent=layouts.get(bytes);
    if(!recent)layouts.set(bytes,recent=new Map());
    const small=smallRatio(style,size,bytes);
    const responsive=color||platform==="linux"||column||systemSlots.has(bytes.buffer);
    // Apple tracking uses the specified point size. Glyphs themselves
    // are drawn at the WebView's rounded hundredth of a pixel.
    const key=flags+"/"+tracking+"/"+small+"/"+(responsive?size+"/":"")+shown;
    let row=recent.get(key);
    if(row===undefined){
      try{
        engine();
        if(!prepare(bytes,shown))return;
        const ptr=api.measure_text(tracking,flags,small,size);
        row=copyMetrics(ptr,color,shown);
        if(row)units.set(bytes,row[7]);
        recent.set(key,row);
        measured+=192+key.length*2;
        if(measured>2*1024*1024){layouts=new WeakMap();measured=0;}
      }catch{clearTimeout(expires);release();return;}
    }
    if(row===null&&(!column||scripts||systemSlots.has(bytes.buffer)&&!asian.test(shown))&&platform==="mac"){
      try{
        engine();
        if(!prepare(bytes,shown))return;
        const ptr=withScript(bytes,font,style,shown,lang,bits=>api.measure_text(tracking,flags|bits,small,size));
        if(ptr){
          row=copyMetrics(ptr,color,shown);
          units.set(bytes,row[7]);
          recent.set(key,row);
        }else recent.set(key,false);
      }catch{clearTimeout(expires);release();return;}
    }
    if(!row&&column&&platform==="mac"&&column!=="axis"&&(asian.test(shown)||shown.includes("→"))){
      if(extras.test(shown)){
        const sign=punctuation(shown,lang,bytes);
        if(sign){
          try{
            engine();
            if(prepare(bytes,shown)&&setRegional(sign)){
              const mark=api.measure_text(tracking,flags|regionalFlags(font,lang),small,size);
              if(mark){
                row=new Float64Array(api.memory.buffer,mark,10).slice();
                units.set(bytes,row[7]);
                recent.set(key,row);
                remember(bytes,"c"+lang+"/"+shown,{alias:sign});
              }
            }
          }catch{clearTimeout(expires);release();return;}
        }
      }
    }
    if(!row&&column&&column!=="axis"&&(platform==="mac"||column===true)&&(asian.test(shown)||shown.includes("→"))){
      const {list,loaded}=regionalPrograms(font,lang,shown);
      const backup=list.length>1?list:list[0];
      if(backup){
        try{
          engine();
          if(!prepare(bytes,shown)||!setRegional(backup))return;
          const ptr=api.measure_text(tracking,flags|regionalFlags(font,lang),small,size);
          if(ptr){
            row=new Float64Array(api.memory.buffer,ptr,10).slice();
            units.set(bytes,row[7]);
            if(loaded)recent.set(key,row);
            remember(bytes,"c"+lang+"/"+shown,{alias:backup});
          }
        }catch{clearTimeout(expires);release();return;}
      }
    }
    if(!row)return;
    const px=pixels(size,bytes,flags);
    const left=fp(fp(row[1])*px),top=fp(fp(row[3])*px);
    const extra=tracking?(size-px)*tracking:0;
    return {
      width:row[0]*px+extra*row[8],
      parts:row.parts,pixels:px,
      actualBoundingBoxLeft:left,
      actualBoundingBoxRight:farEdge(-left,fp(fp(row[2])*px))+extra*row[9],
      actualBoundingBoxAscent:top,
      actualBoundingBoxDescent:farEdge(-top,fp(fp(row[4])*px)),
      fontBoundingBoxAscent:row[5]*px,fontBoundingBoxDescent:row[6]*px
    };
  };
  // The host's layout is authoritative. Shaping any unsupported run, a
  // missing glyph or an advance difference must leave the canvas untouched.
  // Geometry is immutable for a given layout and stroke. During a
  // colour drag, retain only the visible pixels from one pass per layout.
  // Eviction also runs on the short-lived shaper's idle timer.
  const overlays=new Map();
  let overlayBytes=0;
  function retainOverlay(lines,key,w,h){
    const size=api.overlay_size();
    if(!size)return;
    const previous=overlays.get(lines);
    if(previous){
      overlayBytes-=previous.bytes.length;
      overlays.delete(lines);
    }
    while(overlays.size>=256||overlayBytes+size>8*1024*1024){
      const first=overlays.keys().next().value;
      overlayBytes-=overlays.get(first).bytes.length;
      overlays.delete(first);
    }
    const bytes=new Uint8Array(api.memory.buffer,api.overlay_pixels(),size).slice();
    overlays.set(lines,{key,w,h,bytes});
    overlayBytes+=size;
  }
  function applyOverlay(ctx,lines,key,w,h,ink){
    const item=overlays.get(lines);
    if(item?.key!==key||item.w!==w||item.h!==h)return false;
    const input=api.overlay_input(item.bytes.length);
    if(!input)return false;
    new Uint8Array(api.memory.buffer,input,item.bytes.length).set(item.bytes);
    const ptr=api.overlay_paint(w*h,packed(ink));
    if(!ptr)return false;
    ctx.putImageData(new ImageData(new Uint8ClampedArray(api.memory.buffer,ptr,w*h*4),w,h),0,0);
    return true;
  }
  const strokePalettes=new Map();
  function strokePalette(ink,back,correct){
    const from=[back.r,back.g,back.b],to=[ink.r,ink.g,ink.b];
    if(!from.concat(to).every(v=>Number.isInteger(v)&&v>=0&&v<=255))return;
    const key=packed(ink)+":"+packed(back);
    let palette=strokePalettes.get(key);
    if(palette)return palette;
    // On an opaque outer border, its contribution is exactly 255-a.
    // Reproduce the renderer's channel rounding before gamma correction.
    palette=new Uint8ClampedArray(1024);
    for(let i=0;i<256;i++){
      for(let j=0;j<3;j++)palette[4*i+j]=Math.round((i*to[j]+(255-i)*from[j])/255);
      palette[4*i+3]=255;
    }
    correct(ink,back)?.(palette);
    if(strokePalettes.size>=16)strokePalettes.clear();
    strokePalettes.set(key,palette);
    return palette;
  }
  // Each coverage value is read back as straight RGBA before blending.
  // Ask the current canvas backend once per ink so low-alpha coloured
  // edges retain exactly its premultiply and unpremultiply rounding.
  const blendTables=new WeakMap();
  function coveragePalette(ink,gamma){
    let tables=blendTables.get(gamma);
    if(!tables)blendTables.set(gamma,tables=new Map());
    const colour=packed(ink);
    let palette=tables.get(colour);
    if(palette)return palette;
    const sheet=document.createElement("canvas");
    sheet.width=256;sheet.height=1;
    const probe=sheet.getContext("2d",{willReadFrequently:true});
    const data=new ImageData(256,1);
    for(let i=0;i<256;i++)data.data.set([ink.r,ink.g,ink.b,i],i*4);
    probe.putImageData(data,0,0);
    palette=probe.getImageData(0,0,256,1).data;
    sheet.width=0;
    for(let i=0;i<1024;i+=4){
      const a=palette[i+3];
      if(!a||a===255&&!gamma.faded)continue;
      const level=(palette[i]*77+palette[i+1]*150+palette[i+2]*29)>>8;
      palette[i+3]=(gamma.rows[level]||gamma.row(level))[a];
    }
    if(tables.size>=16)tables.clear();
    tables.set(colour,palette);
    return palette;
  }
  // One canvas per band. Repeated crops from a shared sheet may upload
  // the entire sheet on each draw. Copy pixels before the next Wasm call.
  function glyphAtlas(w,h){
    const ptr=api.text_atlas(w,h);
    if(!ptr)return;
    const {buffer}=api.memory;
    const [bounds,count,ink]=new Uint32Array(buffer,ptr,3);
    const boxes=new Uint32Array(buffer,bounds,count*4);
    const parts=[];
    let area=0;
    for(let i=0;i<boxes.length;i+=4){
      const x=boxes[i],y=boxes[i+1],width=boxes[i+2],height=boxes[i+3];
      const canvas=document.createElement("canvas");
      canvas.width=width;canvas.height=height;
      const ctx=canvas.getContext("2d",{willReadFrequently:true});
      const data=new Uint8ClampedArray(buffer,ink+area*4,width*height*4);
      ctx.putImageData(new ImageData(data,width,height),0,0);
      parts.push({x,y,canvas});
      area+=width*height;
    }
    return {width:w,height:h,parts,area};
  }
  desktop.drawGlyphs=(ctx,lines,x0,y0,zoom,antiAlias,ink,stroke,resolve,weightOf,spacingOf,vertical=false,languageOf,stemWidthOf,rtl=false,overlayKey,gamma,entry,under)=>{
    if(!module||(ink&&!supported(ink))||(stroke&&!supported(stroke.color)))return false;
    const {width:w,height:h}=ctx.canvas;
    if(!w||!h||w*h>2097152)return false;
    try{
      engine();
      if(overlayKey&&applyOverlay(ctx,lines,overlayKey,w,h,ink))return true;
      const thicken=lines.some(line=>line.m.placed.some(item=>item.run.style.syntheticBold&&weightOf(item.run.style,item.size,antiAlias).right>0));
      // System CJK curves frequently have overlapping components. The
      // winding number must saturate before averaging pixel coverage.
      const supersample=thicken||hasSystem&&lines.some(line=>line.m.placed.some(item=>{
        const font=resolve(item.run.style);
        const bytes=program(font);
        if(systemSlots.has(bytes?.buffer))return true;
        if(!asian.test(item.shown))return false;
        const name=substitute(font,languageOf?.(item.run.style));
        return systemSlots.has(fallbacks.get(name)?.bytes.buffer)||systemPrograms.has(name);
      }));
      const position=stroke?.position==="inner"?2:stroke?.position==="center"?1:0;
      const mode=position|(stroke?.part==="inside"?8:stroke?.part==="outside"?4:0)|(overlayKey?16:0);
      const alpha=stroke?.opacity==null?255:Math.round(Math.max(0,Math.min(100,stroke.opacity))*255/100);
      if(!api.begin_text(w,h,!!supersample,mode,alpha))return false;
      const pad=zoom===1?0:.75,base=stroke?packed(stroke.color):0;
      let current,colour=ink?packed(ink):0,outline=base,parts=0;
      for(const line of lines){
        for(const item of line.m.placed){
          if(!item.shown)continue;
          const style=item.run.style;
          const east=asian.test(item.shown)||item.shown.includes("→");
          if(platform==="mac"&&colorScript.test(item.shown))return false;
          const scripts=!vertical&&(complexScript.test(item.shown)||east&&mixedEast.test(item.shown));
          if(!scripts&&contextual.test(item.shown)&&(!(vertical||east)||!cjkColumn.test(item.shown)))return false;
          const font=styledFace(resolve(style),style),bytes=program(font);
          const own=style.color;
          const tone=ink?colour:own?packed({r:Math.round(own.red),g:Math.round(own.green),b:Math.round(own.blue)}):0;
          const tint=stroke&&style[stroke.tint??"strokeTint"];
          if(tint&&!supported(tint))return false;
          const rim=tint?packed(tint):base;
          // Adjacent runs can change outlines without changing the ink.
          if(current&&(current!==bytes||colour!==tone||rim!==outline)){
            if(++parts>512||!api.finish_text(pad,colour,outline,parts===1?1:2,false)||
                !api.begin_text(w,h,!!supersample,mode,alpha))return false;
          }
          if(!prepare(bytes,item.shown))return false;
          current=bytes;colour=tone;outline=rim;
          const weight=weightOf(style,item.size,antiAlias);
          const {upright:g,size,scaleX,scaleY}=item;
          const spacing=g?0:spacingOf(style)*size;
          let flags=features(style,spacing,font);
          if(scripts)flags|=scriptFlags(font,style,spacing)|(rtl?1<<19:0);
          // A layout object can outlive the font catalogue or our
          // bounded cache of fallback choices. Reacquire its faces
          // before painting if a notification cleared that cache.
          if(platform==="mac"&&(!vertical||systemSlots.has(bytes.buffer)&&!east)){
            const lang=east?languageOf?.(style):undefined;
            const key=alternateKey(style,item.shown,lang);
            const table=selected.get(bytes);
            let seen=table?.get(key);
            if(!seen&&(!layouts.has(bytes)||scripts||east&&extras.test(item.shown))){
              const normal=flags&~(1<<19)|(east?256|(languageCode(lang)<<5):0);
              const responsive=east||systemSlots.has(bytes.buffer);
              const row=normal+"/"+spacingOf(style)+"/"+smallRatio(style,size,bytes)+"/"+(responsive?size+"/":"")+item.shown;
              if(!layouts.get(bytes)?.has(row)){
                desktop.measureGlyphs(font,style,item.shown,size,spacingOf(style),false,false,lang);
                seen=selected.get(bytes)?.get(key);
                if(!prepare(bytes,item.shown))return false;
              }
            }
            if(seen){
              if(!setRegional(seen.alias))return false;
              flags|=seen.bits;
            }
          }
          if(weight.around)flags|=4096;
          const copies=weight.right||weight.down;
          if(copies&&weight.right+weight.page>.35*stemWidthOf(style)*size)flags|=1<<17;
          const edge=copies?0:weight.around+weight.page/Math.max(scaleX,scaleY);
          let x=line.x+item.x,y=line.baseline-item.shift;
          if(vertical||east){
            const lang=languageOf?.(style);
            flags|=256|(languageCode(lang)<<5);
            if(g)flags|=1<<28;
            if(g&&window.TypeRFonts.verticalOf(font))flags|=16;
            if(east&&(vertical||platform==="mac")&&!(flags&FALLBACK)){
              const name=substitute(font,lang);
              const spare=selected.get(bytes)?.get("c"+lang+"/"+item.shown)?.alias||fallbacks.get(name)?.bytes||provisional.get(name)?.bytes;
              if(spare&&spare!==bytes){
                if(!setRegional(spare))return false;
                flags|=regionalFlags(font,lang);
              }
            }
          }
          if(vertical){
            if(g){
              x+=(g.base+g.dy)*size*scaleY;
              y+=(.5-g.base)*size+(g.w/2-g.dx)*size*scaleX;
            }else flags|=2048;
            [x,y]=[-y,x];
          }
          const expected=g?g.w*size:!vertical&&line.m.placed.length===1?line.m.advance/scaleX:0;
          if(!api.add_text(x0+x,y0+y,pixels(size,bytes,flags),zoom,expected,spacing,
              edge,stroke?.size||0,flags,smallRatio(style,size,bytes),scaleX,scaleY,weight.right,weight.down,weight.page))return false;
        }
      }
      const table=under&&stroke&&ink&&!parts&&!overlayKey&&!mode&&alpha===255
        ?strokePalette(ink,stroke.color,under):gamma&&ink&&!stroke&&coveragePalette(ink,gamma);
      if(table){
        // All the outlines have been read. Reuse the text input buffer
        // for the final 256 RGBA values, one for each possible coverage.
        const slot=api.text_bytes(table.byteLength);
        if(!slot)return false;
        new Uint8Array(api.memory.buffer,slot,table.byteLength).set(table);
      }
      const ptr=api.finish_text(pad,colour,outline,parts?3:0,!table?0:stroke?2:1);
      if(!ptr)return false;
      if(overlayKey)retainOverlay(lines,overlayKey,w,h);
      const atlas=table&&entry&&w*h>256*1024&&glyphAtlas(w,h);
      if(atlas){
        entry.canvas=atlas.parts[0].canvas;
        entry.atlas=atlas;
      }else{
        ctx.putImageData(new ImageData(new Uint8ClampedArray(api.memory.buffer,ptr,w*h*4),w,h),0,0);
      }
      return table?"blended":true;
    }catch{
      // Traps (e.g. geometry over budget) may leave a Wasm instance dirty.
      clearTimeout(expires);
      release();
      return false;
    }
  };
}
