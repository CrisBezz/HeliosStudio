// Poly Haven public API material browser. Only metadata is fetched until a
// user requests a complete material; the caller owns the private draft.
import {encodeNomadColourPNG,encodeNomadDataPNG,encodeNomadScalarPNG,opaqueNomadColourPNG} from './nomad-scalar-png.js';
const API='https://api.polyhaven.com',CDN='cdn.polyhaven.com',DOWNLOADS=new Set(['dl.polyhaven.org','dl.polyhaven.com','cdn.polyhaven.com']);
const MiB=1024*1024,MAX=16*MiB,TOTAL=24*MiB,PAGE=24;
const safeId=id=>typeof id==='string'&&/^[a-z0-9_-]{1,100}$/i.test(id);
function urlAt(value,hosts){
 try{const u=new URL(value);if(u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&hosts.has(u.hostname))return u;}catch{}
 return null;
}
export function polyHavenThumb(value,size=256){
 const u=urlAt(value,new Set([CDN]));if(!u||!u.pathname.startsWith('/asset_img/thumbs/'))return '';
 u.searchParams.set('width',String(size));u.searchParams.set('height',String(size));return u.href;
}
export function polyHavenCatalog(raw){
 if(!raw||typeof raw!=='object'||Array.isArray(raw))throw Error('Invalid material catalog.');
 const rows=[];
 for(const [id,v] of Object.entries(raw)){
  if(!safeId(id)||!v||v.type!==1||typeof v.name!=='string')continue;
  const thumb=polyHavenThumb(v.thumbnail_url);if(!thumb)continue;
  const category=(Array.isArray(v.categories)?v.categories[0]:v.category)?.split?.('/')[0]||'Other';
  rows.push({id,name:v.name.slice(0,160),category:String(category).slice(0,80),tags:Array.isArray(v.tags)?v.tags.filter(t=>typeof t==='string').slice(0,100).join(' ').slice(0,1000):'',thumb,downloads:Number.isFinite(v.download_count)?v.download_count:0});
 }
 if(!rows.length)throw Error('No texture materials are available.');
 return rows.sort((a,b)=>b.downloads-a.downloads||a.name.localeCompare(b.name));
}
const roles={color:['Diffuse','diffuse','albedo','base_color'],normal:['nor_gl'],roughness:['Rough','roughness'],metalness:['Metal','Metalness','metalness','metallic'],emissive:['Emission','Emissive','emission','emissive'],opacity:['Opacity','Alpha','opacity','alpha'],displacement:['Displacement','Height','displacement','height']};
const title={color:'Colour',normal:'Normal (OpenGL)',roughness:'Roughness',metalness:'Metalness',emissive:'Emissive',opacity:'Opacity',displacement:'Height'};
function fileFor(raw,keys,res){
 for(const key of keys){
  const versions=raw[key]?.[res];if(!versions)continue;
  for(const format of ['png','jpg','jpeg']){
   const f=versions[format],url=urlAt(f?.url,DOWNLOADS);
   if(url&&Number.isSafeInteger(f.size)&&f.size>0&&f.size<=MAX)return {url:url.href,size:f.size,format,key};
  }
 }
 return null;
}
export function polyHavenPlan(raw,res,{includeHeight=true}={}){
 if(!raw||typeof raw!=='object'||!['1k','2k'].includes(res))throw Error('Invalid texture file list.');
 const maps=[];
 for(const [slot,keys] of Object.entries(roles)){
  if(slot==='displacement'&&!includeHeight)continue;
  const file=fileFor(raw,keys,res);if(file)maps.push({...file,slot});
  else if(keys.some(k=>raw[k]))throw Error(title[slot]+' has no supported file at this resolution. Try 1K.');
 }
 // ARM is the documented AO/Roughness/Metallic packed data set. Use it
 // only for missing scalar slots, never substitute DX normals or AO for colour.
 const packed=fileFor(raw,['arm','ARM'],res);
 if(packed){
  for(const [slot,channel] of [['roughness',1],['metalness',2]])if(!maps.some(m=>m.slot===slot))maps.push({...packed,slot,channel});
 }
 if(!maps.some(m=>m.slot==='color'))throw Error('This material has no supported colour map at '+res.toUpperCase()+'.');
 // The vendor glTF companion may establish that alpha embedded in its PNG
 // alternatives is incidental, not opacity. Capture only the bounded recipe
 // and the exact vendor JPEG reference; no remote assets are fetched here.
 const recipe=raw.gltf?.[res]?.gltf,recipeURL=urlAt(recipe?.url,DOWNLOADS);
 const colour=maps.find(m=>m.slot==='color'),alternatives=raw[colour.key]?.[res];
 const jpegURLs=new Set(['jpg','jpeg'].map(k=>urlAt(alternatives?.[k]?.url,DOWNLOADS)?.href).filter(Boolean));
 const uri=Object.entries(recipe?.include||{}).find(([,f])=>jpegURLs.has(urlAt(f?.url,DOWNLOADS)?.href))?.[0];
 const opaqueRecipe=!maps.some(m=>m.slot==='opacity')&&recipeURL&&Number.isSafeInteger(recipe.size)&&recipe.size>0&&recipe.size<=128*1024&&uri&&/^[\w./-]+\.jpe?g$/i.test(uri)&&!uri.split('/').includes('..')?{url:recipeURL.href,size:recipe.size,uri}:null;
 return {maps,opaqueRecipe,hasAO:!!(raw.AO||raw.ao||raw.arm||raw.ARM),bytes:[...new Map(maps.map(m=>[m.url,m.size])).values()].reduce((a,b)=>a+b,0)};
}
// The current API ToS §2.4 accepts a unique Referer instead of User-Agent,
// which Chromium drops from Fetch. Request both: WebKit privacy may reduce
// Referer to its origin, while Chromium keeps the canonical app path. No
// query strings, project names or credentials are sent. API preflight permits UA.
function apiOptions(signal){
 return {signal,credentials:'omit',redirect:'error',headers:{'User-Agent':'HeliosStudio/0.1.8 (https://crisbezz.github.io/HeliosStudio/; material browser)'},referrer:new URL('/HeliosStudio/',location.origin).href,referrerPolicy:'unsafe-url'};
}
async function boundedResponse(response,limit){
 if(!response.ok)throw Error('Poly Haven returned HTTP '+response.status+'.');
 const length=Number(response.headers.get('Content-Length'));if(length>limit)throw Error('Download exceeds the allowed size.');
 if(!response.body){const data=new Uint8Array(await response.arrayBuffer());if(data.length>limit)throw Error('Download exceeds the allowed size.');return data;}
 const reader=response.body.getReader(),chunks=[];let size=0;
 try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>limit)throw Error('Download exceeds the allowed size.');chunks.push(value);}}
 finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
 const data=new Uint8Array(size);let offset=0;for(const c of chunks){data.set(c,offset);offset+=c.length;}return data;
}
async function json(path,signal){
 const response=await fetch(API+path,apiOptions(signal));return JSON.parse(new TextDecoder().decode(await boundedResponse(response,4*MiB)));
}
function imageSize(data){
 const v=new DataView(data.buffer,data.byteOffset,data.byteLength);
 if(data.length>=33&&[137,80,78,71,13,10,26,10].every((b,i)=>data[i]===b))return [v.getUint32(16),v.getUint32(20)];
 if(data[0]!==255||data[1]!==216)throw Error('Map is not PNG or JPEG.');
 let i=2;while(i+4<data.length){if(data[i++]!==255)break;while(data[i]===255)i++;const marker=data[i++];if(marker===218||marker===217)break;const len=v.getUint16(i);if(len<2||i+len>data.length)break;if([192,193,194,195,197,198,199,201,202,203,205,206,207].includes(marker)&&len>=7)return [v.getUint16(i+5),v.getUint16(i+3)];i+=len;}
 throw Error('Invalid JPEG map.');
}
// Treat a supplier's explicitly OPAQUE glTF material as the authority only
// when its base-colour binding references the exact published JPEG variant.
export function polyHavenRecipeIsOpaque(raw,uri){
 if(raw?.asset?.version!=='2.0'||!Array.isArray(raw.materials)||raw.materials.length!==1)return false;
 const m=raw.materials[0],binding=m?.pbrMetallicRoughness?.baseColorTexture?.index;
 if(!m||!Number.isInteger(binding)||binding<0||(m.alphaMode??'OPAQUE')!=='OPAQUE'||m.extensions?.KHR_materials_transmission||m.extensions?.KHR_materials_volume)return false;
 const source=raw.textures?.[binding]?.source;
 return Number.isInteger(source)&&source>=0&&raw.images?.[source]?.uri===uri;
}
async function preparedMap(data,item,res,prepare,allowOpaque){
 const [w,h]=imageSize(data),limit=res==='2k'?2048:1024;
 if(w<16||h<16||w>limit||h>limit)throw Error('Unexpected map dimensions.');
 const name=decodeURIComponent(new URL(item.url).pathname.split('/').at(-1)).replace(/\.[^.]+$/,'.png');
 // Preserve original valid PNG bytes including grayscale16 native height.
 if(item.channel==null&&item.format==='png'){
  try{return await prepare(item.slot,data,name);}catch{/* Convert unsupported PNG bit depth below, or reject invalid pixels. */}
 }
 const decode=bytes=>createImageBitmap(new Blob([bytes],{type:item.format==='png'?'image/png':'image/jpeg'}),{colorSpaceConversion:['color','emissive'].includes(item.slot)?'default':'none',premultiplyAlpha:'none'});
 let bitmap=await decode(data);
 const canvas=document.createElement('canvas');canvas.width=w;canvas.height=h;
 try{
  if(bitmap.width!==w||bitmap.height!==h)throw Error('Unexpected decoded dimensions.');
  const ctx=canvas.getContext('2d',{willReadFrequently:true});if(!ctx)throw Error('Map decoding unavailable.');
  ctx.drawImage(bitmap,0,0);let rgba=new Uint8Array(ctx.getImageData(0,0,w,h).data);
  const transparent=p=>p.some((v,i)=>i%4===3&&v!==255);
  if(transparent(rgba)){
   // No guessed alpha stripping. Only a proven opaque supplier material can
   // take this path; remove incidental PNG alpha BEFORE browser premultiplication.
   if(item.format!=='png'||!await allowOpaque())throw Error('Use an opaque colour map and a separate opacity map.');
   bitmap.close();bitmap=await decode(await opaqueNomadColourPNG(data,true,{allow16:true}));
   if(bitmap.width!==w||bitmap.height!==h)throw Error('Unexpected decoded dimensions.');
   ctx.clearRect(0,0,w,h);ctx.drawImage(bitmap,0,0);rgba=new Uint8Array(ctx.getImageData(0,0,w,h).data);
   if(transparent(rgba))throw Error('Could not decode the opaque vendor map.');
  }
  let png;
  if(['roughness','metalness','opacity','displacement'].includes(item.slot))png=await encodeNomadScalarPNG(rgba,w,h,item.channel??1);
  else png=await (item.slot==='normal'?encodeNomadDataPNG:encodeNomadColourPNG)(rgba,w,h,limit===2048);
  return await prepare(item.slot,png,item.channel==null?name:name.replace(/\.png$/,'_'+item.slot+'.png'));
 }finally{bitmap.close();canvas.width=canvas.height=0;}
}
/** @param {*} plan @param {*} res @param {*} prepare @param {{signal?:AbortSignal,progress?:(i:number,n:number,label:string)=>void}} options */
export async function downloadPolyHavenSet(plan,res,prepare,{signal,progress=(i=0,n=0,label="")=>{}}={}){
 if(plan.bytes>64*MiB)throw Error('Full source set is too large. Choose 1K.');
 const maps={};let bytes=0,previous=null,cached=null,opaqueProof=null;
 const allowOpaque=()=>{
  const recipe=plan.opaqueRecipe;if(!recipe)return false;
  return opaqueProof??=(async()=>{
   const response=await fetch(recipe.url,{signal,credentials:'omit',redirect:'error',referrerPolicy:'no-referrer'});
   const data=await boundedResponse(response,recipe.size);if(data.length!==recipe.size)throw Error('Material recipe changed. Retry the material.');
   return polyHavenRecipeIsOpaque(JSON.parse(new TextDecoder().decode(data)),recipe.uri);
  })();
 };
 // One decode at a time. Packed ARM roles share downloaded bytes.
 const ordered=[...plan.maps].sort((a,b)=>a.url.localeCompare(b.url));
 for(const item of ordered){
  signal?.throwIfAborted();progress(Object.keys(maps).length,ordered.length,title[item.slot]);
  if(item.url!==previous){
   const response=await fetch(item.url,{signal,credentials:'omit',redirect:'error',referrerPolicy:'no-referrer'});
   cached=await boundedResponse(response,Math.min(MAX,item.size));if(cached.length!==item.size)throw Error('Texture file size changed. Retry the material.');previous=item.url;
  }
  const map=await preparedMap(cached,item,res,prepare,allowOpaque);signal?.throwIfAborted();bytes+=map.data.length;
  if(bytes>TOTAL)throw Error('Full material exceeds 24 MiB. Choose 1K. No maps were replaced.');
  maps[item.slot]=map;
 }
 return {maps,values:{roughness:maps.roughness?1:.5,metalness:maps.metalness?1:0,normal:1,emissive:1,opacity:1,displacement:.1,displacementMid:.5}};
}


export async function fetchPolyHavenCatalog(signal){return polyHavenCatalog(await json("/assets?type=textures",signal));}
export async function fetchPolyHavenFiles(id,signal){if(!safeId(id))throw Error("Invalid Poly Haven asset.");return json("/files/"+encodeURIComponent(id),signal);}
