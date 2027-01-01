import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { build } from 'esbuild';
import * as THREE from 'three';
const outfile=new URL('../.render-setup-tests.mjs',import.meta.url);
await build({stdin:{contents:`export * from './src/engine/render-setup';export {StudioEngine} from './src/engine/StudioEngine';export {DEFAULT_LIGHTS,DEFAULT_RAYTRACER_SETTINGS} from './src/data/presets';`,resolveDir:process.cwd(),loader:'ts'},outfile:outfile.pathname,bundle:true,platform:'node',format:'esm',packages:'external'});
const {StudioEngine,DEFAULT_LIGHTS,DEFAULT_RAYTRACER_SETTINGS,parseRenderSetup,parseLightingSetup,lightingSetupText,sha256,isSelfContainedSetupSource}=await import(outfile.href);await fs.unlink(outfile);
const clone=structuredClone;
const material={id:'imported_mat_1',name:'Example',color:'#bcd123',roughness:.2,metalness:.6,ior:1.5,transmission:.2,clearcoat:.4,emissiveIntensity:.1,texturePreset:'none',uvScale:1,normalStrength:1.25,uvOffsetX:.25,uvScaleX:2,uvRotation:42,emissiveColor:'#ffffff',alphaCutoff:0};
function fixture(){
 const e=Object.create(StudioEngine.prototype);
 const camera=new THREE.PerspectiveCamera(38,1,.1,100);camera.position.set(2.5,1,2.5);
 const image={data:new Uint8Array(64).fill(210),width:2,height:2,depth:4};
 const array={image};const scene=new THREE.Scene();scene.fog=new THREE.FogExp2(0);
 Object.assign(e,{camera,controls:{target:new THREE.Vector3(0,.5,0),update(){}},targetCamPos:new THREE.Vector3(),targetLookAt:new THREE.Vector3(),setupSceneIdentity:'builtin:chronograph:1',currentProject:{meshMap:new Map()},lights:clone(DEFAULT_LIGHTS),materials:[clone(material)],settings:clone(DEFAULT_RAYTRACER_SETTINGS),renderMode:'split',splitRatio:.35,materialLayerMap:new Map(),pendingTextureUploads:new Map(),heightRequests:new Map(),height:{fields:new Map()},textureManager:{customAlbedoArray:array,customNormalArray:array,customRoughMetalArray:array,customEmissiveArray:array,getLayerShaderInfo:()=>({slice:1,modeFlag:2}),releaseCustomLayer(){},clearThreeMapsCache(){}},threeLights:new Map(),lightOrbMap:new Map(),gizmosGroup:{},transformControls:{detach(){}},transformHelper:{},pathTracer:{resetAccumulation(){},resize(){}},floorMesh:{material:new THREE.MeshStandardMaterial()},scene,hemiLight:new THREE.HemisphereLight(),renderer:{},requestDraw(){},updatePathTracerResolution(){}});
 return e;
}
test('standalone render setup restores actual owner lighting, camera, material scalar and output settings',async()=>{
 const e=fixture(),saved=await e.saveRenderSetupText('1920x1080');
 let a=JSON.parse(saved);assert.equal(a.format,'helios-render-setup');assert.equal(a.materials[0].assetSignature,'none');assert(!saved.includes('data:image'));
 const pos=e.camera.position.toArray(),target=e.controls.target.toArray();
 e.camera.position.set(3,3,1);e.controls.target.set(0,0,0);e.camera.fov=52;e.renderMode='pbr';e.splitRatio=.8;e.materials=[{...e.materials[0],texturePreset:'concrete',uvScaleY:3,roughness:.7,uvOffsetX:-.8}];e.settings={...e.settings,envIntensity:1.6};e.lights=e.lights.map(l=>({...l,intensity:5}));
 const restored=await e.openRenderSetupText(saved);
 assert.deepEqual(e.camera.position.toArray(),pos);assert.deepEqual(e.controls.target.toArray(),target);assert.equal(e.camera.fov,38);assert.equal(restored.renderSize,'1920x1080');assert.equal(e.settings.envIntensity,.85);assert.equal(e.lights[0].intensity,24);assert.equal(e.lights[0].name,DEFAULT_LIGHTS[0].name);assert.equal(e.materials[0].uvOffsetX,.25);assert.equal(e.materials[0].roughness,.2);assert.equal(e.materials[0].uvScaleY,undefined);assert.equal(e.materials[0].texturePreset,'none');assert.equal(e.renderMode,'split');assert.equal(e.splitRatio,.35);assert.equal(await e.saveRenderSetupText('1920x1080'),saved);
});
test('wrong scene, malformed controls, duplicate material IDs and active render refuse before mutation',async()=>{
 const e=fixture(),saved=await e.saveRenderSetupText('1024x1024');
 const initial=e.materials;
 const corrupt=fn=>{const x=JSON.parse(saved);fn(x);return JSON.stringify(x);};
 for(const [fn,re] of [[x=>x.scene='builtin:camera:1',/matching original/],[x=>x.materials[0].roughness=9,/roughness/],[x=>x.camera.position=[0,.5,0],/camera/],[x=>x.materials.push(x.materials[0]),/Duplicate/],[x=>x.renderSize='9999x9999',/PNG resolution/]])await assert.rejects(e.openRenderSetupText(corrupt(fn)),re);
 assert.equal(e.materials,initial);
 e.sizedJob={cancelled:false};await assert.rejects(e.openRenderSetupText(saved),/Wait/);assert.equal(e.sizedJob.cancelled,false);
 assert.throws(()=>parseRenderSetup(' '.repeat(300000)),/too large/);
});
test('custom map fingerprints require exact retained map bytes; changed/removed image refuses without touching scene',async()=>{
 const e=fixture();e.materials=[{...material,hasCustomAlbedo:true,hasCustomEmissive:true}];e.materialLayerMap.set(material.id,101);
 const text=await e.saveRenderSetupText('384x256');
 const saved=parseRenderSetup(text);assert.match(saved.materials[0].assetSignature,/^[a-f0-9]{64}$/);
 e.materials=[{...e.materials[0],roughness:.9}];const before=e.materials;
 e.textureManager.customAlbedoArray.image.data[16]=41;
 await assert.rejects(e.openRenderSetupText(text),/Restore the original material maps/);assert.equal(e.materials,before);
 e.textureManager.customAlbedoArray.image.data[16]=210;await e.openRenderSetupText(text);assert.equal(e.materials[0].roughness,.2);assert.equal(e.materialLayerMap.get(material.id),101);
});
test('height signature verifies exact 16-bit samples; retains midpoint and refuses changed field',async()=>{
 const e=fixture();e.materials=[{...material,displacementPreview:'data:image/png;base64,private',displacementStrength:0,displacementMidpoint:.35}];e.height.fields.set(material.id,{width:2,height:2,bitDepth:16,samples:new Uint16Array([0,10000,50000,65535])});
 const text=await e.saveRenderSetupText('1024x1024');assert(!text.includes('private'));assert.equal(parseRenderSetup(text).materials[0].displacementMidpoint,.35);
 e.height.fields.get(material.id).samples[3]=400;const old=e.materials;await assert.rejects(e.openRenderSetupText(text),/Restore the original material maps/);assert.equal(e.materials,old);
});
test('BoxLab lighting schema round-trip preserves unrelated settings and material/camera state',()=>{
 const e=fixture(),text=e.saveLightingText(),parsed=parseLightingSetup(text);
 assert.equal(JSON.parse(text).format,'boxlab-lighting');assert.equal(parsed.lights.length,4);
 e.settings={...e.settings,interactiveScale:.8,showLightGizmos:false,exposure:2};
 const m=e.materials,position=e.camera.position.toArray();
 e.openLightingText(text);assert.equal(e.settings.exposure,1.08);assert.equal(e.settings.interactiveScale,.8);assert.equal(e.settings.showLightGizmos,false);assert.equal(e.materials,m);assert.deepEqual(e.camera.position.toArray(),position);
 assert.equal(lightingSetupText({lights:e.lights,settings:e.settings}),text);
});
test('source hashes are byte exact and reject external GLB resource dependencies',async()=>{
 const glb=d=>{const j=Buffer.from(JSON.stringify(d));const b=Buffer.alloc(20+j.length);b.write('glTF');b.writeUInt32LE(2,4);b.writeUInt32LE(b.length,8);b.writeUInt32LE(j.length,12);b.writeUInt32LE(0x4e4f534a,16);j.copy(b,20);return b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength);};
 const source=glb({asset:{version:'2.0'},images:[{bufferView:0}],buffers:[{byteLength:40}]});assert(isSelfContainedSetupSource('x.glb',source));assert(!isSelfContainedSetupSource('x.gltf',source));assert(!isSelfContainedSetupSource('x.glb',glb({buffers:[{uri:'remote.bin'}]})));
 assert.notEqual(await sha256(source),await sha256(glb({buffers:[{byteLength:41}]})));
});
