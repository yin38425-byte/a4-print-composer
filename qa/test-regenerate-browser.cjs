const assert=require('node:assert/strict');
const fs=require('node:fs');
const http=require('node:http');
const path=require('node:path');
const {PDFDocument}=require('pdf-lib');
const {chromium}=require('playwright');

const root=path.resolve(__dirname,'../dist');
const server=http.createServer((req,res)=>{
  const pathname=new URL(req.url,'http://localhost').pathname;
  const file=path.resolve(root,'.'+(pathname==='/'?'/index.html':pathname));
  if(!file.startsWith(root+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile()){
    res.writeHead(404);res.end();return;
  }
  res.setHeader('Content-Type',/\.(mjs|js)$/.test(file)?'text/javascript':file.endsWith('.html')?'text/html':'application/octet-stream');
  fs.createReadStream(file).pipe(res);
});

(async()=>{
  const suppliedUrl=process.env.LOCAL_LAYOUT_TEST_URL;
  if(!suppliedUrl)await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const url=suppliedUrl||'http://127.0.0.1:'+server.address().port;
  let browser;
  try{
    browser=await chromium.launch({channel:'chrome',headless:true});
    const page=await browser.newPage({viewport:{width:1440,height:900},acceptDownloads:true});
    const errors=[],attempts=[];
    page.on('pageerror',error=>errors.push(error.message));
    let failed=true;
    const pdf=(await PDFDocument.create());
    for(let i=0;i<4;i++)pdf.addPage([320,180]).drawRectangle({x:5+i,y:10,width:20,height:20});
    const original=Buffer.from(await pdf.save());
    const recovered=await PDFDocument.create();
    recovered.addPage([320,180]).drawText('Recovered');
    const converted=Buffer.from(await recovered.save());
    await page.route('**/convert/docx',async route=>{
      attempts.push(failed?'failed':'succeeded');
      await route.fulfill(failed?{status:422,contentType:'text/plain',body:'Temporary conversion error'}:
        {status:200,contentType:'application/pdf',body:converted});
    });
    await page.goto(url);
    await page.locator('#files').setInputFiles([
      {name:'original.pdf',mimeType:'application/pdf',buffer:original},
      {name:'retry.docx',mimeType:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        buffer:fs.readFileSync(path.resolve(__dirname,'../src/qa/mixed-chinese.docx'))}
    ]);
    const generate=()=>page.evaluate(()=>$('#build').onclick());
    const state=()=>page.evaluate(()=>({order:[...draftOrder],undo:undoHistory.length,pending:preparedForAdjustment?.some(f=>f.retryInput),href:$('#downloads a.primary')?.href}));
    await page.waitForFunction(()=>!busy&&inputs.length===2);
    await generate();
    assert.deepEqual((await state()).order,[1,2,3,4]);
    assert.equal((await state()).pending,true);
    await page.evaluate(()=>deleteDirectSource(1));
    const before=await state();
    assert.deepEqual(before.order,[2,3,4]);
    assert.equal(before.undo,1);
    const count=attempts.length;
    failed=false;
    await generate();
    const after=await state();
    assert.deepEqual(attempts.slice(count),['succeeded']);
    assert.deepEqual(after.order,[2,3,4,5]);
    assert.equal(after.pending,false);
    assert.equal(after.undo,1);
    await generate();
    assert.deepEqual(await state(),after,'unchanged settings must reuse both editor state and PDF');
    assert.equal(attempts.length,count+1);
    const [file]=await Promise.all([page.waitForEvent('download'),page.locator('#downloads a.primary').click()]);
    assert.equal((await PDFDocument.load(fs.readFileSync(await file.path()))).getPageCount(),2);
    await page.evaluate(()=>$('#direct-undo').onclick());
    assert.deepEqual((await state()).order,[1,2,3,4,5]);
    await page.evaluate(()=>deleteDirectSource(1));
    await page.locator('#list .remove').last().click();
    await page.waitForFunction(()=>!busy);
    assert.deepEqual((await state()).order,[2,3,4]);
    assert.equal(await page.locator('#list li').count(),1);
    await page.keyboard.press('Control+z');
    await page.waitForFunction(()=>!busy);
    assert.deepEqual((await state()).order,[2,3,4,5]);
    assert.equal(await page.locator('#list li').count(),2);
    await page.locator('.swiss-orientation button[data-value="landscape"]').click();
    await generate();
    assert.equal(await page.evaluate(()=>appliedOrientation),'landscape');
    await page.keyboard.press('Control+z');
    await page.waitForFunction(()=>!busy);
    assert.equal(await page.evaluate(()=>appliedOrientation),'portrait');
    assert.deepEqual((await state()).order,[2,3,4,5]);
    await page.locator('#segments-toggle').click();
    assert.equal(await page.locator('.segment-rule').count(),0);
    await page.locator('#segment-add').click();
    assert.equal(await page.locator('#downloads a.primary').isVisible(),false);
    await generate();
    assert.equal(await page.locator('#downloads a.primary').isVisible(),true);
    assert.deepEqual(errors,[]);
    console.log('PASS: retry, no-op Generate, file removal, keyboard undo, layout undo, and pending segment download');
    await page.close();

    const partial=await browser.newPage({acceptDownloads:true});
    let requests=0,abandoned;
    await partial.route('**/convert/docx',async route=>{
      if(++requests===1){abandoned=route;return;}
      await route.fulfill({status:200,contentType:'application/pdf',body:converted});
    });
    await partial.goto(url);
    await partial.locator('#files').setInputFiles([
      {name:'original.pdf',mimeType:'application/pdf',buffer:original},
      {name:'slow.docx',mimeType:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        buffer:fs.readFileSync(path.resolve(__dirname,'../src/qa/mixed-chinese.docx'))}
    ]);
    await partial.getByRole('button',{name:'先排已就绪文件'}).click();
    const order=()=>partial.evaluate(()=>[...draftOrder]);
    await partial.waitForFunction(()=>!busy&&adjustmentRows.length===4);
    assert.equal(requests,1);
    await partial.evaluate(()=>deleteDirectSource(1));
    await partial.getByRole('button',{name:'取消 slow.docx'}).click();
    await abandoned?.abort().catch(()=>{});
    assert.deepEqual(await order(),[2,3,4]);
    assert.equal(await partial.locator('#downloads a.primary').isVisible(),true);
    await partial.getByRole('button',{name:'重试 slow.docx'}).click();
    await partial.waitForFunction(()=>$('#build span').textContent==='更新打印稿');
    assert.deepEqual(await order(),[2,3,4],'retry leaves the ready PDF and edits in place');
    await partial.locator('#build').click();
    await partial.waitForFunction(()=>!busy&&adjustmentRows.length===4);
    assert.deepEqual(await order(),[2,3,4,5]);
    assert.equal(requests,2);
    await partial.close();
    console.log('PASS: ready-only print while Word is pending, cancel and retry one file, append without restoring a deleted page');

    const fast=await browser.newPage({acceptDownloads:true});
    const workerUrls=[];
    fast.on('worker',worker=>workerUrls.push(worker.url()));
    await fast.goto(url);
    await fast.locator('#files').setInputFiles({name:'edits.pdf',mimeType:'application/pdf',buffer:original});
    await fast.locator('#build').click();
    await fast.waitForFunction(()=>!busy&&adjustmentRows.length===4);
    assert.ok(workerUrls.some(name=>name.endsWith('/assets/print-worker.js')));
    assert.equal(await fast.evaluate(()=>workerDisabled),false);
    assert.equal(await fast.locator('#manifest tr').count(),0,'closed details do not rebuild the manifest');
    await fast.evaluate(()=>{
      const arrange=arrangeForPrint;
      window.offsetsSent=[];
      arrangeForPrint=async (...args)=>{
        offsetsSent.push(args[2].offsets[1]?.x||0);
        if(offsetsSent.length===1)await new Promise(resolve=>{window.releaseOldExport=resolve;});
        return arrange(...args);
      };
    });
    const target=fast.locator('.source-clip[data-source-id="1"]');
    await target.press('ArrowRight');
    await fast.waitForFunction(()=>typeof releaseOldExport==='function');
    for(let i=0;i<8;i++)await target.press('ArrowRight');
    assert.equal(await fast.evaluate(()=>draftOffsets[1].x),9);
    assert.equal(await fast.evaluate(()=>busy),false);
    assert.equal(await fast.locator('#downloads a.primary').isVisible(),false);
    await fast.evaluate(()=>releaseOldExport());
    await fast.waitForFunction(()=>!editExportPending()&&!adjustmentPending());
    assert.deepEqual(await fast.evaluate(()=>offsetsSent),[1,9],'an active export can finish and only the last queued revision follows it');
    await fast.locator('#manifest-details summary').click();
    await fast.waitForFunction(()=>document.querySelectorAll('#manifest tbody tr').length===4);
    assert.equal(await fast.locator('#manifest tbody tr').count(),4);
    const [manifestFile]=await Promise.all([fast.waitForEvent('download'),fast.locator('#manifest-export a').click()]);
    const manifest=JSON.parse(fs.readFileSync(await manifestFile.path(),'utf8'));
    assert.equal(manifest.files[0].offset.x,9);
    const [latest]=await Promise.all([fast.waitForEvent('download'),fast.locator('#downloads a.primary').click()]);
    assert.equal((await PDFDocument.load(fs.readFileSync(await latest.path()))).getPageCount(),2);
    await fast.close();
    console.log('PASS: actual Worker, edits keep responding, stale export discarded, only latest revision downloadable');
  }finally{
    await browser?.close();
    if(server.listening)await new Promise(resolve=>server.close(resolve));
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
