export type MaterialSourceSlot = 'albedo'|'normal'|'roughness'|'metalness'|'emissive'|'opacity'|'displacement';
export type MaterialSourceFactors = {
  roughness:number;metalness:number;normal:number;emissive:number;opacity:number;displacement:number;displacementMid:number;
};
export type MaterialSourceSet = {
  name:string;
  source?:'polyhaven'|'procedural'|'import';
  maps: Partial<Record<MaterialSourceSlot,File>>;
  factors: MaterialSourceFactors;
  signal?: AbortSignal;
};
export type PreparedMap = {name:string;data:Uint8Array;width:number;height:number};
export type PreparedSource = {maps:Record<string,PreparedMap>;values:MaterialSourceFactors};
export type MaterialSourceDraft = MaterialSourceSet & {dimensions:Partial<Record<MaterialSourceSlot,{width:number;height:number}>>};

const allowed=new Set(['color','normal','roughness','metalness','emissive','opacity','displacement']);
export function materialSourceDraft(name:string,prepared:PreparedSource):MaterialSourceDraft {
  const maps:MaterialSourceSet['maps']={},dimensions:MaterialSourceDraft['dimensions']={};
  let bytes=0;
  for(const [slot,map] of Object.entries(prepared.maps)){
    if(!allowed.has(slot)||!map||!(map.data instanceof Uint8Array)||map.data.byteLength<45||map.data.byteLength>16*1024*1024||!Number.isInteger(map.width)||map.width<16||map.width>2048||!Number.isInteger(map.height)||map.height<16||map.height>2048)throw Error('Invalid prepared map set.');
    bytes+=map.data.byteLength;
    if(bytes>24*1024*1024)throw Error('Material exceeds 24 MiB. Choose 1K.');
    const channel=(slot==='color'?'albedo':slot) as MaterialSourceSlot;
    maps[channel]=new File([map.data.slice().buffer as ArrayBuffer],map.name,{type:'image/png'});
    dimensions[channel]={width:map.width,height:map.height};
  }
  if(!maps.albedo)throw Error('Base colour map is required.');
  const factorKeys=['roughness','metalness','normal','emissive','opacity','displacement','displacementMid'] as const;
  const factors={} as MaterialSourceFactors;
  for(const k of factorKeys){
    const value=prepared.values[k];
    if(!Number.isFinite(value)||value<0||value>(k==='normal'?2:1))throw Error('Invalid material strength: '+k);
    factors[k]=value;
  }
  return {name:name.trim().slice(0,100)||'Material',maps,factors,dimensions};
}
