// Bounded deterministic procedural PBR generator, independent of the scene/UI.
// Periodic value-noise octaves and running-bond signed-distance brick pattern
// are adapted from Material Maker's perlin.mmg and bricks.mmg, commit
// bc8ed144edba4229d50913ad485664b7bc40b6af. See procedural-material-license.js.
// Other patterns, preset parameters, channel derivation and JS implementation
// are authored for BoxLab; no external shader code is executed at runtime.
import './procedural-material-license.js';
import {encodeNomadColourPNG,encodeNomadDataPNG,encodeNomadScalarPNG,encodeNomadHeight16PNG} from './nomad-scalar-png.js';

const base={
 version:1,seed:17,scale:4,detail:.55,relief:.45,roughness:.65,metalness:0,
 color:'#bcb6aa',accent:'#5d5953',includeHeight:false
};
/** @type {Array<[string,string,Partial<typeof base>]>} */
const presets=[
 ['brick','Running bond brick',{scale:4,color:'#b65d3f',accent:'#a9a297',detail:.62,relief:.8,roughness:.83}],
 ['wood','Timber grain',{scale:6,color:'#b78958',accent:'#624329',detail:.65,relief:.32,roughness:.62}],
 ['worn-metal','Weathered metal',{scale:4,color:'#979b9f',accent:'#80502e',detail:.75,relief:.4,roughness:.45,metalness:1}],
 ['concrete','Concrete',{scale:3,color:'#c2c0b8',accent:'#75736c',detail:.52,relief:.25,roughness:.82}],
 ['stone','Coursed stone',{scale:4,color:'#9c978d',accent:'#494640',detail:.64,relief:.72,roughness:.78}],
 ['tiles','Ceramic tiles',{scale:4,color:'#74959b',accent:'#d5d2c5',detail:.28,relief:.8,roughness:.22}],
 ['marble','Veined marble',{scale:3,color:'#e2dcd1',accent:'#797879',detail:.52,relief:.12,roughness:.26}],
 ['fabric','Woven textile',{scale:12,color:'#9a8171',accent:'#5e4d42',detail:.55,relief:.53,roughness:.91}],
 ['terrazzo','Terrazzo',{scale:7,color:'#bfb7a8',accent:'#635349',detail:.65,relief:.16,roughness:.45}],
 ['leather','Grained leather',{scale:8,color:'#886047',accent:'#422d22',detail:.7,relief:.32,roughness:.68}],
];
export const PRESETS=Object.freeze(presets.map(([id,label,overrides])=>Object.freeze({id,label,recipe:Object.freeze({...base,preset:id,...overrides})})));
const ids=new Set(PRESETS.map(p=>p.id));
const keys=['version','preset','seed','scale','detail','relief','roughness','metalness','color','accent','includeHeight'];
/** @param {string} id @returns {typeof base & {preset:string}} */
export function defaultRecipe(id){
 const preset=PRESETS.find(p=>p.id===id);
 if(!preset)throw Error('Unknown procedural material preset.');
 return {...preset.recipe};
}
export function validateRecipe(recipe){
 if(!recipe||typeof recipe!=='object'||Array.isArray(recipe)||Object.keys(recipe).length!==keys.length||keys.some(k=>!Object.hasOwn(recipe,k))||
    recipe.version!==1||!ids.has(recipe.preset)||!Number.isInteger(recipe.seed)||recipe.seed<0||recipe.seed>999999||
    !Number.isInteger(recipe.scale)||recipe.scale<1||recipe.scale>16||['detail','relief','roughness','metalness'].some(k=>!Number.isFinite(recipe[k])||recipe[k]<0||recipe[k]>1)||
    ['color','accent'].some(k=>typeof recipe[k]!=='string'||!/^#[a-f0-9]{6}$/i.test(recipe[k]))||typeof recipe.includeHeight!=='boolean')
  throw Error('Invalid procedural material recipe.');
 return {version:1,preset:recipe.preset,seed:recipe.seed,scale:recipe.scale,detail:recipe.detail,relief:recipe.relief,roughness:recipe.roughness,metalness:recipe.metalness,color:recipe.color.toLowerCase(),accent:recipe.accent.toLowerCase(),includeHeight:recipe.includeHeight};
}
const clamp=x=>Math.max(0,Math.min(1,x));
const frac=x=>x-Math.floor(x);
const lerp=(a,b,t)=>a+(b-a)*t;
const smooth=x=>x*x*(3-2*x);
const smoothRange=(a,b,x)=>smooth(clamp((x-a)/(b-a)));
const byte=x=>Math.round(clamp(x)*255);
const rgb=hex=>[parseInt(hex.slice(1,3),16),parseInt(hex.slice(3,5),16),parseInt(hex.slice(5,7),16)];
const TAU=Math.PI*2;
const wrap=(x,p)=>((x%p)+p)%p;
function hash(x,y,seed){
 // Integer avalanching rather than sin-based GLSL random: portable between
 // engines and exactly seeded for saved recipes.
 let k=(Math.imul(x,0x9e3779b1)^Math.imul(y,0x85ebca6b)^Math.imul(seed,0x27d4eb2d))|0;
 k=Math.imul(k^(k>>>16),0x7feb352d);k=Math.imul(k^(k>>>15),0x846ca68b);
 return ((k^(k>>>16))>>>0)/4294967295;
}
// Material Maker perlin.mmg: wrap all four corner indices into the integer
// period, smoothstep interpolation, double the period per octave, normalize
// by accumulated persistence. Precomputing the random lattice eliminates
// repeated GLSL-style hashing for millions of output texels.
function valueNoise(px,py,seed){
 const table=new Float32Array(px*py);
 for(let y=0;y<py;y++)for(let x=0;x<px;x++)table[y*px+x]=hash(x,y,seed);
 return (u,v)=>{
  const sx=frac(u)*px,sy=frac(v)*py,x0=Math.floor(sx),y0=Math.floor(sy),x1=x0+1===px?0:x0+1,y1=y0+1===py?0:y0+1;
  const tx=smooth(sx-x0),ty=smooth(sy-y0),a=y0*px,b=y1*px;
  return lerp(lerp(table[a+x0],table[a+x1],tx),lerp(table[b+x0],table[b+x1],tx),ty);
 };
}
function fractalNoise(px,py,seed,iterations=3,persistence=.5){
 const octave=[];
 for(let i=0;i<iterations;i++){octave.push(valueNoise(px*2**i,py*2**i,seed+i*61));}
 const weight=persistence,third=weight*weight,den=1+weight+third;
 if(iterations===3)return (u,v)=>(octave[0](u,v)+octave[1](u,v)*weight+octave[2](u,v)*third)/den;
 return (u,v)=>{let s=0,w=1,total=0;for(const n of octave){s+=w*n(u,v);total+=w;w*=persistence;}return s/total;};
}
// Material Maker oldbricks_rb and oldbrick: stagger alternate rows by half a
// cell, calculate distance to the rounded box in local UV units and bevel by
// the smaller brick dimension. An even number of staggered rows means the
// pattern and per-brick identity repeat exactly across the tile.
function masonry(u,v,cols,rows,mortar,bevel,round,stagger,seed,out){
 const rr=Math.floor(v*rows),off=stagger&&(rr&1)?.5:0,cc=Math.floor(u*cols-off);
 const lx=frac(u*cols-off),ly=frac(v*rows);
 const w=1/cols,h=1/rows,m=Math.min(w,h),radius=round*m;
 const dx=Math.abs(lx-.5)*w-.5*w+radius+mortar*m,dy=Math.abs(ly-.5)*h-.5*h+radius+mortar*m;
 const outside=Math.hypot(Math.max(dx,0),Math.max(dy,0))+Math.min(Math.max(dx,dy),0)-radius;
 out[0]=clamp(-outside/Math.max(.00001,bevel*m));
 out[1]=hash(wrap(cc,cols),wrap(rr,rows),seed);
}
// A periodic jittered Voronoi distance for irregular pebbles, chips and pores.
// Independent BoxLab implementation: compare a small 3x3 neighbourhood of
// periodic seed points and track first/second distances + nearest seed tint.
function cells(period,seed){
 const tx=new Float32Array(period*period),ty=new Float32Array(tx.length),tone=new Float32Array(tx.length);
 for(let y=0;y<period;y++)for(let x=0;x<period;x++){const i=y*period+x;tx[i]=.22+.56*hash(x,y,seed);ty[i]=.22+.56*hash(x,y,seed+271);tone[i]=hash(x,y,seed+619);}
 return (u,v,o)=>{
  const x=frac(u)*period,y=frac(v)*period,cx=Math.floor(x),cy=Math.floor(y);let a=Infinity,b=Infinity,t=.5;
  for(let j=-1;j<=1;j++)for(let i=-1;i<=1;i++){
   const xx=cx+i,yy=cy+j,k=wrap(yy,period)*period+wrap(xx,period);
   const dx=xx+tx[k]-x,dy=yy+ty[k]-y,d=dx*dx+dy*dy;
   if(d<a){b=a;a=d;t=tone[k];}else if(d<b)b=d;
  }
  o[0]=Math.sqrt(a);o[1]=Math.sqrt(b)-o[0];o[2]=t;
 };
}
function materialSampler(recipe){
 const s=recipe.scale,d=recipe.detail,seed=recipe.seed,metal=recipe.metalness;
 const n=fractalNoise(s,s,seed),fine=valueNoise(s*12,s*12,seed+21);
 const streak=fractalNoise(s*4,Math.max(1,s),seed+812);
 const c=recipe.preset==='terrazzo'||recipe.preset==='leather'?cells(s*3,seed+403):null;
 const cell=[0,0,0],brick=[0,0];
 return (u,v,out)=>{
  u=frac(u);v=frac(v);
  const macro=n(u,v),micro=fine(u,v),variation=macro-.5,grain=micro-.5;
  let mix=.4,height=.5,roughOffset=0,multMetal=1;
  switch(recipe.preset){
   case 'brick':
    masonry(u,v,s,s*2,.055+.065*d,.07,.028,true,seed,brick);
    mix=lerp(.91+variation*.11,.065+(brick[1]*.32+macro*.16+grain*.20)*d,brick[0]);
    height=.22+brick[0]*(.64+variation*.17+grain*.15*d);roughOffset=(1-brick[0])*.1+grain*.14*d;
    break;
   case 'wood':{
    const warp=variation*.085*d, long=streak(u+warp,v);
    // Pulsing narrow rings and broader grain bands share the same warped
    // coordinate; broad streaks and varying widths avoid a uniform sine stripe.
    const phase=TAU*(u*s*2.5+variation*1.3*d+long*.85*d+u*s*.5+Math.sin(TAU*v)*.08);
    const lines=Math.pow(.5+.5*Math.sin(phase),2+long*2);
    const pore=.5+.5*Math.sin(TAU*(u*s*16+long*.65+variation*.6*d));
    const dark=clamp(lines*.49+long*.39+pore*.065+variation*.22);
    mix=clamp(.09+d*dark);height=.43+d*(lines*.12+pore*.045+variation*.055);roughOffset=d*(lines*.13+grain*.1-.06);
    break;}
   case 'worn-metal':{
    const oxide=smoothRange(.44-.16*d,.62-.1*d,macro+(micro-.5)*.1);
    const scrape=.5+.5*Math.sin(TAU*(u*s*9+streak(u,v)*d*.22));
    mix=clamp(oxide*.93+scrape*.06*d);height=.48+oxide*(.13+grain*.08*d)+scrape*.022*d;
    roughOffset=oxide*.42+scrape*.04;multMetal=1-oxide*.97;
    break;}
   case 'concrete':
    mix=clamp(.11+macro*.36*d+Math.pow(micro,3)*d*.38);height=.52+d*(variation*.16+grain*.16);roughOffset=grain*.14*d;break;
   case 'stone':
    masonry(u+variation*.034*d,v+grain*.011*d,s,s*2,.08,.13,.08,true,seed,brick);
    mix=lerp(.92+variation*.1,.08+.34*brick[1]*d+macro*.38*d+grain*.2*d,brick[0]);height=.17+brick[0]*(.64+variation*.33+grain*.13*d);
    roughOffset=(1-brick[0])*.1+grain*.14*d;break;
   case 'tiles':{
    masonry(u,v,s,s,.032+.026*d,.038,.018,false,seed,brick);
    // Soft glaze variation and a restrained colour variation between tiles.
    mix=lerp(1,.05+.19*brick[1]*d+variation*.08,brick[0]);
    height=.22+brick[0]*(.58+variation*.02*d+grain*.012*d);roughOffset=(1-brick[0])*.52+variation*.08*d;multMetal=brick[0];break;}
   case 'marble':{
    const phase=TAU*(u*s+v*s+variation*(1.8+d*2));
    const vein=Math.pow(1-Math.abs(Math.sin(phase)),5+8*micro);
    const wisps=Math.pow(1-Math.abs(Math.sin(phase*2+TAU*variation)),4)*.17*d;
    mix=clamp(.03+vein*(.48+macro*.43*d)+wisps+macro*.18*d);height=.52-vein*.045*d+variation*.032;roughOffset=vein*.08*d;break;}
   case 'fabric':{
    const x=u*s*4,y=v*s*4,warp=.5+.5*Math.sin(TAU*x),weft=.5+.5*Math.sin(TAU*y);
    const top=(Math.floor(x)+Math.floor(y))&1?warp:weft;
    const bottom=(Math.floor(x)+Math.floor(y))&1?weft:warp;
    mix=clamp(.18+.48*top+.10*bottom+variation*.26*d);
    height=.34+.4*Math.max(warp*.86,weft*.86)+top*.06+grain*.035*d;roughOffset=.04*bottom;break;}
   case 'terrazzo':{
    c(u,v,cell);
    // Distance to the cell boundary, rather than circular distance to its
    // centre, creates angular aggregate fragments scattered in the matrix.
    const chip=smoothRange(.08,.16+.05*d,cell[1])*(1-smoothRange(.67,.79,cell[0]))*smoothRange(.12,.3,cell[2]);
    mix=clamp(.06+chip*(.28+.7*cell[2])+variation*.16*d);
    height=.5+chip*.05+variation*.04*d;roughOffset=chip*.12*d;break;}
   case 'leather':{
    c(u,v,cell);const line=1-smoothRange(.018,.11,cell[1]),pore=1-smoothRange(.08,.23,cell[0]);
    mix=clamp(.14+line*.43*d+pore*.29*d+macro*.27+grain*.09*d);
    height=.57-line*.24*d-pore*.09*d+grain*.085*d;roughOffset=line*.12*d;break;}
  }
  out[0]=clamp(mix);out[1]=clamp(.5+(height-.5)*recipe.relief);
  out[2]=clamp(recipe.roughness+roughOffset);out[3]=clamp(metal*multMetal);
 }
}
// Debug/tests may exercise the exact analytic sampler at arbitrary periodic UV.
export function sampleProceduralMaterial(recipe,u,v){
 const out=new Float64Array(4);materialSampler(validateRecipe(recipe))(u,v,out);
 return {mix:out[0],height:out[1],roughness:out[2],metalness:out[3]};
}
const MAX_MAP=16*1024*1024,MAX_MATERIAL=24*1024*1024;
export async function generateProceduralMaps(recipe,size){
 recipe=validateRecipe(recipe);
 if(!Number.isInteger(size)||size<16||size>2048||![16,32,64,128,256,512,1024,2048].includes(size))throw Error('Procedural material size must be 16–2048 power-of-two.');
 const count=size*size,rgba=new Uint8Array(count*4),height=new Float32Array(count),roughness=new Uint8Array(count),metalness=new Uint8Array(count);
 const input=rgb(recipe.color),accent=rgb(recipe.accent),sample=materialSampler(recipe),out=new Float64Array(4);
 // One shared set of samples defines every map; no independent randomized
 // channels or lower-resolution upscale. The pixel centres occupy [0,1).
 for(let y=0;y<size;y++)for(let x=0;x<size;x++){
  const i=y*size+x,z=i*4;
  sample((x+.5)/size,(y+.5)/size,out);
  rgba[z]=Math.round(lerp(input[0],accent[0],out[0]));rgba[z+1]=Math.round(lerp(input[1],accent[1],out[0]));rgba[z+2]=Math.round(lerp(input[2],accent[2],out[0]));rgba[z+3]=255;
  height[i]=out[1];roughness[i]=byte(out[2]);metalness[i]=byte(out[3]);
 }
 const maps={};let bytes=0;
 const keep=(key,data)=>{
  if(!(data instanceof Uint8Array)||data.length>MAX_MAP||bytes+data.length>MAX_MATERIAL)throw Error('Generated PBR maps exceed the Helios material budget; choose 1K.');
  maps[key]=data;bytes+=data.length;
 };
 keep('color',await encodeNomadColourPNG(rgba,size,size,true));
 // Wrapped central differences in UV coordinates yield the same tangent
 // normal slope scale at preview and final resolutions. Y is positive V
 // (OpenGL convention); no DirectX inversion. Flat relief yields (128,128,255).
 const derivative=.018*size/2;
 for(let y=0;y<size;y++){
  const before=(y+size-1)%size*size,after=(y+1)%size*size,row=y*size;
  for(let x=0;x<size;x++){
   const i=(row+x)*4,nx=(height[row+(x+size-1)%size]-height[row+(x+1)%size])*derivative,
    ny=(height[before+x]-height[after+x])*derivative,inv=1/Math.hypot(nx,ny,1);
   rgba[i]=byte(.5+.5*nx*inv);rgba[i+1]=byte(.5+.5*ny*inv);rgba[i+2]=byte(.5+.5*inv);
  }
 }
 keep('normal',await encodeNomadDataPNG(rgba,size,size,true));
 for(let i=0;i<count;i++)rgba[i*4+1]=roughness[i];
 keep('roughness',await encodeNomadScalarPNG(rgba,size,size,1));
 for(let i=0;i<count;i++)rgba[i*4+1]=metalness[i];
 keep('metalness',await encodeNomadScalarPNG(rgba,size,size,1));
 if(recipe.includeHeight){
  const samples=new Uint16Array(count);
  for(let i=0;i<count;i++)samples[i]=Math.round(height[i]*65535);
  keep('displacement',await encodeNomadHeight16PNG(samples,size,size));
 }
 return maps;
}
