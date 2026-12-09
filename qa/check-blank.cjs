const assert=require('node:assert/strict');
const path=require('node:path');
const lib=require('pdf-lib');
const core=require('../src/layout-core.js');
(async()=>{
  const normal=await lib.PDFDocument.create();normal.addPage().drawText('KEEP THIS CONTENT');
  const blank=await lib.PDFDocument.create();blank.addPage();
  const result=await core.arrange(lib,[{name:'normal.pdf',bytes:await normal.save()},{name:'blank.pdf',bytes:await blank.save()}],2);
  assert.deepEqual(result.manifest.map(row=>row.file),['normal.pdf','blank.pdf']);
  assert.equal(result.rejected.length,0);
  assert.equal((await lib.PDFDocument.load(result.bytes)).getPageCount(),1);
  const onlyBlank=await core.arrange(lib,[{name:'blank.pdf',bytes:await blank.save()}],2);
  assert.equal(onlyBlank.manifest.length,1);assert.equal(onlyBlank.rejected.length,0);
  console.log('PASS: intentional PDF blank pages keep their original places in mixed and blank-only input.');
})().catch(e=>{console.error(e);process.exitCode=1;});
