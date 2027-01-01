// Lossless 8-bit grayscale PNG for glTF's scalar G/B channels. Canvas encoders
// may retain four RGBA channels; do not let that multiply native image-pool cost.
// PNG colour type 0, adaptive byte filters and CRC follow https://www.w3.org/TR/png-3/.
const crcTable=Uint32Array.from({length:256},(_,i)=>{let c=i;for(let j=0;j<8;j++)c=(c>>>1)^((c&1)?0xedb88320:0);return c>>>0;});
function chunk(type,data){
 const out=new Uint8Array(data.length+12),v=new DataView(out.buffer);v.setUint32(0,data.length);
 for(let i=0;i<4;i++)out[4+i]=type.charCodeAt(i);out.set(data,8);
 let crc=0xffffffff;for(let i=4;i<out.length-4;i++)crc=(crc>>>8)^crcTable[(crc^out[i])&255];v.setUint32(out.length-4,(crc^0xffffffff)>>>0);return out;
}
function paeth(a,b,c){const p=a+b-c,pa=Math.abs(p-a),pb=Math.abs(p-b),pc=Math.abs(p-c);return pa<=pb&&pa<=pc?a:pb<=pc?b:c;}
export async function encodeNomadScalarPNG(rgba,width,height,channel){
 if(!Number.isInteger(width)||!Number.isInteger(height)||width<1||height<1||width>2048||height>2048||![1,2].includes(channel)||!(rgba instanceof Uint8Array||rgba instanceof Uint8ClampedArray)||rgba.length!==width*height*4)throw Error('NOMAD scalar PNG input is invalid');
 if(typeof globalThis.CompressionStream!=='function')throw Error('NOMAD scalar PNG compression is unavailable in this browser');
 const rows=new Uint8Array((width+1)*height),trial=new Uint8Array(width),best=new Uint8Array(width);let previous=new Uint8Array(width),current=new Uint8Array(width);
 for(let y=0;y<height;y++){
  for(let x=0;x<width;x++)current[x]=rgba[(y*width+x)*4+channel];
  let bestScore=Infinity,bestType=0;
  for(let type=0;type<5;type++){
   let score=0;
   for(let x=0;x<width;x++){
    const left=x?current[x-1]:0,up=previous[x],upperLeft=x?previous[x-1]:0;
    const predictor=type===0?0:type===1?left:type===2?up:type===3?(left+up)>>>1:paeth(left,up,upperLeft);
    const value=(current[x]-predictor)&255;trial[x]=value;score+=Math.min(value,256-value);
   }
   if(score<bestScore){bestScore=score;bestType=type;best.set(trial);}
  }
  const at=y*(width+1);rows[at]=bestType;rows.set(best,at+1);[previous,current]=[current,previous];
 }
 return packagePNG(rows,width,height,0);
}
// Opaque sRGB colour transport; UV-v0-first rows stay in their original order.
export async function encodeNomadColourPNG(rgba,width,height,large=false){return encodeRGBPNG(rgba,width,height,true,large);}
// Preserve imported straight alpha and data-channel bytes through UV migration.
// Colour metadata is only appropriate for colour images, never normal/PBR maps.
export async function encodeImportedRGBAPNG(rgba,width,height,colour=false,large=false){
 if(!Number.isInteger(width)||!Number.isInteger(height)||width<16||height<16||width>(large?2048:1024)||height>(large?2048:1024)||!(rgba instanceof Uint8Array)||rgba.length!==width*height*4)throw Error('Imported PNG input is invalid');
 const rows=new Uint8Array((width*4+1)*height);
 for(let y=0;y<height;y++)rows.set(rgba.subarray(y*width*4,(y+1)*width*4),y*(width*4+1)+1);
 return packagePNG(rows,width,height,6,colour,large);
}
// Packed scalar RGB uses the same PNG owner without colour metadata or conversion.
export async function encodeNomadDataPNG(rgba,width,height,large=false){return encodeRGBPNG(rgba,width,height,false,large);}
// glTF has no separate opacity texture slot. Preserve authored colour and alpha
// together in the standard base-colour RGBA texture. When map resolutions differ,
// resample the lower-resolution alpha with the same linear/clamped sampling used by
// the viewport texture owner; source resources remain unchanged.
export async function encodeNomadColourAlphaPNG(colourPixels,colourWidth,colourHeight,alphaPixels,alphaWidth,alphaHeight){
 if(!(alphaPixels instanceof Uint8Array)||alphaWidth!==512||alphaHeight!==512||alphaPixels.length!==alphaWidth*alphaHeight)throw Error('Opacity PNG input is invalid');
 const hasColour=colourPixels instanceof Uint8Array;
 if(hasColour&&(![512,1024].includes(colourWidth)||colourHeight!==colourWidth||colourPixels.length!==colourWidth*colourHeight*4))throw Error('Paint PNG input is invalid');
 const width=hasColour?colourWidth:alphaWidth,height=hasColour?colourHeight:alphaHeight,rows=new Uint8Array((width*4+1)*height);
 const alphaAt=(x,y)=>{
  const sx=Math.max(0,Math.min(alphaWidth-1,(x+.5)*alphaWidth/width-.5)),sy=Math.max(0,Math.min(alphaHeight-1,(y+.5)*alphaHeight/height-.5));
  const x0=Math.floor(sx),y0=Math.floor(sy),x1=Math.min(alphaWidth-1,x0+1),y1=Math.min(alphaHeight-1,y0+1),tx=sx-x0,ty=sy-y0;
  const top=alphaPixels[y0*alphaWidth+x0]*(1-tx)+alphaPixels[y0*alphaWidth+x1]*tx,bottom=alphaPixels[y1*alphaWidth+x0]*(1-tx)+alphaPixels[y1*alphaWidth+x1]*tx;
  return Math.max(0,Math.min(255,Math.round(top*(1-ty)+bottom*ty)));
 };
 for(let y=0;y<height;y++){
  const row=y*(width*4+1);rows[row]=0;
  for(let x=0;x<width;x++){
   const out=row+1+x*4;
   if(hasColour){const from=(y*width+x)*4;if(colourPixels[from+3]!==255)throw Error('Paint PNG requires opaque colour pixels');rows[out]=colourPixels[from];rows[out+1]=colourPixels[from+1];rows[out+2]=colourPixels[from+2];}
   else rows[out]=rows[out+1]=rows[out+2]=255;
   rows[out+3]=alphaAt(x,y);
  }
 }
 return packagePNG(rows,width,height,6,true);
}
// Native NOM maps default to repeat/linear, unlike editable BoxLab paint's
// clamp sampler. Keep the existing colour texels straight; sample only the
// 512px opacity plane at the higher-resolution texel centres, wrapping both
// axes. This is a bounded resampling approximation, not lossless alpha parity.
export async function encodeNativeRepeatOpacityPNG(colour,alpha,large=false){
 const w=colour?.width,h=colour?.height,aw=alpha?.width,ah=alpha?.height;
 const valid=large&&w===2048&&h===2048&&[512,1024].includes(aw)&&aw===ah||w===1024&&h===1024&&aw===512&&ah===512;
 if(!valid||!(colour.rgba instanceof Uint8Array)||colour.rgba.length!==w*h*4||alpha.bitDepth!==8||!(alpha.samples instanceof Uint8Array)||alpha.samples.length!==aw*ah)throw Error('Native opacity resampling requires 1024 colour and 512 grayscale alpha, or authored 2048 colour and 512/1024 alpha');
 const pixels=colour.rgba.slice(),a=alpha.samples;
 for(let y=0;y<h;y++){
  const sy=(y+.5)*ah/h-.5,iy=Math.floor(sy),fy=sy-iy,y0=(iy+ah)%ah,y1=(y0+1)%ah;
  for(let x=0;x<w;x++){
   const sx=(x+.5)*aw/w-.5,ix=Math.floor(sx),fx=sx-ix,x0=(ix+aw)%aw,x1=(x0+1)%aw;
   const lo=a[y0*aw+x0]*(1-fx)+a[y0*aw+x1]*fx,hi=a[y1*aw+x0]*(1-fx)+a[y1*aw+x1]*fx;
   pixels[4*(y*w+x)+3]=Math.round(lo*(1-fy)+hi*fy);
  }
 }
 return encodeImportedRGBAPNG(pixels,w,h,true,large);
}
async function encodeRGBPNG(rgba,width,height,colour,large=false){
 if(!Number.isInteger(width)||!Number.isInteger(height)||width<16||height<16||width>(large?2048:1024)||height>(large?2048:1024)||!(rgba instanceof Uint8Array)||rgba.length!==width*height*4)throw Error('Paint PNG input is invalid');
 const stride=width*3+1,rows=new Uint8Array(stride*height);
 for(let y=0;y<height;y++)for(let x=0;x<width;x++){const i=(y*width+x)*4;if(rgba[i+3]!==255)throw Error('Paint PNG requires opaque pixels');const at=y*stride+1+x*3;rows[at]=rgba[i];rows[at+1]=rgba[i+1];rows[at+2]=rgba[i+2];}
 return packagePNG(rows,width,height,2,colour,large);
}
// Exact 16-bit scalar transport for authored native height. No 8-bit quantisation.
export async function encodeNomadHeight16PNG(samples,width,height){
 if(!(samples instanceof Uint16Array)||!Number.isInteger(width)||!Number.isInteger(height)||width<16||height<16||width>2048||height>2048||samples.length!==width*height)throw Error('Invalid native height samples');
 const rows=new Uint8Array((width*2+1)*height);
 for(let y=0;y<height;y++)for(let x=0;x<width;x++){const n=samples[y*width+x],at=y*(width*2+1)+1+x*2;rows[at]=n>>>8;rows[at+1]=n&255;}
 return packagePNG(rows,width,height,0,false,true,16);
}
async function packagePNG(rows,width,height,type,colour=true,large=false,depth=8){
 if(typeof globalThis.CompressionStream!=='function')throw Error('NOMAD PNG compression is unavailable in this browser');
 const compressed=new Uint8Array(await new Response(new Blob([rows]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
 const header=new Uint8Array(13),view=new DataView(header.buffer);view.setUint32(0,width);view.setUint32(4,height);header[8]=depth;header[9]=type; // scalar remains type0 without colour metadata
 const parts=[new Uint8Array([137,80,78,71,13,10,26,10]),chunk('IHDR',header),...([2,6].includes(type)&&colour?[chunk('sRGB',new Uint8Array([0]))]:[]),chunk('IDAT',compressed),chunk('IEND',new Uint8Array())],size=parts.reduce((n,b)=>n+b.length,0);
 if(size>(large?24:8)*1024*1024)throw Error('NOMAD converted map exceeds '+(large?24:8)+' MiB');
 const png=new Uint8Array(size);let at=0;for(const part of parts){png.set(part,at);at+=part.length;}return png;
}

// Preview-only alpha removal BEFORE browser decoding/resampling can discard RGB
// beneath alpha zero. Source PNG bytes and colour/profile chunks are untouched.
export async function opaqueNomadColourPNG(data,large=false,{allow16=false}={}){
 const fail=()=>{throw Error('Unsupported or invalid native colour PNG preview');};
 if(!(data instanceof Uint8Array)||data.length>(large?16:8)*1024*1024||data.length<45||![137,80,78,71,13,10,26,10].every((v,i)=>data[i]===v))fail();
 const view=new DataView(data.buffer,data.byteOffset,data.byteLength),parts=[],idats=[];let width,height,type,depth,ended=false,transparent=false;
 for(let at=8;at<data.length;){
  if(at+12>data.length)fail();const n=view.getUint32(at);if(n>data.length-at-12)fail();
  const name=String.fromCharCode(...data.subarray(at+4,at+8)),body=data.subarray(at+8,at+8+n);
  let crc=0xffffffff;for(let i=at+4;i<at+8+n;i++)crc=(crc>>>8)^crcTable[(crc^data[i])&255];if(((crc^0xffffffff)>>>0)!==view.getUint32(at+8+n))fail();
  if(at===8&&name!=='IHDR')fail();
  if(name==='IHDR'){
   if(width!==undefined||n!==13)fail();width=view.getUint32(at+8);height=view.getUint32(at+12);depth=body[8];type=body[9];
   if(!width||!height||width>2048||height>2048||width*height>4*1024*1024||body[10]||body[11]||body[12]||![0,2,3,4,6].includes(type))fail();
  }
  if(name==='acTL'||name==='fcTL'||name==='fdAT')fail();
  if(name==='IDAT')idats.push(body);
  if(name==='tRNS')transparent=true;
  if(name!=='tRNS')parts.push({name,bytes:data.subarray(at,at+n+12)});
  at+=n+12;if(name==='IEND'){if(n||at!==data.length)fail();ended=true;break;}
 }
 if(!ended||!idats.length)fail();
 if(type!==4&&type!==6){if(!transparent)return data;return joinPNG(parts.map(p=>p.bytes),large);}
 if(depth!==8&&!(allow16&&depth===16)||typeof DecompressionStream!=='function'||typeof CompressionStream!=='function')fail();
 const sampleBytes=depth/8,bpp=(type===6?4:2)*sampleBytes,stride=width*bpp,expected=(stride+1)*height,raw=new Uint8Array(expected);
 const reader=new Blob(idats).stream().pipeThrough(new DecompressionStream('deflate')).getReader();let filled=0;
 try{while(true){const {done,value}=await reader.read();if(done)break;if(value.length>expected-filled){await reader.cancel();fail();}raw.set(value,filled);filled+=value.length;}}finally{reader.releaseLock();}
 if(filled!==expected)fail();
 // Unfilter using ORIGINAL previous rows. Replace alpha only after RGB recovery.
 const rows=new Uint8Array(expected);let previous=new Uint8Array(stride);
 for(let y=0;y<height;y++){
  const at=y*(stride+1),filter=raw[at],row=new Uint8Array(stride);if(filter>4)fail();
  for(let x=0;x<stride;x++){const a=x>=bpp?row[x-bpp]:0,b=previous[x],c=x>=bpp?previous[x-bpp]:0;const p=filter===0?0:filter===1?a:filter===2?b:filter===3?(a+b)>>>1:paeth(a,b,c);row[x]=(raw[at+1+x]+p)&255;}
  rows.set(row,at+1);for(let x=bpp-sampleBytes;x<stride;x+=bpp)for(let j=0;j<sampleBytes;j++)rows[at+1+x+j]=255;previous=row;
 }
 const compressed=new Uint8Array(await new Response(new Blob([rows]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
 let written=false;return joinPNG(parts.flatMap(p=>{if(p.name!=='IDAT')return [p.bytes];if(written)return [];written=true;return [chunk('IDAT',compressed)];}),large);
}
function joinPNG(parts,large=false){
 const size=8+parts.reduce((n,p)=>n+p.length,0);if(size>(large?24:8)*1024*1024)throw Error('Native colour preview exceeds bounded image budget');
 const out=new Uint8Array(size);out.set([137,80,78,71,13,10,26,10]);let at=8;for(const p of parts){out.set(p,at);at+=p.length;}return out;
}

// Raw height samples, not browser colour pixels. PNG filters operate on bytes;
// 16-bit samples are big-endian (https://www.w3.org/TR/png-3/). No gamma, alpha,
// resampling, strength or midpoint is applied. Kept out of the viewport graph.
export async function decodeNomadHeightPNG(data,large=false){return decodeNativeRawPNG(data,false,large);}
// Strict sRGB RGB/RGBA for lossless colour + opacity packing. Never decode
// through a premultiplying canvas (RGB under alpha zero must survive).
export async function decodeNomadColourPixels(data,large=false){return decodeNativeRawPNG(data,true,large);}
async function decodeNativeRawPNG(data,colour,large=false){
 const fail=detail=>{throw Error((colour?'Native colour PNG: ':'Native height PNG: ')+detail);};
 if(!(data instanceof Uint8Array)||data.length<45||data.length>(large?16:8)*1024*1024||![137,80,78,71,13,10,26,10].every((v,i)=>data[i]===v))fail('requires a PNG within '+(large?16:8)+' MiB');
 const view=new DataView(data.buffer,data.byteOffset,data.byteLength),idats=[];let width,height,bitDepth,channels=1,ended=false,idatEnded=false;
 for(let at=8;at<data.length;){
  if(at+12>data.length)fail('truncated chunk');const n=view.getUint32(at);if(n>data.length-at-12)fail('truncated chunk');
  const name=String.fromCharCode(...data.subarray(at+4,at+8)),body=data.subarray(at+8,at+8+n);
  if(!/^[A-Za-z]{2}[A-Z][A-Za-z]$/.test(name))fail('invalid chunk type');
  let crc=0xffffffff;for(let i=at+4;i<at+8+n;i++)crc=(crc>>>8)^crcTable[(crc^data[i])&255];if(((crc^0xffffffff)>>>0)!==view.getUint32(at+8+n))fail('chunk CRC mismatch');
  if(at===8&&name!=='IHDR')fail('missing header');
  if(name==='IHDR'){
   if(width!==undefined||n!==13)fail('invalid header');width=view.getUint32(at+8);height=view.getUint32(at+12);bitDepth=body[8];
   if(!width||!height||width>2048||height>2048)fail('dimensions exceed 2048 × 2048');
   if(colour){
    if(bitDepth!==8||![2,6].includes(body[9])||body[10]||body[11]||body[12]||width<16||height<16||width>(large?2048:1024)||height>(large?2048:1024))fail('requires bounded non-interlaced RGB/RGBA8');
    channels=body[9]===6?4:3;
   }else if(![8,16].includes(bitDepth)||body[9]!==0||body[10]||body[11]||body[12])fail('requires non-interlaced 8/16-bit grayscale');
  }else if(name==='IDAT'){
   if(idatEnded)fail('non-contiguous image data');idats.push(body);
  }else if(name==='IEND'){
   if(n||at+n+12!==data.length)fail('invalid end chunk');ended=true;break;
  }else{
   if(idats.length)idatEnded=true;
   if(['acTL','fcTL','fdAT','tRNS'].includes(name)||!(name.charCodeAt(0)&32))fail('unsupported chunk '+name);
   if(colour&&['iCCP','gAMA','cHRM','cICP','sBIT'].includes(name))fail('unsupported colour metadata '+name);
  }
  at+=n+12;
 }
 if(!ended||!idats.length)fail('missing image data/end');
 if(typeof DecompressionStream!=='function')fail('decompression unavailable in this browser');
 const bpp=channels*bitDepth/8,stride=width*bpp,expected=(stride+1)*height,raw=new Uint8Array(expected);
 const reader=new Blob(idats).stream().pipeThrough(new DecompressionStream('deflate')).getReader();let filled=0;
 try{
  while(true){const {done,value}=await reader.read();if(done)break;if(value.length>expected-filled)fail('inflated data exceeds dimensions');raw.set(value,filled);filled+=value.length;}
 }catch(error){try{await reader.cancel();}catch{}throw error;}finally{reader.releaseLock();}
 if(filled!==expected)fail('inflated data length mismatch');
 const samples=colour?new Uint8Array(width*height*4):bitDepth===16?new Uint16Array(width*height):new Uint8Array(width*height);let min=2**bitDepth-1,max=0,nonZeroLowBytes=0;
 for(let y=0;y<height;y++){
  const at=y*(stride+1),filter=raw[at];if(filter>4)fail('invalid row filter');
  for(let x=0;x<stride;x++){
   const a=x>=bpp?raw[at+1+x-bpp]:0,b=y?raw[at-stride+x]:0,c=y&&x>=bpp?raw[at-stride+x-bpp]:0;
   const predictor=filter===0?0:filter===1?a:filter===2?b:filter===3?(a+b)>>>1:paeth(a,b,c);raw[at+1+x]=(raw[at+1+x]+predictor)&255;
  }
  for(let x=0;x<width;x++){
   const i=at+1+x*bpp;
   if(colour){const o=(y*width+x)*4;samples[o]=raw[i];samples[o+1]=raw[i+1];samples[o+2]=raw[i+2];samples[o+3]=channels===4?raw[i+3]:255;continue;}
   const value=bpp===2?raw[i]*256+raw[i+1]:raw[i];samples[y*width+x]=value;min=Math.min(min,value);max=Math.max(max,value);if(bpp===2&&(value&255))nonZeroLowBytes++;
  }
 }
 if(colour)return {width,height,rgba:samples};
 return {width,height,bitDepth,samples,min,max,nonZeroLowBytes,knownArrayBytes:raw.byteLength+samples.byteLength};
}
