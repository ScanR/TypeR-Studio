"use strict";
const path=require("node:path"),fs=require("node:fs"),vm=require("node:vm");
const codes=["de","en","es","fr","it","pl","pt","ru","tr","uk"];
const web=path.resolve(__dirname,"../../../web");
function words(language,large=false){
  const window={};
  const source=language==="en"?"fr":language;
  vm.runInNewContext(fs.readFileSync(path.join(web,"strings",source+".js"),"utf8"),{window});
  const catalog=window.TYPER_WEB_STRINGS[source];
  const content=(language==="en"?Object.keys(catalog):Object.values(catalog)).join(" ");
  const all=Array.from(new Set(content.match(/[\p{L}\p{M}'’]{4,}/gu)));
  const extra=["aujourd'hui","l'ambition","voyageur","impitoyablement","déshydratation","taxi","travailler","IGNORÉE","l’architecture",
    "İSTANBUL","IĞDIR","Günaydın","lambadaki","s’habiller","récompense","associates","ABRACADABRA","œuvre","extraordinaire","HARDWARE","papier-mâché",
    "schreiben","Fußballöffnung","Έτοιμο","qu’ils","aujourd’hui","L’EXPÉRIENCE","«bonjour…»","puisqu’aujourd’hui","au'honneur","lorsque","inclusif",
    "сперва","бизнесмен","карандаш","виходити","їжаками","おはよう","microédition","voyage","examen","archive","centimètres","apercevoir","unforgettable"];
  const id=language==="en"?"enUs":language;
  const raw=fs.readFileSync(path.join(web,"vendor","hyphen",id+"Patterns.js"),"utf8").split("export default ")[1].trim().replace(/;$/,"");
  const exceptions=Object.keys(JSON.parse(raw)[2]);
  const actual=large?all:all.slice(0,200);
  return [...new Set([...extra,...exceptions,...actual,...actual.slice(0,large?1500:70).map(s=>s.toLocaleUpperCase(language))])];
}
module.exports={codes,words};
