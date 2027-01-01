// Actual built application smoke. Use HELIOS_PLAYWRIGHT_MODULE for an existing
// Playwright installation; built-in browser tests do not add runtime dependency.
import fs from 'node:fs/promises';import http from 'node:http';import path from 'node:path';import assert from 'node:assert/strict';import {deflateSync} from 'node:zlib';import * as THREE from 'three';
const {chromium}=await import(process.env.HELIOS_PLAYWRIGHT_MODULE||'playwright');
const root=path.resolve(new URL('../dist',import.meta.url).pathname),mime={'.html':'text/html','.js':'text/javascript','.css':'text/css','.png':'image/png','.ico':'image/x-icon'};
const server=http.createServer(async(req,res)=>{try{let file=path.resolve(root,'.'+decodeURIComponent(new URL(req.url,'http://x').pathname.replace(/^\/HeliosStudio\/?/,'/')));if(file!==root&&!file.startsWith(root+path.sep))throw Error();if((await fs.stat(file)).isDirectory())file=path.join(file,'index.html');res.writeHead(200,{'Content-Type':mime[path.extname(file)]||'application/octet-stream'});res.end(await fs.readFile(file));}catch{res.writeHead(404);res.end();}});await new Promise(r=>server.listen(0,'127.0.0.1',r));
const crc=b=>{let x=0xffffffff;for(const n of b){x^=n;for(let k=0;k<8;k++)x=(x>>>1)^((x&1)?0xedb88320:0);}return(x^0xffffffff)>>>0;};
function png(w,h,fn,depth=8,channels=4){const bytes=depth/8*channels,raw=Buffer.alloc(h*(w*bytes+1));for(let y=0;y<h;y++)for(let x=0;x<w;x++){const values=fn(x,y);for(let c=0;c<channels;c++){const at=y*(w*bytes+1)+1+x*bytes+c*depth/8;if(depth===16)raw.writeUInt16BE(values[c],at);else raw[at]=values[c];}}const chunk=(type,b)=>{const o=Buffer.alloc(12+b.length);o.writeUInt32BE(b.length);o.write(type,4);b.copy(o,8);o.writeUInt32BE(crc(o.subarray(4,8+b.length)),8+b.length);return o;};const hbuf=Buffer.alloc(13);hbuf.writeUInt32BE(w);hbuf.writeUInt32BE(h,4);hbuf[8]=depth;hbuf[9]=channels===1?0:6;return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',hbuf),chunk('IDAT',deflateSync(raw)),chunk('IEND',Buffer.alloc(0))]);}
const solid=(r,g,b,a=255,n=16)=>png(n,n,()=>[r,g,b,a]);const height=png(32,32,(x,y)=>[x<16?5000:60000],16,1);
function glb(){const g=new THREE.BoxGeometry(1,1,1);for(let i=0;i<g.attributes.uv.count;i++){const f=Math.floor(i/4),u=g.attributes.uv.getX(i),v=g.attributes.uv.getY(i);g.attributes.uv.setXY(i,(f%3+.05+.9*u)/3,(Math.floor(f/3)+.05+.9*v)/2);}const buffers=[],views=[],accessors=[],images=[];let size=0;
 const add=b=>{const byteOffset=size,byteLength=b.length;buffers.push(b);size+=b.length;const pad=(4-size%4)%4;if(pad){buffers.push(Buffer.alloc(pad));size+=pad;}views.push({buffer:0,byteOffset,byteLength});return views.length-1;};
 const attr=(name,type)=>{const a=g.attributes[name],view=add(Buffer.from(a.array.buffer,a.array.byteOffset,a.array.byteLength)),access={bufferView:view,componentType:5126,count:a.count,type};if(name==='position'){access.min=[-.5,-.5,-.5];access.max=[.5,.5,.5];}accessors.push(access);return accessors.length-1;};
 const pos=attr('position','VEC3'),norm=attr('normal','VEC3'),uv=attr('uv','VEC2'),idx=add(Buffer.from(g.index.array.buffer));accessors.push({bufferView:idx,componentType:5123,count:g.index.count,type:'SCALAR'});
 for(const bytes of [solid(12,12,12),solid(255,180,40),solid(128,128,255),solid(255,0,0)])images.push({bufferView:add(bytes),mimeType:'image/png'});
 const json={asset:{version:'2.0'},scene:0,scenes:[{nodes:[0]}],nodes:[{mesh:0}],meshes:[{primitives:[{attributes:{POSITION:pos,NORMAL:norm,TEXCOORD_0:uv},indices:3,material:0}]}],materials:[{name:'Seven-map panel',pbrMetallicRoughness:{baseColorTexture:{index:0},metallicRoughnessTexture:{index:1},metallicFactor:.65,roughnessFactor:.8},normalTexture:{index:2},emissiveTexture:{index:3},emissiveFactor:[.65,.65,.65],alphaMode:'BLEND'}],textures:images.map((_,source)=>({source})),images,bufferViews:views,accessors,buffers:[{byteLength:size}]};
 let j=Buffer.from(JSON.stringify(json));j=Buffer.concat([j,Buffer.alloc((4-j.length%4)%4,32)]);const bin=Buffer.concat(buffers),h=Buffer.alloc(12),jh=Buffer.alloc(8),bh=Buffer.alloc(8);h.write('glTF');h.writeUInt32LE(2,4);h.writeUInt32LE(12+8+j.length+8+bin.length,8);jh.writeUInt32LE(j.length);jh.write('JSON',4);bh.writeUInt32LE(bin.length);bh.writeUInt32LE(0x004e4942,4);g.dispose();return Buffer.concat([h,jh,j,bh,bin]);}

let browser;
try {
 browser=await chromium.launch({headless:true,...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH}:{}),args:['--no-sandbox','--enable-unsafe-swiftshader','--use-angle=swiftshader']});
 const page=await browser.newPage({viewport:{width:1024,height:768},hasTouch:true,isMobile:true,acceptDownloads:true});
 page.setDefaultTimeout(90000);const errors=[],shader=[];page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error'&&/shader|VALIDATE_STATUS|WebGLProgram/i.test(m.text()))shader.push(m.text());});
 // Real previously downloaded CC0 API metadata and 1K PNG bytes, route replay
 // gives repeatable frontend tests without a CDN dependency in the smoke.
 const fixture=process.env.HELIOS_PH_FIXTURE;
 if(fixture){
  const catalog=await fs.readFile(fixture+'-catalog.json'),files=await fs.readFile(fixture+'-ph-files.json'),plan=JSON.parse(await fs.readFile(fixture+'-ph-plan.json','utf8'));
  const cors={'access-control-allow-origin':'*','access-control-allow-headers':'*'};
  await page.route('https://api.polyhaven.com/**',route=>route.fulfill({status:200,headers:cors,contentType:'application/json',body:route.request().url().includes('/files/')?files:catalog}));
  const data=new Map();for(const map of plan.maps)data.set(map.url,await fs.readFile(fixture+'-ph-maps/'+map.slot));
  if(plan.opaqueRecipe)data.set(plan.opaqueRecipe.url,await fs.readFile(fixture+'-ph-recipe.gltf'));
  await page.route('https://dl.polyhaven.org/**',route=>{const bytes=data.get(route.request().url());return bytes?route.fulfill({status:200,headers:cors,body:bytes,contentType:route.request().url().endsWith('.gltf')?'application/json':'image/png'}):route.abort();});
  await page.route('https://cdn.polyhaven.com/**',route=>route.fulfill({status:200,body:solid(180,180,180),contentType:'image/png'}));
 }
 await page.goto('http://127.0.0.1:'+server.address().port+'/HeliosStudio/',{waitUntil:'domcontentloaded'});await page.locator('.studio-canvas-host canvas').waitFor();
 await page.locator('input[accept^=".glb"]').setInputFiles({name:'unique-atlas.glb',mimeType:'model/gltf-binary',buffer:glb()});await page.getByText('Loaded unique-atlas.glb',{exact:true}).waitFor();
 const button=name=>page.getByRole('button',{name,exact:true}).first();
 await button('Materials').tap();const panel=page.locator('section[aria-label="Material sources"]');
 await panel.getByRole('button',{name:/Create material/}).tap();
 await panel.getByRole('button',{name:'Bake full material'}).waitFor();await panel.getByRole('button',{name:'Bake full material'}).tap();
 await panel.getByRole('button',{name:/Apply complete material/}).waitFor();assert.equal(await panel.locator('[data-material-source-preview] img').count(),4);
 await panel.getByRole('button',{name:'Prepare reusable material ZIP'}).tap();
 await panel.getByRole('link',{name:'Download material ZIP'}).waitFor();
 const zipPromise=page.waitForEvent('download');await panel.getByRole('link',{name:'Download material ZIP'}).tap();const zipFile=await zipPromise,zipBytes=await fs.readFile(await zipFile.path());assert.equal(zipBytes.readUInt32LE(0),0x04034b50);
 console.log('Portable material ZIP actual download PASS');
 await panel.getByRole('button',{name:/Apply complete material/}).tap();await page.getByText('Applied Running bond brick',{exact:true}).first().waitFor();
 assert.match(await page.locator('[data-map-slot="normal"]').textContent(),/Uploaded/);
 assert.match(await page.locator('[data-map-slot="emissive"]').textContent(),/No uploaded map/);
 console.log('Actual offline worker, 1K procedural four-map preview and atomic apply PASS');
 await panel.getByRole('button',{name:/Import texture set/}).tap();
 await panel.locator('input[type=file]').setInputFiles({name:'Brick.zip',mimeType:'application/zip',buffer:zipBytes});
 await panel.getByText(/Matching BoxLab factors retained/).waitFor();
 await panel.getByRole('button',{name:'Prepare complete set'}).tap();
 await panel.getByRole('button',{name:/Apply complete material/}).tap();await page.getByText('Applied Brick',{exact:true}).first().waitFor();
 console.log('Portable ZIP reimport through actual MM3 picker PASS');
 const wear=page.getByTestId('smart-wear-panel');await wear.locator('summary').tap();await wear.getByRole('button',{name:'Preview',exact:true}).tap();
 await wear.getByAltText('Private baked wear UV atlas preview').waitFor();await wear.getByRole('button',{name:'Apply wear',exact:true}).tap();await wear.getByText('Wear applied to colour, roughness and metalness. Other slots retained.').waitFor({timeout:120000});
 assert.match(await page.locator('[data-map-slot="normal"]').textContent(),/Uploaded/);
 console.log('Actual Smart Wear 1K bake and retained normal channel PASS');
 await panel.getByRole('button',{name:/Import texture set/}).tap();
 await panel.locator('input[type=file]').setInputFiles([
  {name:'color.png',mimeType:'image/png',buffer:solid(80,120,150)},
  {name:'roughness.png',mimeType:'image/png',buffer:solid(130,130,130)},
  {name:'metalness.png',mimeType:'image/png',buffer:solid(20,20,20)},
  {name:'opacity.png',mimeType:'image/png',buffer:solid(245,245,245)},
  {name:'height.png',mimeType:'image/png',buffer:height}
 ]);
 await panel.getByLabel('Texture set material name').fill('Artist material');
 await panel.getByRole('button',{name:'Prepare complete set'}).tap();await panel.getByRole('button',{name:/Apply complete material/}).tap();await page.getByText('Applied Artist material',{exact:true}).first().waitFor();
 assert.match(await page.locator('[data-map-slot="displacement"]').textContent(),/render triangles/);
 assert.match(await page.locator('[data-map-slot="opacity"]').textContent(),/Uploaded/);
 console.log('Actual multi-file MM3 role review, complete set and private Height applied PASS');
 if(fixture){
  await panel.getByRole('button',{name:/Poly Haven/}).tap();
  await panel.getByLabel('Search Poly Haven materials').fill('anti slip concrete');
  await panel.locator('[data-ph-asset="anti_slip_concrete"]').tap();
  await panel.getByText('Select resolution and download the full material.').waitFor();
  await panel.getByLabel('Include height when available').uncheck();
  await panel.getByRole('button',{name:'Download full material'}).tap();await panel.getByRole('button',{name:/Apply complete material/}).waitFor({timeout:180000});
  await panel.getByRole('button',{name:/Apply complete material/}).tap();await page.getByText('Applied Anti Slip Concrete',{exact:true}).first().waitFor();
  assert.match(await page.locator('[data-map-slot="normal"]').textContent(),/Uploaded/);assert.match(await page.locator('[data-map-slot="displacement"]').textContent(),/No uploaded map/);
  console.log('Actual captured supplier catalog and four genuine 1K Poly Haven images applied PASS');
 }
 // A matching full render setup includes exact current scene/map fingerprints.
 // Restore scalar controls without re-uploading or altering the texture bytes.
 await button('Ray Tracer').tap();
 const setup=page.getByRole('region',{name:'Portable render setups'});
 await page.getByLabel('Sample target').selectOption('32');
 await page.getByLabel('PNG resolution').selectOption('384x256');
 await setup.getByRole('button',{name:'Save render setup'}).tap();await setup.getByText(/Setup prepared/).waitFor();
 const savedPromise=page.waitForEvent('download');await setup.getByRole('link',{name:'Download setup'}).tap();const saved=await savedPromise,setupText=await fs.readFile(await saved.path(),'utf8'),data=JSON.parse(setupText);
 assert.match(data.scene,/^sha256:[a-f0-9]{64}$/);assert.match(data.materials[0].assetSignature,/^[a-f0-9]{64}$/);
 const savedRoughness=data.materials[0].roughness;
 await button('Materials').tap();await page.getByRole('slider',{name:'Roughness strength'}).fill('0.25');
 await button('Ray Tracer').tap();await page.getByLabel('PNG resolution').selectOption('512x512');
 await setup.getByLabel('Choose render setup file').setInputFiles({name:'Matching.helios-render-setup',mimeType:'application/json',buffer:Buffer.from(setupText)});
 await setup.getByText('Render setup applied.',{exact:true}).waitFor();assert.equal(await page.getByLabel('PNG resolution').inputValue(),'384x256');
 await button('Materials').tap();assert.equal(Number(await page.getByRole('slider',{name:'Roughness strength'}).inputValue()),savedRoughness);
 console.log('Matching actual texture-set render setup restored scalar controls and PNG size PASS');
 // Changed map must refuse the saved full setup, not silently relabel asset hashes.
 await page.locator('[data-map-slot="roughness"] button').first().tap();await page.locator('input[accept="image/*"]').setInputFiles({name:'changed-roughness.png',mimeType:'image/png',buffer:solid(20,20,20)});await page.getByText(/Loaded Roughness map/).waitFor();
 await button('Ray Tracer').tap();await setup.getByLabel('Choose render setup file').setInputFiles({name:'Mismatch.helios-render-setup',mimeType:'application/json',buffer:Buffer.from(setupText)});await setup.getByText(/Restore the original material maps/).waitFor();
 await button('Render PNG').tap();await page.getByText('Render ready. Tap Save PNG.',{exact:true}).waitFor({timeout:180000});
 const pd=page.waitForEvent('download');await button('Save PNG').tap();const rendered=await pd,pngBytes=await fs.readFile(await rendered.path());assert.equal(pngBytes.readUInt32BE(16),384);assert.equal(pngBytes.readUInt32BE(20),256);
 const pixels=await page.evaluate(async bytes=>{const im=await createImageBitmap(new Blob([new Uint8Array(bytes)],{type:'image/png'})),c=document.createElement('canvas');c.width=im.width;c.height=im.height;const ctx=c.getContext('2d');ctx.drawImage(im,0,0);const d=ctx.getImageData(0,0,c.width,c.height).data;let min=255,max=0,count=0;for(let i=0;i<d.length;i+=4){min=Math.min(min,d[i]);max=Math.max(max,d[i]);count+=d[i+3]===255;}return {min,max,count};},Array.from(pngBytes));assert(pixels.max-pixels.min>10);assert.equal(pixels.count,98304);
 console.log('Changed texture rejected matching setup; real 384×256 GPU PNG PASS',pixels);
 if(process.env.HELIOS_SCREENSHOT)await page.screenshot({path:process.env.HELIOS_SCREENSHOT});
 assert.deepEqual(errors,[]);assert.deepEqual(shader,[]);
 console.log('PASS full material workflow browser');
}finally{await browser?.close();await new Promise(r=>server.close(r));}
