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
let catalogue;
const invalidateFaces=()=>{catalogue=undefined;};
listen("fonts-changed",invalidateFaces);
window.queryLocalFonts = async ({postscriptNames}={}) => {
  const names = postscriptNames && new Set(postscriptNames);
  const pending=catalogue ||= call("fonts/list").then(list=>list.map(({id,revision,index,...meta})=>({
    ...meta,blob:async()=>{
      const bytes=await call("fonts/read",{id,revision,index});
      if (!bytes) throw new DOMException(meta.fullName,"NotReadableError");
      return new Blob([bytes]);
    }
  })));
  let faces;
  try{faces=await pending;}
  catch(error){if(catalogue===pending)invalidateFaces();throw error;}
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
  windowsFontFiles:()=>call("fonts/windows"),
  readWindowsFont:(id,revision)=>call("fonts/read",{id,revision}),
  newFonts:async()=>{
    const recent=await call("fonts/recent");
    if(recent.length)invalidateFaces();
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
  // Retain a view, not another copy. Releasing a face releases its program.
  desktop.fontInk=buffer=>{
    if(!(buffer instanceof ArrayBuffer)||buffer.byteLength<12||buffer.byteLength>8*1024*1024)return;
    const token={};
    programs.set(token,new Uint8Array(buffer));
    return token;
  };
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
      else builtinPrograms.set(key,data.slice());
    }
    for(const [name,bytes] of builtinPrograms){
      const backup=builtinPrograms.get(name+"-accents");
      if(backup)accents.set(bytes,backup);
    }
    return !!module;
  }).catch(()=>false);
  function release(){
    api=active=expires=null;
  }
  const encoder=new TextEncoder();
  const packed=colour=>colour.r|(colour.g<<8)|(colour.b<<16);
  const supported=colour=>[colour.r,colour.g,colour.b].every(v=>Number.isInteger(v)&&v>=0&&v<=255);

  function engine(){
    api ||= new WebAssembly.Instance(module).exports;
    clearTimeout(expires);
    expires=setTimeout(release,4000);
    return api;
  }
  function program(font){
    return font.source==="builtin"?builtinPrograms.get(font.file):programs.get(font.ink);
  }
  function prepare(bytes,text){
    if(!bytes||!text||text.length>16384)return false;
    if(active!==bytes){
      spanning++;
      const dst=api.font_bytes(bytes.length);
      if(!dst)return false;
      new Uint8Array(api.memory.buffer,dst,bytes.length).set(bytes);
      const backup=accents.get(bytes);
      if(backup){
        const p=api.fallback_bytes(backup.length);
        if(p)new Uint8Array(api.memory.buffer,p,backup.length).set(backup);
      }
      active=bytes;
    }
    const src=encoder.encode(text);
    const ptr=api.text_bytes(src.length);
    if(!ptr)return false;
    new Uint8Array(api.memory.buffer,ptr,src.length).set(src);
    return true;
  }
  function features(style,spacing){
    return (style.autoKern==="manual"?1:0)|(style.ligature===false||spacing?10:0)|(style.contextualLigatures===false?4:0);
  }
  const contextual=/[\u0300-\u036f\u0590-\u1dff\u2060-\uffff]/;
  // A canvas resolves the font size to hundredths of a CSS pixel. Match
  // its float precision before fitting the outline. Tiny differences are
  // amplified on circular SFX when negative tracking closes the entire path.
  const fp=Math.fround;
  const units=new WeakMap();
  function pixels(size,bytes){
    const px=fp(Math.floor(fp(fp(size)*100))/100);
    if(platform!=="linux")return px;
    // In the Linux reference, FreeType first quantises to 26.6 pixels
    // and applies the font's 16.16 scale. Large outlines use a 64 px base.
    const em=units.get(bytes);
    if(!em)return px;
    const hint=px>256?64:px;
    return Math.round(Math.floor(hint*64)*65536/em)*em/4194304*(px>256?px/64:1);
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
    ++spanning;
    try{
      engine();
      if(!prepare(bytes,shown))return;
      const generation=spanning;
      const em=api.prepare_spans(tracking,features(style,tracking));
      if(!em)return;
      units.set(bytes,em);
      const px=pixels(size,bytes),extra=tracking?(size-px)*tracking:0;
      return (from,to)=>{
        if(generation!==spanning||active!==bytes)return NaN;
        return api.span_width(from,to)*px+extra*(to-from);
      };
    }catch{clearTimeout(expires);release();return;}
  };
  let layouts=new WeakMap(),measured=0;
  desktop.measureGlyphs=(font,style,shown,size,tracking)=>{
    if(!module||!shown||style.syntheticItalic||style.fontCaps==="smallCaps"||contextual.test(shown))return;
    const bytes=program(font);
    if(!bytes)return;
    const flags=features(style,tracking);
    let recent=layouts.get(bytes);
    if(!recent)layouts.set(bytes,recent=new Map());
    const key=flags+"/"+tracking+"/"+shown;
    let row=recent.get(key);
    if(row===undefined){
      try{
        engine();
        if(!prepare(bytes,shown))return;
        const ptr=api.measure_text(tracking,flags);
        row=ptr?new Float64Array(api.memory.buffer,ptr,8).slice():null;
        if(row)units.set(bytes,row[7]);
        recent.set(key,row);
        measured+=192+key.length*2;
        if(measured>2*1024*1024){layouts=new WeakMap();measured=0;}
      }catch{clearTimeout(expires);release();return;}
    }
    if(!row)return;
    const px=pixels(size,bytes);
    const left=fp(fp(row[1])*px),top=fp(fp(row[3])*px);
    const extra=tracking?(size-px)*tracking:0;
    return {
      width:row[0]*px+extra*shown.length,
      actualBoundingBoxLeft:left,
      actualBoundingBoxRight:farEdge(-left,fp(fp(row[2])*px))+extra*(shown.length-1),
      actualBoundingBoxAscent:top,
      actualBoundingBoxDescent:farEdge(-top,fp(fp(row[4])*px)),
      fontBoundingBoxAscent:row[5]*px,fontBoundingBoxDescent:row[6]*px
    };
  };
  // The host's layout is authoritative. Shaping any unsupported run, a
  // missing glyph or an advance difference must leave the canvas untouched.
  desktop.drawGlyphs=(ctx,lines,x0,y0,zoom,antiAlias,ink,stroke,resolve,weightOf,spacingOf)=>{
    if(!module||!ink||!supported(ink)||(stroke&&!supported(stroke.color)))return false;
    const {width:w,height:h}=ctx.canvas;
    if(!w||!h||w*h>2097152)return false;
    try{
      engine();
      if(!api.begin_text(w,h))return false;
      let current;
      for(const line of lines){
        for(const item of line.m.placed){
          if(!item.shown)continue;
          const style=item.run.style;
          if(style.syntheticItalic||style.syntheticBold||style.fontCaps==="smallCaps"||item.upright||
            item.scaleX!==1||item.scaleY!==1||contextual.test(item.shown))return false;
          const bytes=program(resolve(style));
          // Separate typefaces can use opposite winding conventions.
          if(current&&current!==bytes||!prepare(bytes,item.shown))return false;
          current=bytes;
          const weight=weightOf(style,item.size,antiAlias);
          const spacing=spacingOf(style)*item.size;
          const flags=features(style,spacing);
          const expected=line.m.placed.length===1?line.m.advance:0;
          if(!api.add_text(x0+line.x+item.x,y0+line.baseline-item.shift,pixels(item.size,bytes),zoom,expected,spacing,
              weight.page,stroke?.size||0,flags))return false;
        }
      }
      const ptr=api.finish_text(zoom===1?0:.75,packed(ink),stroke?packed(stroke.color):0);
      ctx.putImageData(new ImageData(new Uint8ClampedArray(api.memory.buffer,ptr,w*h*4),w,h),0,0);
      return true;
    }catch{
      // Traps (e.g. geometry over budget) may leave a Wasm instance dirty.
      clearTimeout(expires);
      release();
      return false;
    }
  };
}
