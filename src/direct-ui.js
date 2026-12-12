let preparedForAdjustment=null,adjustmentRows=[],sourceRows=[],draftScales={},draftOffsets={},draftAngles={},draftOrder=[],draftLayerOrder=[],appliedState=null,selectedSource=null,dragState=null,undoHistory=[];
let draftSegments=[];
let redoHistory=[];
let appliedLayout=null,appliedOrientation=null,appliedPageNumberMode=null,preparedInputCount=0;
let inputFileOrder=[],appliedFileOrder=[];
let draftRemovedFiles=new Set();
let downloadPending=false;
let latestManifestRows=null;
let multiPageMode=false,selectionAnchor=null;
const selectedPages=new Set();
function scaleValue(map,sequence){return map[sequence]??100;}
function scaleAxes(value){return typeof value==='number'?{x:value,y:value}:value;}
function defaultScale(value){const s=scaleAxes(value);return s.x===100&&s.y===100;}
function scaleText(value){const s=scaleAxes(value),format=n=>Number(n.toFixed(1));return s.x===s.y?format(s.x)+'%':'宽 '+format(s.x)+'% · 高 '+format(s.y)+'%';}
function editorSettings(){return {layout:Number($('#layout').value),orientation:$('#orientation').value,pageNumbers:$('#page-number-mode').value};}
function editorState(){return {scales:structuredClone(Object.fromEntries(Object.entries(draftScales).filter(([,v])=>!defaultScale(v)))),offsets:structuredClone(Object.fromEntries(Object.entries(draftOffsets).filter(([,p])=>p.x||p.y))),angles:structuredClone(Object.fromEntries(Object.entries(draftAngles).filter(([,v])=>v))),order:[...draftOrder],layers:[...draftLayerOrder],segments:structuredClone(draftSegments),removedFiles:[...draftRemovedFiles],...(inputFileOrder.length?{fileOrder:[...inputFileOrder]}:{}),settings:editorSettings()};}
function restoreEditorState(s){
  draftScales=structuredClone(s.scales);draftOffsets=structuredClone(s.offsets);draftAngles=structuredClone(s.angles||{});
  draftOrder=[...s.order];draftLayerOrder=[...(s.layers||s.order)];draftSegments=structuredClone(s.segments||[]);
  const removed=s.removedFiles||[],fileOrder=s.fileOrder||[];
  const filesChanged=JSON.stringify([...draftRemovedFiles])!==JSON.stringify(removed)||inputFileOrder.join()!==fileOrder.join();
  draftRemovedFiles=new Set(removed);
  inputFileOrder=[...fileOrder];
  if(s.settings){
    for(const [id,value] of [['layout',s.settings.layout],['orientation',s.settings.orientation],['page-number-mode',s.settings.pageNumbers]]){
      const field=$('#'+id);
      if(String(field.value)!==String(value)){field.value=String(value);field.dispatchEvent?.(new Event('change'));}
    }
  }
  if(typeof renderSegmentForm==='function')renderSegmentForm();
  if(filesChanged&&typeof show==='function')show(true);
}
function rowGeometry(row,pct=scaleValue(draftScales,row.sequence),offset=draftOffsets[row.sequence]){
  return InvoicePrototype.geometry(row.perPage||Number($('#layout').value),row.slot-1,row.width,row.height,pct,{orientation:row.orientation||$('#orientation').value,offset,clampOffset:false});
}
function changedState(a,b){return JSON.stringify(a)!==JSON.stringify(b);}
function resetAdjustment(){
  if(typeof discardQueuedEdit==='function')discardQueuedEdit();
  if(typeof stopPrintWorker==='function')stopPrintWorker();
  latestManifestRows=null;
  clearPageSelection();
  appliedFileOrder=[];
  preparedForAdjustment=null;adjustmentRows=[];sourceRows=[];draftScales={};draftOffsets={};draftAngles={};draftOrder=[];draftLayerOrder=[];appliedState=null;selectedSource=null;dragState=null;undoHistory=[];
  redoHistory=[];draftRemovedFiles=new Set();downloadPending=false;appliedLayout=null;appliedOrientation=null;appliedPageNumberMode=null;preparedInputCount=0;disposeDirectPreview();$('#adjustment').hidden=true;
}
function adjustmentPending(){return !!appliedState&&changedState(editorState(),appliedState);}
function fileListPending(){return !!preparedForAdjustment&&preparedInputCount!==inputs.length;}
function fileOrderPending(){return !!preparedForAdjustment&&inputFileOrder.join()!==appliedFileOrder.join();}
function layoutSettingsPending(ignoreFileOrder=false){return !!preparedForAdjustment&&((!ignoreFileOrder&&fileOrderPending())||fileListPending()||appliedLayout!==Number($('#layout').value)||appliedOrientation!==$('#orientation').value||appliedPageNumberMode!==$('#page-number-mode').value||(typeof segmentFormDirty!=='undefined'&&segmentFormDirty));}
function activeSourceRows(){return sourceRows.filter(row=>!draftRemovedFiles.has(row.inputId));}
function sourceAdjusted(id){const p=draftOffsets[id];return !defaultScale(scaleValue(draftScales,id))||!!(p&&(p.x||p.y))||!!draftAngles[id];}
function syncAdjustmentControls(){
  if(typeof syncSegmentControls==='function')syncSegmentControls();
  const pending=adjustmentPending(),settingsPending=layoutSettingsPending(),row=adjustmentRows.find(r=>r.sequence===selectedSource);
  const exporting=typeof editExportPending==='function'&&editExportPending();
  $('#build span').textContent=busy?'正在处理…':settingsPending?'更新打印稿':exporting?'正在更新打印稿…':'生成打印稿';
  $('#paper-editor').inert=settingsPending;
  $('#downloads').hidden=!$('#downloads').children.length;
  $('#downloads').style.visibility=busy||pending||settingsPending||exporting||!!dragState?'hidden':'';
  $('#direct-undo').disabled=busy||settingsPending||!!dragState||!undoHistory.length;
  $('#direct-redo').disabled=busy||settingsPending||!!dragState||!redoHistory.length;
  $('#direct-reset').disabled=busy||settingsPending||!!dragState||!row||!sourceAdjusted(selectedSource);
  $('#rotation-reset').disabled=busy||settingsPending||!!dragState||!row||!draftAngles[selectedSource];
  const activeRows=InvoicePrototype.orderByFile(activeSourceRows(),appliedFileOrder,row=>row.inputId);
  $('#direct-reset-all').disabled=busy||settingsPending||!!dragState||!(adjustmentRows.some(r=>sourceAdjusted(r.sequence))||draftOrder.length!==activeRows.length||draftOrder.some((id,i)=>id!==activeRows[i].sequence)||draftLayerOrder.some((id,i)=>id!==sourceRows[i].sequence));
  $('#direct-selected').textContent=row?row.file+' · 原第 '+row.sourcePage+' 页 · '+scaleText(scaleValue(draftScales,selectedSource))+' · '+(draftAngles[selectedSource]||0)+'°':'点击纸张上的内容';
  $('#direct-note').textContent=dragState?(dragState.kind==='resize'?'横拖改宽，竖拖改高；按住 Shift 保持当前比例，按 Esc 取消。':'拖动页面主体至目标页中央，松手交换；按住 Alt 只移动；按 Esc 取消。'):busy||exporting?'正在更新打印稿…':pending?'更新未完成，请点击“重试更新”。':'拖角自由调整宽高，对角固定；按住 Shift 等比例。拖页面可移动，拖到目标页中央后松手交换。';
  $('#direct-retry').hidden=!pending||busy||exporting||!!dragState;
  if(multiPageMode){
    const active=new Set(draftOrder);
    for(const sequence of selectedPages)if(!active.has(sequence))selectedPages.delete(sequence);
    if(!active.has(selectionAnchor))selectionAnchor=null;
    if(!draftOrder.length)clearPageSelection();
  }
  $('#direct-multi').disabled=busy||settingsPending||!!dragState||!draftOrder.length;
  $('#direct-multi').setAttribute('aria-pressed',String(multiPageMode));
  $('#direct-bulk-actions').hidden=!multiPageMode;
  $('#direct-bulk-delete').disabled=$('#direct-multi').disabled||!selectedPages.size;
  const count='已选 '+selectedPages.size+' 页';
  if($('#direct-bulk-count').textContent!==count)$('#direct-bulk-count').textContent=count;
  editorNodes.forEach((node,sequence)=>paintDirectSource(sequence));
  if(typeof syncConversionControls==='function')syncConversionControls();
  if(typeof queueDraftSave==='function'){paintDraft();queueDraftSave();}
}
function selectDirectSource(sequence){if(busy||dragState)return;selectedSource=sequence;syncAdjustmentControls();}
function clearPageSelection(){multiPageMode=false;selectionAnchor=null;selectedPages.clear();}
function enterMultiPageMode(){
  multiPageMode=true;
  if(draftOrder.includes(selectedSource)){
    selectionAnchor=selectedSource;
    selectedPages.add(selectedSource);
  }
  selectedSource=null;
}
function isMultiPageGesture(event){return multiPageMode||event.ctrlKey||event.metaKey||event.shiftKey;}
function selectPageInBatch(sequence,event){
  if(busy||dragState||layoutSettingsPending()||!draftOrder.includes(sequence))return;
  if(!multiPageMode)enterMultiPageMode();
  if(event.shiftKey&&selectionAnchor!==null){
    if(!event.ctrlKey&&!event.metaKey)selectedPages.clear();
    const first=draftOrder.indexOf(selectionAnchor),last=draftOrder.indexOf(sequence);
    for(const id of draftOrder.slice(Math.min(first,last),Math.max(first,last)+1))selectedPages.add(id);
  }else{
    if(selectedPages.has(sequence))selectedPages.delete(sequence);else selectedPages.add(sequence);
    selectionAnchor=sequence;
  }
  syncAdjustmentControls();
}
$('#direct-multi').onclick=()=>{
  if($('#direct-multi').disabled)return;
  if(multiPageMode)clearPageSelection();else enterMultiPageMode();
  syncAdjustmentControls();
};
$('#direct-bulk-delete').onclick=()=>deleteDirectPages(selectedPages);
function effectiveSegments(count,rules=draftSegments){
  if(count===sourceRows.length&&!draftRemovedFiles.size)return rules;
  return usableSegments(count,rules,Number($('#layout').value),$('#orientation').value);
}
function usableSegments(count,rules,layout,orientation){
  const active=[];
  for(const rule of rules){
    const plan=InvoicePrototype.pagePlan(count,layout,active,orientation);
    if(rule.fromSheet>(plan.at(-1)?.outputPage||0))break;
    active.push(rule);
  }
  return active;
}
function raiseSourceToFront(sequence){
  const index=draftLayerOrder.indexOf(sequence);if(index<0)return;
  draftLayerOrder.splice(index,1);draftLayerOrder.push(sequence);
}
function sheetLayerIds(sequence){
  const row=adjustmentRows.find(r=>r.sequence===sequence);
  return row?draftLayerOrder.filter(id=>adjustmentRows.some(r=>r.sequence===id&&r.outputPage===row.outputPage)):[];
}
function changeLayer(sequence,action){
  if(busy||dragState||layoutSettingsPending())return;
  const siblings=sheetLayerIds(sequence),position=siblings.indexOf(sequence);
  if(position<0)return;
  const target=action==='forward'?siblings[position+1]:action==='backward'?siblings[position-1]:null;
  if((action==='forward'||action==='backward')&&!target)return;
  if(action==='front'&&position===siblings.length-1||action==='back'&&position===0)return;
  const before=editorState(),at=draftLayerOrder.indexOf(sequence);
  if(target){const other=draftLayerOrder.indexOf(target);[draftLayerOrder[at],draftLayerOrder[other]]=[draftLayerOrder[other],draftLayerOrder[at]];}
  else {draftLayerOrder.splice(at,1);const anchor=draftLayerOrder.indexOf(action==='front'?siblings.at(-1):siblings[0]);draftLayerOrder.splice(anchor+(action==='front'?1:0),0,sequence);}
  editorNodes.forEach((_,id)=>paintDirectSource(id));return commitEditorChange(before);
}
function commitEditorChange(before,raise=false){
  if(raise&&selectedSource!==null)raiseSourceToFront(selectedSource);
  if(!changedState(before,editorState())){syncAdjustmentControls();return;}
  undoHistory.push(before);redoHistory=[];return updateAfterEdit();
}
function updateAfterEdit(){
  if(typeof scheduleEditExport==='function'&&!layoutSettingsPending())return scheduleEditExport();
  return generatePrint(true);
}
function keyboardResize(event,row,sx,sy){
  if(busy||dragState||!['ArrowUp','ArrowRight','ArrowDown','ArrowLeft','+','-'].includes(event.key))return;
  event.preventDefault();selectedSource=row.sequence;const before=editorState(),g=rowGeometry(row),start=scaleValue(draftScales,row.sequence),s=scaleAxes(start);
  const w=row.width*g.fit,h=row.height*g.fit,uniform=event.key==='+'||event.key==='-';
  const direction=event.key==='-'?-1:1;
  const dx=uniform?sx*w*s.x/100*.01*direction:event.key==='ArrowRight'?w/100:event.key==='ArrowLeft'?-w/100:0;
  const dy=uniform?sy*h*s.y/100*.01*direction:event.key==='ArrowDown'?h/100:event.key==='ArrowUp'?-h/100:0;
  draftScales[row.sequence]=DirectGeometry.resizeAxes(start,dx,dy,sx,sy,w,h,!!event.shiftKey||uniform);
  draftOffsets[row.sequence]=DirectGeometry.rotatedCornerOffset(g,start,draftScales[row.sequence],sx,sy,draftAngles[row.sequence]||0);paintDirectSource(row.sequence);commitEditorChange(before,true);
}
function keyboardMove(event,row){
  if(busy||dragState||!['ArrowUp','ArrowRight','ArrowDown','ArrowLeft'].includes(event.key))return;
  event.preventDefault();selectedSource=row.sequence;const before=editorState(),g=rowGeometry(row),step=event.shiftKey?10:1;
  draftOffsets[row.sequence]=DirectGeometry.moveOffset(g,event.key==='ArrowRight'?step:event.key==='ArrowLeft'?-step:0,event.key==='ArrowUp'?step:event.key==='ArrowDown'?-step:0);
  paintDirectSource(row.sequence);commitEditorChange(before,true);
}
function applyOrder(){
  const byId=new Map(sourceRows.map(r=>[r.sequence,r])),plan=InvoicePrototype.pagePlan(draftOrder.length,Number($('#layout').value),effectiveSegments(draftOrder.length),$('#orientation').value);
  adjustmentRows=draftOrder.map((id,i)=>({...byId.get(id),position:i+1,...plan[i]}));
  rebuildDirectPapers(adjustmentRows);
}
function removeInputFile(file){return removeInputFiles([file]);}
async function removeInputFiles(files){
  if(busy||dragState||!files.length)return;
  if(typeof cancelInputConversion==='function')for(const file of files)cancelInputConversion(file);
  if(!preparedForAdjustment){inputs=inputs.filter(file=>!files.includes(file));if(!inputs.length)inputFileOrder=[];show();return;}
  const before=editorState(),committed=new Set(inputs.slice(0,preparedInputCount));
  for(const file of files)if(committed.has(file))draftRemovedFiles.add(file.id);
  inputs=inputs.filter(file=>committed.has(file)||!files.includes(file));
  const retained=new Set(activeSourceRows().map(row=>row.sequence));
  draftOrder=draftOrder.filter(id=>retained.has(id));
  if(!retained.has(selectedSource))selectedSource=null;
  show(true);applyOrder();
  return commitEditorChange(before);
}
function deleteDirectSource(sequence){return deleteDirectPages(new Set([sequence]));}
async function deleteDirectPages(sequences){
  if(busy||dragState||layoutSettingsPending())return;
  const index=draftOrder.findIndex(id=>sequences.has(id));if(index<0)return;
  const before=editorState(),batch=multiPageMode;
  draftOrder=draftOrder.filter(id=>!sequences.has(id));
  clearPageSelection();
  selectedSource=draftOrder[Math.min(index,draftOrder.length-1)]??null;
  applyOrder();
  const target=editorNodes.get(selectedSource)?.clip;
  if(target)target.focus({preventScroll:true});
  else if(batch&&draftOrder.length)$('#direct-multi').focus({preventScroll:true});
  const result=await commitEditorChange(before);
  if(!draftOrder.length)$('#direct-undo').focus({preventScroll:true});
  return result;
}
function swapSources(a,b){
  if(a===b)return;const i=draftOrder.indexOf(a),j=draftOrder.indexOf(b);
  if(i<0||j<0)return;[draftOrder[i],draftOrder[j]]=[draftOrder[j],draftOrder[i]];applyOrder();
}
function keyboardSwap(event,row){
  if(busy||dragState||!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key))return;
  event.preventDefault();const i=draftOrder.indexOf(row.sequence),j=i+(['ArrowLeft','ArrowUp'].includes(event.key)?-1:1);
  if(j<0||j>=draftOrder.length)return;const before=editorState();selectedSource=row.sequence;swapSources(row.sequence,draftOrder[j]);commitEditorChange(before);
}
function restoreEditFromHistory(state){restoreEditorState(state);appliedFileOrder=[...inputFileOrder];applyOrder();return updateAfterEdit();}
$('#direct-undo').onclick=()=>{if(busy||dragState||!undoHistory.length)return;redoHistory.push(editorState());return restoreEditFromHistory(undoHistory.pop());};
$('#direct-redo').onclick=()=>{if(busy||dragState||!redoHistory.length)return;undoHistory.push(editorState());return restoreEditFromHistory(redoHistory.pop());};
$('#direct-reset').onclick=()=>{if(busy||dragState||selectedSource===null)return;const before=editorState();delete draftScales[selectedSource];delete draftOffsets[selectedSource];delete draftAngles[selectedSource];return commitEditorChange(before);};
$('#rotation-reset').onclick=()=>{if(busy||dragState||selectedSource===null)return;const before=editorState();delete draftAngles[selectedSource];return commitEditorChange(before);};
$('#direct-reset-all').onclick=()=>{if(busy||dragState)return;const before=editorState();draftScales={};draftOffsets={};draftAngles={};draftOrder=InvoicePrototype.orderByFile(activeSourceRows(),appliedFileOrder,row=>row.inputId).map(r=>r.sequence);draftLayerOrder=sourceRows.map(r=>r.sequence);applyOrder();return commitEditorChange(before);};
if(typeof window!=='undefined')window.addEventListener('keydown',event=>{
  if(!event.defaultPrevented&&event.key==='Escape'&&multiPageMode&&!dragState){
    event.preventDefault();clearPageSelection();syncAdjustmentControls();return;
  }
  if(event.defaultPrevented||event.isComposing||event.altKey||(!event.ctrlKey&&!event.metaKey)||event.target?.closest?.('input,textarea,select,[contenteditable]'))return;
  const key=event.key.toLowerCase(),button=key==='z'?(event.shiftKey?'#direct-redo':'#direct-undo'):key==='y'?'#direct-redo':null;
  if(button&&!$(button).disabled){event.preventDefault();$(button).click();}
});
if(typeof window!=='undefined')window.addEventListener('beforeunload',event=>{
  const saving=typeof draftNeedsLeaveWarning==='function'&&draftNeedsLeaveWarning();
  const stored=typeof draftStored==='function'&&draftStored();
  if(!saving&&(stored||!preparedForAdjustment||(!downloadPending&&!adjustmentPending()&&!layoutSettingsPending())))return;
  event.preventDefault();event.returnValue='';
});
$('#direct-retry').onclick=()=>updateAfterEdit();
$('#build').onclick=()=>generatePrint(!!preparedForAdjustment);
const onLayoutChange=$('#layout').onchange;
$('#layout').onchange=e=>{
  if(preparedForAdjustment){
    updateDiagram();
    $('#build span').textContent=layoutSettingsPending()?'更新打印稿':'生成打印稿';
    syncAdjustmentControls();
  }else onLayoutChange(e);
  sizePreview();
};
$('#orientation').onchange=$('#layout').onchange;
$('#page-number-mode').onchange=()=>{if(preparedForAdjustment)syncAdjustmentControls();};

function clearPrintDownloads(){
  urls.forEach(URL.revokeObjectURL);urls=[];$('#downloads').replaceChildren();$('#issues').replaceChildren();$('#manifest').replaceChildren();
  latestManifestRows=null;
  $('#manifest-details').hidden=true;
}
function renderOpenManifest(){
  if(latestManifestRows&&$('#manifest-details').open&&!$('#manifest').children.length)renderManifest(latestManifestRows);
}
$('#manifest-details').addEventListener?.('toggle',renderOpenManifest);
function renderPrintDownloads(r,prepared,snapshot){
  clearPrintDownloads();
  r.rejected.forEach(x=>{const li=document.createElement('li');li.textContent=x.file+'：'+x.reason;$('#issues').append(li);});
  const pages=Math.max(...r.manifest.map(x=>x.outputPage));
  const pdf=URL.createObjectURL(new Blob([r.bytes],{type:'application/pdf'}));urls.push(pdf);
  const blankPagesSkipped=prepared.filter(x=>x.skippedTrailingBlankPages).map(x=>({file:x.name,pages:x.skippedTrailingBlankPages}));
  const {layout:perPage,orientation,pageNumbers:pageNumberMode}=snapshot?.settings||editorSettings();
  const json=URL.createObjectURL(new Blob([JSON.stringify({paper:'A4',orientation,perPage,pageNumberMode,segments:snapshot?.segments||draftSegments,files:r.manifest,skipped:r.rejected,blankPagesSkipped},null,2)],{type:'application/json'}));urls.push(json);
  for(const [url,name,label,style]of [[pdf,'文档拼版_'+pages+'页.pdf','下载','primary'],[json,'文档拼版_处理清单.json','下载处理清单','secondary-link']]){
    const a=document.createElement('a');a.href=url;a.download=name;a.textContent=label;a.className=style;
    if(style==='primary')a.onclick=()=>{downloadPending=false;};
    $('#downloads').append(a);
  }
  downloadPending=true;
  latestManifestRows=r.manifest;$('#manifest-details').hidden=false;renderOpenManifest();return pages;
}
async function generatePrint(adjusting,retryFailed=false,readyOnly=false,reorderHistory=null){
  if(busy||dragState||(!adjusting&&!inputs.length)||(adjusting&&!preparedForAdjustment))return;
  const appending=adjusting&&fileListPending();
  const retryInputs=adjusting&&retryFailed?preparedForAdjustment.flatMap(file=>file.retryInput&&!draftRemovedFiles.has(file.id)&&(!readyOnly||inputTaskState(file.retryInput)==='ready')?[file.retryInput]:[]):[];
  const retrying=new Set(retryInputs.map(file=>file.id));
  const adding=appending||retryInputs.length>0;
  const reordered=adjusting&&fileOrderPending();
  const beforeReorder=reordered?(reorderHistory||editorState()):null;
  if(beforeReorder)beforeReorder.fileOrder=[...appliedFileOrder];
  const finishFileOrder=()=>{
    if(beforeReorder){undoHistory.push(beforeReorder);redoHistory=[];}
    appliedFileOrder=[...inputFileOrder];
  };
  const fitAfterGeneration=!adjusting||layoutSettingsPending(true);
  const previous=typeof discardQueuedEdit==='function'?discardQueuedEdit():null;
  if(!adjusting)clearOutput();setBusy(true);status(adjusting?'正在更新打印稿…':'正在本地排版…');
  if(!adjusting)uploadNotice('正在处理文档，请稍候','','progress');
  try{
    if(previous)await previous;
    // Previously accepted sources keep their indices, including deleted sources in undo history.
    const prepared=adding?[
      ...preparedForAdjustment.filter(file=>!file.retryInput||!retrying.has(file.id)),
      ...await prepareMixed([...retryInputs,...inputs.slice(preparedInputCount)],{readyOnly})
    ]:
      adjusting?preparedForAdjustment:await prepareMixed(inputs,{readyOnly});
    if(!adjusting||adding)uploadNotice('正在生成打印稿，请稍候','','progress');
    if(adjusting&&!draftOrder.length&&(!adding||prepared.every(file=>file.error||preparedForAdjustment.includes(file)))){
      clearPrintDownloads();
      finishFileOrder();
      adjustmentRows=[];rebuildDirectPapers([]);appliedState=editorState();
      appliedLayout=Number($('#layout').value);appliedOrientation=$('#orientation').value;appliedPageNumberMode=$('#page-number-mode').value;
      if(adding){preparedForAdjustment=prepared;preparedInputCount=inputs.length;}
      uploadIssues(prepared.filter(file=>file.error&&!draftRemovedFiles.has(file.id)).map(file=>({file:file.name,reason:file.error})));
      status('已完成','success');return;
    }
    // Pending files were already in this batch. A failed file explicitly retried
    // still goes at the end unless the user set a whole-file order.
    const failedIds=new Set(adding?preparedForAdjustment.filter(file=>file.retryInput&&!file.deferred).map(file=>file.id):[]);
    const defaultAppendOrder=adding?inputs.filter(file=>!failedIds.has(file.id)).map(file=>file.id):undefined;
    const options={
      scales:draftScales,offsets:draftOffsets,angles:draftAngles,
      order:adjusting?draftOrder:undefined,
      segments:adding?draftSegments:adjusting?effectiveSegments(draftOrder.length):draftSegments,
      orientation:$('#orientation').value,layerOrder:adjusting?draftLayerOrder:undefined,
      includePreview:!adjusting||adding,appendRemaining:adding?sourceRows.length+1:false,clampOffsets:false,
      fileOrder:!adjusting||reordered?inputFileOrder:undefined,
      appendFileOrder:adding&&inputFileOrder.length?inputFileOrder:defaultAppendOrder,
      pageNumberMode:$('#page-number-mode').value,removedInputIds:draftRemovedFiles
    };
    const layout=Number($('#layout').value);
    const r=typeof arrangeForPrint==='function'?await arrangeForPrint(prepared,layout,options):await InvoicePrototype.arrange(PDFLib,prepared,layout,options);
    if(!r.bytes){
      r.rejected.forEach(x=>{const li=document.createElement('li');li.textContent=x.file+'：'+x.reason;$('#issues').append(li);});
      uploadIssues(r.rejected);status('没有可排版文件，请检查提示','error');return;
    }
    if(adding){
      const oldSourceCount=sourceRows.length;
      const addedRows=r.manifest.filter(row=>row.sequence>oldSourceCount);
      const addedIds=addedRows.map(row=>row.sequence);
      await renderDirectPreview(r.previewBytes,r.manifest,()=>{
        sourceRows=[...sourceRows,...addedRows];
        draftOrder=r.manifest.map(row=>row.sequence);
        draftLayerOrder=[...draftLayerOrder,...addedIds];
        adjustmentRows=r.manifest;
        finishFileOrder();
        const sourceFiles=new Map(sourceRows.map(row=>[row.sequence,row.inputId]));
        for(const history of [undoHistory,redoHistory])for(const state of history){
          InvoicePrototype.insertAddedPages(state.order,addedIds,state.fileOrder?.length?state.fileOrder:defaultAppendOrder,id=>sourceFiles.get(id));
          state.layers.push(...addedIds);
        }
      });
    }else if(!adjusting){
      draftLayerOrder=r.manifest.map(row=>row.sequence);
      await renderDirectPreview(r.previewBytes,r.manifest);
    }
    if(!adding)finishFileOrder();
    renderPrintDownloads(r,prepared.filter(file=>!draftRemovedFiles.has(file.id)));
    preparedForAdjustment=prepared;preparedInputCount=inputs.length;
    adjustmentRows=r.manifest;draftOrder=r.manifest.map(row=>row.sequence);
    if(!adjusting)sourceRows=[...r.manifest];
    if(reordered&&!adding)rebuildDirectPapers(adjustmentRows);
    appliedState=editorState();
    appliedLayout=Number($('#layout').value);appliedOrientation=$('#orientation').value;appliedPageNumberMode=$('#page-number-mode').value;
    editorNodes.forEach((_,sequence)=>paintDirectSource(sequence));
    $('#adjustment').hidden=false;$('#preview').hidden=true;$('#empty').hidden=true;
    if(fitAfterGeneration)fitPreviewPage();
    if(!adjusting||adding){
      const deferredIds=new Set(prepared.filter(file=>file.deferred).map(file=>file.id));
      uploadIssues(r.rejected.filter(file=>!deferredIds.has(file.inputId)));
    }
    status('已完成','success');
  }catch(e){
    if(!adjusting){disposeDirectPreview();$('#empty').hidden=false;uploadNotice('未完成文档处理',e.message);}
    status((adjusting?'更新失败，当前调整已保留：':'未生成可编辑预览：')+e.message,'error');
  }finally{setBusy(false);}
}
