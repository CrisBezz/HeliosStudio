// The portable BoxLab PBR slot validation gate (1516), independent of a scene.
import {decodeNomadColourPixels,decodeNomadHeightPNG,encodeNomadScalarPNG} from './nomad-scalar-png.js';
export const MATERIAL_SLOTS=['color','normal','roughness','metalness','emissive','opacity','displacement'];
const scalar=slot=>['roughness','metalness','opacity','displacement'].includes(slot),MAX=16*1024*1024;
export async function prepareMaterialSlot(slot,data,name='Map.png'){
 if(!MATERIAL_SLOTS.includes(slot)||!(data instanceof Uint8Array)||data.length<45||data.length>MAX)throw Error('Choose a PNG map within 16 MiB.');
 let width,height;
 if(scalar(slot)&&data[25]===0){
  const decoded=await decodeNomadHeightPNG(data,true);({width,height}=decoded);
  if(!((decoded.bitDepth===8)||(slot==='displacement'&&decoded.bitDepth===16))||width<16||height<16||width>2048||height>2048)throw Error(slot==='displacement'?'Height maps need 16–2048px grayscale8/16 PNG.':'Scalar maps need 16–2048px grayscale8 PNG.');
 }else{
  const decoded=await decodeNomadColourPixels(data,true);({width,height}=decoded);
  if(width<16||height<16||width>2048||height>2048)throw Error('Colour and data maps need 16–2048px RGB/RGBA8 PNG.');
  const pixels=decoded.rgba;
  for(let i=0;i<pixels.length;i+=4){
   if(pixels[i+3]!==255)throw Error('Use opaque PNG pixels; author transparency with the separate Opacity slot.');
   if(scalar(slot)&&(pixels[i]!==pixels[i+1]||pixels[i]!==pixels[i+2]))throw Error('Scalar maps must be grayscale, not packed RGB.');
  }
  if(scalar(slot))data=await encodeNomadScalarPNG(pixels,width,height,1);
 }
 return {name:String(name).slice(0,100)||'Map.png',data,width,height};
}
