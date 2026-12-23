// Neighbourhood filters operate only on the selection and its halo. The
// original alpha is kept, including at transparent edges of a cut-out.
"use strict";
function median(input, out, w, h, radius, threshold) {
  const fine = new Int32Array(256), coarse = new Int32Array(16);
  for (let channel = 0; channel < 3; channel++) {
    for (let y = 0; y < h; y++) {
      fine.fill(0); coarse.fill(0);
      const start = Math.max(0,y-radius), end = Math.min(h,y+radius+1);
      let count = 0;
      const column = (x,delta) => {
        if (x < 0 || x >= w) return;
        for (let row=start, i=(row*w+x)*4; row<end; row++, i+=w*4) {
          if (!input[i+3]) continue;
          const value = input[i+channel];
          fine[value] += delta;
          coarse[value>>4] += delta;
          count += delta;
        }
      };
      for (let x=0;x<radius;x++) column(x,1);
      for (let x=0;x<w;x++) {
        column(x+radius,1);
        column(x-radius-1,-1);
        const i = (y*w+x)*4;
        if (!input[i+3]) continue;
        let rank = count >> 1, bin = 0;
        while (rank >= coarse[bin]) rank -= coarse[bin++];
        let m = bin << 4;
        while (rank >= fine[m]) rank -= fine[m++];
        if (Math.abs(input[i+channel]-m) > threshold) out[i+channel] = m;
      }
    }
  }
}

// Three separable box passes approximate a Gaussian without depending on
// OffscreenCanvas.filter. The moving sums cost the same at every radius.
function lowPass(source,w,h,sigma) {
  const size = w*h;
  const temp = new Float32Array(size), line = new Float32Array(size);
  const small = Math.max(0,Math.floor((Math.sqrt(4*sigma*sigma+1)-1)/2));
  const large = Math.round((sigma*sigma-small*(small+1))/(2*(small+1)/3));
  const pass = (from,to,count,length,stride,step,r) => {
    for (let k=0,base=0;k<count;k++,base+=step) {
      let sum = from[base]*(r+1);
      for (let i=1;i<=r;i++) sum += from[base+Math.min(i,length-1)*stride];
      for (let i=0;i<length;i++) {
        to[base+i*stride] = sum/(r*2+1);
        sum += from[base+Math.min(i+r+1,length-1)*stride]-from[base+Math.max(0,i-r)*stride];
      }
    }
  };
  return (channel) => {
    for (let i=0;i<size;i++) line[i] = channel === 3 ? source[4*i+3] : source[4*i+channel]*source[4*i+3];
    for (let i=0;i<3;i++) {
      const r = i < large ? small+1 : small;
      pass(line,temp,h,w,1,w,r);
      pass(temp,line,w,h,w,1,r);
    }
    return line;
  };
}
// Estimate the background from the dominant colours on the perimeter, then
// flood only connected pixels. Enclosed highlights survive on an inked figure.
function subject(pixels,tolerance) {
  const {width:w,height:h,data:p} = pixels;
  const colors = new Map(), n = w*h;
  const perimeter = (visit) => {
    for (let x=0;x<w;x++) { visit(x); visit(n-w+x); }
    for (let y=1;y<h-1;y++) { visit(y*w); visit(y*w+w-1); }
  };
  perimeter(i => {
    const k = i*4;
    const key = !p[k+3] ? -1 : (p[k]>>4)*256+(p[k+1]>>4)*16+(p[k+2]>>4);
    let sample = colors.get(key);
    if (!sample) colors.set(key,sample = [0,0,0,0,0]);
    for (let c=0;c<4;c++) sample[c] += p[k+c];
    sample[4]++;
  });
  const samples = [...colors.values()].sort((a,b) => b[4]-a[4]);
  const palette = samples.slice(0,8).filter(c => c[4] >= samples[0][4]*0.1).map(c => c.map(v => v/c[4]));
  const seen = new Uint8Array(n), queue = new Uint32Array(n);
  let length = 0;
  const limit = tolerance*tolerance*3;
  const visit = i => {
    if (seen[i]) return;
    seen[i] = 1;
    const k = i*4;
    for (const [r,g,b,a] of palette) {
      if (p[k+3] && (a === 0 || (p[k]-r)**2+(p[k+1]-g)**2+(p[k+2]-b)**2 > limit)) continue;
      seen[i] = 2;
      queue[length++] = i;
      break;
    }
  };
  perimeter(visit);
  for (let j=0;j<length;j++) {
    const i = queue[j];
    if (i%w) visit(i-1);
    if (i%w !== w-1) visit(i+1);
    if (i >= w) visit(i-w);
    if (i+w < n) visit(i+w);
  }
  for (let i=0;i<n;i++) if (seen[i] === 2) p[i*4+3] = 0;
}
self.onmessage = ({ data: {mode,v,pixels,mask} }) => {
  const {width:w,height:h,data:p} = pixels;
  if (mode === "subject" || mode === "channel") {
    if (mode === "subject") subject(pixels,+v.tolerance);
    else for (let i=0;i<p.length;i+=4) {
      const light = v.channel === "rgb" ? 0.299*p[i]+0.587*p[i+1]+0.114*p[i+2] : p[i+(+v.channel)];
      const value = v.channel === "3" ? light : light*p[i+3]/255;
      p[i+3] = v.inverse ? 255-value : value;
    }
    self.postMessage(pixels,[p.buffer]);
    return;
  }
  if (mode === "deform") {
    importScripts("deform.js");
    const result = self.TypeRDeform.render(pixels,v,mask);
    self.postMessage(result,[result.data.buffer]);
    return;
  }
  const out = p.slice();
  if (mode === "sharp") {
    const blur = lowPass(p,w,h,+v.radius);
    const alpha = blur(3).slice();
    for (let channel=0;channel<3;channel++) {
      const low = blur(channel);
      for (let i=0,k=channel;i<alpha.length;i++,k+=4) if (p[4*i+3] && alpha[i]) {
        const d = p[k]-low[i]/alpha[i];
        if (Math.abs(d) > +v.threshold) out[k] += d*v.strength/100;
      }
    }
  } else if (mode === "noise") {
    const random = () => (Math.random()*2-1)*v.strength*2.55;
    for (let i=0;i<p.length;i+=4) if (p[i+3]) {
      const value = random();
      out[i] += value;
      out[i+1] += v.gray ? value : random();
      out[i+2] += v.gray ? value : random();
    }
  } else median(p,out,w,h,+v.radius,+v.threshold || 0);
  if (mask) {
    for (let i=0;i<p.length;i+=4) {
      const a = mask.data[i+3]/255;
      for (let k=i;k<i+3;k++) out[k] = p[k]+(out[k]-p[k])*a;
    }
  }
  self.postMessage(new ImageData(out,w,h),[out.buffer]);
};
