// Port from BoxLab 1516 (41ab055): uv-overlap-metric.js. Retain original bounded UV/AO math.
import {ShapeUtils,Vector2} from 'three';

// Read-only face overlap check. Shared borders have zero area and are ignored.
export function measureUVOverlap(payload,report,{pairLimit=250000,triangleLimit=20000,includeFaceIds=false}={}){
 if(report?.state!=='ready'||report.mappedFaces!==report.faces||payload?.uvCorners?.length!==report.faces)return null;
 const triangles=[];
 for(let face=0;face<report.faces;face++){
  const polygon=payload.uvCorners[face];
  if(!Array.isArray(polygon)||polygon.length<3||polygon.some(p=>!Array.isArray(p)||p.length!==2||!p.every(Number.isFinite)))return null;
  if(includeFaceIds&&polygon.length-2+triangles.length>triangleLimit)return {state:'limit'};
  const corners=polygon.map(([u,v])=>new Vector2(u,v));
  for(const ids of ShapeUtils.triangulateShape(corners,[])){
   const points=ids.map(i=>polygon[i]),u=points.map(p=>p[0]),v=points.map(p=>p[1]);
   triangles.push({face,points,minU:Math.min(...u),maxU:Math.max(...u),minV:Math.min(...v),maxV:Math.max(...v)});
  }
  if(triangles.length>triangleLimit)return {state:'limit'};
 }
 triangles.sort((a,b)=>a.minU-b.minU);
 const overlapped=new Set();let pairs=0,scans=0;
 for(let i=0;i<triangles.length;i++){
  const a=triangles[i];
  for(let j=i+1;j<triangles.length&&triangles[j].minU<a.maxU;j++){
   if(++scans>2000000)return {state:"limit"};
   const b=triangles[j];if(a.face===b.face||b.maxV<=a.minV||b.minV>=a.maxV)continue;
   if(++pairs>pairLimit)return {state:'limit'};
   let interior=true;
   for(const t of [a.points,b.points])for(let k=0;k<3;k++){
    const p=t[k],q=t[(k+1)%3],nx=p[1]-q[1],ny=q[0]-p[0];
    const x=a.points.map(v=>v[0]*nx+v[1]*ny),y=b.points.map(v=>v[0]*nx+v[1]*ny);
    if(Math.min(Math.max(...x),Math.max(...y))-Math.max(Math.min(...x),Math.min(...y))<=1e-11*Math.hypot(nx,ny)){interior=false;break;}
   }
   if(interior){overlapped.add(a.face);overlapped.add(b.face);}
  }
 }
 return {state:'ready',faces:overlapped.size,...(includeFaceIds?{faceIds:[...overlapped].sort((a,b)=>a-b)}:{})};
}
