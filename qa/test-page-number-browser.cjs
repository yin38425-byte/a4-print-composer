const fs=require('node:fs');
const path=require('node:path');
const http=require('node:http');
const assert=require('node:assert/strict');
const PDFLib=require('pdf-lib');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'../dist');

(async()=>{
  const server=http.createServer((req,res)=>{
    const name=new URL(req.url,'http://localhost').pathname;
    const file=path.resolve(root,'.'+(name==='/'?'/index.html':name));
    if(!file.startsWith(root+path.sep)||!fs.existsSync(file)){res.writeHead(404);res.end();return;}
    res.setHeader('Content-Type',file.endsWith('.mjs')?'text/javascript':file.endsWith('.html')?'text/html':'application/octet-stream');
    res.end(fs.readFileSync(file));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  let browser;
  try{
    browser=await chromium.launch({channel:'chrome',headless:true});
    const page=await browser.newPage({viewport:{width:1440,height:900}}),errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.goto('http://127.0.0.1:'+server.address().port);
    const doc=await PDFLib.PDFDocument.create();
    for(let i=0;i<4;i++)doc.addPage([320,180]).drawRectangle({x:20,y:20,width:50+i,height:40});
    await page.locator('#files').setInputFiles({name:'slides.pdf',mimeType:'application/pdf',buffer:Buffer.from(await doc.save())});
    await page.waitForFunction(()=>!busy);
    await page.locator('.swiss-choices button[data-value="4"]').first().click();
    await page.locator('.swiss-orientation button[data-value="landscape"]').click();
    await page.locator('.swiss-page-number button[data-value="outside"]').click();
    await page.locator('#build').click();
    await page.waitForFunction(()=>!busy&&preparedForAdjustment);
    assert.equal(await page.locator('.source-page-number:not([hidden])').count(),4);
    assert.equal(await page.locator('.source-clip .source-page-number:not([hidden])').count(),0);
    await page.screenshot({path:path.join(__dirname,'page-number-outside-review.png')});
    const outsidePdf=await page.locator('#downloads a.primary').getAttribute('href');
    await page.locator('.swiss-page-number button[data-value="inside"]').click();
    assert.match(await page.locator('#build span').textContent(),/更新打印稿/);
    assert.equal(await page.locator('.source-clip .source-page-number:not([hidden])').count(),0,'old preview stays until update');
    await page.locator('#build').click();
    await page.waitForFunction(()=>!busy&&appliedPageNumberMode==='inside');
    assert.equal(await page.locator('.source-clip .source-page-number:not([hidden])').count(),4);
    assert.equal(await page.locator('.paper-surface > .source-page-number:not([hidden])').count(),0);
    await page.screenshot({path:path.join(__dirname,'page-number-inside-review.png')});
    assert.notEqual(await page.locator('#downloads a.primary').getAttribute('href'),outsidePdf);
    assert.deepEqual(errors,[]);
    console.log('PASS: page-number control updates preview and download without clearing source pages');
  }finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
})().catch(error=>{console.error(error);process.exitCode=1;});
