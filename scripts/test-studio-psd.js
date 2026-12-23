// Diagnostic du rendu des PSD. Les fichiers restent en mémoire, dans un profil temporaire.
// Exécution depuis le dépôt avec les dépendances de desktop et Chrome installé.
const { boot } = require("./whats-new-demos/harness");

async function main() {
  process.env.PORT = "0";
  const storage = {
    "typer.web.storage": JSON.stringify({ notFirstTime: false, whatsNewSeen: "3.0", checkUpdates: false }),
  };
  const { page, server, browser } = await boot({ temporary: true, storage });
  try {
    const results = await page.evaluate(async () => {
      const ag = await TypeRPSD.library();
      const PS = TypeRPhotoshop;
      const gray = (value) => {
        const canvas = PS.newCanvas(32, 32);
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = `rgb(${value},${value},${value})`;
        ctx.fillRect(0, 0, 32, 32);
        return canvas;
      };
      const pixel = (canvas) => Array.from(canvas.getContext("2d").getImageData(16, 16, 1, 1).data);

      // Seul le sélecteur de destination est simulé. Le PNG passe par l’export de Studio.
      let png;
      window.showSaveFilePicker = async () => ({
        kind: "file",
        name: "test.png",
        createWritable: async () => ({ write: async (data) => { png = data; }, close: async () => {} }),
      });

      const levels = { shadowInput: 80, highlightInput: 255, shadowOutput: 0, highlightOutput: 255, midtoneInput: 1 };
      const reverse = [{ input: 0, output: 255 }, { input: 255, output: 0 }];
      const adjustments = [
        [{ type: "invert" }, 191],
        [{ type: "threshold", level: 128 }, 0],
        [{ type: "levels", channels: [levels] }, 0],
        [{ type: "curves", channels: [reverse] }, 191],
      ];
      const blends = [["multiply", 96], ["linear burn", 65], ["subtract", 64], ["lighter color", 192]];
      const out = [];
      for (const [effect, expected] of [...adjustments, ...blends]) {
        const blend = typeof effect === "string";
        const name = (blend ? effect : effect.type) + ".psd";
        const top = blend ? { name: effect, blendMode: effect, canvas: gray(128) } : { name: effect.type, adjustment: effect };
        const data = ag.writePsdUint8Array({
          width: 32, height: 32, canvas: gray(expected),
          children: [{ name: "Background", canvas: gray(blend ? 192 : 64) }, top],
        });
        const doc = await PS.ops.openBlob(new File([data], name), name);
        const view = gray(255);
        PS.paintDoc(doc, view.getContext("2d"), { screen: true });
        png = null;
        await TypeRApp.exportImage("image/png");
        if (!png) throw new Error("Export PNG manquant pour " + name);
        const decoded = await createImageBitmap(png);
        const image = PS.newCanvas(32, 32);
        image.getContext("2d").drawImage(decoded, 0, 0);
        decoded.close();
        const resaved = ag.readPsd(await TypeRPSD.write(doc));
        const saved = resaved.children.at(-1);
        const screen = pixel(view), exported = pixel(image), composite = pixel(resaved.canvas);
        const matches = (rgba) => rgba.every((v, i) => v === (i === 3 ? 255 : expected));
        out.push({
          fichier: name, attendu: expected, écran: screen[0], PNG: exported[0], composite: composite[0],
          conforme: [screen, exported, composite].every(matches),
          paramètrePSD: blend ? saved.blendMode : JSON.stringify(saved.adjustment),
        });
      }
      return out;
    });
    console.table(results);
    require("node:assert/strict").ok(results.every((r) => r.conforme));
    const extra = await page.evaluate(async () => {
      const ps = TypeRPhotoshop;
      const paint = (doc,x = 0,y = 0) => {
        const c = ps.newCanvas(doc.width,doc.height);
        const ctx = c.getContext("2d",{willReadFrequently:true});
        ps.paintDoc(doc,ctx);
        return ctx.getImageData(x,y,1,1).data[0];
      };
      const doc = ps.ops.newDocument({ name:"mask",width:2048,height:3072,resolution:72,background:"#404040" });
      const c = ps.newCanvas(96,64);
      const ctx = c.getContext("2d");
      ctx.fillStyle = "#fff";
      ctx.fillRect(0,0,96,64);
      const mask = {left:32,top:54,right:128,bottom:118,canvas:c,defaultColor:0,paint:[]};
      const make = fields => ps.newRaster("test",{adjustment:true,raw:{adjustment:{type:"invert"}},...fields});
      const test = layer => ({ ...doc,state:{...doc.state,layers:[doc.state.layers[0],layer]} });
      const target = test(make({mask}));
      const rendered = ps.newCanvas(doc.width,doc.height), g = rendered.getContext("2d",{willReadFrequently:true});
      const read = g.getImageData.bind(g);
      let area = 0;
      g.getImageData = (x,y,w,h) => { area += w*h; return read(x,y,w,h); };
      ps.paintDoc(target,g,{screen:true});
      const region = [area,read(32,54,1,1).data[0],read(0,0,1,1).data[0]];
      const tiny = ps.ops.newDocument({ name:"blend",width:32,height:32,resolution:72,background:"#404040" });
      const view = (layer) => ({...tiny,state:{...tiny.state,layers:[tiny.state.layers[0],layer]}});
      const multiply = paint(view(make({blend:"multiply"})));
      const half = paint(view(make({opacity:0.5})));
      const clipped = paint(view(make({clipping:true})));
      const ranged = ps.newRaster("blend",{bitmap:c,raw:{blendingRanges:{compositeGrayBlendSource:[0,0,255,255],
        compositeGraphBlendDestinationRange:[128,128,255,255],ranges:[]}}});
      const blendIf = paint(view(ranged));
      const d = view({...ranged,raw:null,blend:"dissolve",opacity:0.5});
      const dots = () => {
        const canvas = ps.newCanvas(32,32), ctx = canvas.getContext("2d");
        ps.paintDoc(d,ctx);
        return [...ctx.getImageData(0,0,32,32).data].filter((_,i)=>!(i%4));
      };
      const first = dots(), second = dots();
      return { region,multiply,half,clipped,blendIf,stable:first.every((v,i)=>v===second[i]), colors:[...new Set(first)].sort((a,b)=>a-b) };
    });
    require("node:assert/strict").deepEqual(extra,{region:[6144,191,64],multiply:48,half:128,clipped:191,blendIf:64,stable:true,colors:[64,255]});
    console.log("Masked adjustment read 6144 of 6291456 pixels. Multiply, opacity, clipping, Blend If and Dissolve OK");
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
