// BoxLab .1516 bounded render tessellation; independent studio source geometry preserved.
import * as THREE from 'three';

export interface DisplacementSource {
  id: string;
  data: Uint8Array;
  strength: number;
  midpoint: number;
}
export interface HeightField {
  width: number;
  height: number;
  samples: Uint8Array | Uint16Array;
  bitDepth: number;
}
export const MAX_TRIANGLES=65536;
export const MAX_SEGMENTS=32;
const clamp=(x:number)=>Math.min(1,Math.max(0,x));

export function bilinearHeight(field:HeightField,u:number,v:number):number {
  // glTF image rows are top-down and UV v=0 samples row zero (flipY=false).
  const x=(u-Math.floor(u))*field.width-.5, y=(v-Math.floor(v))*field.height-.5;
  const x0=Math.floor(x),y0=Math.floor(y),dx=x-x0,dy=y-y0;
  const sample=(a:number,b:number)=>field.samples[((b%field.height+field.height)%field.height)*field.width+((a%field.width+field.width)%field.width)]/(field.bitDepth===16?65535:255);
  return (sample(x0,y0)*(1-dx)+sample(x0+1,y0)*dx)*(1-dy)+(sample(x0,y0+1)*(1-dx)+sample(x0+1,y0+1)*dx)*dy;
}
export function previewHeight(field:HeightField):string {
  const canvas=document.createElement('canvas');canvas.width=canvas.height=72;
  const ctx=canvas.getContext('2d')!,img=ctx.createImageData(72,72);
  for(let y=0;y<72;y++)for(let x=0;x<72;x++){
    const i=(y*72+x)*4,h=Math.round(bilinearHeight(field,(x+.5)/72,(y+.5)/72)*255);
    img.data[i]=img.data[i+1]=img.data[i+2]=h;img.data[i+3]=255;
  }
  ctx.putImageData(img,0,0);return canvas.toDataURL('image/png');
}
export function triangleCount(mesh:THREE.Mesh):number {
  const g=mesh.geometry;return Math.floor((g.index?.count??g.getAttribute('position')?.count??0)/3);
}
type Vert={x:number,y:number,z:number,u:number,v:number,nx:number,ny:number,nz:number,key:string,smooth:string};
type Acc={x:number,y:number,z:number,n:number};

/** A private render mesh. Uniform barycentric subdivision avoids unmatched edge
 * samples between adjacent triangles. All samples at coincident original
 * positions agree on a single averaged displaced position across UV seams and
 * hard normals, preventing opening cracks. Original geometry remains untouched.
 */
export function tessellateHeightMeshes(meshes:THREE.Mesh[],field:HeightField,strength:number,midpoint:number,segments:number,sample:(u:number,v:number)=>number=(u,v)=>bilinearHeight(field,u,v)):THREE.BufferGeometry[] {
  const box=new THREE.Box3();
  for(const mesh of meshes){mesh.geometry.computeBoundingBox();if(mesh.geometry.boundingBox)box.union(mesh.geometry.boundingBox);}
  const size=box.getSize(new THREE.Vector3()),extent=Math.max(size.x,size.y,size.z,1e-9),quant=1e6/extent;
  // Dimensionless strength uses at most 10% of original local extent. This is
  // a bounded Helios render interpretation, not a claim of identical Nomad displacement units.
  const distance=clamp(strength)*extent*.1;
  const points=new Map<string,Acc>(),norms=new Map<string,Acc>();
  const all:{verts:Vert[], indices:number[], original:THREE.BufferGeometry}[]=[];
  const key=(x:number,y:number,z:number)=>[x,y,z].map(n=>Math.round(n*quant)).join(',');
  for(const mesh of meshes){
    const g=mesh.geometry,v=g.getAttribute('position'),n=g.getAttribute('normal'),uv=g.getAttribute('uv');
    if(!v||!n||!uv)throw Error('Helios height needs position, normal and matching UVs.');
    const verts:Vert[]=[],indices:number[]=[];
    for(let t=0;t<triangleCount(mesh);t++){
      const a=g.index?.getX(t*3)??t*3,b=g.index?.getX(t*3+1)??t*3+1,c=g.index?.getX(t*3+2)??t*3+2;
      const rows:number[][]=[];
      for(let i=0;i<=segments;i++){
        const row:number[]=[];
        for(let j=0;j<=segments-i;j++){
          const wb=i/segments,wc=j/segments,wa=1-wb-wc;
          const mix=(p:any,f:string)=>p[f](a)*wa+p[f](b)*wb+p[f](c)*wc;
          const x=mix(v,'getX'),y=mix(v,'getY'),z=mix(v,'getZ'),u=mix(uv,'getX'),vv=mix(uv,'getY');
          let nx=mix(n,'getX'),ny=mix(n,'getY'),nz=mix(n,'getZ');const len=Math.hypot(nx,ny,nz)||1;nx/=len;ny/=len;nz/=len;
          const k=key(x,y,z),smooth=k+'|'+[nx,ny,nz].map(a=>Math.round(a*1000)).join(',');
          const h=(sample(u,vv)-clamp(midpoint))*distance,acc=points.get(k)||{x:0,y:0,z:0,n:0};
          acc.x+=x+nx*h;acc.y+=y+ny*h;acc.z+=z+nz*h;acc.n++;points.set(k,acc);
          row.push(verts.length);verts.push({x,y,z,u,v:vv,nx,ny,nz,key:k,smooth});
        }
        rows.push(row);
      }
      for(let i=0;i<segments;i++)for(let j=0;j<segments-i;j++){
        indices.push(rows[i][j],rows[i+1][j],rows[i][j+1]);
        if(j<segments-i-1)indices.push(rows[i+1][j],rows[i+1][j+1],rows[i][j+1]);
      }
    }
    all.push({verts,indices,original:g});
  }
  const out=all.map(({verts,indices})=>{
    const pos=new Float32Array(verts.length*3),uvs=new Float32Array(verts.length*2);
    verts.forEach((v,i)=>{const p=points.get(v.key)!;pos.set([p.x/p.n,p.y/p.n,p.z/p.n],i*3);uvs.set([v.u,v.v],i*2);});
    const geometry=new THREE.BufferGeometry();
    geometry.setAttribute('position',new THREE.BufferAttribute(pos,3));geometry.setAttribute('uv',new THREE.BufferAttribute(uvs,2));geometry.setIndex(indices);
    geometry.computeVertexNormals();
    const n=geometry.getAttribute('normal');
    verts.forEach((v,i)=>{const a=norms.get(v.smooth)||{x:0,y:0,z:0,n:0};a.x+=n.getX(i);a.y+=n.getY(i);a.z+=n.getZ(i);a.n++;norms.set(v.smooth,a);});
    return geometry;
  });
  out.forEach((g,i)=>{const n=g.getAttribute('normal');all[i].verts.forEach((v,j)=>{const a=norms.get(v.smooth)!;const l=Math.hypot(a.x,a.y,a.z)||1;n.setXYZ(j,a.x/l,a.y/l,a.z/l);});g.computeBoundingBox();g.computeBoundingSphere();});
  return out;
}
