// BoxLab's render-only portable lighting setup. Never serializes geometry,
// camera, imported materials, render maps or renderer implementation objects.
export const LIGHTING_FILE_LIMIT=16*1024;
const ids=['key','fill','rim','accent'];
const environments=['studio','golden','loft','cornell','obsidian'];
const numeric=(v,min,max,key)=>{if(typeof v!=='number'||!Number.isFinite(v)||v<min||v>max)throw Error('Invalid '+key);return v};
const flag=(v,key)=>{if(typeof v!=='boolean')throw Error('Invalid '+key);return v};
const choice=(v,choices,key)=>{if(!choices.includes(v))throw Error('Invalid '+key);return v};
const record=(v,label)=>{if(!v||typeof v!=='object'||Array.isArray(v))throw Error('Invalid '+label);return v};
function lightFields(value){
 const v=record(value,'light');
 const color=v.color;if(typeof color!=='string'||!/^#[0-9a-f]{6}$/i.test(color))throw Error('Invalid light colour');
 return {id:choice(v.id,ids,'light ID'),enabled:flag(v.enabled,'light Enabled'),useKelvin:flag(v.useKelvin,'Kelvin mode'),
  kelvin:numeric(v.kelvin,2000,9500,'Kelvin'),color,intensity:numeric(v.intensity,0,60,'intensity'),
  azimuth:numeric(v.azimuth,-180,180,'azimuth'),elevation:numeric(v.elevation,6,85,'elevation'),
  distance:numeric(v.distance,0.1,100,'distance'),radius:numeric(v.radius,.05,1.6,'radius')};
}
function settingsFields(value){
 const v=record(value,'trace settings');
 return {environment:choice(v.environment,environments,'environment'),envIntensity:numeric(v.envIntensity,0,2,'environment intensity'),
  exposure:numeric(v.exposure,.4,2.4,'exposure'),maxBounces:choice(v.maxBounces,[1,2,3,4,5,6],'bounce count'),
  maxSamples:choice(v.maxSamples,[32,64,128,256,512],'sample target'),denoiser:flag(v.denoiser,'denoiser'),clayMode:flag(v.clayMode,'clay render')};
}
function validated(lights,settings){
 if(!Array.isArray(lights)||lights.length!==ids.length)throw Error('Lighting setup requires four lights');
 const clean=lights.map(lightFields),seen=new Set(clean.map(l=>l.id));
 if(seen.size!==ids.length)throw Error('Duplicate light ID');
 return {lights:ids.map(id=>clean.find(l=>l.id===id)),settings:settingsFields(settings)};
}
export function lightingSetupText(state){
 return JSON.stringify({format:'boxlab-lighting',version:1,...validated(state.lights,state.settings)},null,2)+'\n';
}
export function parseLightingSetup(text){
 if(typeof text!=='string'||new TextEncoder().encode(text).byteLength>LIGHTING_FILE_LIMIT)throw Error('Lighting setup is too large');
 let data;try{data=JSON.parse(text)}catch{throw Error('Invalid lighting setup file')}
 record(data,'lighting setup');
 if(data.format!=='boxlab-lighting'||data.version!==1)throw Error('Unsupported lighting setup file');
 return validated(data.lights,data.settings);
}
// Validate complete payload and current compatible IDs before either owner is
// called. Current role/name order and all unrelated settings remain intact.
export function lightingSetupPatch(state,setup){
 const parsed=validated(setup.lights,setup.settings);
 if(!Array.isArray(state.lights)||state.lights.length!==ids.length||new Set(state.lights.map(l=>l.id)).size!==ids.length||state.lights.some(l=>!ids.includes(l.id)))throw Error('Current trace has incompatible lights');
 return {lights:state.lights.map(l=>({...l,...parsed.lights.find(p=>p.id===l.id)})),settings:parsed.settings};
}
