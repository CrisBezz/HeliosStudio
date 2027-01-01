// Helios bridge to the bounded BoxLab 1516 smart mask and UV raster kernels.
// A selected material may span multiple meshes only with one nonoverlapping
// UV atlas. We never alter the geometry, index, UVs or materials in the scene.
import * as THREE from 'three';
import {createSmartMaterialMask,defaultSmartSettings,SMART_PRESETS} from './smart-mask.js';
import {runPaintAOTask} from './paint-ao-bake.js';
import {encodeNomadColourPNG,encodeNomadScalarPNG} from '../../material-sources/nomad-scalar-png.js';
export {defaultSmartSettings,SMART_PRESETS};
const clamp=n=>Math.max(0,Math.min(1,n));
const cancelled=signal=>{if(signal?.aborted)throw Error('Smart Wear cancelled.');};
const signature=()=> 'helios-original-triangles';
function worldMatrix(mesh){
 // Compose from local state on a private matrix. Fixed/world driven branches
 // use their explicit world matrix. No updateMatrix() on any live object.
 const chain=[];let node=mesh;
 while(node){chain.push(node);node=node.parent;}
 let out=new THREE.Matrix4();
 for(let i=chain.length-1;i>=0;i--){
  const n=chain[i];
  if(n.matrixWorldAutoUpdate===false){out=n.matrixWorld.clone();continue;}
  const local=n.matrixAutoUpdate===false?n.matrix:new THREE.Matrix4().compose(n.position,n.quaternion,n.scale);
  out.multiply(local);
 }
 return out;
}
export function snapshotSmartGeometry(meshes){
 if(!Array.isArray(meshes)||!meshes.length)throw Error('Select a render material on one or more meshes.');
 const pos=[],uv=[],faces=[],corners=[],indices=[];
 let id=0;
 for(const mesh of meshes){
  const g=mesh?.geometry,p=g?.attributes?.position,t=g?.attributes?.uv,index=g?.index;
  if(!mesh?.isMesh||!p||!t||p.itemSize!==3||t.itemSize!==2||p.count!==t.count||mesh.isSkinnedMesh||mesh.isInstancedMesh||Object.keys(g.morphAttributes||{}).length)
   throw Error('Smart Wear needs complete static mesh UVs.');
  if(Array.isArray(mesh.material))throw Error('Smart Wear needs a single material per mesh part.');
  const count=index?.count??p.count;
  if(!Number.isInteger(count)||count<3||count%3||faces.length+count/3>20000||g.drawRange.start!==0||g.drawRange.count<count)throw Error('Smart Wear needs complete triangles (up to 20,000).');
  const matrix=worldMatrix(mesh),det=matrix.determinant();
  if(!Number.isFinite(det)||det===0||matrix.elements.some(n=>!Number.isFinite(n)))throw Error('Smart Wear needs finite non-singular mesh transforms.');
  // glTF commonly duplicates vertices at UV seams. Infer adjacency only from
  // exact coincident coordinates within ONE mesh part, not different objects
  // and never a proximity weld. Nonmanifold edges stay unconnected.
  const weld=new Map();
  for(let i=0;i<count;i+=3){
   const face=[],tex=[];
   const order=det<0?[0,2,1]:[0,1,2];
   for(const j of order){
    const ix=index?index.getX(i+j):i+j;
    if(!Number.isInteger(ix)||ix<0||ix>=p.count)throw Error('Invalid original triangle index.');
    const x=p.getX(ix),y=p.getY(ix),z=p.getZ(ix),u=t.getX(ix),v=t.getY(ix);
    if(![x,y,z,u,v].every(Number.isFinite)||u<0||u>1||v<0||v>1)throw Error('Smart Wear requires complete UVs inside tile 0–1. Unwrap and pack in BoxLab first.');
    const key=`${x}:${y}:${z}`;
    if(!weld.has(key))weld.set(key,id++);
    face.push(weld.get(key));tex.push([u,v]);
    const w=new THREE.Vector3(x,y,z).applyMatrix4(matrix);
    pos.push(w.x,w.y,w.z);uv.push(u,v);indices.push(weld.get(key));
   }
   if(new Set(face).size!==3)throw Error('Smart Wear needs non-degenerate triangles.');
   const area=(tex[1][0]-tex[0][0])*(tex[2][1]-tex[0][1])-(tex[2][0]-tex[0][0])*(tex[1][1]-tex[0][1]);
   if(Math.abs(area)<1e-14)throw Error('Smart Wear needs non-degenerate UV triangles.');
   faces.push(face);corners.push(tex);
  }
 }
 const geometry=new THREE.BufferGeometry();
 // Buffer attributes retain precision for the CPU graph, rather than
 // rewriting the original Three vertex arrays or rounding world positions.
 geometry.setAttribute('position',new THREE.BufferAttribute(new Float64Array(pos),3));
 geometry.setAttribute('uv',new THREE.BufferAttribute(new Float64Array(uv),2));
 geometry.userData.boxlabTriangleFaces=faces.map((_,i)=>i);
 geometry.userData.boxlabTriangleVertices=indices;
 const mesh={faces},payload={uvCorners:corners,uvTopologySignature:signature()};
 return {geometry,mesh,payload,owner:{topologySignature:signature,buildUVPreviewGeometry:()=>geometry}};
}
export function checkSmartWearBase(base){
 if(!base||!/^#[0-9a-f]{6}$/i.test(base.color)||![base.roughness,base.metalness].every(v=>Number.isFinite(v)&&v>=0&&v<=1))throw Error('Invalid material factors.');
 const p=base.placement;
 if(!p||p.scaleX!==1||p.scaleY!==1||p.offsetX!==0||p.offsetY!==0||p.rotation!==0)throw Error('Reset texture scale, rotation and offset before Smart Wear so the UV mask stays aligned.');
 for(const name of ['albedo','roughness','metalness']){
  const m=base.maps?.[name];if(!m)continue;
  if(!Number.isInteger(m.width)||!Number.isInteger(m.height)||m.width<16||m.height<16||m.width>1024||m.height>1024||!(m.rgba instanceof Uint8Array)||m.rgba.byteLength!==m.width*m.height*4)throw Error('Invalid current material texture snapshot.');
 }
 return base;
}
const linear=Float64Array.from({length:256},(_,i)=>{const x=i/255;return x<=.04045?x/12.92:((x+.055)/1.055)**2.4;});
const srgb=n=>Math.round(255*(n<=.0031308?n*12.92:1.055*n**(1/2.4)-.055));
const wrap=(n,d)=>(n%d+d)%d;
function sample(raw,x,y,size,k,colour){
 if(!raw)return 1;
 const w=raw.width,h=raw.height,d=raw.rgba;
 const px=(x+.5)*w/size-.5,py=(y+.5)*h/size-.5,bx=Math.floor(px),by=Math.floor(py),tx=px-bx,ty=py-by;
 const i=(u,v)=>d[(wrap(v,h)*w+wrap(u,w))*4+k];
 const read=colour?(u,v)=>linear[i(u,v)]:(u,v)=>i(u,v)/255;
 return (read(bx,by)*(1-tx)+read(bx+1,by)*tx)*(1-ty)+(read(bx,by+1)*(1-tx)+read(bx+1,by+1)*tx)*ty;
}
// Same linear-light compositing as BoxLab MM4, with Helios's explicit
// factors and packed G/B sample channels. Alpha stays in the independent
// opacity map; applying these three files must MERGE not replace.
function* composite(base,mask,size,s,slot){
 const isColor=slot==='albedo',rgb=[1,3,5].map(i=>linear[parseInt(s.color.slice(i,i+2),16)]),tint=[1,3,5].map(i=>linear[parseInt(base.color.slice(i,i+2),16)]),raw=base.maps?.[slot];
 const out=new Uint8Array(size*size*4);
 for(let y=0;y<size;y++){
  if(y%8===0)yield {progress:y/size};
  for(let x=0;x<size;x++){
   const at=y*size+x,o=at*4,w=mask[at]/255*s.strength;
   if(isColor){for(let c=0;c<3;c++){const before=sample(raw,x,y,size,c,true)*tint[c];out[o+c]=srgb(clamp(before*(1-w)+rgb[c]*w));}}
   else{const before=sample(raw,x,y,size,slot==='roughness'?1:2,false)*base[slot],n=Math.round(255*clamp(before*(1-w)+s[slot]*w));out[o]=out[o+1]=out[o+2]=n;}
   out[o+3]=255;
  }
 }
 return out;
}
export function smartWearFingerprint(snapshot,base){
 checkSmartWearBase(base);
 // Same material/geometry identity after private preview. Hash bytes that
 // actually influence baking, including source positions and corner UVs.
 let hash=2166136261;
 function bytes(data){const a=new Uint8Array(data.buffer,data.byteOffset,data.byteLength);for(const v of a){hash^=v;hash=Math.imul(hash,16777619);}}
 const g=snapshot.geometry;
 bytes(g.attributes.position.array);bytes(g.attributes.uv.array);bytes(Int32Array.from(g.userData.boxlabTriangleVertices));
 for(const key of ['albedo','roughness','metalness']){
  const m=base.maps?.[key];if(m){bytes(Int32Array.of(m.width,m.height));bytes(m.rgba);}else bytes(Int32Array.of(0));
 }
 return (hash>>>0).toString(16)+':'+JSON.stringify([base.color,base.roughness,base.metalness,base.placement]);
}
export async function bakeSmartWear({snapshot,base,size=256,settings,signal,progress=(p)=>{}}){
 if(![256,1024].includes(size))throw Error('Helios Smart Wear supports 256px preview and a native 1K bake.');
 checkSmartWearBase(base);cancelled(signal);
 const mask=await createSmartMaterialMask({...snapshot,size,settings,signal,progress:p=>progress(p*.55)});
 const result={maps:{},pixels:{},mask:{coverage:mask.coverage,hit:mask.hit,missing:mask.missing},factors:{color:'#ffffff',roughness:1,metalness:1}};
 for(const [i,slot] of ['albedo','roughness','metalness'].entries()){
  cancelled(signal);const pixels=await runPaintAOTask(composite(base,mask.pixels,size,settings,slot),{signal,onProgress:p=>progress(.55+(p+i)*.15)});
  const data=await (slot==='albedo'?encodeNomadColourPNG(pixels,size,size,true):encodeNomadScalarPNG(pixels,size,size,1));
  result.maps[slot]=new File([data],`Smart-Wear-${settings.mode}-${slot}.png`,{type:'image/png'});
  if(size===256)result.pixels[slot]=pixels;
 }
 cancelled(signal);progress(1);
 return result;
}
