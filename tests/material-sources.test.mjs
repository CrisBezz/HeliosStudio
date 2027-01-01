import test from 'node:test';import assert from 'node:assert/strict';
import {deflateRawSync} from 'node:zlib';
import {suggestMapRole,reviewMaterialSet,readMaterialZip,collectMaterialSet,matchedSetFactors,prepareMaterialSet} from '../src/material-sources/material-set-import.js';
import {prepareMaterialSlot} from '../src/material-sources/prepare-slot.js';
import {encodeNomadColourPNG,encodeNomadDataPNG,encodeNomadHeight16PNG,encodeImportedRGBAPNG,decodeNomadColourPixels,decodeNomadHeightPNG} from '../src/material-sources/nomad-scalar-png.js';
const pixels=Uint8Array.from({length:16*16*4},(_,i)=>i%4===3?255:i%4===0?20:i%4===1?95:230);
const rgba=()=>pixels.slice(),rgb=async()=>encodeNomadColourPNG(rgba(),16,16),packed=async()=>encodeNomadDataPNG(rgba(),16,16);
const file=(name,data)=>Object.assign(new Blob([data]),{name});
const rows=async list=>(await collectMaterialSet(list.map(([n,d])=>file(n,d)))).rows;
const crcTable=Uint32Array.from({length:256},(_,i)=>{for(let j=0;j<8;j++)i=i&1?0xedb88320^(i>>>1):i>>>1;return i>>>0;});
const crc32=b=>{let c=0xffffffff;for(const n of b)c=crcTable[(c^n)&255]^(c>>>8);return(c^0xffffffff)>>>0;};
function zip(entries,method=8){
 const locals=[],central=[];let off=0,total=0;
 for(const [name,data] of entries){const n=Buffer.from(name),compressed=method===8?deflateRawSync(data):data,local=Buffer.alloc(30+n.length),dir=Buffer.alloc(46+n.length),crc=crc32(data);
  local.writeUInt32LE(0x04034b50,0);local.writeUInt16LE(20,4);local.writeUInt16LE(method,8);local.writeUInt32LE(crc,14);local.writeUInt32LE(compressed.length,18);local.writeUInt32LE(data.length,22);local.writeUInt16LE(n.length,26);n.copy(local,30);
  dir.writeUInt32LE(0x02014b50,0);dir.writeUInt16LE(20,4);dir.writeUInt16LE(20,6);dir.writeUInt16LE(method,10);dir.writeUInt32LE(crc,16);dir.writeUInt32LE(compressed.length,20);dir.writeUInt32LE(data.length,24);dir.writeUInt16LE(n.length,28);dir.writeUInt32LE(off,42);n.copy(dir,46);
  locals.push(local,compressed);central.push(dir);off+=local.length+compressed.length;total+=dir.length;
 }
 const end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50,0);end.writeUInt16LE(entries.length,8);end.writeUInt16LE(entries.length,10);end.writeUInt32LE(total,12);end.writeUInt32LE(off,16);
 return new Uint8Array(Buffer.concat([...locals,...central,end]));
}
test('Material Maker/Poly Haven/common file suffix roles, no guessed DirectX convention or AO',()=>{
 const expected={'metal_brick_albedo.png':'color','wood_BaseColor_2K.png':'color','material_nor_dx_1k.jpg':'normal-dx','Normal-OpenGL.png':'normal-gl','Wood_normal.png':'normal-unspecified','wood_orm.png':'orm','wood_arm.png':'orm','wood_rough.png':'roughness','wood_metal.png':'metalness','wood_rough.exr':'roughness','wood_emission.png':'emissive','wood_opacity.png':'opacity','wood_heightmap.png':'displacement','wood_AO.png':'','preview.png':'','wood_metal_smoothness.png':''};
 for(const [n,role] of Object.entries(expected))assert.equal(suggestMapRole(n),role,n);
 assert.match(reviewMaterialSet([{role:'color'},{role:'normal-unspecified'}]).reason,/OpenGL or DirectX/);
 assert.match(reviewMaterialSet([{role:'color'},{role:'color'}]).reason,/Duplicate color/);
 assert.match(reviewMaterialSet([{role:'color'},{role:'orm'},{role:'roughness'}]).reason,/Duplicate roughness/);
 assert.match(reviewMaterialSet([{role:'normal-gl'}]).reason,/base colour/);
});
test('bulk actual prepared maps preserve PNG identity, unpack exact linear G+B, invert DX Y and keep 16-bit height',async()=>{
 const c=await rgb(),p=await packed(),h=await encodeNomadHeight16PNG(Uint16Array.from({length:256},(_,i)=>256*i+19),16,16);
 const r=await rows([['brick_albedo.png',c],['brick_orm.png',p],['brick_normal_dx.png',p],['brick_height.png',h]]);
 const result=await prepareMaterialSet(r,prepareMaterialSlot);
 assert.deepEqual(result.maps.color.data,c);assert.deepEqual(result.maps.displacement.data,h);
 assert((await decodeNomadHeightPNG(result.maps.roughness.data,true)).samples.every(x=>x===95));
 assert((await decodeNomadHeightPNG(result.maps.metalness.data,true)).samples.every(x=>x===230));
 const normal=(await decodeNomadColourPixels(result.maps.normal.data,true)).rgba;
 for(let i=0;i<normal.length;i+=4)assert.deepEqual([...normal.subarray(i,i+4)],[20,160,230,255]);
 assert.equal(result.values.roughness,1);assert.equal(result.values.metalness,1);
});
test('explicit alpha split retains exact RGB under zero alpha; accidental alpha refuses atomically',async()=>{
 const a=rgba();a[3]=0;a[7]=77;
 const data=await encodeImportedRGBAPNG(a,16,16,true);
 const r=await rows([['Brick_albedo.png',data]]);
 await assert.rejects(prepareMaterialSet(r,prepareMaterialSlot),/Base colour \+ alpha/);
 r[0].role='color-alpha';const result=await prepareMaterialSet(r,prepareMaterialSlot);
 const colour=(await decodeNomadColourPixels(result.maps.color.data,true)).rgba,alpha=(await decodeNomadHeightPNG(result.maps.opacity.data,true)).samples;
 assert.deepEqual([...colour.slice(0,4)],[20,95,230,255]);assert.equal(alpha[0],0);assert.equal(alpha[1],77);
});
test('stored and deflated ZIP, ignored nonimage scripts, CRC/corrupt, traversal, duplicate file refusal',async()=>{
 const c=await rgb(), entries=[['material/Brick_albedo.png',c],['material/readme.py',new Uint8Array([1,2,3])]];
 for(const method of [0,8]){
  const b=zip(entries,method),result=await readMaterialZip(b);
  assert.deepEqual(result.files[0].data,c);assert.deepEqual(result.ignored,['material/readme.py']);
  const collected=await collectMaterialSet([file('Brick.zip',b)]);
  assert.equal(collected.rows[0].role,'color');assert.equal(collected.name,'Brick');
 }
 const corrupt=zip(entries,0);corrupt[30+Buffer.byteLength(entries[0][0])+1]^=1;await assert.rejects(readMaterialZip(corrupt),/damaged ZIP/);
 await assert.rejects(readMaterialZip(zip([['../Brick_albedo.png',c]])),/damaged ZIP/);
 await assert.rejects(readMaterialZip(zip([['Brick_albedo.png',c],['brick_albedo.png',c]])),/damaged ZIP/);
 await assert.rejects(readMaterialZip(zip(entries),{current:()=>false}),/cancelled/);
});
test('ptex, oversize/invalid maps, packed RGB masquerading as scalar, mismatched map sizes all refuse',async()=>{
 await assert.rejects(collectMaterialSet([file('wood.ptex','{}')]),/ptex/);
 await assert.rejects(collectMaterialSet([file('wood_albedo.png',new Uint8Array(64).fill(1))]),/16–2048/);
 const c=await rgb(),r=await rows([['wood_albedo.png',c],['wood_roughness.png',await packed()]]);
 await assert.rejects(prepareMaterialSet(r,prepareMaterialSlot),/grayscale/);
 const p=rgba();for(let i=0;i<p.length;i+=4)p[i]=p[i+1]=p[i+2]=10;
 const a=await encodeNomadDataPNG(p,16,16),b=await encodeNomadDataPNG(new Uint8Array(32*16*4).fill(255),32,16);
 const mismatch=await rows([['wood_albedo.png',c],['wood_roughness.png',a],['wood_metal.png',b]]);
 await assert.rejects(prepareMaterialSet(mismatch,prepareMaterialSlot),/matching dimensions/);
 await assert.rejects(prepareMaterialSet(r,prepareMaterialSlot,{current:()=>false}),/cancelled/);
});
import {polyHavenCatalog,polyHavenPlan,polyHavenThumb,polyHavenRecipeIsOpaque} from '../src/material-sources/polyhaven-material-library.js';
const png=(name,size=123)=>({url:'https://dl.polyhaven.org/file/'+name+'.png',size});
const phFile=(name)=>({'1k':{png:png(name)},'2k':{png:png(name+'2k')}});
test('Poly Haven catalog limits to valid public texture thumbnails and ranks by downloads',()=>{
 const thumb='https://cdn.polyhaven.com/asset_img/thumbs/brick.png?width=256&height=256&format=webp&v=abc';
 const data={brick:{name:'Brick',type:1,thumbnail_url:thumb,category:'Brick/Old',tags:['red'],download_count:10},wood:{name:'Wood',type:1,thumbnail_url:thumb,category:'Wood/Planks',download_count:20},model:{name:'Model',type:2,thumbnail_url:thumb},bad:{name:'Bad',type:1,thumbnail_url:'https://evil.example/a.png'}};
 assert.deepEqual(polyHavenCatalog(data).map(x=>x.id),['wood','brick']);
 assert.equal(polyHavenCatalog(data)[1].category,'Brick');assert.match(polyHavenThumb(thumb,512),/width=512&height=512&format=webp&v=abc/);
 assert.equal(polyHavenThumb('https://cdn.polyhaven.com.evil/a'), '');
});
test('one complete material plan maps individual files and packed ARM channels without DX normal or AO conflation',()=>{
 const raw={Diffuse:phFile('diff'),nor_gl:phFile('gl'),nor_dx:phFile('dx'),Rough:phFile('rough'),Displacement:phFile('height'),Opacity:phFile('opacity'),Emission:phFile('emit'),arm:phFile('arm'),AO:phFile('ao')};
 const p=polyHavenPlan(raw,'1k');assert.deepEqual(p.maps.map(x=>x.slot),['color','normal','roughness','emissive','opacity','displacement','metalness']);
 assert.equal(p.maps.find(x=>x.slot==='metalness').channel,2);assert.equal(p.maps.find(x=>x.slot==='normal').key,'nor_gl');assert(p.hasAO);
 assert.equal(p.bytes,7*123);assert(!polyHavenPlan(raw,'1k',{includeHeight:false}).maps.some(m=>m.slot==='displacement'));assert(polyHavenPlan(raw,'2k').maps[0].url.endsWith('diff2k.png'));
 const a=polyHavenPlan({Diffuse:phFile('diff'),arm:phFile('arm')},'1k');assert.deepEqual(a.maps.slice(1).map(m=>m.channel),[1,2]);assert.equal(a.bytes,246);
});
test('unsafe URL, missing colour or oversized available map refuses entire set',()=>{
 assert.throws(()=>polyHavenPlan({nor_gl:phFile('gl')},'1k'),/colour/);
 assert.throws(()=>polyHavenPlan({Diffuse:phFile('col'),Rough:{'1k':{png:png('rough',20*1024*1024)}}},'1k'),/Roughness/);
 assert.throws(()=>polyHavenPlan({Diffuse:{'1k':{png:{url:'https://dl.polyhaven.org.evil/a.png',size:123}}}},'1k'));
});

test('incidental alpha requires an exact, bounded supplier opaque glTF recipe',()=>{
 const diffuse={...phFile('diff'),'1k':{png:png('diff'),jpg:{url:'https://dl.polyhaven.org/file/diff.jpg',size:12}}};
 const uri='textures/diff.jpg';
 const recipe={url:'https://dl.polyhaven.org/file/material.gltf',size:123,include:{[uri]:diffuse['1k'].jpg}};
 const raw={Diffuse:diffuse,gltf:{'1k':{gltf:recipe}}};
 assert.deepEqual(polyHavenPlan(raw,'1k').opaqueRecipe,{url:recipe.url,size:123,uri});
 assert.equal(polyHavenPlan({...raw,Opacity:phFile('alpha')},'1k').opaqueRecipe,null);
 assert.equal(polyHavenPlan({...raw,gltf:{'1k':{gltf:{...recipe,size:129*1024}}}},'1k').opaqueRecipe,null);
 const mat={pbrMetallicRoughness:{baseColorTexture:{index:0}}};
 const gltf={asset:{version:'2.0'},materials:[mat],textures:[{source:0}],images:[{uri}]};
 assert(polyHavenRecipeIsOpaque(gltf,uri));
 assert(!polyHavenRecipeIsOpaque(gltf,'textures/other.jpg'));
 assert(!polyHavenRecipeIsOpaque({...gltf,materials:[{...mat,alphaMode:'BLEND'}]},uri));
 assert(!polyHavenRecipeIsOpaque({...gltf,materials:[{...mat,alphaMode:'MASK'}]},uri));
 assert(!polyHavenRecipeIsOpaque({...gltf,materials:[{...mat,extensions:{KHR_materials_transmission:{transmissionFactor:1}}}]},uri));
});
import {PRESETS,defaultRecipe,validateRecipe,generateProceduralMaps} from '../src/material-sources/procedural-material-core.js';
test('ten deterministic procedural presets and actual 2048px five-map set',async()=>{
 assert.equal(PRESETS.length,10);
 for(const {id,recipe} of PRESETS)assert.deepEqual(defaultRecipe(id),validateRecipe(recipe));
 const bytes=await generateProceduralMaps({...defaultRecipe('tiles'),includeHeight:true},2048);
 assert.deepEqual(Object.keys(bytes).sort(),['color','displacement','metalness','normal','roughness']);
 let total=0;
 for(const [slot,data] of Object.entries(bytes)){
  const map=await prepareMaterialSlot(slot,data,slot+'.png');
  assert.equal(map.width,2048);assert.equal(map.height,2048);
  total+=data.length;
 }
 assert(total<=24*1024*1024);
 assert.equal((await decodeNomadHeightPNG(bytes.displacement,true)).bitDepth,16);
 // A genuine deflated 2K ZIP, reimported without downsampling or new geometry.
 const input=zip(Object.entries(bytes).map(([slot,data])=>[('Tile_'+(slot==='normal'?'normal-gl':slot==='color'?'albedo':slot)+'.png'),data]));
 const collected=await collectMaterialSet([file('Tile.zip',input)]);
 const output=await prepareMaterialSet(collected.rows,prepareMaterialSlot);
 for(const [slot,map] of Object.entries(output.maps))assert.deepEqual(map.data,bytes[slot]);
});
test('matching baked manifest retains explicit strengths; changed assignments return defaults',async()=>{
 const color=await rgb(),normal=await packed();
 const factors={roughness:.23,metalness:.14,normal:1.6,emissive:1,opacity:1,displacement:.3,displacementMid:.37};
 const data=zip([['Colour_albedo.png',color],['Normal_gl.png',normal],['material.json',Buffer.from(JSON.stringify({version:1,description:'BoxLab baked UV material. Export',factors,maps:{color:'Colour_albedo.png',normal:'Normal_gl.png'}}))]]);
 const collected=await collectMaterialSet([file('Material.zip',data)]);
 assert.deepEqual(matchedSetFactors(collected.manifest,collected.rows),factors);
 assert.deepEqual((await prepareMaterialSet(collected.rows,prepareMaterialSlot,{manifest:collected.manifest})).values,factors);
 collected.rows.find(r=>r.role==='normal-gl').role='';
 assert.equal(matchedSetFactors(collected.manifest,collected.rows),null);
});

test('portable map ZIP stores exact baked PNGs and BoxLab-compatible factors',async()=>{
 const {build}=await import('esbuild');const r=await build({entryPoints:['src/material-sources/portable-map-set.ts'],bundle:true,platform:'node',format:'esm',write:false});
 const {preparePortableMapSet}=await import('data:text/javascript;base64,'+Buffer.from(r.outputFiles[0].text).toString('base64'));
 const color=await rgb(),normal=await packed(),factors={roughness:.7,metalness:.4,normal:1.2,emissive:.5,opacity:1,displacement:.2,displacementMid:.45};
 const result=await preparePortableMapSet({name:'Portable',maps:{albedo:new File([color],'color.png'),normal:new File([normal],'normal.png')},dimensions:{},factors});
 const c=await collectMaterialSet([new File([result],'portable.zip')]);assert.equal(c.rows.length,2);assert.deepEqual(matchedSetFactors(c.manifest,c.rows),factors);
 assert.deepEqual(c.rows.find(x=>x.role==='color').data,color);assert.deepEqual(c.rows.find(x=>x.role==='normal-gl').data,normal);
});
