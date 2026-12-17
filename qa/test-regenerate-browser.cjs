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

    const inOrder=await browser.newPage({acceptDownloads:true});
    let releaseConversion;
    const deferred=new Promise(resolve=>{releaseConversion=resolve;});
    await inOrder.route('**/convert/docx',async route=>{
      await deferred;
      await route.fulfill({status:200,contentType:'application/pdf',body:converted});
    });
    await inOrder.goto(url);
    await inOrder.locator('#files').setInputFiles([
      {name:'first.docx',mimeType:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        buffer:fs.readFileSync(path.resolve(__dirname,'../src/qa/mixed-chinese.docx'))},
      {name:'second.pdf',mimeType:'application/pdf',buffer:original}
    ]);
    await inOrder.getByRole('button',{name:'先排已就绪文件'}).click();
    await inOrder.waitForFunction(()=>!busy&&adjustmentRows.length===4);
    await inOrder.evaluate(()=>deleteDirectSource(1));
    await inOrder.waitForFunction(()=>!editExportPending()&&!adjustmentPending());
    releaseConversion();
    await inOrder.waitForFunction(()=>$('#build span').textContent==='更新打印稿');
    await inOrder.locator('#build').click();
    await inOrder.waitForFunction(()=>!busy&&adjustmentRows.length===4);
    assert.deepEqual(await inOrder.evaluate(()=>[...draftOrder]),[5,2,3,4]);
    await inOrder.locator('#direct-undo').click();
    await inOrder.waitForFunction(()=>!editExportPending()&&!adjustmentPending());
    assert.deepEqual(await inOrder.evaluate(()=>[...draftOrder]),[5,1,2,3,4]);
    const [orderedDownload]=await Promise.all([inOrder.waitForEvent('download'),inOrder.locator('#downloads a.primary').click()]);
    assert.equal((await PDFDocument.load(fs.readFileSync(await orderedDownload.path()))).getPageCount(),3);
    await inOrder.close();
    console.log('PASS: deferred import follows file order and preserves the existing page deletion and undo');

    const fast=await browser.newPage({acceptDownloads:true});
    const workerUrls=[];
    fast.on('worker',worker=>workerUrls.push(worker.url()));
    await fast.goto(url);
    await fast.locator('#files').setInputFiles({name:'edits.pdf',mimeType:'application/pdf',buffer:original});
    await fast.locator('#build').click();
    await fast.waitForFunction(()=>!busy&&adjustmentRows.length===4);
    assert.ok(workerUrls.some(name=>name.endsWith('/assets/print-worker.js')));
    assert.equal(await fast.evaluate(()=>workerDisabled),false);
    assert.equal(await fast.locator('#manifest-details,#manifest-export,#downloads .secondary-link').count(),0);
    assert.equal(await fast.locator('.editable-paper figcaption').first().textContent(),'第 1 页');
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
    assert.equal(await fast.evaluate(()=>adjustmentRows.length),4);
    assert.equal(await fast.evaluate(()=>adjustmentRows[0].offset.x),9);
    const [latest]=await Promise.all([fast.waitForEvent('download'),fast.locator('#downloads a.primary').click()]);
    assert.equal((await PDFDocument.load(fs.readFileSync(await latest.path()))).getPageCount(),2);
    await fast.close();
    console.log('PASS: actual Worker, edits keep responding, stale export discarded, only latest revision downloadable');

    const batch=await browser.newPage({viewport:{width:1440,height:900},acceptDownloads:true});
    const pageFor=id=>batch.locator('.source-clip[data-source-id="'+id+'"]');
    const settled=()=>batch.waitForFunction(()=>!busy&&!editExportPending()&&!adjustmentPending());
    await batch.goto(url);
    await batch.locator('#files').setInputFiles({name:'selection.pdf',mimeType:'application/pdf',buffer:original});
    await batch.locator('#build').click();
    await batch.waitForFunction(()=>!busy&&sourceRows.length===4);
    await pageFor(1).press('Alt+ArrowRight');await settled();
    const readPrint=async()=>{
      const {bytes,manifest}=await batch.evaluate(async()=>{
        const bytes=await (await fetch(document.querySelector('#downloads a.primary').href)).arrayBuffer();
        const manifest={files:adjustmentRows,pageNumberMode:appliedPageNumberMode};
        return {bytes:Array.from(new Uint8Array(bytes)),manifest};
      });
      const raw=Buffer.from(bytes);
      const hash=require('node:crypto').createHash('sha256').update(raw).digest('hex');
      // Rebuilding after a settings change may update PDF timestamps. Keep the raw hash for exact cache checks.
      const pdf=await PDFDocument.load(raw,{updateMetadata:false});
      pdf.setCreationDate(new Date(0));pdf.setModificationDate(new Date(0));
      const content=Buffer.from(await pdf.save({useObjectStreams:false}));
      return {hash,manifest,content};
    };
    const beforeDelete=await readPrint();
    await batch.locator('#direct-multi').click();
    await pageFor(1).click();
    await pageFor(2).click();
    await pageFor(3).click({modifiers:['Shift']});
    assert.deepEqual(await batch.evaluate(()=>[...selectedPages]),[2,1,3],'range follows current layout across A4 sheets');
    await pageFor(1).click({modifiers:['Control']});
    assert.equal(await batch.locator('#direct-bulk-count').textContent(),'已选 2 页');
    await batch.setViewportSize({width:390,height:850});
    assert.ok(await batch.locator('#direct-bulk-delete').evaluate(button=>button.getBoundingClientRect().right<=innerWidth));
    await batch.setViewportSize({width:1440,height:900});
    await batch.locator('#direct-bulk-delete').click();await settled();
    assert.deepEqual(await batch.evaluate(()=>draftOrder),[1,4]);
    const [batchPdf]=await Promise.all([batch.waitForEvent('download'),batch.locator('#downloads a.primary').click()]);
    assert.equal((await PDFDocument.load(fs.readFileSync(await batchPdf.path()))).getPageCount(),1);
    const afterDelete=await readPrint();
    assert.notDeepEqual(beforeDelete.hash,afterDelete.hash);
    const revision=await batch.evaluate(()=>workerRequest);
    await batch.locator('#direct-undo').click();await settled();
    assert.deepEqual(await batch.evaluate(()=>draftOrder),[2,1,3,4]);
    assert.deepEqual(await readPrint(),beforeDelete);
    await batch.locator('#direct-redo').click();await settled();
    assert.deepEqual(await batch.evaluate(()=>draftOrder),[1,4]);
    assert.deepEqual(await readPrint(),afterDelete);
    assert.equal(await batch.evaluate(()=>workerRequest),revision,'undo and redo reuse the exact PDF and manifest');
    await pageFor(4).click({modifiers:['Control']});
    assert.equal(await batch.locator('#direct-multi').getAttribute('aria-pressed'),'true');
    await batch.keyboard.press('Escape');
    assert.equal(await batch.locator('#direct-multi').getAttribute('aria-pressed'),'false');
    await batch.locator('.swiss-page-number button[data-value="outside"]').click();
    await batch.locator('#build').click();await settled();
    const numbered=await readPrint();
    assert.equal(numbered.manifest.pageNumberMode,'outside');
    assert.notDeepEqual(numbered.hash,afterDelete.hash);
    await batch.locator('#direct-undo').click();await settled();
    const restored=await readPrint();
    assert.deepEqual(restored.manifest,afterDelete.manifest,'first undo restores the previous page-number mode');
    assert.deepEqual(restored.content,afterDelete.content,'first undo restores the same PDF content');
    await batch.locator('#direct-undo').click();await settled();
    assert.deepEqual((await readPrint()).manifest,beforeDelete.manifest,'evicted output must be rebuilt for the old page-number mode');
    assert.ok(await batch.evaluate(()=>workerRequest)>revision+1);
    await batch.close();

    const large=await browser.newPage({viewport:{width:1440,height:900}});
    const largeInput=await PDFDocument.create();
    for(let i=0;i<1000;i++)largeInput.addPage([320,180]).drawRectangle({x:5+i%50,y:10,width:20,height:20});
    await large.goto(url);
    await large.locator('#files').setInputFiles({name:'1000.pdf',mimeType:'application/pdf',buffer:Buffer.from(await largeInput.save())});
    await large.locator('#build').click();
    await large.waitForFunction(()=>!busy&&adjustmentRows.length===1000);
    const start=large.locator('.source-clip[data-source-id="1"]'),end=large.locator('.source-clip[data-source-id="1000"]');
    await start.click();
    await large.locator('.editable-paper').last().scrollIntoViewIfNeeded();
    await end.click({modifiers:['Shift']});
    assert.equal(await large.locator('#direct-bulk-count').textContent(),'已选 1000 页');
    await large.keyboard.press('Delete');
    await large.waitForFunction(()=>!editExportPending()&&!adjustmentPending()&&draftOrder.length===0);
    assert.equal(await large.locator('#downloads a.primary').count(),0);
    await large.locator('#direct-undo').click();
    await large.waitForFunction(()=>!editExportPending()&&!adjustmentPending()&&draftOrder.length===1000);
    await large.close();
    console.log('PASS: toolbar, Ctrl and Shift range, virtualized 1000-page selection, one batch delete and undo, regenerated PDF');

    const files=await browser.newPage({viewport:{width:1440,height:900},acceptDownloads:true});
    const list=()=>files.locator('#list li').evaluateAll(rows=>rows.map(row=>row.querySelector('.file-name').textContent));
    const stable=()=>files.waitForFunction(()=>!busy&&!editExportPending()&&!adjustmentPending());
    await files.goto(url);
    await files.locator('#files').setInputFiles([
      {name:'first.pdf',mimeType:'application/pdf',buffer:original},
      {name:'second.pdf',mimeType:'application/pdf',buffer:converted}
    ]);
    await files.getByRole('button',{name:'调整 second.pdf 的顺序'}).press('ArrowUp');
    assert.deepEqual(await list(),['second.pdf','first.pdf']);
    await files.locator('#build').click();
    await files.waitForFunction(()=>!busy&&adjustmentRows.length===5);
    assert.deepEqual(await files.evaluate(()=>draftOrder),[5,1,2,3,4]);
    await files.evaluate(async()=>{
      const previous=editorState();draftAngles[1]=90;draftScales[1]={x:120,y:95};draftOffsets[1]={x:5,y:8};
      await commitEditorChange(previous);await deleteDirectSource(2);
    });
    await files.getByRole('button',{name:'调整 first.pdf 的顺序'}).dragTo(files.locator('#list li').first(),{targetPosition:{x:40,y:4}});
    assert.deepEqual(await list(),['first.pdf','second.pdf']);
    assert.deepEqual(await files.evaluate(()=>draftOrder),[5,1,3,4],'drag leaves the printed preview in place until Update');
    assert.equal(await files.locator('#build span').textContent(),'更新打印稿');
    await files.locator('#build').click();await stable();
    assert.deepEqual(await files.evaluate(()=>draftOrder),[1,3,4,5]);
    assert.deepEqual(await files.evaluate(()=>({angle:draftAngles[1],scale:draftScales[1],offset:draftOffsets[1]})),{angle:90,scale:{x:120,y:95},offset:{x:5,y:8}});
    const [reorderedPdf]=await Promise.all([files.waitForEvent('download'),files.locator('#downloads a.primary').click()]);
    assert.equal((await PDFDocument.load(fs.readFileSync(await reorderedPdf.path()))).getPageCount(),2);
    await files.locator('#direct-undo').click();await stable();
    assert.deepEqual(await files.evaluate(()=>draftOrder),[5,1,3,4]);
    assert.deepEqual(await list(),['second.pdf','first.pdf']);
    await files.close();
    console.log('PASS: keyboard and file drag order, explicit update, retained edits, PDF download, and undo');
    const slides=await PDFDocument.create();
    for(let i=0;i<8;i++)slides.addPage([400,300]).drawText('Preview '+(i+1));
    const previewData=Buffer.from(await slides.save());
    for(let i=8;i<80;i++)slides.addPage([400,300]);
    const fullData=Buffer.from(await slides.save());
    for(const mode of ['finish','cancel','cancelPending','unavailable']){
      const tab=await browser.newPage({acceptDownloads:true});
      const faults=[];
      tab.on('pageerror',e=>faults.push(e.message));
      const gate=Promise.withResolvers();
      let ticket;
      await tab.route('**/conversion-cache/**',r=>r.fulfill({status:204}));
      await tab.route('**/convert/pptx',async r=>{
        ticket=r.request().headers()['x-layout-preview'];
        await gate.promise;
        await r.fulfill({status:200,contentType:'application/pdf',body:fullData});
      });
      const pending=mode==='cancelPending';
      await tab.route('**/slide-preview/*',async r=>{
        if(pending)await gate.promise;
        return r.fulfill(mode==='unavailable'?{status:404}:
          {status:200,contentType:'application/pdf',body:previewData});
      });
      await tab.goto(url);
      const seen=tab.waitForRequest(r=>r.url().includes('/slide-preview/'));
      const warming=pending?tab.waitForEvent('worker',w=>w.url().endsWith('pdf.worker.min.mjs')):null;
      await tab.locator('#files').setInputFiles({name:'long.pptx',mimeType:'application/octet-stream',buffer:Buffer.from('test')});
      const request=await seen;
      assert.match(ticket,/^[a-f0-9]{32}$/);
      assert.equal(request.url().split('/').at(-1),ticket);
      if(!pending)await request.response();
      if(!pending&&mode!=='unavailable')await tab.locator('.early-slides canvas').nth(7).waitFor();
      assert.equal(await tab.locator('.source-clip,#downloads a').count(),0);
      if(mode==='cancel'||pending){
        const closed=pending?(await warming).waitForEvent('close',{timeout:5000}):null;
        await tab.getByRole('button',{name:'取消 long.pptx'}).click();
        gate.resolve();
        if(pending)await closed;
        await tab.waitForFunction(()=>inputTaskState(inputs[0])==='cancelled');
        assert.equal(await tab.locator('.early-slides,#downloads a').count(),0);
        assert.equal(await tab.locator('#empty').isVisible(),true);
      }else{
        await tab.locator('#build').click();
        gate.resolve();
        await tab.waitForFunction(()=>!busy&&adjustmentRows.length===80);
        assert.equal(await tab.locator('.early-slides').count(),0);
        const [file]=await Promise.all([tab.waitForEvent('download'),tab.locator('#downloads a.primary').click()]);
        assert.equal((await PDFDocument.load(fs.readFileSync(await file.path()))).getPageCount(),40);
      }
      assert.deepEqual(faults,[]);
      await tab.close();
    }
    console.log('PASS: eight read-only pages, full export, cancellation and preview fallback');
  }finally{
    await browser?.close();
    if(server.listening)await new Promise(resolve=>server.close(resolve));
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
