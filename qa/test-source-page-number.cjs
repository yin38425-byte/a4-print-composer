const assert=require('node:assert/strict');
const {pathToFileURL}=require('node:url');
const PDFLib=require('pdf-lib');
const core=require('../src/layout-core.js');

async function source(name,count){
  const pdf=await PDFLib.PDFDocument.create();
  for(let i=0;i<count;i++)pdf.addPage([320,180]).drawRectangle({x:20,y:20,width:name==='first.pdf'?60:70,height:40});
  return {name,bytes:await pdf.save()};
}

(async()=>{
  const pdfjs=await import(pathToFileURL(require.resolve('pdfjs-dist/legacy/build/pdf.mjs')).href);
  pdfjs.GlobalWorkerOptions.workerSrc=pathToFileURL(require.resolve('pdfjs-dist/legacy/build/pdf.worker.mjs')).href;
  const inputs=[await source('first.pdf',2),await source('second.pdf',2)];
  async function labels(mode){
    const result=await core.arrange(PDFLib,inputs,4,{orientation:'landscape',pageNumberMode:mode});
    assert.deepEqual(result.manifest.map(row=>row.sourcePage),[1,2,1,2]);
    const task=pdfjs.getDocument({data:new Uint8Array(result.bytes),useWasm:false});
    const document=await task.promise,page=await document.getPage(1),items=(await page.getTextContent()).items;
    const found=items.filter(item=>/^[12]$/.test(item.str)).map(item=>({digit:item.str,y:item.transform[5]}));
    await task.destroy();
    return found;
  }
  const off=await labels('off'),inside=await labels('inside'),outside=await labels('outside');
  assert.equal(off.length,0);
  assert.deepEqual(inside.map(item=>item.digit),['1','2','1','2']);
  assert.deepEqual(outside.map(item=>item.digit),['1','2','1','2']);
  outside.forEach((item,index)=>assert(item.y<inside[index].y,'outside number must be below source page'));
  const reordered=await core.arrange(PDFLib,inputs,4,{orientation:'landscape',pageNumberMode:'outside',order:[4,1,3]});
  assert.deepEqual(reordered.manifest.map(row=>row.sourcePage),[2,1,1],'deletion and reordering must retain original page numbers');
  await assert.rejects(core.arrange(PDFLib,inputs,4,{pageNumberMode:'wrong'}),/页码选项无效/);
  console.log('PASS: original page numbers reset per file; off/inside/outside PDF labels and position');
})().catch(error=>{console.error(error);process.exitCode=1;});
