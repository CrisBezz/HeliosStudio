// Portable render controls only. Geometry and image bytes remain owned by the scene.
import type { MaterialSpec, RayTracerSettings, RenderMode, StudioLight, PbrTexturePresetId } from '../types/studio';
import { lightingSetupText, parseLightingSetup, lightingSetupPatch } from './lighting-setup.js';

export { lightingSetupText, parseLightingSetup, lightingSetupPatch };
export const RENDER_SETUP_LIMIT = 256 * 1024;
export const RENDER_SIZES = ['256x256','384x256','512x512','1024x1024','1280x720','720x1280','1920x1080','1080x1920'];
const presets = ['none','brushed-metal','carbon-weave','vulcanite','guilloche','concrete','cedar-wood','travertine','limestone','brick','terrazzo','ceramic-tile','plaster','corten-steel'];
const number=(v:unknown,lo:number,hi:number,key:string)=>{if(typeof v!=='number'||!Number.isFinite(v)||v<lo||v>hi)throw Error('Invalid '+key);return v;};
const bool=(v:unknown,key:string)=>{if(typeof v!=='boolean')throw Error('Invalid '+key);return v;};
const record=(v:unknown,key:string):Record<string,unknown>=>{if(!v||typeof v!=='object'||Array.isArray(v))throw Error('Invalid '+key);return v as Record<string,unknown>;};
const str=(v:unknown,pattern:RegExp,key:string)=>{if(typeof v!=='string'||!pattern.test(v))throw Error('Invalid '+key);return v;};
const choose=<T extends string>(v:unknown,list:readonly T[],key:string):T=>{if(typeof v!=='string'||!list.includes(v as T))throw Error('Invalid '+key);return v as T;};
const vector=(v:unknown,key:string):[number,number,number]=>{if(!Array.isArray(v)||v.length!==3)throw Error('Invalid '+key);return v.map(n=>number(n,-10000,10000,key)) as [number,number,number];};
export const MAP_FLAGS=['hasCustomAlbedo','hasCustomNormal','hasCustomRoughness','hasCustomMetalness','hasCustomEmissive','hasCustomOpacity'] as const;
const requiredScalars={roughness:[0,1],metalness:[0,1],ior:[1,3],transmission:[0,1],clearcoat:[0,1],emissiveIntensity:[0,10000],uvScale:[.1,12],normalStrength:[0,4]} as const;
const optionalScalars={uvScaleX:[.1,12],uvScaleY:[.1,12],uvOffsetX:[-1,1],uvOffsetY:[-1,1],uvRotation:[-180,180],surfaceOpacity:[0,1],emissiveOpacity:[0,1],alphaCutoff:[0,1],displacementStrength:[0,1],displacementMidpoint:[0,1]} as const;
type Camera = { position:[number,number,number];target:[number,number,number];up:[number,number,number];fov:number;zoom:number };
type SetupMaterial = Partial<MaterialSpec> & {id:string;name:string;texturePreset:PbrTexturePresetId;assetSignature:string;hasHeight:boolean;displacementMidpoint?:number};
export interface RenderSetup {
  scene:string;lights:StudioLight[];settings:RayTracerSettings;camera:Camera;
  materials:SetupMaterial[];renderMode:RenderMode;splitRatio:number;renderSize:string;
}
export function setupMaterial(spec:MaterialSpec,assetSignature:string,hasHeight:boolean):SetupMaterial {
  const src=spec as MaterialSpec & {displacementMidpoint?:number};
  const clean={id:src.id,name:src.name,color:src.color,texturePreset:src.texturePreset,assetSignature,hasHeight} as SetupMaterial;
  for(const key of Object.keys(requiredScalars) as (keyof typeof requiredScalars)[])clean[key]=src[key];
  for(const key of Object.keys(optionalScalars) as (keyof typeof optionalScalars)[])if(src[key]!==undefined)clean[key]=src[key];
  for(const key of MAP_FLAGS)clean[key]=Boolean(src[key]);
  if(src.emissiveColor!==undefined)clean.emissiveColor=src.emissiveColor;
  if(src.importedEmission!==undefined)clean.importedEmission=src.importedEmission;
  return clean;
}
function validatedMaterial(v:unknown):SetupMaterial {
  const m=record(v,'material');
  let s={id:str(m.id,/^[a-zA-Z0-9_-]{1,100}$/,'material ID'),name:str(m.name,/^[\s\S]{0,256}$/,'material name'),color:str(m.color,/^#[0-9a-f]{6}$/i,'material colour'),texturePreset:choose(m.texturePreset,presets,'texture preset') as PbrTexturePresetId,assetSignature:str(m.assetSignature,/^(none|[0-9a-f]{64})$/,'map signature'),hasHeight:bool(m.hasHeight,'height flag')} as SetupMaterial;
  for(const [key,[lo,hi]] of Object.entries(requiredScalars))Object.assign(s,{[key]:number(m[key],lo,hi,key)});
  for(const [key,[lo,hi]] of Object.entries(optionalScalars))if(m[key]!==undefined)Object.assign(s,{[key]:number(m[key],lo,hi,key)});
  for(const key of MAP_FLAGS)s[key]=bool(m[key],key);
  if(m.emissiveColor!==undefined)s.emissiveColor=str(m.emissiveColor,/^#[0-9a-f]{6}$/i,'emissive colour');
  if(m.importedEmission!==undefined)s.importedEmission=bool(m.importedEmission,'emissive mode');
  if((MAP_FLAGS.some(k=>s[k])||s.hasHeight)!==(s.assetSignature!=='none'))throw Error('Invalid map signature');
  return s;
}
function validate(v:unknown):RenderSetup {
  const d=record(v,'render setup');
  if(d.format!=='helios-render-setup'||d.version!==1)throw Error('Unsupported setup. Use a Helios render setup or a BoxLab lighting file.');
  // Same four-light fields and allowed trace settings as BoxLab. Preserve the
  // extra Helios-specific controls in a separately validated extension.
  const lighting=parseLightingSetup(JSON.stringify({format:'boxlab-lighting',version:1,lights:d.lights,settings:d.settings}));
  const settings=record(d.settings,'render settings');
  const c=record(d.camera,'camera'), position=vector(c.position,'camera position'),target=vector(c.target,'camera target'),up=vector(c.up,'camera up');
  const distance=Math.hypot(...position.map((n,i)=>n-target[i]));
  if(distance<.89||distance>9.51||Math.abs(up[0])>1e-6||Math.abs(up[1]-1)>1e-6||Math.abs(up[2])>1e-6)throw Error('Invalid camera orientation or distance');
  if(!Array.isArray(d.materials)||d.materials.length<1||d.materials.length>512)throw Error('Invalid material list');
  const materials=d.materials.map(validatedMaterial);
  if(new Set(materials.map(m=>m.id)).size!==materials.length)throw Error('Duplicate material ID');
  return {
    scene:str(d.scene,/^(builtin:[a-z]+:1|sha256:[0-9a-f]{64})$/,'scene fingerprint'),
    lights:lighting.lights as StudioLight[],
    settings:{...lighting.settings,interactiveScale:number(settings.interactiveScale,.1,1,'preview scale'),showLightGizmos:bool(settings.showLightGizmos,'light gizmos')} as RayTracerSettings,
    camera:{position,target,up,fov:number(c.fov,15,85,'camera FOV'),zoom:number(c.zoom,1,1,'camera zoom')},
    materials,renderMode:choose(d.renderMode,['raytrace','pbr','split'] as const,'render view'),splitRatio:number(d.splitRatio,.08,.92,'split ratio'),renderSize:choose(d.renderSize,RENDER_SIZES,'PNG resolution')
  };
}
export function renderSetupText(setup:RenderSetup):string {
  const state={format:'helios-render-setup',version:1,...setup};
  const text=JSON.stringify({format:'helios-render-setup',version:1,...validate(state)},null,2)+'\n';
  if(new TextEncoder().encode(text).byteLength>RENDER_SETUP_LIMIT)throw Error('Render setup is too large. Save a lighting setup instead.');
  return text;
}
export function parseRenderSetup(text:string):RenderSetup {
  if(typeof text!=='string'||new TextEncoder().encode(text).byteLength>RENDER_SETUP_LIMIT)throw Error('Render setup is too large');
  let data:unknown;try{data=JSON.parse(text)}catch{throw Error('Invalid render setup file');}
  return validate(data);
}
export function matchingMaterialPatch(current:MaterialSpec[],saved:SetupMaterial[],signatures:Map<string,string>,heights:Set<string>):MaterialSpec[] {
  if(current.length!==saved.length)throw Error('Load the matching original scene before opening its render setup.');
  const byId=new Map(saved.map(m=>[m.id,m]));
  return current.map(m=>{
    const next=byId.get(m.id);
    if(!next||next.name!==m.name)throw Error('Render setup materials do not match this scene.');
    if(next.assetSignature!==signatures.get(m.id)||next.hasHeight!==heights.has(m.id)||MAP_FLAGS.some(key=>Boolean(m[key])!==Boolean(next[key])))throw Error('Restore the original material maps for '+m.name+' first.');
    if(MAP_FLAGS.some(key=>m[key])&&m.texturePreset!==next.texturePreset)throw Error('Restore the original texture preset for '+m.name+' first.');
    // Reset controls missing in the snapshot as well. Preserve existing map
    // image data, private source identifiers and validated map ownership.
    const patch:Partial<MaterialSpec>={};
    for(const key of [...Object.keys(requiredScalars),...Object.keys(optionalScalars),'emissiveColor','importedEmission','color','texturePreset'])Object.assign(patch,{[key]:next[key as keyof SetupMaterial]});
    return {...m,...patch};
  });
}
// GLB normally embeds its geometry and textures. Validate its JSON chunk before
// using its source hash; a GLB with external URI resources is not self-contained.
export function isSelfContainedSetupSource(name:string,bytes:ArrayBuffer):boolean {
  if(/\.(obj|stl)$/i.test(name))return true;
  if(!/\.glb$/i.test(name)||bytes.byteLength<20)return false;
  try{
    const h=new DataView(bytes),size=h.getUint32(12,true);
    if(h.getUint32(0,true)!==0x46546c67||h.getUint32(4,true)!==2||h.getUint32(16,true)!==0x4e4f534a||size>bytes.byteLength-20)return false;
    const d=JSON.parse(new TextDecoder().decode(new Uint8Array(bytes,20,size)));
    return [...(d.buffers??[]),...(d.images??[])].every(item=>item.uri===undefined||(typeof item.uri==='string'&&item.uri.startsWith('data:')));
  }catch{return false;}
}
export async function sha256(bytes:ArrayBuffer|Uint8Array):Promise<string> {
  if(!globalThis.crypto?.subtle)throw Error('Secure fingerprinting is unavailable. Open Helios over HTTPS.');
  const data=bytes as BufferSource;
  const out=await crypto.subtle.digest('SHA-256',data);
  return Array.from(new Uint8Array(out),b=>b.toString(16).padStart(2,'0')).join('');
}
