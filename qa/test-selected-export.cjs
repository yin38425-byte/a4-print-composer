const assert=require('node:assert/strict');
const lib=require('pdf-lib');
const core=require('../src/layout-core.js');

async function containsText(bytes,text){
  const doc=await lib.PDFDocument.load(bytes);
  const hex=Buffer.from(text).toString('hex').toUpperCase();
  return doc.context.enumerateIndirectObjects().some(([,obj])=>
    obj instanceof lib.PDFRawStream && Buffer.from(lib.decodePDFRawStream(obj).decode()).toString('latin1').includes(hex));
}

(async()=>{
  const doc=await lib.PDFDocument.create();
  const deleted=doc.addPage([400,300]);deleted.drawText('DELETED_PAGE_QA');
  const retained=doc.addPage([400,300]);retained.drawText('RETAINED_PAGE_QA');retained.setRotation(lib.degrees(90));
  doc.addPage([400,300]);
  const annotation=doc.context.obj({Type:'Annot',Subtype:'Link',Rect:[0,0,50,50],Dest:[deleted.ref,'Fit']});
  retained.node.addAnnot(doc.context.register(annotation));
  const donor=await lib.PDFDocument.create();donor.addPage([400,300]).drawText('DELETED_SHARED_ARTWORK_QA');
  const [artwork]=await doc.embedPdf(donor,[0]);deleted.drawPage(artwork);
  retained.node.setXObject(lib.PDFName.of('UnusedDeletedArtwork'),artwork.ref);
  const input={name:'original.pdf',bytes:await doc.save(),duplicateChecked:true};
  const whole=await core.arrange(lib,[input],2,{order:[3,2,1],angles:{1:90},pageNumberMode:'inside',includePreview:true});
  const printed=await lib.PDFDocument.load(whole.bytes),preview=await lib.PDFDocument.load(whole.previewBytes);
  assert.equal(printed.getPageCount(),2);
  assert.deepEqual(whole.manifest.map(row=>row.sourcePage),[3,2,1]);
  assert.deepEqual(preview.getPages().map(page=>[page.getWidth(),page.getHeight()]),[[400,300],[300,400],[400,300]]);
  assert.equal(preview.context.enumerateIndirectObjects().filter(([,x])=>x instanceof lib.PDFPageLeaf).length,3);
  assert.equal(await containsText(whole.previewBytes,'DELETED_PAGE_QA'),true);
  assert.equal(await containsText(whole.previewBytes,'RETAINED_PAGE_QA'),true);
  const result=await core.arrange(lib,[input],2,{order:[2,3],layerOrder:[1,2,3],includePreview:true});
  assert.deepEqual(result.manifest.map(({sourcePage,width,height})=>[sourcePage,width,height]),[[2,300,400],[3,400,300]]);
  assert.equal(await containsText(result.bytes,'RETAINED_PAGE_QA'),true);
  assert.equal(await containsText(result.bytes,'DELETED_PAGE_QA'),false);
  assert.equal(await containsText(result.bytes,'DELETED_SHARED_ARTWORK_QA'),false);
  assert.equal(await containsText(result.previewBytes,'DELETED_PAGE_QA'),true);
  const output=await lib.PDFDocument.load(result.bytes);
  assert.equal(output.getPageCount(),1);
  assert.equal(output.context.enumerateIndirectObjects().filter(([,x])=>x instanceof lib.PDFPageLeaf).length,1);
  console.log('PASS: export contains only retained page artwork, including rotated and blank pages; preview keeps undo source pages');
})().catch(e=>{console.error(e);process.exitCode=1;});
