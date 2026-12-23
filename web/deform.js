// The preview and the worker share the inverse map. Coordinates in [0,1]
// keep the handles independent of preview size and screen scale.
(function (root) {
  "use strict";
  const clamp = (x,max) => Math.min(max,Math.max(0,x));
  function field(width,height) {
    const scale = Math.min(1,512/Math.max(width,height));
    const cols = Math.max(2,Math.ceil(width*scale)), rows = Math.max(2,Math.ceil(height*scale));
    return {cols,rows,dx:new Float32Array((cols+1)*(rows+1)),dy:new Float32Array((cols+1)*(rows+1))};
  }
  function interpolate(data,stride,i,x,y) {
    return (data[i]*(1-x)+data[i+1]*x)*(1-y)+(data[i+stride]*(1-x)+data[i+stride+1]*x)*y;
  }
  function dab(map,x,y,mx,my,rx,ry,power,restore) {
    const {cols,rows,dx,dy} = map, stride = cols+1;
    const minX = Math.max(0,Math.floor((x-rx)*cols)), maxX = Math.min(cols,Math.ceil((x+rx)*cols));
    const minY = Math.max(0,Math.floor((y-ry)*rows)), maxY = Math.min(rows,Math.ceil((y+ry)*rows));
    if (maxX < minX || maxY < minY) return;
    const region = (maxX-minX+1)*(maxY-minY+1);
    const next = new Float32Array(region*2);
    let at = 0;
    for (let j=minY;j<=maxY;j++) for (let i=minX;i<=maxX;i++) {
      const index = j*stride+i;
      const d = ((i/cols-x)/rx)**2+((j/rows-y)/ry)**2;
      const k = Math.max(0,1-d)**2*power;
      if (restore || !k) {
        next[at++] = dx[index]*(1-k);
        next[at++] = dy[index]*(1-k);
      } else {
        const u = clamp(i-mx*k*cols,cols), v = clamp(j-my*k*rows,rows);
        const a = Math.min(cols-1,Math.floor(u)), b = Math.min(rows-1,Math.floor(v));
        next[at++] = interpolate(dx,stride,b*stride+a,u-a,v-b)-mx*k;
        next[at++] = interpolate(dy,stride,b*stride+a,u-a,v-b)-my*k;
      }
    }
    at = 0;
    for (let j=minY;j<=maxY;j++) for (let i=minX;i<=maxX;i++) {
      const index = j*stride+i;
      dx[index] = next[at++];
      dy[index] = next[at++];
    }
  }
  // A fixed border keeps the edit inside the selected patch. Each interior
  // handle moves the neighbouring cells with a smooth falloff. Invert this
  // small map once, then use the same sampler as Liquify on the original.
  function meshPoint(points,u,v) {
    const x = Math.min(3,Math.floor(4*u)), y = Math.min(3,Math.floor(4*v));
    const smooth = t => t*t*(3-2*t);
    const a = smooth(u*4-x), b = smooth(v*4-y);
    let dx = 0, dy = 0;
    for (let j=0;j<=1;j++) for (let i=0;i<=1;i++) {
      const weight = (i?a:1-a)*(j?b:1-b);
      const point = points[(y+j)*5+x+i];
      dx += weight*(point[0]-(x+i)/4);
      dy += weight*(point[1]-(y+j)/4);
    }
    return [u+dx,v+dy];
  }
  function mesh(points) {
    const map = field(128,128);
    for (let j=0,k=0;j<=128;j++) for (let i=0;i<=128;i++,k++) {
      const x = i/128, y = j/128;
      let u = x, v = y;
      for (let t=0;t<12;t++) {
        const [px,py] = meshPoint(points,u,v);
        if (Math.abs(px-x)+Math.abs(py-y)<1e-6) break;
        u = clamp(u+x-px,1);
        v = clamp(v+y-py,1);
      }
      map.dx[k] = u-x;
      map.dy[k] = v-y;
    }
    return map;
  }
  // Premultiplied samples keep the edges of a cut-out free of dark fringes.
  function render(pixels,settings,mask) {
    const {width:w,height:h,data:p} = pixels;
    const out = new ImageData(w,h), q = out.data;
    const {map,matrix} = settings, stride = map?.cols+1;
    const [a,b,c,d,e,f,g,hp] = matrix || [];
    const A = e-f*hp, B = c*hp-b, C = b*f-c*e;
    const D = f*g-d, E = a-c*g, F = c*d-a*f;
    const G = d*hp-e*g, H = b*g-a*hp, I = a*e-b*d;
    for (let y=0,k=0;y<h;y++) for (let x=0;x<w;x++,k+=4) {
      const u = (x+0.5)/w, v = (y+0.5)/h;
      const strength = mask ? mask.data[k+3]/255 : 1;
      let sx, sy;
      if (map) {
        const fx = u*map.cols, fy = v*map.rows, i = Math.floor(fx), j = Math.floor(fy);
        sx = x+w*interpolate(map.dx,stride,j*stride+i,fx-i,fy-j);
        sy = y+h*interpolate(map.dy,stride,j*stride+i,fx-i,fy-j);
      } else {
        const z = G*u+H*v+I;
        sx = (A*u+B*v+C)*w/z-0.5;
        sy = (D*u+E*v+F)*h/z-0.5;
      }
      if (!strength || (sx === x && sy === y)) {
        q[k]=p[k]; q[k+1]=p[k+1]; q[k+2]=p[k+2]; q[k+3]=p[k+3];
        continue;
      }
      if (map) { sx = clamp(sx,w-1); sy = clamp(sy,h-1); }
      if (!Number.isFinite(sx) || !Number.isFinite(sy) || sx < -1 || sy < -1 || sx > w || sy > h) { sx = -2; sy = -2; }
      const x0 = Math.floor(sx), y0 = Math.floor(sy);
      let alpha = p[k+3]*(1-strength), r = alpha*p[k], green = alpha*p[k+1], blue = alpha*p[k+2];
      for (let j=y0;j<=y0+1;j++) for (let i=x0;i<=x0+1;i++) {
        if (j<0 || j>=h || i<0 || i>=w) continue;
        const pos = (j*w+i)*4;
        const weight = p[pos+3]*(1-Math.abs(i-sx))*(1-Math.abs(j-sy))*strength;
        alpha += weight;
        r += weight*p[pos]; green += weight*p[pos+1]; blue += weight*p[pos+2];
      }
      if (alpha) {
        q[k] = r/alpha; q[k+1] = green/alpha; q[k+2] = blue/alpha; q[k+3] = alpha;
      }
    }
    return out;
  }
  root.TypeRDeform = {field,dab,render,meshPoint,mesh};
})(self);
