const editExportQuietMs=80;
let nextEditRevision=0,queuedEdit=null,runningEdit=null,editExportTimer=null;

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
  queuedEdit={revision:++nextEditRevision,snapshot,segments,prepared,notBefore:performance.now()+editExportQuietMs,finished,resolve};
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
    const r=snapshot.order.length?await arrangeForPrint(prepared,layout,{
      scales:snapshot.scales,offsets:snapshot.offsets,angles:snapshot.angles,order:snapshot.order,
      segments:job.segments,orientation,
      layerOrder:snapshot.layers,includePreview:false,clampOffsets:false,
      pageNumberMode:pageNumbers,removedInputIds:new Set(snapshot.removedFiles)
    }):null;
    if(!isCurrentEdit(job))return;
    if(r?.bytes){
      renderPrintDownloads(r,prepared.filter(file=>!draftRemovedFiles.has(file.id)),snapshot);
      adjustmentRows=r.manifest;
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
