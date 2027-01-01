// One private render geometry owner. No project source geometry is edited.
import * as THREE from 'three';
import { BuiltProject } from './models';
import { MaterialSpec } from '../types/studio';
import { buildSceneBVH, BVHBuildResult } from './bvh';
import { bilinearHeight, HeightField, MAX_SEGMENTS, MAX_TRIANGLES, tessellateHeightMeshes, triangleCount } from './displacement';
export class HeightSession {
  public fields = new Map<string, HeightField>();
  private original = new Map<THREE.Mesh, THREE.BufferGeometry>();
  restore() {
    const disposed = new Set<THREE.BufferGeometry>();
    for (const [mesh, base] of this.original) {
      if (mesh.geometry !== base) disposed.add(mesh.geometry);
      mesh.geometry = base;
    }
    disposed.forEach(g => g.dispose());
    this.original.clear();this.fields.clear();
  }
  update(project: BuiltProject, root: THREE.Group, specs: MaterialSpec[], fields = new Map(this.fields)): BVHBuildResult {
    const active = specs.filter(s => fields.has(s.id) && Boolean(s.displacementPreview) && (s.displacementStrength ?? 0) > 0);
    const base = (m: THREE.Mesh) => this.original.get(m) ?? m.geometry;
    const proxies = new Map<string, THREE.Mesh[]>();
    let total=0;
    for (const spec of active) {
      const meshes=project.meshMap.get(spec.id) ?? [];
      if (!meshes.length) throw Error('No matching mesh for Height.');
      const list=meshes.map(m=>new THREE.Mesh(base(m),m.material));
      proxies.set(spec.id,list);
      total+=list.reduce((n,m)=>n+triangleCount(m),0);
    }
    if(total>MAX_TRIANGLES)throw Error('Height exceeds 65,536 source triangles. Use a lower-resolution model or set Height to zero.');
    const segments=Math.max(1,Math.min(MAX_SEGMENTS,Math.floor(Math.sqrt(MAX_TRIANGLES/Math.max(1,total)))));
    const candidate = new Map<THREE.Mesh, THREE.BufferGeometry>();
    try {
      for(const spec of active) {
        const field=fields.get(spec.id)!;
        const mats=project.meshMap.get(spec.id)!;
        const list=proxies.get(spec.id)!;
        const sx=spec.uvScaleX??spec.uvScale,sy=spec.uvScaleY??spec.uvScale,t=(spec.uvRotation??0)*Math.PI/180,c=Math.cos(t),s=Math.sin(t);
        const sample=(u:number,v:number)=>bilinearHeight(field,(c*(u-.5)-s*(v-.5))*sx+.5+(spec.uvOffsetX??0),(s*(u-.5)+c*(v-.5))*sy+.5+(spec.uvOffsetY??0));
        // Distinct object transforms must never weld coincident local coordinates.
        const groups=new Map<string,number[]>();
        mats.forEach((m,i)=>{m.updateWorldMatrix(true,false);const key=m.matrixWorld.elements.join(',');const g=groups.get(key)??[];g.push(i);groups.set(key,g);});
        for(const ids of groups.values()){
          const out=tessellateHeightMeshes(ids.map(i=>list[i]),field,spec.displacementStrength??0,spec.displacementMidpoint??.5,segments,sample);
          ids.forEach((idx,j)=>candidate.set(mats[idx],out[j]));
        }
      }
    } catch(error){candidate.forEach(g=>g.dispose());throw error;}
    const prior=new Map<THREE.Mesh,THREE.BufferGeometry>();
    const touched=new Set([...this.original.keys(),...candidate.keys()]);
    for(const mesh of touched){prior.set(mesh,mesh.geometry);mesh.geometry=candidate.get(mesh)??base(mesh);}
    let bvh:BVHBuildResult;
    try{bvh=buildSceneBVH(root);}
    catch(error){prior.forEach((g,m)=>m.geometry=g);candidate.forEach(g=>g.dispose());throw error;}
    const dispose=new Set<THREE.BufferGeometry>();
    for(const mesh of touched){
      const original=this.original.get(mesh)??prior.get(mesh)!;
      if(candidate.has(mesh))this.original.set(mesh,original);else this.original.delete(mesh);
      const old=prior.get(mesh)!;if(old!==original&&old!==mesh.geometry)dispose.add(old);
    }
    dispose.forEach(g=>g.dispose());
    this.fields=new Map([...fields].filter(([id])=>specs.some(s=>s.id===id&&Boolean(s.displacementPreview))));
    for(const spec of specs){if(spec.displacementPreview)spec.displacementTriangles=(project.meshMap.get(spec.id)??[]).reduce((n,m)=>n+triangleCount(m),0);else delete spec.displacementTriangles;}
    return bvh;
  }
}
