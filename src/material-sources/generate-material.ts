import {defaultRecipe,validateRecipe,PRESETS} from './procedural-material-core.js';
import {prepareMaterialSlot} from './prepare-slot.js';
import {materialSourceDraft,type MaterialSourceDraft,type PreparedMap} from './material-source-types';
export type ProceduralRecipe=ReturnType<typeof defaultRecipe>;
export {defaultRecipe,PRESETS};
export function generateInWorker(recipe:ProceduralRecipe,size:number,signal:AbortSignal):Promise<Record<string,Uint8Array>>{
  const snapshot=validateRecipe(recipe);
  signal.throwIfAborted();
  return new Promise((resolve,reject)=>{
    const worker=new Worker(new URL('./procedural-material-worker.js',import.meta.url),{type:'module'});
    let timer:ReturnType<typeof setTimeout>,finished=false;
    const close=()=>{if(finished)return false;finished=true;clearTimeout(timer);signal.removeEventListener('abort',abort);worker.terminate();return true;};
    const abort=()=>{if(close())reject(new DOMException('Material generation cancelled.','AbortError'));};
    signal.addEventListener('abort',abort,{once:true});
    timer=setTimeout(()=>{if(close())reject(Error('Material generation timed out; choose 1K or a simpler pattern.'));},90000);
    worker.onerror=e=>{if(close())reject(Error(e.message||'Material worker unavailable.'));};
    worker.onmessage=({data})=>{
      if(!close())return;
      if(data?.ok&&data.maps)resolve(data.maps);
      else reject(Error(data?.reason||'Material generation failed.'));
    };
    try{worker.postMessage({recipe:snapshot,size});}catch(e){if(close())reject(e);}
    if(signal.aborted)abort();
  });
}
export async function prepareGeneratedMaterial(recipe:ProceduralRecipe,size:number,signal:AbortSignal):Promise<MaterialSourceDraft>{
  const raw=await generateInWorker(recipe,size,signal),maps:Record<string,PreparedMap>={};
  const required=['color','normal','roughness','metalness',...(recipe.includeHeight?['displacement']:[])];
  if(Object.keys(raw).length!==required.length)throw Error('Generated map set is incomplete.');
  for(const slot of required){
    signal.throwIfAborted();
    const bytes=raw[slot];
    if(!(bytes instanceof Uint8Array))throw Error('Generated '+slot+' map is incomplete.');
    const map=await prepareMaterialSlot(slot,bytes,recipe.preset+'-'+slot+'.png') as PreparedMap;
    if(map.width!==size||map.height!==size)throw Error('Generated map dimensions are incorrect.');
    maps[slot]=map;
  }
  signal.throwIfAborted();
  return {...materialSourceDraft(PRESETS.find(p=>p.id===recipe.preset)?.label||recipe.preset,{maps,values:{roughness:1,metalness:1,normal:1,emissive:1,opacity:1,displacement:.1,displacementMid:.5}}),source:'procedural'};
}
