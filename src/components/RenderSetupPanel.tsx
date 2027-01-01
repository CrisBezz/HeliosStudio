import React,{useRef,useState} from 'react';
import { StudioEngine } from '../engine/StudioEngine';
import { RENDER_SETUP_LIMIT } from '../engine/render-setup';

type LightingResult=ReturnType<StudioEngine['openLightingText']>;
type RenderResult=Awaited<ReturnType<StudioEngine['openRenderSetupText']>>;
interface Props {
  getEngine:()=>StudioEngine|null;
  renderSize:string;
  disabled:boolean;
  onLightingApplied:(state:LightingResult)=>void;
  onRenderApplied:(state:RenderResult)=>void;
}
export function RenderSetupPanel({getEngine,renderSize,disabled,onLightingApplied,onRenderApplied}:Props) {
  const input=useRef<HTMLInputElement>(null);
  const [busy,setBusy]=useState(false);
  const [status,setStatus]=useState('');
  const [download,setDownload]=useState<{url:string,name:string}|null>(null);
  React.useEffect(()=>()=>{if(download)URL.revokeObjectURL(download.url);},[download]);
  const task=async(action:(engine:StudioEngine)=>Promise<void>)=>{
    const engine=getEngine();if(!engine||disabled||busy)return;
    setBusy(true);setStatus('');
    try{await action(engine);}catch(e){setStatus(e instanceof Error?e.message:'Unable to open or save setup.');}
    finally{setBusy(false);}
  };
  const save=(full:boolean)=>void task(async engine=>{
    const text=full?await engine.saveRenderSetupText(renderSize):engine.saveLightingText();
    if(getEngine()!==engine)throw Error('Studio changed. Try again.');
    const file={url:URL.createObjectURL(new Blob([text],{type:'application/json'})),name:full?'Helios-render.helios-render-setup':'Helios-lighting.boxlab-lighting'};
    setDownload(file);setStatus('Setup prepared. Tap Download setup to save to Files.');
  });
  const open=(file:File|undefined)=>{if(!file)return;void task(async engine=>{
    if(file.size>RENDER_SETUP_LIMIT)throw Error('Setup file is too large.');
    const text=await file.text();const kind=JSON.parse(text)?.format;
    if(getEngine()!==engine)throw Error('Studio changed. Try again.');
    if(kind==='boxlab-lighting'){onLightingApplied(engine.openLightingText(text));setStatus('Lighting setup applied.');}
    else {onRenderApplied(await engine.openRenderSetupText(text));setStatus('Render setup applied.');}
  });};
  const button='min-h-10 px-3 rounded-lg border border-white/15 disabled:opacity-40 text-xs text-left';
  return <section className="rounded-xl border border-white/10 p-2 space-y-2" aria-label="Portable render setups">
    <h3 className="text-xs font-semibold">Portable setups</h3>
    <div className="grid grid-cols-2 gap-2">
      <button type="button" className={button} disabled={disabled||busy} onClick={()=>save(true)}>Save render setup</button>
      <button type="button" className={button} disabled={disabled||busy} onClick={()=>save(false)}>Save lighting only</button>
      <button type="button" className={button} disabled={disabled||busy} onClick={()=>input.current?.click()}>Open setup</button>
      {download&&<a className={button+' flex items-center text-[#F59E0B]'} href={download.url} download={download.name}>Download setup</a>}
    </div>
    <input ref={input} type="file" className="hidden" aria-label="Choose render setup file" onChange={e=>{const file=e.currentTarget.files?.[0];e.currentTarget.value='';open(file);}}/>
    <p className="text-[11px] text-[#9BA1A6]">Render setups store camera, lighting, output and material controls. Open the same scene and maps first; model and image files are not included. Lighting-only files can be exchanged with BoxLab.</p>
    {(busy||status)&&<p role="status" className="text-[11px] text-[#F59E0B]">{busy?'Checking setup…':status}</p>}
  </section>;
}
