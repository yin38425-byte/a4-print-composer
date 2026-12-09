// Native Windows smoke test. Run after building with PowerPoint and Chrome available.
const fs=require('node:fs'),p=require('node:path'),os=require('node:os'),A=require('node:assert/strict'),{spawn}=require('node:child_process'),{chromium}=require('playwright'),{PDFDocument}=require('pdf-lib');
const root=p.resolve(__dirname,'..');
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const removes=(root)=>{if(!fs.existsSync(root))return;for(const e of fs.readdirSync(root,{withFileTypes:true})){A.ok(e.isFile());fs.unlinkSync(p.join(root,e.name));}fs.rmdirSync(root);};
(async()=>{
 const temp=fs.mkdtempSync(p.join(os.tmpdir(),'layout-draft-e2e-')),cache=p.join(temp,'cache'),draft=p.join(temp,'draft');
 const binary=p.resolve(root,process.argv.includes('--fixed')?'../当前版本/启动文档拼版.exe':'dist/启动文档拼版.exe');
 const browser=await chromium.launch({channel:'chrome',headless:true});
 const testDoc=await PDFDocument.create();
 for(let i=1;i<=5;i++)testDoc.addPage([320,200]).drawText('PDF source page '+i,{size:18});
 const files=[{name:'comparison.pdf',mimeType:'application/pdf',buffer:Buffer.from(await testDoc.save())},{name:'synthetic-video.pptx',mimeType:'application/vnd.openxmlformats-officedocument.presentationml.presentation',buffer:fs.readFileSync(p.join(root,'src/qa/ppt/synthetic-video.pptx'))}];
 const errors=[];
 async function run(callback){
  const app=spawn(binary,['--headless',cache,draft],{windowsHide:true,stdio:'ignore'});
  const session=p.join(process.env.LOCALAPPDATA,'LocalLayout','session-'+app.pid+'.txt');
  const page=await browser.newPage({viewport:{width:1400,height:900},acceptDownloads:true});
  try{
   for(let n=0;n<80&&!fs.existsSync(session);n++)await wait(75);
   const url=fs.readFileSync(session,'utf8').trim(),token=new URL(url).pathname.split('/')[1];
   A.equal((await (await fetch(new URL('health',url))).json()).version,require('../package.json').version);
   page.on('pageerror',e=>errors.push(e.message));
   return await callback(page,url,token);
  }finally{
   await page.close();
   if(app.exitCode===null&&app.pid){const close=new Promise(r=>app.once('close',r));app.kill();await Promise.race([close,wait(2000)]);}
   fs.rmSync(session,{force:true});
  }
 }
 const pdfPages=async(page)=>{
  const [download]=await Promise.all([page.waitForEvent('download'),page.locator('#downloads a.primary').click()]);
  return (await PDFDocument.load(fs.readFileSync(await download.path()))).getPageCount();
 };
 try{
  const original=await run(async(page,url)=>{
   await page.goto(url);
   await page.waitForFunction(()=>draftEnabled);
   await page.locator('#files').setInputFiles(files);
   await page.waitForFunction(()=>inputs.length===2&&!busy);
   await page.evaluate(()=>{
    $('#orientation').value='landscape';$('#orientation').dispatchEvent(new Event('change'));
    $('#page-number-mode').value='inside';$('#page-number-mode').dispatchEvent(new Event('change'));
    appendSegmentRule({fromSheet:2,perPage:2,orientation:'portrait'});markSegmentPending();
   });
   await page.locator('#build').click();
   await page.waitForFunction(()=>!busy&&adjustmentRows.length===8,null,{timeout:90000});
   await page.locator('.source-clip[data-source-id="1"]').press('Alt+ArrowRight');
   await page.waitForFunction(()=>!adjustmentPending());
   await page.locator('.source-clip[data-source-id="1"]').press('ArrowRight');
   await page.locator('.source-clip[data-source-id="3"]').press('Space');
   await page.locator('.source-clip[data-source-id="3"]').press('Delete');
   await page.waitForFunction(()=>draftStored()&&!adjustmentPending()&&adjustmentRows.length===7,null,{timeout:15000});
   const val=await page.evaluate(()=>({state:editorState(),rows:adjustmentRows,revision:draftRevision}));
   A.deepEqual(val.state.order.slice(0,2),[2,1]);
   A.equal(val.state.offsets[1].x,1);
   A.equal(val.state.order.includes(3),false);
   A.equal(val.state.segments.length,1);
   A.equal(val.state.settings.pageNumbers,'inside');
   const manifest=JSON.parse(fs.readFileSync(p.join(draft,'draft.json'),'utf8'));
   A.equal(manifest.blobs.length,3,'both originals and the converted PPT are stored once');
   return {...val,url,pages:await pdfPages(page)};
  });
  await run(async(page,url,token)=>{
   A.notEqual(url,original.url);
   let officePosts=0;page.on('request',request=>{if(request.method()==='POST'&&request.url().includes('/convert/'))officePosts++;});
   await page.goto(url);
   const restore=page.getByRole('button',{name:'恢复草稿',exact:true});
   await restore.waitFor();
   A.equal(await page.evaluate(()=>inputs.length),0);
   await restore.click();
   await page.waitForFunction(()=>!busy&&!draftOffer&&inputs.length===2&&adjustmentRows.length===7,null,{timeout:45000});
   A.deepEqual(await page.evaluate(()=>editorState()),original.state);
   A.deepEqual(await page.evaluate(()=>adjustmentRows),original.rows);
   A.equal(await pdfPages(page),original.pages);
   A.equal(officePosts,0,'restore uses prepared PDFs without Office reconversion');
   const stale=await fetch(url+'draft',{method:'DELETE',headers:{'X-Local-Token':token,'X-Layout-Draft-Base':'none'}});
   A.equal(stale.status,409);
   A.equal((await fetch(url+'draft',{headers:{'X-Local-Token':token}})).status,200);
   console.log(JSON.stringify({originalPages:8,restoredPages:7,printedSheets:original.pages,officePosts,staleDelete:stale.status}));
   await page.evaluate(async()=>{for(const id of [...draftOrder])await deleteDirectSource(id);});
   await page.waitForFunction(()=>draftStored()&&!adjustmentPending()&&!adjustmentRows.length,null,{timeout:15000});
  });
  await run(async(page,url)=>{
   await page.goto(url);
   await page.getByRole('button',{name:'恢复草稿',exact:true}).click();
   await page.waitForFunction(()=>!busy&&!draftOffer&&sourceRows.length===8);
   A.equal(await page.evaluate(()=>draftOrder.length),0);
   await page.locator('#direct-reset-all').click();
   await page.waitForFunction(()=>draftStored()&&!adjustmentPending()&&adjustmentRows.length===8,null,{timeout:15000});
  });
  await run(async(page,url)=>{
   await page.goto(url);
   await page.getByRole('button',{name:'删除草稿',exact:true}).click();
   await page.waitForFunction(()=>!draftOffer&&draftRevision==='none');
   A.equal(fs.existsSync(p.join(draft,'draft.json')),false);
   A.deepEqual(fs.readdirSync(draft),[]);
  });
  A.deepEqual(errors,[]);
  console.log('PASS: restored edited PDF and PPT across launcher restarts, protected newer revision, and removed the draft on request.');
 }finally{await browser.close();removes(cache);removes(draft);fs.rmdirSync(temp);}
})().catch(e=>{console.error(e.message.replace(/\/[a-f0-9]{32}\//g,'/<session>/'));process.exitCode=1;});
