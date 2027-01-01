// Validated optional portable recipe metadata; baked maps remain the authoritative material.
import {validateRecipe} from './procedural-material-core.js';
export const proceduralResolution=n=>n===1024||n===2048?n:null;
export function validateProceduralMetadata(value,maps=null){
 if(!value||Object.keys(value).length!==2||!proceduralResolution(value.resolution))throw Error('Invalid procedural material recipe resolution.');
 const recipe=validateRecipe(value.recipe),resolution=value.resolution;
 if(maps){
  const required=['color','normal','roughness','metalness',...(recipe.includeHeight?['displacement']:[])];
  if(Object.keys(maps).length!==required.length||required.some(k=>maps[k]?.width!==resolution||maps[k]?.height!==resolution))throw Error('Procedural material recipe does not match the baked map set.');
 }
 return {recipe,resolution};
}
