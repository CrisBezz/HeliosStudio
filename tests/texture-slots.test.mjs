import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { build } from 'esbuild';
import * as THREE from 'three';
import {deflateSync} from 'node:zlib';
const outfile=new URL('../.texture-tests.mjs',import.meta.url);
await build({stdin:{contents:`export {PbrTextureManager} from './src/engine/textures'; export {StudioEngine} from './src/engine/StudioEngine'; export {importModelFromFile,syncThreeMaterials} from './src/engine/models'; export {HeightSession} from './src/engine/height-session'; export {decodeNomadHeightPNG} from './src/engine/height-png.js';`,resolveDir:process.cwd(),loader:'ts'},outfile:outfile.pathname,bundle:true,platform:'node',format:'esm',packages:'external',plugins:[{name:'fixture-loader',setup(b){b.onResolve({filter:/^three\/addons\/loaders\/GLTFLoader.js$/},()=>({path:'loader',namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:`export class GLTFLoader {parse(buffer,path,resolve,reject){try{resolve({scene:globalThis.fixtureScene()})}catch(e){reject(e)}}}`,loader:'js'}));}}]});
const {PbrTextureManager,StudioEngine,importModelFromFile,syncThreeMaterials,HeightSession,decodeNomadHeightPNG}=await import(outfile.href);
await fs.unlink(outfile);
const bytes=()=>new Uint8ClampedArray(1024*1024*4).fill(255);
let pixelBytes=bytes();
globalThis.document = {
 createElement() {
  return { width:0, height:0, getContext() {
   return { drawImage(){},save(){},restore(){},translate(){},scale(){},getImageData(){return {data:pixelBytes};} };
  }};
 }
};
function scene(count){const g=new THREE.Group();for(let i=0;i<count;i++){const mat=new THREE.MeshStandardMaterial();mat.name='Material '+i;mat.map=new THREE.Texture({width:1,height:1});const mesh=new THREE.Mesh(new THREE.BoxGeometry(),mat);mesh.position.x=i*2;g.add(mesh);}return g;}
function engine(manager){const e=Object.create(StudioEngine.prototype);Object.assign(e,{textureManager:manager,materialLayerMap:new Map(),pendingTextureUploads:new Map(),materials:[{id:'a',texturePreset:'none',normalStrength:1}],currentProject:null,disposed:false,renderer:{capabilities:{getMaxAnisotropy(){return 1}}},pathTracer:{setTextureArrays(){},resetAccumulation(){}},requestDraw(){}});return e;}
const file={name:'maps.glb',arrayBuffer:async()=>new ArrayBuffer(0)};

test('eight layers are exclusive; ninth preserves pixels; non-next released slot is reused and reset neutral',()=>{
 const m=new PbrTextureManager(1);try{const ids=Array.from({length:8},()=>m.allocateCustomLayer());assert.deepEqual(ids,[100,101,102,103,104,105,106,107]);ids.forEach((id,i)=>m.customAlbedoBytes[(id-100)*1024*1024*4]=i+1);const before=m.customAlbedoBytes.slice();assert.throws(()=>m.allocateCustomLayer(),/eight/);assert.deepEqual(m.customAlbedoBytes,before);m.releaseCustomLayer(103);assert.equal(m.allocateCustomLayer(),103);for(let i=0;i<8;i++)assert.equal(m.customAlbedoBytes[i*1024*1024*4],i===3?255:i+1);assert.throws(()=>m.allocateCustomLayer(),/eight/);m.resetCustomCounter();assert.equal(m.allocateCustomLayer(),100);}finally{m.dispose();}
});

test('failed decode preserves existing pixels; released/reused lease rejects late image and revokes URLs',async()=>{
 const m=new PbrTextureManager(1),layer=m.allocateCustomLayer();let pending;let revoked=0;const oldURL=globalThis.URL,oldImage=globalThis.Image;globalThis.URL={createObjectURL(){return'blob:test'},revokeObjectURL(){revoked++}};globalThis.Image=class{constructor(){pending=this}set src(v){}};
 try{m.customAlbedoBytes[0]=42;const failed=m.writeFileToLayer(layer,'albedo',{name:'bad.png'});pending.onerror();await assert.rejects(failed,/decode/);assert.equal(m.customAlbedoBytes[0],42);const late=m.writeFileToLayer(layer,'albedo',{name:'late.png'});m.releaseCustomLayer(layer);assert.equal(m.allocateCustomLayer(),layer);m.customAlbedoBytes[0]=77;pending.onload();await assert.rejects(late,/cancelled/);assert.equal(m.customAlbedoBytes[0],77);assert.equal(revoked,2);}finally{globalThis.URL=oldURL;globalThis.Image=oldImage;m.dispose();}
});

test('actual engine upload rolls back reservation on failure, reuses material slot, and Restore releases it',async()=>{
 const m=new PbrTextureManager(1),e=engine(m);try{m.writeFileToLayer=async()=>{throw Error('bad decode')};const material=e.materials[0];await assert.rejects(e.uploadMaterialTexture('a','albedo',{}),/bad decode/);assert.equal(e.materialLayerMap.size,0);assert.equal(e.materials[0],material);assert.equal(m.customLeases.size,0);m.writeFileToLayer=async()=>{};await e.uploadMaterialTexture('a','albedo',{});assert.equal(e.materialLayerMap.get('a'),100);await e.uploadMaterialTexture('a','normal',{});assert.equal(m.customLeases.size,1);assert.equal(e.materials[0].hasCustomNormal,true);e.updateMaterials([{...e.materials[0],hasCustomAlbedo:false,hasCustomNormal:false,hasCustomRoughness:false}]);assert.equal(m.customLeases.size,0);assert.equal(m.allocateCustomLayer(),100);}finally{m.dispose();}
});

test('actual importer rolls back overflow reservations and retains existing map and occupied bytes',async()=>{
 const m=new PbrTextureManager(1);try{const existing=m.allocateCustomLayer();m.customAlbedoBytes[0]=61;const map=new Map([['old',existing]]);globalThis.fixtureScene=()=>scene(8);await assert.rejects(importModelFromFile(file,true,m,map),/eight/);assert.deepEqual([...map],[['old',100]]);assert.equal(m.customAlbedoBytes[0],61);assert.deepEqual([...m.customLeases.keys()],[100]);globalThis.fixtureScene=()=>scene(7);const result=await importModelFromFile(file,true,m,map);assert.equal(result.materials.length,7);assert.equal(new Set(map.values()).size,8);}finally{m.dispose();}
});

test('private import capacity failure preserves live scene; success swaps manager only after preparation',async()=>{
 const old=new PbrTextureManager(1),e=engine(old);const initial=e.materials;const layer=old.allocateCustomLayer();old.customAlbedoBytes[0]=29;e.materialLayerMap.set('a',layer);e.installBuiltProject=function(b){this.currentProject=b;this.materials=b.materials;};try{globalThis.fixtureScene=()=>scene(9);await assert.rejects(e.loadCustomFile(file),/eight/);assert.equal(e.textureManager,old);assert.equal(e.materials,initial);assert.equal(e.materialLayerMap.get('a'),layer);assert.equal(old.customAlbedoBytes[0],29);assert.equal(old.disposed,false);globalThis.fixtureScene=()=>scene(8);await e.loadCustomFile(file);assert.notEqual(e.textureManager,old);assert.equal(old.disposed,true);assert.equal(e.materialLayerMap.size,8);assert.equal(new Set(e.materialLayerMap.values()).size,8);}finally{e.textureManager.dispose();if(e.textureManager!==old)old.dispose();}
});

test('import image-write failure releases every reservation and publishes no partial mapping',async()=>{
 const m=new PbrTextureManager(1);try{const map=new Map([['unchanged',0]]);globalThis.fixtureScene=()=>scene(3);let calls=0;const write=m.writeImageToLayer.bind(m);m.writeImageToLayer=(...args)=>{if(++calls===2)throw Error('image canvas failed');return write(...args);};await assert.rejects(importModelFromFile(file,true,m,map),/image canvas failed/);assert.deepEqual([...map],[['unchanged',0]]);assert.equal(m.customLeases.size,0);assert.equal(m.allocateCustomLayer(),100);}finally{m.dispose();}
});

test('material removal releases its custom slot without touching another material',async()=>{
 const m=new PbrTextureManager(1),e=engine(m);try{e.materials.push({id:'b',texturePreset:'none',normalStrength:1});m.writeFileToLayer=async()=>{};await e.uploadMaterialTexture('a','albedo',{});await e.uploadMaterialTexture('b','albedo',{});m.customAlbedoBytes[1024*1024*4]=83;e.updateMaterials([e.materials[1]]);assert.deepEqual([...m.customLeases.keys()],[101]);assert.equal(m.customAlbedoBytes[1024*1024*4],83);assert.equal(m.allocateCustomLayer(),100);}finally{m.dispose();}
});

test('latest project wins against delayed file reads, including failed newer selections',async()=>{
 const manager=new PbrTextureManager(1),e=engine(manager);
 const installed=[];
 e.installBuiltProject=built=>{installed.push(built);e.currentProject=built;e.materials=built.materials;};
 try{
  globalThis.fixtureScene=()=>scene(1);
  let finishRead;
  const slow={...file,arrayBuffer:()=>new Promise(resolve=>{finishRead=resolve;})};
  const earlier=e.loadCustomFile(slow);
  await e.loadCustomFile(file);
  finishRead(new ArrayBuffer(0));
  await assert.rejects(earlier,{name:'AbortError'});
  assert.equal(installed.length,1);
  const saved=e.currentProject;
  const obsolete=e.loadCustomFile(slow);
  await assert.rejects(e.loadCustomFile({...file,name:'broken.txt'}),/Unsupported format/);
  finishRead(new ArrayBuffer(0));
  await assert.rejects(obsolete,{name:'AbortError'});
  assert.equal(e.currentProject,saved);
  const cancelled=e.loadCustomFile(slow);
  e.loadBuiltinProject('sculpture');
  finishRead(new ArrayBuffer(0));
  await assert.rejects(cancelled,{name:'AbortError'});
  assert.equal(installed.length,2);
 }finally{e.textureManager.dispose();}
});

test('cancelled decode cannot clear a replacement request or its reused layer',async()=>{
 const manager=new PbrTextureManager(1),e=engine(manager),images=[];
 const oldURL=globalThis.URL,oldImage=globalThis.Image;
 globalThis.URL={createObjectURL(){return 'blob:fixture';},revokeObjectURL(){}};
 globalThis.Image=class{constructor(){images.push(this);}set src(value){}};
 try{
  const slow=e.uploadMaterialTexture('a','albedo',{name:'old.png'});
  e.updateMaterials([{...e.materials[0],roughness:.2}]);
  assert.equal(e.pendingTextureUploads.size,1);
  e.cancelMaterialTextureUpload('a');
  const latest=e.uploadMaterialTexture('a','albedo',{name:'new.png'});
  images[0].onload();
  await assert.rejects(slow,{name:'AbortError'});
  assert.equal(manager.customLeases.size,1);
  assert.equal(e.pendingTextureUploads.size,1);
  images[1].onload();
  await latest;
  assert.equal(e.materialLayerMap.get('a'),100);
  assert.equal(e.materials[0].hasCustomAlbedo,true);
 }finally{globalThis.URL=oldURL;globalThis.Image=oldImage;manager.dispose();}
});

test('PBR channels remain independent through uploads, previews and PBR view',()=>{
 const manager=new PbrTextureManager(1),id=manager.allocateCustomLayer();
 try{
   const fill=(r,g,b,a=255)=>{for(let i=0;i<pixelBytes.length;i+=4){pixelBytes[i]=r;pixelBytes[i+1]=g;pixelBytes[i+2]=b;pixelBytes[i+3]=a;}};
   fill(20,30,40);manager.writeImageToLayer(id,'albedo',{});
   fill(180,180,180);manager.writeImageToLayer(id,'roughness',{});
   fill(90,90,90);manager.writeImageToLayer(id,'metalness',{});
   fill(70,70,70);manager.writeImageToLayer(id,'opacity',{});
   fill(240,10,5);manager.writeImageToLayer(id,'emissive',{});
   assert.deepEqual(Array.from(manager.customAlbedoBytes.slice(0,4)),[20,30,40,70]);
   assert.equal(manager.customRoughMetalBytes[1],180);assert.equal(manager.customRoughMetalBytes[2],90);
   assert.deepEqual(Array.from(manager.customEmissiveBytes.slice(0,4)),[240,10,5,255]);
   fill(33,44,55);manager.writeImageToLayer(id,'albedo',{});assert.deepEqual(Array.from(manager.customAlbedoBytes.slice(0,4)),[33,44,55,70]);
   const map=manager.getThreeMapsForLayer(id);assert.equal(map.roughnessMap,map.metalnessMap);assert.equal(map.emissiveMap.image.width,512);
   const mesh=new THREE.Mesh(new THREE.BoxGeometry(),new THREE.MeshPhysicalMaterial());
   const spec={id:'x',color:'#ffffff',roughness:.7,metalness:.6,ior:1.5,clearcoat:0,transmission:0,emissiveIntensity:.65,normalStrength:1,texturePreset:'none',uvScale:1,hasCustomMetalness:true,hasCustomEmissive:true,hasCustomOpacity:true,emissiveColor:'#ffffff',surfaceOpacity:.8};
   syncThreeMaterials(new Map([['x',[mesh]]]),[spec],false,false,manager,new Map([['x',id]]));
   assert(mesh.material.transparent);assert.equal(mesh.material.opacity,.8);assert.equal(mesh.material.emissiveIntensity,.65);assert(mesh.material.emissiveMap&&mesh.material.metalnessMap);assert.equal(mesh.material.emissive.getHexString(),'ffffff');
   syncThreeMaterials(new Map([['x',[mesh]]]),[spec],true,false,manager,new Map([['x',id]]));assert.equal(mesh.material.emissiveMap,null);assert.equal(mesh.material.metalnessMap,null);assert.equal(mesh.material.transparent,false);
   mesh.geometry.dispose();mesh.material.dispose();
   manager.releaseCustomLayer(id);assert.equal(manager.allocateCustomLayer(),id);assert.equal(manager.customEmissiveBytes[0],0);
 }finally{pixelBytes.fill(255);manager.dispose();}
});
test('native glTF factors and all imported standard maps retain their material identity',async()=>{
 const manager=new PbrTextureManager(1),map=new Map();try{
 globalThis.fixtureScene=()=>{const root=new THREE.Group(),m=new THREE.MeshPhysicalMaterial({name:'Panel',color:'#ffffff',roughness:.8,metalness:.65,emissive:new THREE.Color(.65,.65,.65),emissiveIntensity:1,opacity:.6,transparent:true,ior:1.6,transmission:.2});for(const key of ['map','normalMap','roughnessMap','metalnessMap','emissiveMap'])m[key]=new THREE.Texture({width:1,height:1});root.add(new THREE.Mesh(new THREE.BoxGeometry(),m));return root;};
 const result=await importModelFromFile(file,true,manager,map),m=result.materials[0];assert(m.hasCustomAlbedo&&m.hasCustomNormal&&m.hasCustomRoughness&&m.hasCustomMetalness&&m.hasCustomEmissive&&m.hasCustomOpacity);assert(Math.abs(m.emissiveIntensity-.65)<1e-7);assert.equal(m.surfaceOpacity,.6);assert.equal(m.ior,1.6);assert.equal(m.transmission,.2);assert.equal(manager.customLeases.size,1);
 }finally{manager.dispose();}
});
function grayscale16(){
 const crc=b=>{let c=0xffffffff;for(const n of b){c^=n;for(let k=0;k<8;k++)c=(c>>>1)^((c&1)?0xedb88320:0);}return(c^0xffffffff)>>>0;};
 const chunk=(type,b)=>{const x=Buffer.alloc(12+b.length);x.writeUInt32BE(b.length);x.write(type,4);b.copy(x,8);x.writeUInt32BE(crc(x.subarray(4,8+b.length)),8+b.length);return x;};
 const h=Buffer.alloc(13);h.writeUInt32BE(2);h.writeUInt32BE(2,4);h[8]=16;h[9]=0;
 return new Uint8Array(Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',h),chunk('IDAT',deflateSync(Buffer.from([0,0,1,255,254,0,16,17,128,129]))),chunk('IEND',Buffer.alloc(0))]));
}
test('16-bit Height uses immutable base, real tessellated BVH and exact zero restore',async()=>{
 const height=await decodeNomadHeightPNG(grayscale16(),true);assert.equal(height.bitDepth,16);assert.deepEqual([...height.samples],[1,65534,4113,32897]);
 const original=new THREE.BoxGeometry(),mesh=new THREE.Mesh(original),root=new THREE.Group();root.add(mesh);mesh.userData.materialId='x';const project={group:root,meshMap:new Map([['x',[mesh]]]),materials:[]},owner=new HeightSession();const bytes=original.attributes.position.array.slice();
 const spec={id:'x',uvScale:1,displacementPreview:'height',displacementStrength:.6},fields=new Map([['x',height]]);
 const dispose=b=>{for(const key of ['bvhTexture','triPosTexture','triNormTexture','triUvTexture'])b[key].dispose();};
 const bvh=owner.update(project,root,[spec],fields);assert.equal(bvh.triangleCount,12288);assert.equal(spec.displacementTriangles,12288);assert.notEqual(mesh.geometry,original);assert.deepEqual(original.attributes.position.array,bytes);dispose(bvh);
 spec.displacementStrength=0;const zero=owner.update(project,root,[spec]);assert.equal(zero.triangleCount,12);assert.equal(mesh.geometry,original);assert.deepEqual(original.attributes.position.array,bytes);dispose(zero);
 spec.displacementStrength=.6;const dense=new THREE.PlaneGeometry(1,1,200,200),other=new THREE.Mesh(dense);root.add(other);project.meshMap.set('x',[mesh,other]);assert.throws(()=>owner.update(project,root,[spec]),/65,536/);assert.equal(mesh.geometry,original);assert.equal(other.geometry,dense);owner.restore();original.dispose();dense.dispose();
});

test('Height decode cancelled by Restore cannot publish a late source or geometry',async()=>{
 const manager=new PbrTextureManager(1),e=engine(manager),original=new THREE.BoxGeometry(),mesh=new THREE.Mesh(original),root=new THREE.Group();root.add(mesh);mesh.userData.materialId='a';
 Object.assign(e,{currentProject:{group:root,meshMap:new Map([['a',[mesh]]]),materials:e.materials},projectRoot:root,height:new HeightSession(),heightRequests:new Map()});
 let finish;const slow={name:'slow.png',size:100,arrayBuffer:()=>new Promise(resolve=>finish=resolve)};
 try{
  const upload=e.uploadMaterialTexture('a','displacement',slow);e.cancelMaterialTextureUpload('a');finish(grayscale16().buffer);
  await assert.rejects(upload,{name:'AbortError'});assert.equal(e.height.fields.size,0);assert.equal(mesh.geometry,original);assert.equal(e.heightRequests.size,0);
 }finally{manager.dispose();original.dispose();}
});

test('complete material set stages all bytes without touching an occupied slot, and reuses any of the eight layers',async()=>{
 const m=new PbrTextureManager(1),layers=Array.from({length:8},()=>m.allocateCustomLayer());const id=layers[0],oldURL=globalThis.URL,oldImage=globalThis.Image,images=[];
 globalThis.URL={createObjectURL(){return 'blob:set';},revokeObjectURL(){}};
 globalThis.Image=class{constructor(){images.push(this);}set src(value){}};
 const fill=(v)=>{pixelBytes.fill(v);for(let i=3;i<pixelBytes.length;i+=4)pixelBytes[i]=255;};
 try{
  m.customAlbedoBytes[0]=79;m.customRoughMetalBytes[1]=99;
  const failed=m.stageMaterialMaps({albedo:{name:'color.png'},roughness:{name:'bad.png'}},0,undefined,()=>true);
  fill(30);images[0].onload();await new Promise(r=>setImmediate(r));images[1].onerror();await assert.rejects(failed,/decode/);
  assert.equal(m.customAlbedoBytes[0],79);assert.equal(m.customRoughMetalBytes[1],99);assert.equal(m.customLeases.size,8);
  const ready=m.stageMaterialMaps({albedo:{name:'color.png'},roughness:{name:'rough.png'},metalness:{name:'metal.png'},opacity:{name:'alpha.png'}},0,undefined,()=>true);
  fill(32);images[2].onload();await new Promise(r=>setImmediate(r));fill(180);images[3].onload();await new Promise(r=>setImmediate(r));fill(70);images[4].onload();await new Promise(r=>setImmediate(r));fill(100);images[5].onload();
  const staged=await ready;assert.equal(m.customAlbedoBytes[0],79);m.prepareLayerCommit(id,staged);m.commitLayerPixels(id,staged,false);
  assert.deepEqual([...m.customAlbedoBytes.slice(0,4)],[32,32,32,100]);assert.equal(m.customRoughMetalBytes[1],180);assert.equal(m.customRoughMetalBytes[2],70);assert.equal(m.customLeases.size,8);
  assert.equal(m.customAlbedoBytes[4*1024*1024],255);
  // Selected-map merge uses the original source slot, keeping alpha/packed siblings.
  const merge=m.stageMaterialMaps({albedo:{name:'wear.png'}},id,undefined,()=>true);fill(55);images[6].onload();const merged=await merge;m.commitLayerPixels(id,merged,false);
  assert.deepEqual([...m.customAlbedoBytes.slice(0,4)],[55,55,55,100]);assert.equal(m.customRoughMetalBytes[1],180);assert.equal(m.customRoughMetalBytes[2],70);
 }finally{pixelBytes.fill(255);globalThis.URL=oldURL;globalThis.Image=oldImage;m.dispose();}
});

test('complete material set refuses height over budget before publishing maps or flags',async()=>{
 const manager=new PbrTextureManager(1),e=engine(manager),layer=manager.allocateCustomLayer(),dense=new THREE.PlaneGeometry(1,1,200,200),mesh=new THREE.Mesh(dense),root=new THREE.Group();root.add(mesh);mesh.userData.materialId='a';
 const original={...e.materials[0],sourceName:'Original',hasCustomAlbedo:true,uvScale:1};e.materials=[original];
 Object.assign(e,{currentProject:{group:root,meshMap:new Map([['a',[mesh]]]),materials:e.materials},projectRoot:root,height:new HeightSession(),heightRequests:new Map(),batchRequests:new Map()});
 e.materialLayerMap.set('a',layer);manager.customAlbedoBytes[0]=93;
 manager.stageMaterialMaps=async()=>({...manager.readLayerPixels(0),albedo:new Uint8Array(4*1024*1024).fill(20),normal:new Uint8Array(4*1024*1024).fill(255),roughMetal:new Uint8Array(4*1024*1024).fill(255)});
 // Real uint16 decoder, direct source bound; preview canvas is minimal in test.
 const oldDoc=document;globalThis.document={createElement(){return {width:0,height:0,getContext(){return {createImageData(w,h){return {data:new Uint8ClampedArray(w*h*4)}},putImageData(){}}},toDataURL(){return 'preview'}}}};
 try{
 const file={name:'height.png',size:100,arrayBuffer:async()=>grayscale16().buffer};
 await assert.rejects(e.applyMaterialSet('a',{name:'Too dense',maps:{albedo:{size:100},displacement:file},factors:{displacement:.4}}),/65,536/);
 assert.equal(manager.customAlbedoBytes[0],93);assert.equal(e.materials[0],original);assert.equal(mesh.geometry,dense);assert.equal(manager.customLeases.size,1);
 }finally{globalThis.document=oldDoc;manager.dispose();dense.dispose();}
});
