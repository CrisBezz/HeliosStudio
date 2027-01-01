import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {snapshotSmartGeometry,smartWearFingerprint,bakeSmartWear} from '../src/engine/smart-wear/index.js';
import {defaultSmartSettings,createSmartMaterialMask} from '../src/engine/smart-wear/smart-mask.js';
import {decodeNomadColourPixels,decodeNomadHeightPNG} from '../src/material-sources/nomad-scalar-png.js';
const material=()=>new THREE.MeshStandardMaterial();
const base={maps:{},color:'#808060',roughness:.4,metalness:.2,placement:{scaleX:1,scaleY:1,offsetX:0,offsetY:0,rotation:0}};
function cube(inward=false,nonindexed=false){
 const g=new THREE.BoxGeometry(1,1,1);
 const uv=g.attributes.uv;
 for(let i=0;i<6;i++)for(let j=0;j<4;j++){
  const k=i*4+j;
  uv.setXY(k,(i%3+.05+uv.getX(k)*.9)/3,(Math.floor(i/3)+.05+uv.getY(k)*.9)/2);
 }
 if(inward)for(let i=0;i<g.index.count;i+=3){const b=g.index.getX(i+1);g.index.setX(i+1,g.index.getX(i+2));g.index.setX(i+2,b);}
 return new THREE.Mesh(nonindexed?g.toNonIndexed():g,material());
}
const mask=(mesh,mode,extra={})=>createSmartMaterialMask({...snapshotSmartGeometry([mesh]),size:256,settings:{...defaultSmartSettings(mode),...extra}});
test('convex edges / inward cavity are distinct and indexed/nonindexed agree',async()=>{
 const a=await mask(cube(),'edge');const b=await mask(cube(),'cavity');const c=await mask(cube(true),'cavity',{reach:.045});const d=await mask(cube(true),'edge');const n=await mask(cube(false,true),'edge');
 assert(a.hit>1000);assert.equal(b.hit,0);assert(c.hit>1000);assert.equal(d.hit,0);
 assert.deepEqual(n.pixels,a.pixels);assert.equal(a.hit,c.hit);
});
test('dust respects explicit world transform; AO samples actual self-shadow',async()=>{
 const plane=new THREE.Mesh(new THREE.PlaneGeometry(1,1),material());
 const before=await mask(plane,'dust');assert.equal(before.hit,0);
 plane.rotation.x=-Math.PI/2;
 const position=plane.geometry.attributes.position.array.slice(),uv=plane.geometry.attributes.uv.array.slice(),matrix=plane.matrix.clone();
 const up=await mask(plane,'dust');assert(up.hit>64000);
 assert.deepEqual(plane.geometry.attributes.position.array,position);assert.deepEqual(plane.geometry.attributes.uv.array,uv);assert(plane.matrix.equals(matrix));
 const ao=await mask(cube(true),'ao',{reach:.5});assert(ao.hit>500);
});
test('guard unsupported layouts and stop aborted preview',async()=>{
 const m=new THREE.Mesh(new THREE.BoxGeometry(),material());
 await assert.rejects(mask(m,'edge'),/Overlapping/);
 m.geometry.attributes.uv.setX(0,1.1);assert.throws(()=>snapshotSmartGeometry([m]),/tile 0–1/);
 const s=snapshotSmartGeometry([cube()]);const abort=new AbortController();abort.abort();
 await assert.rejects(bakeSmartWear({snapshot:s,base,signal:abort.signal,settings:defaultSmartSettings()}),/cancelled/);
 assert.throws(()=>smartWearFingerprint(s,{...base,placement:{...base.placement,rotation:20}}),/Reset texture/);
});
test('native 1K actual three PNG files; tint and G/B factors preserved with zero wear, geometry unmodified',async()=>{
 const m=cube();const p=m.geometry.attributes.position.array.slice(),u=m.geometry.attributes.uv.array.slice();
 const rgba=Uint8Array.from({length:16*16*4},(_,i)=>[128,128,64,255][i%4]);
 const textured={...base,maps:{albedo:{width:16,height:16,rgba},roughness:{width:16,height:16,rgba},metalness:{width:16,height:16,rgba}}};
 const s=snapshotSmartGeometry([m]);const fp=smartWearFingerprint(s,textured);
 const r=await bakeSmartWear({snapshot:s,base:textured,size:1024,settings:{...defaultSmartSettings(),strength:0}});
 assert.equal(Object.keys(r.maps).length,3);assert(r.mask.hit>0);
 const [albedo,rough,metal]=await Promise.all([decodeNomadColourPixels(new Uint8Array(await r.maps.albedo.arrayBuffer()),true),decodeNomadHeightPNG(new Uint8Array(await r.maps.roughness.arrayBuffer()),true),decodeNomadHeightPNG(new Uint8Array(await r.maps.metalness.arrayBuffer()),true)]);
 assert.equal(albedo.width,1024);assert.equal(rough.width,1024);assert.equal(metal.height,1024);
 assert.deepEqual([...albedo.rgba.slice(0,4)],[61,61,18,255]);assert.equal(rough.samples[0],51);assert.equal(metal.samples[0],13);
 assert.deepEqual(r.factors,{color:'#ffffff',roughness:1,metalness:1});
 assert.deepEqual(m.geometry.attributes.position.array,p);assert.deepEqual(m.geometry.attributes.uv.array,u);assert.equal(smartWearFingerprint(snapshotSmartGeometry([m]),textured),fp);
});
test('edge bake changes only the physical fold neighbourhood at full strength',async()=>{
 const m=cube();const r=await bakeSmartWear({snapshot:snapshotSmartGeometry([m]),base:{...base,color:'#000000'},size:256,settings:{...defaultSmartSettings('edge'),strength:1,color:'#ffffff',reach:.045,roughness:1,metalness:1}});
 const at=(u,v)=>((Math.floor(v*256)*256+Math.floor(u*256))*4);
 const center=at(.5/3,.5/2),edge=at(.054/3,.5/2);
 assert.equal(r.pixels.albedo[center],0);assert(r.pixels.albedo[edge]>200);
 assert.equal(r.pixels.roughness[center],102);assert(r.pixels.roughness[edge]>200);
 assert.equal(r.pixels.metalness[center],51);assert(r.pixels.metalness[edge]>200);
 const png=await decodeNomadColourPixels(new Uint8Array(await r.maps.albedo.arrayBuffer()));
 assert.equal(png.rgba[edge],r.pixels.albedo[edge]);assert.equal(png.rgba[center],0);
});
