import React, {useEffect,useRef,useState} from 'react';
import type {Mesh} from 'three';
import {snapshotSmartGeometry,smartWearFingerprint,bakeSmartWear} from '../engine/smart-wear/index.js';
import {defaultSmartSettings} from '../engine/smart-wear/smart-mask.js';

type Slot='albedo'|'roughness'|'metalness';
type MapPixels={width:number,height:number,rgba:Uint8Array};
type Base={maps:Partial<Record<Slot,MapPixels>>,color:string,roughness:number,metalness:number,placement:{scaleX:number,scaleY:number,offsetX:number,offsetY:number,rotation:number}};
type Source={meshes:Mesh[],base:Base,token?:unknown};
type Props={
 materialId:string;
 getSource:()=>Source;
 onApply:(set:{name:string,maps:Record<Slot,File>,factors:{color:string,roughness:number,metalness:number},signal?:AbortSignal})=>Promise<void>;
};
const labels={edge:'Edge wear (convex)',cavity:'Cavity grime (concave)',ao:'Occluded dirt (self-shadow)',dust:'Dust (upward faces)'};
type Mode=keyof typeof labels;
type Settings={mode:string,color:string,strength:number,reach:number,roughness:number,metalness:number};
const initial=():Settings=>defaultSmartSettings('edge');
const row='flex items-center gap-2 text-xs text-zinc-300';
const action='flex-1 rounded-md border border-zinc-600 px-3 py-2 text-xs disabled:opacity-40';

export function SmartWearPanel({materialId,getSource,onApply}:Props) {
 const [settings,setSettings]=useState(initial);
 const [preview,setPreview]=useState<{url:string,fingerprint:string,hit:number,coverage:number}|null>(null);
 const [busy,setBusy]=useState(false);
 const [status,setStatus]=useState('');
 const [progress,setProgress]=useState(0);
 const controller=useRef<AbortController|null>(null);
 const generation=useRef(0);

 const latest=useRef({materialId,getSource,onApply});
 latest.current={materialId,getSource,onApply};
 useEffect(()=>{
  ++generation.current;controller.current?.abort();controller.current=null;
  setBusy(false);setPreview(null);setStatus('');setProgress(0);
  return ()=>{++generation.current;controller.current?.abort();};
 },[materialId,settings]);
 const change=(key:string,value:string|number)=>setSettings(prev=>({...prev,[key]:value}));
 async function run(apply:boolean){
  if(controller.current)return;
  const abort=new AbortController(),id=++generation.current;
  controller.current=abort;setBusy(true);setStatus(apply?'Baking private 1K maps…':'Inspecting geometry and UV atlas…');setProgress(0);
  const current=()=>generation.current===id&&!abort.signal.aborted;
  let snapshot:ReturnType<typeof snapshotSmartGeometry>|undefined;
  try{
   const source=latest.current.getSource();
   snapshot=snapshotSmartGeometry(source.meshes);
   const fingerprint=smartWearFingerprint(snapshot,source.base);
   if(apply&&fingerprint!==preview?.fingerprint)throw Error('The geometry or base material changed. Preview Smart Wear again.');
   const atlas=await bakeSmartWear({snapshot,base:source.base,size:apply?1024:256,settings,signal:abort.signal,progress:(p:number)=>{if(current())setProgress(p);}});
   if(!current())return;
   if(!atlas.mask.hit){setPreview(null);setStatus('No affected texels for this mask. Try another mask or reach.');return;}
   if(!apply){
    const c=document.createElement('canvas');c.width=c.height=256;
    const ctx=c.getContext('2d');if(!ctx)throw Error('Cannot show the preview.');
    ctx.putImageData(new ImageData(new Uint8ClampedArray((atlas.pixels as Record<string,Uint8Array>).albedo),256,256),0,0);
    setPreview({url:c.toDataURL('image/png'),fingerprint,hit:atlas.mask.hit,coverage:atlas.mask.coverage});
    setStatus('Private UV atlas preview. Original material unchanged.');
   }else{
    const check=latest.current.getSource();const fresh=snapshotSmartGeometry(check.meshes);
    try{if(smartWearFingerprint(fresh,check.base)!==fingerprint)throw Error('Geometry or material changed during bake. Preview again.');}finally{fresh.geometry.dispose();}
    if(!current())return;
    await latest.current.onApply({name:'Smart Wear · '+labels[settings.mode as Mode],maps:atlas.maps as Record<Slot,File>,factors:atlas.factors,signal:abort.signal});
    if(current()){setPreview(null);setStatus('Wear applied to colour, roughness and metalness. Other slots retained.');}
   }
  }catch(err){if(current()){if(apply)setPreview(null);setStatus(err instanceof Error?err.message:String(err));}}
  finally{snapshot?.geometry.dispose();if(current()){controller.current=null;setBusy(false);}}
 }
 const slider=(key:'strength'|'reach'|'roughness'|'metalness',label:string,max=1,min=0)=>(
  <label className={row}><span className="w-24 shrink-0">{label}</span><input className="min-w-0 flex-1 accent-amber-500" type="range" min={min} max={max} step={key==='reach'?.002:.01} value={settings[key]} disabled={busy} onChange={e=>change(key,+e.target.value)}/><span className="w-10 text-right tabular-nums">{Math.round(settings[key]*100)}%</span></label>
 );
 return <details className="rounded-xl border border-zinc-700 bg-zinc-900/60 p-3" data-testid="smart-wear-panel">
  <summary className="cursor-pointer text-xs font-semibold uppercase tracking-widest text-amber-300">Smart Wear</summary>
  <div className="mt-3 space-y-3">
   <p className="text-xs text-zinc-400">Geometry-aware UV masks, baked into the selected material. Unique, non-overlapping UVs required; maps must have neutral placement.</p>
   <label className={row}>Mask<select aria-label="Smart Wear mask" className="min-w-0 flex-1 rounded-md border border-zinc-700 bg-zinc-950 p-2" value={settings.mode} disabled={busy} onChange={e=>setSettings(defaultSmartSettings(e.target.value))}>{Object.entries(labels).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
   <label className={row}>Wear colour<input type="color" value={settings.color} disabled={busy} onChange={e=>change('color',e.target.value)}/></label>
   {slider('strength','Strength')}{settings.mode!=='dust'&&slider('reach',settings.mode==='ao'?'Ray radius':'Edge reach',settings.mode==='ao'?.5:.15,.002)}{slider('roughness','Roughness')}{slider('metalness','Metalness')}
   {preview&&<div className="flex items-center gap-3"><img src={preview.url} alt="Private baked wear UV atlas preview" className="h-28 w-28 rounded-md border border-zinc-700"/><p className="text-xs text-zinc-300">{Math.round(preview.hit/preview.coverage*100)}% of covered texels affected. Preview is 256px; final bake 1K.</p></div>}
   <div className="flex gap-2">
    <button className={action} disabled={busy} onClick={()=>void run(false)}>Preview</button>
    <button className={action+' bg-amber-500 text-zinc-950'} disabled={busy||!preview} onClick={()=>void run(true)}>Apply wear</button>
    {busy&&<button className={action} onClick={()=>{++generation.current;controller.current?.abort();controller.current=null;setBusy(false);setStatus('Cancelled.');}}>Cancel</button>}
   </div>
   {busy&&<progress className="w-full" value={progress} max={1}/>}
   {status&&<p role="status" aria-live="polite" className="break-words text-xs text-zinc-300">{status}</p>}
  </div>
 </details>;
}
