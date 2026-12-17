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
  // Rebuild the same selection twice with different geometry. The drawing
  // commands can be shared, but every export owns its resource references.
  const other=await lib.PDFDocument.create();other.addPage([400,300]).drawText('OTHER_DOCUMENT_QA');
  const second={name:input.name,bytes:await other.save(),duplicateChecked:true};
  const combined=await core.arrange(lib,[input,second],4,{order:[4,2],angles:{2:90},pageNumberMode:'outside'});
  const edited=await core.arrange(lib,[input,second],2,{order:[2,4],scales:{2:125},pageNumberMode:'inside'});
  for(const {bytes} of [combined,edited]){
    assert.equal(await containsText(bytes,'RETAINED_PAGE_QA'),true);
    assert.equal(await containsText(bytes,'OTHER_DOCUMENT_QA'),true);
    assert.equal(await containsText(bytes,'DELETED_PAGE_QA'),false);
    assert.equal(await containsText(bytes,'DELETED_SHARED_ARTWORK_QA'),false);
    const loaded=await lib.PDFDocument.load(bytes);
    const forms=loaded.context.enumerateIndirectObjects().map(([,obj])=>obj)
      .filter(obj=>obj instanceof lib.PDFRawStream&&obj.dict.get(lib.PDFName.of('Subtype'))===lib.PDFName.of('Form'));
    assert.equal(forms.length,2);
    for(const form of forms){
      const fonts=form.dict.lookup(lib.PDFName.of('Resources'),lib.PDFDict).lookup(lib.PDFName.of('Font'),lib.PDFDict);
      assert.ok(fonts.entries().length);
      for(const [,ref] of fonts.entries())assert.ok(loaded.context.lookup(ref) instanceof lib.PDFDict);
    }
  }
  const undone=await core.arrange(lib,[input],2,{order:[1,2,3]});
  assert.equal(await containsText(undone.bytes,'DELETED_PAGE_QA'),true);
  assert.equal(await containsText(undone.bytes,'OTHER_DOCUMENT_QA'),false);

  // A tolerant reader can decode a stream with a damaged checksum.
  // Printing must repair it, and must also retain both parts of split content.
  const {deflateSync,inflateSync}=require('node:zlib');
  for(const split of [false,true]){
    const source=await lib.PDFDocument.create(),ctx=source.context;
    const page=source.addPage([200,100]);
    const data=deflateSync('q 10 20 30 40 re f '+(split?'':'Q'));
    if(!split)data[data.length-1]^=1;
    const first=ctx.register(ctx.stream(new Uint8Array(data),{Filter:'FlateDecode'}));
    const contents=split?ctx.obj([first,ctx.register(ctx.stream('50 60 10 10 re f Q'))]):first;
    page.node.set(lib.PDFName.of('Contents'),contents);
    const input={name:'drawing.pdf',bytes:await source.save(),duplicateChecked:true};
    const result=await core.arrange(lib,[input],2,{includePreview:true});
    for(const bytes of [result.bytes,result.previewBytes]){
      const output=await lib.PDFDocument.load(bytes);
      const form=output.context.enumerateIndirectObjects().map(([,o])=>o)
        .find(o=>o instanceof lib.PDFRawStream&&o.dict.get(lib.PDFName.of('Subtype'))===lib.PDFName.of('Form'));
      const art=inflateSync(form.getContents()).toString().replace(/\s+/g,' ').trim();
      assert.equal(art,split?'q 10 20 30 40 re f 50 60 10 10 re f Q':'q 10 20 30 40 re f Q');
    }
  }

  // Equal gradient stops may be reused. Keep the order and preserve
  // distinct colours, including those with an extra range or an indirect C1.
  {
    const source=await lib.PDFDocument.create(),ctx=source.context;
    const name=k=>lib.PDFName.of(k),dict=v=>ctx.register(ctx.obj(v));
    const stop=(v,extra={})=>dict({FunctionType:2,Domain:[0,1],N:1,C0:[0],C1:[v],...extra});
    const indirect=dict([.75]);
    const refs=[stop(.75),stop(.751),stop(.75),stop(.75,{Range:[0,.5]}),
      stop(.75,{C1:indirect}),stop(.75,{C1:indirect})];
    const fn=dict({FunctionType:3,Domain:[0,1],Functions:refs,Bounds:[.1,.2,.3,.4,.5],Encode:refs.flatMap(()=>[0,1])});
    const p=source.addPage([60,60]);
    p.node.set(name('Resources'),ctx.obj({Shading:{Shade:{ShadingType:2,ColorSpace:'DeviceGray',Coords:[0,0,60,60],Function:fn}}}));
    p.node.addContentStream(ctx.register(ctx.stream('/Shade sh')));
    const r=await core.arrange(lib,[{name:'shading.pdf',bytes:await source.save()}],2,{includePreview:true});
    for(const bytes of [r.bytes,r.previewBytes]){
      const {context:c}=await lib.PDFDocument.load(bytes);
      const stops=c.enumerateIndirectObjects().map(([,o])=>o).find(o=>o instanceof lib.PDFDict&&o.has(name('Functions'))).get(name('Functions')).asArray();
      assert.equal(stops.length,6);
      assert.equal(stops[0],stops[2]);
      assert.equal(new Set(stops).size,5);
      assert.deepEqual(stops.map(ref=>c.lookup(ref).lookup(name('C1')).get(0).asNumber()),[.75,.751,.75,.75,.75,.75]);
      assert.equal(c.lookup(stops[3]).get(name('Range')).get(1).asNumber(),.5);
    }
  }

  console.log('PASS: export contains only retained page artwork, including rotated and blank pages; preview keeps undo source pages');
})().catch(e=>{console.error(e);process.exitCode=1;});
