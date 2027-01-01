import type {MaterialSourceDraft,MaterialSourceSlot} from './material-source-types';
const table=Uint32Array.from({length:256},(_,i)=>{let c=i;for(let k=0;k<8;k++)c=(c>>>1)^((c&1)?0xedb88320:0);return c>>>0;});
const crc32=(b:Uint8Array)=>{let c=0xffffffff;for(const n of b)c=(c>>>8)^table[(c^n)&255];return(c^0xffffffff)>>>0;};
const names:Record<MaterialSourceSlot,string>={albedo:'Colour_albedo.png',normal:'Normal_gl.png',roughness:'Roughness.png',metalness:'Metalness.png',emissive:'Emissive.png',opacity:'Opacity.png',displacement:'Height.png'};
// PNGs are already compressed. Store each map byte-for-byte in a bounded
// standard ZIP with BoxLab's existing exact portable map-set manifest.
export async function preparePortableMapSet(draft:MaterialSourceDraft,signal?:AbortSignal):Promise<Blob>{
 const entries:{name:string,data:Uint8Array}[]=[],maps:Record<string,string>={};let total=0;
 for(const [slot,file] of Object.entries(draft.maps) as [MaterialSourceSlot,File][]){
  signal?.throwIfAborted();if(!names[slot]||!file||file.size>16*1024*1024)throw Error('Invalid material map.');
  const data=new Uint8Array(await file.arrayBuffer());signal?.throwIfAborted();total+=data.length;if(total>24*1024*1024)throw Error('Material map set exceeds 24 MiB.');
  entries.push({name:names[slot],data});maps[slot==='albedo'?'color':slot]=names[slot];
 }
 if(!maps.color)throw Error('Base colour map is required.');
 const description='BoxLab baked UV material. Helios Studio portable material maps.';
 entries.push({name:'material.json',data:new TextEncoder().encode(JSON.stringify({version:1,description,maps,factors:draft.factors},null,2))});
 const local:BlobPart[]=[],central:BlobPart[]=[];let offset=0,centralSize=0;
 for(const {name,data} of entries){const n=new TextEncoder().encode(name),a=new Uint8Array(30+n.length),b=new Uint8Array(46+n.length),v=new DataView(a.buffer),w=new DataView(b.buffer),crc=crc32(data);
  v.setUint32(0,0x04034b50,true);v.setUint16(4,20,true);v.setUint32(14,crc,true);v.setUint32(18,data.length,true);v.setUint32(22,data.length,true);v.setUint16(26,n.length,true);a.set(n,30);
  w.setUint32(0,0x02014b50,true);w.setUint16(4,20,true);w.setUint16(6,20,true);w.setUint32(16,crc,true);w.setUint32(20,data.length,true);w.setUint32(24,data.length,true);w.setUint16(28,n.length,true);w.setUint32(42,offset,true);b.set(n,46);
  local.push(a.buffer,data.slice().buffer as ArrayBuffer);central.push(b.buffer);offset+=a.length+data.length;centralSize+=b.length;
 }
 const end=new Uint8Array(22),e=new DataView(end.buffer);e.setUint32(0,0x06054b50,true);e.setUint16(8,entries.length,true);e.setUint16(10,entries.length,true);e.setUint32(12,centralSize,true);e.setUint32(16,offset,true);
 signal?.throwIfAborted();return new Blob([...local,...central,end.buffer],{type:'application/zip'});
}
