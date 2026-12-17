const draftHeader={'X-Local-Token':'__SESSION_TOKEN__'};
const draftLine=document.createElement('div');
draftLine.className='sample-line draft-line';
draftLine.hidden=true;
draftLine.innerHTML='<span role="status"></span><button type="button" class="text-button">恢复草稿</button><button type="button" class="text-button">删除草稿</button>';
$('#upload-notice').after(draftLine);
const [draftLabel,draftRestore,draftDelete]=draftLine.children;
let draftEnabled=false,draftOffer=null,draftRevision='none',draftKnown=new Set(),draftFingerprint=null;
let draftDirty=false,draftInFlight=false,draftTimer=null,draftFault='';
const draftDigests=new WeakMap();
const draftOriginalLoads=new WeakMap();

async function draftRequest(path='',options={}){
  const response=await fetch('./draft'+path,{...options,headers:{...draftHeader,...options.headers}});
  if(!response.ok)throw Error(await response.text()||'草稿暂不可用');
  return response;
}
function paintDraft(){
  const message=draftEnabled&&inputs.length?draftFault:'';
  draftLabel.textContent=message;
  draftLine.hidden=!message;
  draftRestore.hidden=!draftOffer;
  draftDelete.hidden=!draftOffer;
  draftRestore.disabled=busy||draftInFlight||inputs.length>0;
  draftDelete.disabled=busy||draftInFlight;
}
function queueDraftSave(){
  if(!draftEnabled||draftOffer||busy||dragState||(!inputs.length&&draftRevision==='none'))return;
  draftDirty=true;
  clearTimeout(draftTimer);
  draftTimer=setTimeout(saveLocalDraft,450);
}
async function draftDigest(bytes){
  if(!draftDigests.has(bytes))draftDigests.set(bytes,crypto.subtle.digest('SHA-256',bytes).then(hash=>
    Array.from(new Uint8Array(hash),value=>value.toString(16).padStart(2,'0')).join('')));
  return draftDigests.get(bytes);
}
function captureDraft(){
  return {files:inputs.slice(),prepared:preparedForAdjustment?.slice()||null,preparedInputCount,
    sources:sourceRows.slice(),state:editorState(),applied:appliedState,
    segmentFields:[...document.querySelectorAll('.segment-rule')].map(row=>({
      fromSheet:row.querySelector('.segment-from').value,
      perPage:Number(row.querySelector('.segment-count').dataset.value),
      orientation:row.querySelector('.segment-orientation').dataset.value
    }))};
}
async function describeDraft(snapshot){
  const blobs=new Map(),originals=new Map();
  const availableIds=new Set(snapshot.sources.map(row=>row.inputId));
  const files=snapshot.files.map(file=>{
    blobs.set(file.digest,file.bytes);originals.set(file.id,file);
    return {id:file.id,name:file.name,digest:file.digest,size:file.size};
  });
  const prepared=snapshot.prepared?await Promise.all(snapshot.prepared.map(async file=>{
    if(file.error)return {id:file.id,error:file.error,deferred:!!file.deferred};
    if(file.bytes===originals.get(file.id)?.bytes)return {id:file.id};
    if(!availableIds.has(file.id))return {id:file.id,error:'转换结果未排入，可重试转换'};
    const digest=await draftDigest(file.bytes);
    blobs.set(digest,file.bytes);
    return {id:file.id,digest,formatName:file.formatName,skipped:file.skippedTrailingBlankPages||0};
  })):null;
  const {preparedInputCount,sources,state,applied,segmentFields}=snapshot;
  return {blobs,document:{version:1,blobs:[...blobs.keys()].sort(),files,prepared,preparedInputCount,sources,state,applied,segmentFields}};
}
async function saveLocalDraft(){
  if(!draftDirty||!draftEnabled||draftOffer||draftInFlight||busy||dragState)return;
  draftDirty=false;draftInFlight=true;draftFault='';paintDraft();
  const headers={'X-Layout-Draft-Base':draftRevision};
  try{
    const snapshot=captureDraft();
    const {blobs,document}=await describeDraft(snapshot);
    const fingerprint=JSON.stringify(document);
    if(fingerprint===draftFingerprint)return;
    if(!document.files.length){
      if(draftRevision!=='none')await draftRequest('',{method:'DELETE',headers});
      draftRevision='none';draftKnown.clear();draftFingerprint=fingerprint;
      return;
    }
    for(const [digest,bytes] of blobs)if(!draftKnown.has(digest)){
      const body=bytes??await readDraftOriginal(snapshot.files.find(file=>file.digest===digest));
      await draftRequest('/blob/'+digest,{method:'PUT',body,headers:{'Content-Type':'application/octet-stream'}});
      draftKnown.add(digest);
    }
    const revision=crypto.randomUUID().replace(/-/g,'');
    await draftRequest('',{method:'PUT',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify({...document,revision})});
    draftRevision=revision;draftKnown=new Set(blobs.keys());draftFingerprint=fingerprint;
  }catch(error){
    draftKnown.clear();draftDirty=true;
    draftFault='草稿未保存：'+error.message;
    if(/另一窗口/.test(error.message))draftEnabled=false;
  }finally{
    draftInFlight=false;paintDraft();
    if(draftDirty&&!draftFault)queueDraftSave();
  }
}
function draftNeedsLeaveWarning(){return !!(draftOffer&&inputs.length)||(draftEnabled||!!draftFault)&&(draftDirty||draftInFlight);}
function draftStored(){return draftEnabled&&draftRevision!=='none'&&!draftOffer&&!draftNeedsLeaveWarning();}

function validateDraft(document){
  const digest=/^[a-f0-9]{64}$/;
  if(document.version!==1||!/^[a-f0-9]{32}$/.test(document.revision)||!Array.isArray(document.files)||!document.files.length||document.files.length>100||
    !Array.isArray(document.blobs)||!Array.isArray(document.sources)||!document.state||!Array.isArray(document.segmentFields)||
    (document.prepared!==null&&!Array.isArray(document.prepared)))throw Error('草稿记录不完整');
  const known=new Set(document.blobs);
  if(document.files.some(file=>!Number.isSafeInteger(file.id)||file.id<1||typeof file.name!=='string'||!digest.test(file.digest)||!known.has(file.digest)||!Number.isSafeInteger(file.size)||file.size<1||file.size>100*1024*1024)||
    new Set(document.files.map(file=>file.id)).size!==document.files.length||document.files.reduce((sum,file)=>sum+file.size,0)>512*1024*1024)throw Error('草稿文件记录无效');
  if(document.prepared?.some(file=>!document.files.some(input=>input.id===file.id)||(file.digest&&(!digest.test(file.digest)||!known.has(file.digest)))))throw Error('草稿排版来源无效');
  return document;
}
async function loadDraftBlob(digest,size){
  const response=await draftRequest('/blob/'+digest),bytes=await response.arrayBuffer();
  if((size!==undefined&&bytes.byteLength!==size)||await draftDigest(bytes)!==digest)throw Error('草稿文件校验失败');
  return bytes;
}
function readDraftOriginal(file){
  if(file.bytes)return Promise.resolve(file.bytes);
  if(!draftOriginalLoads.has(file))draftOriginalLoads.set(file,loadDraftBlob(file.digest,file.size).then(bytes=>{
    file.bytes=bytes;
    return bytes;
  }).finally(()=>draftOriginalLoads.delete(file)));
  return draftOriginalLoads.get(file);
}
async function restoreLocalDraft(){
  if(!draftOffer||busy||inputs.length||draftInFlight)return;
  const document=draftOffer;
  draftInFlight=true;draftFault='';setBusy(true);paintDraft();
  try{
    uploadNotice('正在恢复草稿','','progress');
    const sources=new Map(),files=[];
    const convertedIds=new Set(document.prepared?.filter(item=>item.digest&&!item.error).map(item=>item.id));
    for(const file of document.files){
      // Restoring the print layout only needs the prepared PDF for converted Office files.
      if(!convertedIds.has(file.id)&&!sources.has(file.digest))sources.set(file.digest,await loadDraftBlob(file.digest,file.size));
      files.push({...file,bytes:sources.get(file.digest)??null,duplicateChecked:true});
    }
    let prepared=null,result=null,rendered=document.state;
    if(document.prepared){
      prepared=[];
      for(const item of document.prepared){
        const file=files.find(input=>input.id===item.id);
        if(item.error){prepared.push({id:file.id,name:file.name,error:item.error,deferred:item.deferred,retryInput:file});continue;}
        if(!item.digest){prepared.push(file);continue;}
        if(!sources.has(item.digest))sources.set(item.digest,await loadDraftBlob(item.digest));
        prepared.push({id:file.id,name:file.name,formatName:item.formatName,bytes:sources.get(item.digest),duplicateChecked:true,skippedTrailingBlankPages:item.skipped});
      }
      rendered={...document.state,fileOrder:document.applied?.fileOrder||[],settings:document.applied?.settings||document.state.settings};
      const {layout,orientation,pageNumbers}=rendered.settings;
      const segments=usableSegments(rendered.order.length,rendered.segments,layout,orientation);
      result=await arrangeForPrint(prepared,layout,{order:rendered.order,scales:rendered.scales,offsets:rendered.offsets,angles:rendered.angles,
        layerOrder:rendered.layers,segments,orientation,pageNumberMode:pageNumbers,clampOffsets:false,includePreview:true,removedInputIds:new Set(rendered.removedFiles)});
      if(!result.previewBytes||result.manifest.length!==rendered.order.length)throw Error('草稿页数与原文件不一致');
    }
    clearOutput();
    inputs=files;nextInputId=Math.max(...inputs.map(file=>file.id))+1;
    preparedForAdjustment=prepared;preparedInputCount=document.preparedInputCount;
    sourceRows=document.sources;adjustmentRows=result?.manifest||[];
    restoreEditorState(rendered);
    if(prepared){
      appliedFileOrder=[...inputFileOrder];
      await renderDirectPreview(result.previewBytes,adjustmentRows);
      const blob=result.bytes&&renderPrintDownloads(result);
      appliedState=editorState();
      if(blob)rememberPrintExport(prepared,appliedState,result,blob);
      appliedLayout=rendered.settings.layout;appliedOrientation=rendered.settings.orientation;appliedPageNumberMode=rendered.settings.pageNumbers;
      $('#adjustment').hidden=false;fitPreviewPage();
    }
    if(prepared){
      const filesById=new Map(files.map(file=>[file.id,file]));
      for(const item of prepared)restoreOfficeResult(filesById.get(item.id),item);
    }
    restoreEditorState(document.state);
    $('#segment-rules').replaceChildren();
    for(const rule of document.segmentFields)appendSegmentRule(rule);
    markSegmentPending();syncSegmentBadge();show(true);
    draftOffer=null;draftDirty=false;
    prefetchMixed(prepared?inputs.slice(preparedInputCount):inputs);
    uploadNotice('草稿已恢复','','success');
  }catch(error){
    inputs=[];show();
    draftFault='草稿恢复失败：'+error.message;
  }finally{draftInFlight=false;setBusy(false);paintDraft();}
}

draftRestore.onclick=restoreLocalDraft;
draftDelete.onclick=async()=>{
  if(!draftOffer||busy||draftInFlight)return;
  draftInFlight=true;paintDraft();
  try{
    await draftRequest('',{method:'DELETE',headers:{'X-Layout-Draft-Base':draftRevision}});
    draftOffer=null;draftRevision='none';draftKnown.clear();draftFault='';draftFingerprint=null;
    queueDraftSave();
  }catch(error){draftFault='草稿删除失败：'+error.message;}
  finally{draftInFlight=false;paintDraft();}
};
for(const id of ['layout','orientation','page-number-mode'])$('#'+id).addEventListener('change',queueDraftSave);
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden')void saveLocalDraft();});
if('__LOCAL_DRAFT_AVAILABLE__'==='1')void (async()=>{
  try{
    const response=await draftRequest();
    if(response.status===200){
      draftOffer=validateDraft(await response.json());
      draftRevision=draftOffer.revision;draftKnown=new Set(draftOffer.blobs);
      const {revision,...snapshot}=draftOffer;
      draftFingerprint=JSON.stringify(snapshot);
    }
    draftEnabled=true;paintDraft();queueDraftSave();
  }catch(error){draftFault='无法读取草稿：'+error.message;paintDraft();}
})();
