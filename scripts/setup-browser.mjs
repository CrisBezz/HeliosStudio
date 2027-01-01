// Actual tablet-sized built app acceptance: setup file creation and reopen.
import fs from 'node:fs/promises';import http from 'node:http';import path from 'node:path';import assert from 'node:assert/strict';
const {chromium}=await import(process.env.HELIOS_PLAYWRIGHT_MODULE||'playwright');
const root=path.resolve(new URL('../dist',import.meta.url).pathname),mime={'.html':'text/html','.js':'text/javascript','.css':'text/css','.png':'image/png','.ico':'image/x-icon'};
const server=http.createServer(async(req,res)=>{try{let file=path.resolve(root,'.'+decodeURIComponent(new URL(req.url,'http://x').pathname.replace(/^\/HeliosStudio\/?/,'/')));if(file!==root&&!file.startsWith(root+path.sep))throw Error();if((await fs.stat(file)).isDirectory())file=path.join(file,'index.html');res.writeHead(200,{'Content-Type':mime[path.extname(file)]||'application/octet-stream'});res.end(await fs.readFile(file));}catch{res.writeHead(404);res.end();}});await new Promise(r=>server.listen(0,'127.0.0.1',r));
let browser;
try{
 browser=await chromium.launch({headless:true,...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH}:{}),args:['--no-sandbox','--enable-unsafe-swiftshader','--use-angle=swiftshader']});
 const page=await browser.newPage({viewport:{width:1024,height:768},hasTouch:true,isMobile:true,acceptDownloads:true});page.setDefaultTimeout(60000);
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto('http://127.0.0.1:'+server.address().port+'/HeliosStudio/',{waitUntil:'domcontentloaded'});
 await page.locator('.studio-canvas-host canvas').waitFor();
 const button=name=>page.getByRole('button',{name,exact:true}).first();
 await button('Live PBR').tap();
 await button('Ray Tracer').tap();
 const panel=page.getByRole('region',{name:'Portable render setups'});
 await page.getByLabel('Sample target').selectOption('32');
 await page.getByLabel('PNG resolution').selectOption('1280x720');
 await panel.getByRole('button',{name:'Save render setup'}).tap();
 await panel.getByText(/Setup prepared/).waitFor();
 const download=page.waitForEvent('download');await panel.getByRole('link',{name:'Download setup'}).tap();const saved=await download,text=await fs.readFile(await saved.path(),'utf8'),payload=JSON.parse(text);
 assert.equal(payload.renderSize,'1280x720');assert.equal(payload.settings.maxSamples,32);assert.equal(payload.renderMode,'pbr');
 await page.getByLabel('Sample target').selectOption('64');
 await page.getByLabel('PNG resolution').selectOption('512x512');
 await panel.getByLabel('Choose render setup file').setInputFiles({name:'saved.helios-render-setup',mimeType:'application/json',buffer:Buffer.from(text)});
 await panel.getByText('Render setup applied.',{exact:true}).waitFor();
 assert.equal(await page.getByLabel('Sample target').inputValue(),'32');assert.equal(await page.getByLabel('PNG resolution').inputValue(),'1280x720');
 const bad={...payload,scene:'builtin:camera:1'};await panel.getByLabel('Choose render setup file').setInputFiles({name:'wrong.helios-render-setup',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(bad))});await panel.getByText(/matching original scene/).waitFor();
 assert.equal(await page.getByLabel('Sample target').inputValue(),'32');
 await panel.getByRole('button',{name:'Save lighting only'}).tap();
 await panel.getByText(/Setup prepared/).waitFor();const lightingDownload=page.waitForEvent('download');await panel.getByRole('link',{name:'Download setup'}).tap();const light=await lightingDownload,lightText=await fs.readFile(await light.path(),'utf8');assert.equal(JSON.parse(lightText).format,'boxlab-lighting');
 await page.getByLabel('Sample target').selectOption('64');
 await panel.getByLabel('Choose render setup file').setInputFiles({name:'light.boxlab-lighting',mimeType:'application/json',buffer:Buffer.from(lightText)});await panel.getByText('Lighting setup applied.',{exact:true}).waitFor();assert.equal(await page.getByLabel('Sample target').inputValue(),'32');
 assert.deepEqual(errors,[]);console.log('PASS tablet UI: live save/reopen full setup; wrong scene refused; BoxLab lighting save/reopen.');
}finally{await browser?.close();await new Promise(r=>server.close(r));}
