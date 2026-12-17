const editExportQuietMs=80;
let nextEditRevision=0,queuedEdit=null,runningEdit=null,editExportTimer=null;

// A fresh prepared array is created on import, append, retry and draft restore.
// Keep only the last two complete PDFs for that exact set of source objects.
const recentPrints=new WeakMap();
const recentPrintLimit=16*1024*1024;
function rememberPrintExport(prepared,snapshot,result,blob){
  if(result.rejected.length||blob.size>recentPrintLimit)return;
  const key=JSON.stringify(snapshot);
  const previous=recentPrints.get(prepared)?.find(entry=>entry.key!==key);
  const recent=[{key,bytes:blob,manifest:structuredClone(result.manifest),rejected:[]}];
  if(previous&&previous.bytes.size+blob.size<=recentPrintLimit)recent.push(previous);
  recentPrints.set(prepared,recent);
}

function editExportPending(){return !!(queuedEdit||runningEdit);}
function discardQueuedEdit(){
  nextEditRevision++;
  clearTimeout(editExportTimer);editExportTimer=null;
  queuedEdit?.resolve();queuedEdit=null;
  return runningEdit?.finished;
}
function scheduleEditExport(){
  const snapshot=editorState(),prepared=preparedForAdjustment;
  const segments=effectiveSegments(snapshot.order.length,snapshot.segments);
  clearTimeout(editExportTimer);
  queuedEdit?.resolve();
  let resolve;
  const finished=new Promise(done=>{resolve=done;});
  const key=JSON.stringify(snapshot);
  const cached=recentPrints.get(prepared)?.find(entry=>entry.key===key);
  queuedEdit={revision:++nextEditRevision,snapshot,segments,prepared,cached,notBefore:cached?0:performance.now()+editExportQuietMs,finished,resolve};
  syncAdjustmentControls();
  pumpEditExport();
  return finished;
}
function flushEditExport(){
  if(queuedEdit){queuedEdit.notBefore=0;pumpEditExport();}
  return queuedEdit?.finished||runningEdit?.finished;
}
function pumpEditExport(){
  if(runningEdit||!queuedEdit)return;
  clearTimeout(editExportTimer);
  const delay=queuedEdit.notBefore-performance.now();
  if(delay>0){editExportTimer=setTimeout(pumpEditExport,delay);return;}
  editExportTimer=null;
  const job=queuedEdit;
  queuedEdit=null;runningEdit=job;
  void runEditExport(job);
}
function isCurrentEdit(job){
  return job.revision===nextEditRevision&&job.prepared===preparedForAdjustment;
}
async function runEditExport(job){
  const {snapshot,prepared}=job;
  const {layout,orientation,pageNumbers}=snapshot.settings;
  try{
    const r=job.cached??(snapshot.order.length?await arrangeForPrint(prepared,layout,{
      scales:snapshot.scales,offsets:snapshot.offsets,angles:snapshot.angles,order:snapshot.order,
      segments:job.segments,orientation,
      layerOrder:snapshot.layers,includePreview:false,clampOffsets:false,
      pageNumberMode:pageNumbers,removedInputIds:new Set(snapshot.removedFiles)
    }):null);
    if(!isCurrentEdit(job))return;
    if(r?.bytes){
      const blob=renderPrintDownloads(r);
      adjustmentRows=r.manifest;
      rememberPrintExport(prepared,snapshot,r,blob);
    }else if(!snapshot.order.length)clearPrintDownloads();
    else throw Error('没有可生成的打印稿。');
    appliedState=snapshot;appliedLayout=layout;appliedOrientation=orientation;appliedPageNumberMode=pageNumbers;
  }catch(error){
    if(isCurrentEdit(job))status('更新失败，当前调整已保留：'+error.message,'error');
  }finally{
    if(runningEdit===job)runningEdit=null;
    job.resolve();
    pumpEditExport();
    syncAdjustmentControls();
  }
}
