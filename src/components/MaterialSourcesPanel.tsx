import React,{useEffect,useMemo,useRef,useState} from 'react';
import {fetchPolyHavenCatalog,fetchPolyHavenFiles,polyHavenThumb,polyHavenPlan,downloadPolyHavenSet} from '../material-sources/polyhaven-material-library.js';
import {SET_ROLES,collectMaterialSet,reviewMaterialSet,matchedSetFactors,prepareMaterialSet} from '../material-sources/material-set-import.js';
import {prepareMaterialSlot} from '../material-sources/prepare-slot.js';
import {defaultRecipe,PRESETS,prepareGeneratedMaterial,type ProceduralRecipe} from '../material-sources/generate-material';
import {preparePortableMapSet} from '../material-sources/portable-map-set';
import {PROCEDURAL_THUMBNAILS} from '../material-sources/procedural-material-thumbnails.js';
import {materialSourceDraft,type MaterialSourceDraft,type MaterialSourceSet,type PreparedSource,type MaterialSourceSlot} from '../material-sources/material-source-types';

export type {MaterialSourceSet,MaterialSourceSlot,MaterialSourceFactors} from '../material-sources/material-source-types';
type Mode='polyhaven'|'procedural'|'import';
type Props={materialId:string;onApply:(set:MaterialSourceSet)=>Promise<void>;disabled?:boolean};
type CatalogItem=ReturnType<typeof fetchPolyHavenCatalog> extends Promise<infer T>?T extends (infer R)[]?R:never:never;
type Collected=Awaited<ReturnType<typeof collectMaterialSet>>;
const b='min-h-10 px-2.5 py-1.5 rounded-lg bg-[#20242b] border border-white/10 text-xs font-medium whitespace-normal disabled:opacity-40 touch-manipulation';
const primary=b+' bg-[#a9610b] hover:bg-[#c77910] border-[#f59e0b]/50 text-white';
const field='w-full min-w-0 min-h-10 rounded-lg border border-white/10 bg-[#20242b] p-2 text-xs text-white';
const slotLabels:Record<MaterialSourceSlot,string>={albedo:'Base colour',normal:'Normal',roughness:'Roughness',metalness:'Metalness',emissive:'Emissive',opacity:'Opacity',displacement:'Height'};
const tabs: {id:Mode;label:string;description:string}[]=[
 {id:'polyhaven',label:'Poly Haven',description:'Full online materials'},
 {id:'procedural',label:'Create material',description:'Offline procedural presets'},
 {id:'import',label:'Import texture set',description:'Material Maker / baked maps'},
];
const PAGE=16;
const mapName=(name:string)=>name.split('/').pop()||name;
const err=(error:unknown)=>error instanceof Error?error.message:String(error);
function MapPreview({draft,small=false}:{draft:MaterialSourceDraft;small?:boolean}){
 const [urls,setUrls]=useState<Partial<Record<MaterialSourceSlot,string>>>({});
 useEffect(()=>{
   const next:typeof urls={};
   for(const [slot,file] of Object.entries(draft.maps))next[slot as MaterialSourceSlot]=URL.createObjectURL(file);
   setUrls(next);return()=>{Object.values(next).forEach(url=>URL.revokeObjectURL(url));};
 },[draft]);
 return <div className={'grid gap-1.5 '+(small?'grid-cols-3':'grid-cols-2 sm:grid-cols-3')} data-material-source-preview>
  {Object.entries(draft.maps).map(([key,file])=>{
    const slot=key as MaterialSourceSlot,dim=draft.dimensions[slot];
    return <div key={slot} className="rounded-lg overflow-hidden border border-white/10 bg-[#181b20] min-w-0">
      {urls[slot]?<img className="w-full aspect-square object-cover" alt={slotLabels[slot]+' preview'} src={urls[slot]}/>:<div className="w-full aspect-square bg-black/20"/>}
      <div className="px-1 py-1 min-w-0 text-[10px]">{slotLabels[slot]}<small className="block text-white/50">{dim?.width}×{dim?.height}</small></div>
    </div>;
  })}
 </div>;
}
export default function MaterialSourcesPanel({materialId,onApply,disabled}:Props){
 const [mode,setMode]=useState<Mode|null>(null);
 const [busy,setBusy]=useState(false);
 const [status,setStatus]=useState('');
 const [review,setReview]=useState<MaterialSourceDraft|null>(null);
 const [applied,setApplied]=useState('');
 const [portable,setPortable]=useState<{url:string,name:string}|null>(null);
 useEffect(()=>()=>{if(portable)URL.revokeObjectURL(portable.url);},[portable]);
 useEffect(()=>setPortable(null),[review]);
 const currentOp=useRef<AbortController|null>(null);
 const timerRef=useRef<ReturnType<typeof setTimeout>|null>(null);
 const [catalog,setCatalog]=useState<CatalogItem[]|null>(null);
 const [query,setQuery]=useState(''),[category,setCategory]=useState(''),[page,setPage]=useState(0);
 const [selected,setSelected]=useState<CatalogItem|null>(null);
 const [files,setFiles]=useState<Record<string,any>|null>(null);
 const [phSize,setPhSize]=useState<'1k'|'2k'>('1k'),[phHeight,setPhHeight]=useState(true);
 const [recipe,setRecipe]=useState<ProceduralRecipe>(()=>defaultRecipe('brick'));
 const [bakeSize,setBakeSize]=useState(1024),[procPreview,setProcPreview]=useState<MaterialSourceDraft|null>(null);
 const [collect,setCollect]=useState<Collected|null>(null),[name,setName]=useState('');
 const picker=useRef<HTMLInputElement>(null);
 const cancel=()=>{if(timerRef.current){clearTimeout(timerRef.current);timerRef.current=null;}currentOp.current?.abort();currentOp.current=null;};
 const begin=()=>{cancel();const op=new AbortController();currentOp.current=op;return op;};
 const alive=(op:AbortController)=>currentOp.current===op&&!op.signal.aborted;
 const fail=(op:AbortController,error:unknown)=>{if(alive(op)){setBusy(false);setStatus(err(error)+' Existing material retained.');}};
 const finish=(op:AbortController)=>{if(alive(op)){setBusy(false);currentOp.current=null;}};
 useEffect(()=>{cancel();setMode(null);setReview(null);setProcPreview(null);setCollect(null);setApplied('');setBusy(false);setStatus('');return cancel;},[materialId]);
 const close=()=>{cancel();setBusy(false);setMode(null);setReview(null);setSelected(null);setFiles(null);setCollect(null);setProcPreview(null);setStatus('');};
 const stage=(op:AbortController,next:MaterialSourceDraft)=>{if(alive(op)){setReview(next);setStatus('Private map set ready. Apply replaces the selected surface material.');setBusy(false);currentOp.current=null;}};
 const loadCatalog=async()=>{
  const op=begin();setBusy(true);setStatus('Loading Poly Haven materials…');
  const watchdog=setTimeout(()=>{if(alive(op)){op.abort();setBusy(false);setStatus('Catalog timed out. Try again.');}},60000);
  try{const next=await fetchPolyHavenCatalog(op.signal) as CatalogItem[];if(alive(op)){setCatalog(next);setPage(0);setStatus('Choose a material.');}}
  catch(error){fail(op,error);}finally{clearTimeout(watchdog);finish(op);}
 };
 const open=(next:Mode)=>{
  cancel();setMode(next);setBusy(false);setReview(null);setStatus('');setApplied('');setSelected(null);setFiles(null);setCollect(null);setProcPreview(null);
  if(next==='polyhaven'&&!catalog)void loadCatalog();
 };
 const categories=useMemo(()=>[...new Set((catalog||[]).map(a=>a.category))].sort(),[catalog]);
 const filtered=useMemo(()=>(catalog||[]).filter(a=>(!category||a.category===category)&&query.trim().toLowerCase().split(/\s+/).every(t=>(a.name+' '+a.category+' '+a.tags).toLowerCase().includes(t))),[catalog,category,query]);
 const chooseAsset=async(a:CatalogItem)=>{
  const op=begin();setSelected(a);setFiles(null);setPhHeight(true);setBusy(true);setStatus('Checking available maps…');
  const watchdog=setTimeout(()=>{if(alive(op)){op.abort();setBusy(false);setStatus('Map list timed out. Try again.');}},60000);
  try{const next=await fetchPolyHavenFiles(a.id,op.signal);if(alive(op)){setFiles(next);setStatus('Select resolution and download the full material.');}}
  catch(error){fail(op,error);}finally{clearTimeout(watchdog);finish(op);}
 };
 const backToGallery=()=>{cancel();setBusy(false);setSelected(null);setFiles(null);setStatus('Choose a material.');};
 let plan:ReturnType<typeof polyHavenPlan>|null=null,planError='';
 if(mode==='polyhaven'&&files){try{plan=polyHavenPlan(files,phSize,{includeHeight:phHeight});}catch(error){planError=err(error);}}
 const download=async()=>{
  if(!selected||!plan)return;
  const op=begin();setBusy(true);setStatus('Downloading full material…');
  const watchdog=setTimeout(()=>{if(alive(op)){op.abort();setBusy(false);setStatus('Material download timed out. Try 1K. Existing material retained.');}},120000);
  try{const result=await downloadPolyHavenSet(plan,phSize,prepareMaterialSlot,{signal:op.signal,progress:(i,n,label)=>{if(alive(op))setStatus('Downloading '+(i+1)+'/'+n+' · '+label+'…');}}) as PreparedSource;
   stage(op,{...materialSourceDraft(selected.name,result),source:'polyhaven'});
  }catch(error){fail(op,error);}finally{clearTimeout(watchdog);finish(op);}
 };
 // A single cancellable preview worker: edits invalidate previous outputs,
 // and 1K/2K generation takes place only on an explicit Bake tap.
 useEffect(()=>{
  if(mode!=='procedural'||review)return;
  cancel();const op=new AbortController();currentOp.current=op;
  setProcPreview(null);setBusy(false);setStatus('Updating 256px private preview…');
  timerRef.current=setTimeout(async()=>{
   timerRef.current=null;
   try{const next=await prepareGeneratedMaterial(recipe,256,op.signal);if(alive(op)){setProcPreview(next);setStatus('Preview ready. Bake to prepare all maps.');currentOp.current=null;}}
   catch(error){if(alive(op)){setStatus(err(error));currentOp.current=null;}}
  },180);
  return()=>{if(currentOp.current===op){cancel();}};
 },[recipe,mode,review]);
 const bake=async()=>{
  if(!procPreview||busy)return;
  const op=begin();setBusy(true);setStatus('Generating '+bakeSize+'px full material…');
  try{stage(op,await prepareGeneratedMaterial(recipe,bakeSize,op.signal));}
  catch(error){fail(op,error);}finally{finish(op);}
 };
 const readFiles=async(fileList:File[])=>{
  if(!fileList.length)return;
  const op=begin();setCollect(null);setBusy(true);setStatus('Reading local maps…');
  try{const result=await collectMaterialSet(fileList,{current:()=>alive(op)});if(alive(op)){setCollect(result);setName(result.name);setStatus('Review the map roles.');}}
  catch(error){fail(op,error);}finally{finish(op);}
 };
 const roles=collect?reviewMaterialSet(collect.rows):null;
 const readSet=async()=>{
  if(!collect||roles?.reason)return;const op=begin();setBusy(true);setStatus('Preparing complete set…');
  try{const prepared=await prepareMaterialSet(collect.rows,prepareMaterialSlot,{manifest:collect.manifest,current:()=>alive(op),progress:(i,n,file)=>{if(alive(op))setStatus('Preparing '+(i+1)+'/'+n+' · '+file+'…');}}) as PreparedSource;
   stage(op,{...materialSourceDraft(name.trim()||collect.name,prepared),source:'import'});
  }catch(error){fail(op,error);}finally{finish(op);}
 };
 const saveMaps=async()=>{
  if(!review||busy)return;const op=begin();setBusy(true);setStatus('Preparing portable material ZIP…');
  try{const blob=await preparePortableMapSet(review,op.signal);if(!alive(op))return;setPortable({url:URL.createObjectURL(blob),name:(review.name.replace(/[^a-z0-9_-]+/gi,'-')||'material')+'.zip'});setStatus('Material ZIP ready. Save to Files for reuse in Helios or BoxLab.');}
  catch(error){fail(op,error);}finally{finish(op);}
 };
 const apply=async()=>{
  if(!review||busy||disabled)return;const op=begin();setBusy(true);setStatus('Applying complete material…');
  try{
   const {dimensions,...draft}=review;
   await onApply({...draft,signal:op.signal});
   if(!alive(op))return;
   setApplied(review.name);close();
  }catch(error){fail(op,error);}finally{finish(op);}
 };

 return <section className="rounded-xl border border-white/10 p-2 space-y-2" aria-label="Material sources">
  {!mode?<><strong className="text-xs">Material sources</strong><div className="grid grid-cols-1 gap-1.5">{tabs.map(t=><button disabled={disabled} type="button" key={t.id} className={b+' text-left flex justify-between items-center gap-2'} onClick={()=>open(t.id)}><span>{t.label}</span><small className="text-white/50 text-right">{t.description}</small></button>)}</div>{applied&&<p role="status" className="text-[11px] text-[#9ee4a3]">Applied {applied}</p>}</>:
  <>
   <div className="flex justify-between items-center gap-2"><strong className="text-xs">{tabs.find(t=>t.id===mode)?.label}</strong><button type="button" className={b} onClick={close}>Cancel / Back</button></div>
   {review?<div className="space-y-2">
      <div className="text-xs font-medium">{review.name}</div>
      <p className="text-[11px] text-white/60">Private maps: only the listed channels will be loaded. Previous maps are not edited during preparation.</p>
      <MapPreview draft={review}/>
      <button type="button" className={primary+' w-full'} disabled={busy||disabled} onClick={apply}>Apply complete material · {Object.keys(review.maps).length} maps</button>
      {portable?<a className={b+' block text-center'} href={portable.url} download={portable.name}>Download material ZIP</a>:<button type="button" className={b+' w-full'} disabled={busy} onClick={()=>void saveMaps()}>Prepare reusable material ZIP</button>}
   </div>:mode==='polyhaven'?<>
     <a href="https://polyhaven.com/textures" target="_blank" rel="noopener noreferrer" className="block text-[11px] underline text-[#f5c16a]">Powered by Poly Haven · CC0</a>
     {!selected?<><input aria-label="Search Poly Haven materials" className={field} type="search" value={query} placeholder="Search materials" onChange={e=>{setQuery(e.target.value);setPage(0);}}/>
       <select aria-label="Material category" className={field} value={category} onChange={e=>{setCategory(e.target.value);setPage(0);}}><option value="">All categories</option>{categories.map(c=><option key={c}>{c}</option>)}</select>
       {catalog?<><div className="grid grid-cols-2 gap-1.5">{filtered.slice(page*PAGE,(page+1)*PAGE).map(a=><button type="button" key={a.id} data-ph-asset={a.id} className="rounded-lg border border-white/10 overflow-hidden bg-[#181b20] text-left min-w-0" onClick={()=>void chooseAsset(a)}><img alt="" src={a.thumb} loading="lazy" referrerPolicy="no-referrer" className="w-full aspect-square object-cover"/><span className="block p-1.5 text-[10px] break-words">{a.name}</span></button>)}</div>
       <div className="flex items-center gap-2 justify-between"><button type="button" className={b} disabled={!page} onClick={()=>setPage(p=>p-1)}>Previous</button><small>{filtered.length?((page*PAGE+1)+'–'+Math.min(filtered.length,(page+1)*PAGE)+' / '+filtered.length):'No results'}</small><button type="button" className={b} disabled={(page+1)*PAGE>=filtered.length} onClick={()=>setPage(p=>p+1)}>Next</button></div></>:<button disabled={busy} type="button" className={b} onClick={()=>void loadCatalog()}>Load / Retry catalog</button>}</>:
     <>
       <button type="button" className={b} onClick={backToGallery}>‹ Gallery</button>
       <img className="w-full aspect-[4/3] rounded-lg object-cover" referrerPolicy="no-referrer" alt={selected.name} src={polyHavenThumb(selected.thumb,512)}/>
       <div className="text-xs">{selected.name}</div>
       <label className="text-xs block">Resolution<select aria-label="Poly Haven resolution" className={field} value={phSize} disabled={busy} onChange={e=>setPhSize(e.target.value as '1k'|'2k')}><option value="1k">1K · 1024px</option><option value="2k">2K · 2048px</option></select></label>
       <label className="flex gap-2 min-h-10 items-center text-xs"><input type="checkbox" checked={phHeight} disabled={busy} onChange={e=>setPhHeight(e.target.checked)}/>Include height when available</label>
       <small className="block text-white/65">{plan?plan.maps.map(m=>slotLabels[(m.slot==='color'?'albedo':m.slot) as MaterialSourceSlot]).join(' · ')+' · '+(plan.bytes/1048576).toFixed(1)+' MiB download'+(plan.hasAO?' · AO not a slot.':''):planError}</small>
       {files?<button type="button" className={primary+' w-full'} disabled={busy||!plan} onClick={()=>void download()}>Download full material</button>:<button type="button" className={b} disabled={busy} onClick={()=>void chooseAsset(selected)}>Retry map list</button>}
     </>
   }</>:mode==='procedural'?<>
      <details open={!procPreview}><summary className="cursor-pointer min-h-10 py-2 text-xs">Choose a procedural preset</summary><div className="grid grid-cols-2 gap-1.5">{PRESETS.map(p=><button type="button" key={p.id} aria-pressed={recipe.preset===p.id} disabled={busy} className={'rounded-lg border overflow-hidden bg-[#181b20] min-w-0 '+(recipe.preset===p.id?'border-[#f59e0b]':'border-white/10')} onClick={()=>setRecipe(defaultRecipe(p.id))}><img alt="" src={(PROCEDURAL_THUMBNAILS as Record<string,string>)[p.id]} className="w-full aspect-[4/3] object-cover"/><span className="block p-1 text-[10px]">{p.label}</span></button>)}</div></details>
      <div className="flex justify-between gap-2 items-center text-xs"><strong>{PRESETS.find(p=>p.id===recipe.preset)?.label}</strong><button type="button" className={b} disabled={busy} onClick={()=>setRecipe({...defaultRecipe(recipe.preset)})}>Reset recipe</button></div>
      {procPreview&&<MapPreview draft={procPreview} small/>}
      {([['scale','Pattern scale',1,16,1],['detail','Detail',0,1,.05],['relief','Relief',0,1,.05],['roughness','Roughness',0,1,.05],['metalness','Metalness',0,1,.05]] as const).map(([key,label,min,max,step])=><label key={key} className="text-xs block"><span className="flex justify-between gap-2">{label}<output>{key==='scale'?recipe[key]:Math.round(recipe[key]*100)+'%'}</output></span><input disabled={busy} type="range" className="studio-slider w-full" aria-label={label+' recipe'} min={min} max={max} step={step} value={recipe[key]} onChange={e=>setRecipe(prev=>({...prev,[key]:Number(e.target.value)}))}/></label>)}
      <div className="grid grid-cols-2 gap-2">{(['color','accent'] as const).map(key=><label key={key} className="text-xs block">{key==='color'?'Base colour':'Accent colour'}<input disabled={busy} aria-label={key} type="color" value={recipe[key]} onChange={e=>setRecipe(prev=>({...prev,[key]:e.target.value}))} className="w-full h-10"/></label>)}</div>
      <label className="flex items-center gap-2 text-xs">Seed<input disabled={busy} aria-label="Procedural seed" className={field} type="number" min={0} max={999999} step={1} value={recipe.seed} onChange={e=>setRecipe(prev=>({...prev,seed:Math.max(0,Math.min(999999,Math.round(Number(e.target.value)||0)))}))}/><button type="button" className={b} disabled={busy} onClick={()=>setRecipe(prev=>({...prev,seed:Math.floor(Math.random()*1000000)}))}>Randomise</button></label>
      <label className="flex gap-2 min-h-10 items-center text-xs"><input type="checkbox" disabled={busy} checked={recipe.includeHeight} onChange={e=>setRecipe(prev=>({...prev,includeHeight:e.target.checked}))}/>Include 16-bit height</label>
      <label className="text-xs block">Bake resolution<select aria-label="Procedural bake resolution" className={field} disabled={busy} value={bakeSize} onChange={e=>setBakeSize(Number(e.target.value))}><option value={1024}>1K · 1024px</option><option value={2048}>2K · 2048px</option></select></label>
      <button type="button" className={primary+' w-full'} disabled={busy||!procPreview} onClick={()=>void bake()}>Bake full material</button>
      <small className="block text-white/50">Offline, deterministic PBR. Noise and brick algorithms adapted from <a href="https://github.com/RodZill4/material-maker" target="_blank" rel="noopener noreferrer" className="underline">Material Maker (MIT)</a>. Preview maps are 256px; full set generated on Bake.</small>
   </>:<>
      <p className="text-[11px] text-white/60">Import one ZIP or choose PNG/JPEG maps together. Material Maker: export baked maps with OpenGL normals; .ptex graphs are not supported. Review channel assignments before preparing.</p>
      <input type="file" multiple accept=".zip,.png,.jpg,.jpeg,.json,.ptex" hidden ref={picker} onChange={e=>{const list=Array.from(e.currentTarget.files||[]);e.currentTarget.value='';void readFiles(list);}}/>
      <button type="button" className={b+' w-full'} disabled={busy} onClick={()=>picker.current?.click()}>Choose maps / ZIP</button>
      {collect&&<>
       <label className="block text-xs">Material name<input aria-label="Texture set material name" className={field} disabled={busy} value={name} maxLength={100} onChange={e=>setName(e.target.value)}/></label>
       {collect.rows.map((row,i)=><label key={row.name+'-'+i} className="block rounded-lg bg-white/5 p-2 text-xs"><span className="block break-all">{mapName(row.name)} <small className="text-white/50">{row.width}×{row.height}</small></span><select className={field} aria-label={'Map role for '+mapName(row.name)} disabled={busy} value={String(row.role)} onChange={e=>setCollect(prev=>prev?{...prev,rows:prev.rows.map((r,j)=>j===i?{...r,role:e.target.value}:r)}:null)}>{row.role==='normal-unspecified'&&<option value="normal-unspecified">Choose normal convention…</option>}{SET_ROLES.map(([role,label])=><option key={role} value={role}>{label}</option>)}</select></label>)}
       <p className="text-[11px] text-white/60">{collect.ignored.length?collect.ignored.length+' unsupported files ignored. ':''}{collect.rows.some(r=>r.role==='orm')?'ORM/ARM extracts G roughness, B metalness; AO omitted. ':''}{collect.rows.some(r=>r.role==='normal-dx')?'DirectX green inverted. ':''}{collect.manifestPresent?(matchedSetFactors(collect.manifest,collect.rows)?'Matching BoxLab factors retained.':'Manifest factors not matched; defaults used.') : ''}</p>
       <p className="text-xs text-amber-300">{roles?.reason||'Assignments valid · '+roles?.slots?.length+' maps'}</p>
       <button type="button" className={primary+' w-full'} disabled={busy||!!roles?.reason} onClick={()=>void readSet()}>Prepare complete set</button>
      </>}
   </>}
   <p role="status" aria-live="polite" className="text-[11px] text-white/70 break-words" data-material-source-status>{status}</p>
  </>}
 </section>;
}

export {MaterialSourcesPanel};
