// MM3: import already-baked texture sets. No executable graphs, remote paths,
// shader evaluation or scene changes. Review role assignments before decoding.
import {decodeNomadColourPixels,decodeNomadHeightPNG,encodeNomadColourPNG,encodeNomadDataPNG,encodeNomadScalarPNG} from './nomad-scalar-png.js';
const MiB=1024*1024,MAX=16*MiB,SOURCE=64*MiB,TOTAL=24*MiB,LIMIT=32;
export const SET_ROLES=[
 ['','Ignore'],['color','Base colour'],['color-alpha','Base colour + alpha'],['normal-gl','Normal · OpenGL (+Y)'],['normal-dx','Normal · DirectX (−Y)'],['roughness','Roughness'],['metalness','Metalness'],['orm','ORM/ARM · G roughness / B metalness'],['emissive','Emissive'],['opacity','Opacity'],['displacement','Height · displacement']
];
const slotRoles=new Set(SET_ROLES.map(r=>r[0])),pngSig=[137,80,78,71,13,10,26,10],isPNG=name=>/\.png$/i.test(name),isMap=name=>/\.(png|jpe?g)$/i.test(name),leaf=name=>name.split('/').at(-1);
export function suggestMapRole(name){
 // Match a channel suffix rather than scanning arbitrary material names:
 // metal_brick_albedo.png is a colour map, not a metallic map.
 let s=leaf(name).replace(/\.[^.]+$/,'').replace(/([a-z])([A-Z])/g,'$1_$2').toLowerCase().replace(/[^a-z0-9]+/g,'_').replace(/^_|_$/g,'');
 s=s.replace(/_(?:1k|2k|4k|8k|512|1024|2048|4096|8192|8bit|16bit|8_bit|16_bit)$/,'');
 for(const [pattern,role] of [
  [/(?:^|_)(?:normal|nor|nrm)_(?:dx|directx|direct_x|yminus|y_minus)$/,'normal-dx'],
  [/(?:^|_)(?:normal|nor|nrm)_(?:gl|opengl|open_gl|yplus|y_plus)$/,'normal-gl'],
  [/(?:^|_)(?:orm|arm|ao_roughness_metallic|occlusion_roughness_metallic|metallic_roughness|metallicroughness)$/,'orm'],
  [/(?:^|_)(?:base_?colou?r|albedo|diffuse|diff|colou?r)$/,'color'],
  [/(?:^|_)(?:roughness|rough)$/,'roughness'],
  [/(?:^|_)(?:metalness|metallic|metal)$/,'metalness'],
  [/(?:^|_)(?:emissive|emission|emit)$/,'emissive'],
  [/(?:^|_)(?:opacity|alpha)$/,'opacity'],
  [/(?:^|_)(?:displacement|displace|disp|height_?map|height)$/,'displacement'],
  [/(?:^|_)(?:normal|nor|nrm)$/,'normal-unspecified']
 ])if(pattern.test(s))return role;
 return '';
}
function slots(role){
 if(role==='color-alpha')return ['color','opacity'];
 if(role==='orm')return ['roughness','metalness'];
 if(role==='normal-gl'||role==='normal-dx')return ['normal'];
 return slotRoles.has(role)&&role?[role]:[];
}
export function reviewMaterialSet(rows){
 if(!Array.isArray(rows)||!rows.length||rows.length>LIMIT)return {reason:'Choose up to 32 PNG / JPEG maps.'};
 const used=new Set(),duplicates=new Set();
 for(const row of rows){
  if(row.role==='normal-unspecified')return {reason:'Choose OpenGL or DirectX for the unlabelled normal map (or Ignore).'};
  if(!slotRoles.has(row.role))return {reason:'Choose a supported map role.'};
  for(const slot of slots(row.role)){if(used.has(slot))duplicates.add(slot);used.add(slot);}
 }
 if(duplicates.size)return {reason:'Duplicate '+[...duplicates].join(' and ')+' assignments. Choose one source per slot or Ignore the duplicate.'};
 if(!used.has('color'))return {reason:'Assign one base colour map.'};
 return {slots:[...used]};
}
const crcTable=Uint32Array.from({length:256},(_,i)=>{for(let j=0;j<8;j++)i=i&1?0xedb88320^(i>>>1):i>>>1;return i>>>0;});
const crc32=b=>{let c=0xffffffff;for(const n of b)c=crcTable[(c^n)&255]^(c>>>8);return(c^0xffffffff)>>>0;};
const zipFail=()=>{throw Error('Unsupported or damaged ZIP. Extract it in Files and select the PNG/JPEG maps together.');};
function safePath(name){
 if(!name||name.length>300||name.startsWith('/')||name.includes('\\')||name.includes(':')||/[\u0000-\u001f\u007f]/.test(name)||name.split('/').some(part=>part==='..'||part==='.') )zipFail();
 return name;
}
async function inflateBounded(data,length){
 let stream;try{stream=new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));}catch{throw Error('Compressed ZIP decoding is not supported on this device. Extract in Files and select the maps.');}
 const reader=stream.getReader();const output=new Uint8Array(length);let n=0;
 try{for(;;){const r=await reader.read();if(r.done)break;if(r.value.length>length-n)zipFail();output.set(r.value,n);n+=r.value.length;}}
 catch(e){await reader.cancel().catch(()=>{});throw e;}finally{reader.releaseLock();}
 if(n!==length)zipFail();return output;
}
export async function readMaterialZip(b,{current=()=>Boolean(true)}={}){
 if(!(b instanceof Uint8Array)||b.length<22||b.length>SOURCE)zipFail();
 const v=new DataView(b.buffer,b.byteOffset,b.byteLength),u16=i=>v.getUint16(i,true),u32=i=>v.getUint32(i,true);
 let end=-1;
 for(let i=b.length-22;i>=Math.max(0,b.length-65557);i--)if(u32(i)===0x06054b50&&i+22+u16(i+20)===b.length){end=i;break;}
 if(end<0||u16(end+4)||u16(end+6)||u16(end+8)!==u16(end+10))zipFail();
 const count=u16(end+10),start=u32(end+16),len=u32(end+12);
 if(!count||count>128||start+len!==end)zipFail();
 const decoder=new TextDecoder('utf-8',{fatal:true}),files=[],ignored=[],seen=new Set();let total=0,at=start;
 for(let i=0;i<count;i++){
  if(!current())throw Error('Import cancelled.');
  if(at+46>end||u32(at)!==0x02014b50)zipFail();
  const flags=u16(at+8),method=u16(at+10),crc=u32(at+16),packed=u32(at+20),size=u32(at+24),nl=u16(at+28),extra=u16(at+30),comment=u16(at+32),disk=u16(at+34),off=u32(at+42),next=at+46+nl+extra+comment;
  if(next>end||disk||!nl||flags&~(0x800|0x08|0x06)||![0,8].includes(method)||packed>MAX||size>MAX||off+30>start)zipFail();
  const name=safePath(decoder.decode(b.subarray(at+46,at+46+nl)));at=next;
  if(seen.has(name.toLowerCase()))zipFail();seen.add(name.toLowerCase());
  if(name.endsWith('/'))continue;
  if(name.split('/').some(p=>p==='__MACOSX'||p.startsWith('._'))){ignored.push(name);continue;}
  if(!isMap(name)&&!/(?:^|\/)material\.json$/i.test(name)){ignored.push(name);continue;}
  if(u32(off)!==0x04034b50||u16(off+8)!==method||u16(off+6)!==flags)zipFail();
  const ln=u16(off+26),lx=u16(off+28),dataAt=off+30+ln+lx;
  if(dataAt+packed>start||decoder.decode(b.subarray(off+30,off+30+ln))!==name)zipFail();
  if(!(flags&8)&&(u32(off+14)!==crc||u32(off+18)!==packed||u32(off+22)!==size))zipFail();
  total+=size;if(total>SOURCE||files.length>=LIMIT+1)throw Error('ZIP source maps exceed 64 MiB or 32 files.');
  const slice=b.subarray(dataAt,dataAt+packed),data=method===0?slice.slice():await inflateBounded(slice,size);
  if(data.length!==size||crc32(data)!==crc)zipFail();
  files.push({name,data});
 }
 if(at!==end)zipFail();return {files,ignored};
}
function mapSize(data,name){
 const v=new DataView(data.buffer,data.byteOffset,data.byteLength);let w,h;
 if(isPNG(name)&&data.length>=33&&pngSig.every((n,i)=>data[i]===n)){w=v.getUint32(16);h=v.getUint32(20);}
 else if(!isPNG(name)&&data.length>=4&&data[0]===255&&data[1]===216){
  let i=2;while(i+4<data.length){if(data[i++]!==255)break;while(data[i]===255)i++;const marker=data[i++];if(marker===218||marker===217)break;const len=v.getUint16(i);if(len<2||i+len>data.length)break;if([192,193,194,195,197,198,199,201,202,203,205,206,207].includes(marker)&&len>=7){h=v.getUint16(i+3);w=v.getUint16(i+5);break;}i+=len;}
 }
 if(!w||!h||w<16||h<16||w>2048||h>2048)throw Error('Use 16–2048px PNG or JPEG maps.');
 return {width:w,height:h};
}
function readFactors(raw,rows){
 // Only the exact baked BoxLab map-set manifest schema. It has no paths to
 // fetch and no graph commands. If role assignments differ, discard factors
 // explicitly (the review UI tells the author).
 if(!raw||raw.version!==1||typeof raw.description!=='string'||!raw.description.startsWith('BoxLab baked UV material.')||!raw.factors||!raw.maps||Object.keys(raw).some(k=>!['version','description','factors','maps'].includes(k)))return null;
 const keys=['roughness','metalness','normal','emissive','opacity','displacement','displacementMid'];
 if(Object.keys(raw.factors).length!==keys.length||!keys.every(k=>Number.isFinite(raw.factors[k])&&raw.factors[k]>=0&&raw.factors[k]<=(k==='normal'?2:1)))return null;
 const chosen=rows.filter(r=>r.role);
 if(Object.keys(raw.maps).length!==chosen.length||chosen.some(row=>slots(row.role).length!==1||!Object.hasOwn(raw.maps,slots(row.role)[0])||raw.maps[slots(row.role)[0]]!==leaf(row.name)))return null;
 return Object.fromEntries(keys.map(k=>[k,raw.factors[k]]));
}
export function matchedSetFactors(manifest,rows){return readFactors(manifest,rows);}
export async function collectMaterialSet(input,{current=()=>Boolean(true)}={}){
 const list=[...input];if(!list.length||list.length>LIMIT+1||list.some(f=>f.size<=0||f.size>SOURCE)||list.reduce((n,f)=>n+f.size,0)>SOURCE)throw Error('Select up to 32 files, at most 64 MiB total.');
 let source=[],ignored=[],manifest=null,name='';
 if(list.some(f=>/\.ptex$/i.test(f.name)))throw Error('Material Maker .ptex is an executable node graph, not baked images. Export its texture maps as PNG in Material Maker, then import those here.');
 if(list.some(f=>/\.zip$/i.test(f.name))){
  if(list.length!==1)throw Error('Select one ZIP, or select individual PNG/JPEG maps together.');
  name=list[0].name.replace(/\.zip$/i,'');const result=await readMaterialZip(new Uint8Array(await list[0].arrayBuffer()),{current});source=result.files;ignored=result.ignored;
 }else{
  for(const f of list){if(!current())throw Error('Import cancelled.');if(!isMap(f.name)&&!/^material\.json$/i.test(f.name)){ignored.push(f.name);continue;}if(f.size>MAX)throw Error(f.name+': exceeds the 16 MiB source-map limit.');source.push({name:f.name,data:new Uint8Array(await f.arrayBuffer())});}
 }
 const rows=[];let manifests=0;
 for(const f of source){if(!current())throw Error('Import cancelled.');if(!isMap(f.name)){manifests++;try{if(f.data.length<=16384)manifest=JSON.parse(new TextDecoder().decode(f.data));}catch{}continue;}
  if(f.data.length>MAX)throw Error(leaf(f.name)+': exceeds 16 MiB.');
  let dimensions;try{dimensions=mapSize(f.data,f.name);}catch(e){throw Error(leaf(f.name)+': '+e.message);}
  rows.push({...f,...dimensions,role:suggestMapRole(f.name)});
 }
 if(!rows.length||rows.length>LIMIT)throw Error('No supported PNG/JPEG maps found. Export baked PNG maps, not EXR or .ptex graphs.');
 if(manifests>1)manifest=null;
 if(!name)name=leaf(rows.find(r=>r.role==='color')?.name||rows[0].name).replace(/\.[^.]+$/,'').replace(/[-_ ](?:base[-_ ]?colou?r|albedo|diffuse|diff|colou?r)(?:[-_ ](?:1k|2k|1024|2048))?$/i,'');
 return {rows,ignored,manifest,name:name.slice(0,100)||'Imported material',manifestPresent:manifests>0};
}
async function rgbaFor(row){
 if(isPNG(row.name)){
  // Raw PNG decoding preserves hidden RGB and linear channel samples exactly.
  if(row.data[25]===0){const decoded=await decodeNomadHeightPNG(row.data,true);if(decoded.bitDepth!==8)throw Error('16-bit grayscale is supported only for Height.');const rgba=new Uint8Array(row.width*row.height*4);for(let i=0;i<decoded.samples.length;i++){rgba[i*4]=rgba[i*4+1]=rgba[i*4+2]=decoded.samples[i];rgba[i*4+3]=255;}return rgba;}
  return (await decodeNomadColourPixels(row.data,true)).rgba;
 }
 // JPEG is supported for already-baked opaque maps. Data maps use no colour
 // profile transform; scalar validation still refuses non-grayscale data.
 const bitmap=await createImageBitmap(new Blob([row.data],{type:'image/jpeg'}),{colorSpaceConversion:['color','color-alpha','emissive'].includes(row.role)?'default':'none',premultiplyAlpha:'none'}),canvas=document.createElement('canvas');canvas.width=row.width;canvas.height=row.height;
 try{if(bitmap.width!==row.width||bitmap.height!==row.height)throw Error('Decoded image dimensions differ from the header.');const ctx=canvas.getContext('2d',{willReadFrequently:true});if(!ctx)throw Error('Image decoding unavailable.');ctx.drawImage(bitmap,0,0);return new Uint8Array(ctx.getImageData(0,0,row.width,row.height).data);}
 finally{bitmap.close();canvas.width=canvas.height=0;}
}
async function convertRow(row,prepare){
 const role=row.role,selected=slots(role);
 if(!selected.length)return {};
 const name=leaf(row.name).replace(/\.[^.]+$/,'.png'),{width:w,height:h}=row;
 if(selected.length===1&&role!=='normal-dx'&&isPNG(row.name)){
  try{return {[selected[0]]:await prepare(selected[0],row.data,name)};}catch(e){if(selected[0]==='displacement'&&row.data[24]===16)throw e;}
 }
 const rgba=await rgbaFor(row),opaque=rgba.every((n,i)=>i%4!==3||n===255),result={};
 const encode=async(slot,data,suffix='')=>{result[slot]=await prepare(slot,data,suffix?name.replace(/\.png$/i,'_'+suffix+'.png'):name);};
 if(role==='color-alpha'){
  const alpha=new Uint8Array(rgba.length);for(let i=0;i<rgba.length;i+=4){alpha[i+1]=rgba[i+3];alpha[i+3]=255;}
  await encode('opacity',await encodeNomadScalarPNG(alpha,w,h,1),'alpha');
  for(let i=3;i<rgba.length;i+=4)rgba[i]=255;
  await encode('color',await encodeNomadColourPNG(rgba,w,h,true),'colour');return result;
 }
 if(!opaque)throw Error('Transparent pixels require explicit Base colour + alpha, or a separate opaque data map.');
 if(role==='orm'){
  await encode('roughness',await encodeNomadScalarPNG(rgba,w,h,1),'roughness');
  await encode('metalness',await encodeNomadScalarPNG(rgba,w,h,2),'metalness');return result;
 }
 const slot=selected[0];
 if(slot==='normal'){
  if(role==='normal-dx')for(let i=1;i<rgba.length;i+=4)rgba[i]=255-rgba[i];
  await encode(slot,await encodeNomadDataPNG(rgba,w,h,true),role==='normal-dx'?'OpenGL':'');return result;
 }
 if(['roughness','metalness','opacity','displacement'].includes(slot)){
  for(let i=0;i<rgba.length;i+=4)if(rgba[i]!==rgba[i+1]||rgba[i+1]!==rgba[i+2])throw Error('Scalar maps must be grayscale; assign packed ORM/ARM explicitly.');
  await encode(slot,await encodeNomadScalarPNG(rgba,w,h,1));return result;
 }
 await encode(slot,await encodeNomadColourPNG(rgba,w,h,true));return result;
}
/** @param {*} rows @param {*} prepare @param {{manifest?:any,current?:()=>boolean,progress?:(i:number,n:number,label:string)=>void}} options */
export async function prepareMaterialSet(rows,prepare,{manifest=null,current=()=>Boolean(true),progress=(i=0,n=0,label="")=>{}}={}){
 const check=reviewMaterialSet(rows);if(check.reason)throw Error(check.reason);
 const maps={},chosen=rows.filter(row=>row.role);let bytes=0;
 for(let i=0;i<chosen.length;i++){
  if(!current())throw Error('Import cancelled.');const row=chosen[i];progress(i,chosen.length,leaf(row.name));
  let prepared;try{prepared=await convertRow(row,prepare);}catch(e){throw Error(leaf(row.name)+': '+e.message);}
  if(!current())throw Error('Import cancelled.');for(const [slot,map] of Object.entries(prepared)){bytes+=map.data.length;if(bytes>TOTAL)throw Error('Material exceeds 24 MiB after PNG conversion. Export smaller maps. Previous material retained.');maps[slot]=map;}
 }
 if(maps.roughness&&maps.metalness&&(maps.roughness.width!==maps.metalness.width||maps.roughness.height!==maps.metalness.height))throw Error('Roughness and metalness require matching dimensions for lossless GLB packing.');
 const values=readFactors(manifest,rows)||{roughness:maps.roughness?1:.5,metalness:maps.metalness?1:0,normal:1,emissive:1,opacity:1,displacement:.1,displacementMid:.5};
 return {maps,values};
}
