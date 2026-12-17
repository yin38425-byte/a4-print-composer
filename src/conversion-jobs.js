const officeJobs=new WeakMap(),convertedByDigest=new Map();
// One ID per tab. The helper still closes PowerPoint after its normal idle timeout.
let presentationBatch;
const officeQueues={word:[],excel:[],ppt:[]},activeOffice=new Map();
const conversionCacheLimit=64*1024*1024;
const queuedCacheLookupLimit=2;
let conversionCacheBytes=0,queuedCacheLookups=0;

function officeType(file){
  const ext=file.name.split('.').pop().toLowerCase();
  const family=['doc','docx','rtf'].includes(ext)?'word':
    ['xls','xlsx'].includes(ext)?'excel':['ppt','pptx'].includes(ext)?'ppt':null;
  return {ext,family};
}
function inputTaskState(file){return officeJobs.get(file)?.state||'ready';}
function notifyOfficeJob(file){
  if(typeof paintConversionRow==='function')paintConversionRow(file);
}
function readConverted(key){
  const result=convertedByDigest.get(key);
  if(result){convertedByDigest.delete(key);convertedByDigest.set(key,result);}
  return result;
}
function prepareConvertedOffice(bytes,family){
  return family==='word'?trimWordTrailingBlankPages(bytes):{bytes,skipped:0};
}
async function lookupOfficeCache(job){
  const {file,ext,family,key,controller:{signal}}=job;
  const current=readConverted(key);
  if(current)return current;
  if(!/^[a-f0-9]{64}$/.test(file.digest))return null;
  let bytes;
  try{
    const response=await fetch('./conversion-cache/'+ext+'/'+file.digest,{headers:{'X-Local-Token':'__SESSION_TOKEN__'},signal});
    if(response.status===200)bytes=await response.arrayBuffer();
  }catch(error){if(signal.aborted)throw error;}
  signal.throwIfAborted();
  if(!bytes)return null;
  const prepared=await prepareConvertedOffice(bytes,family);
  signal.throwIfAborted();
  rememberConverted(key,prepared);
  return prepared;
}
async function convertOffice(job){
  const {file,ext,family,controller:{signal}}=job;
  const headers={'X-Local-Token':'__SESSION_TOKEN__','Content-Type':'application/octet-stream'};
  if(family==='ppt'){
    presentationBatch??=crypto.randomUUID().replace(/-/g,'');
    headers['X-Layout-Batch']=presentationBatch;
  }
  const body=file.bytes??await readDraftOriginal(file);
  signal.throwIfAborted();
  if(family==='ppt'&&typeof requestSlidePreview==='function'){
    const id=requestSlidePreview(job);
    if(id)headers['X-Layout-Preview']=id;
  }
  const response=await fetch('./convert/'+ext,{method:'POST',headers,body,signal});
  if(!response.ok)throw Error(await response.text());
  const bytes=await response.arrayBuffer();
  signal.throwIfAborted();
  return prepareConvertedOffice(bytes,family);
}
function rememberConverted(key,result){
  const previous=convertedByDigest.get(key);
  if(previous){convertedByDigest.delete(key);conversionCacheBytes-=previous.bytes.byteLength;}
  convertedByDigest.set(key,result);conversionCacheBytes+=result.bytes.byteLength;
  for(const [oldKey,old] of convertedByDigest){
    if(convertedByDigest.size<=12&&conversionCacheBytes<=conversionCacheLimit)break;
    convertedByDigest.delete(oldKey);conversionCacheBytes-=old.bytes.byteLength;
  }
}
function restoreOfficeResult(file,prepared){
  const {ext,family}=officeType(file);
  if(!family||!prepared.formatName||prepared.error)return;
  const key=ext+':'+file.digest;
  const value={bytes:prepared.bytes,skipped:prepared.skippedTrailingBlankPages||0};
  const job={state:'ready',value};
  job.promise=Promise.resolve(job);
  officeJobs.set(file,job);
  rememberConverted(key,value);
}
function finishOfficeJob(job,state,value){
  if(job.state==='cancelled')return;
  job.state=state;job.value=value;
  job.resolve(job);notifyOfficeJob(job.file);
}
async function runOfficeJob(job){
  try{
    let result=readConverted(job.key)||await (job.cacheLookup??=lookupOfficeCache(job));
    job.controller.signal.throwIfAborted();
    if(!result){
      result=await convertOffice(job);
      job.controller.signal.throwIfAborted();
      rememberConverted(job.key,result);
    }
    finishOfficeJob(job,'ready',result);
  }catch(error){finishOfficeJob(job,'failed',error instanceof Error?error.message:String(error));}
  finally{activeOffice.delete(job.family);pumpOfficeQueue(job.family);}
}
function pumpQueuedCacheLookups(){
  while(queuedCacheLookups<queuedCacheLookupLimit){
    const job=Object.values(officeQueues).flat().find(entry=>entry.state==='queued'&&!entry.cacheLookup);
    if(!job)return;
    queuedCacheLookups++;
    job.cacheLookup=lookupOfficeCache(job);
    void job.cacheLookup.then(result=>{
      if(result&&job.state==='queued')finishOfficeJob(job,'ready',result);
    },error=>{
      if(job.state==='queued')finishOfficeJob(job,'failed',error instanceof Error?error.message:String(error));
    }).finally(()=>{queuedCacheLookups--;pumpQueuedCacheLookups();});
  }
}
function pumpOfficeQueue(family){
  if(activeOffice.has(family))return;
  const queue=officeQueues[family];
  while(queue.length){
    const job=queue.shift();
    if(job.state!=='queued')continue;
    activeOffice.set(family,job);job.state='running';notifyOfficeJob(job.file);void runOfficeJob(job);return;
  }
}
function startOfficeJob(file,{retryFailed=false,retryCancelled=false}={}){
  const {ext,family}=officeType(file);
  if(!family)return null;
  const existing=officeJobs.get(file);
  if(existing&&!(existing.state==='failed'&&retryFailed)&&!(existing.state==='cancelled'&&retryCancelled))return existing;
  const job={file,ext,family,key:ext+':'+file.digest,state:'queued',value:null,cacheLookup:null,controller:new AbortController()};
  job.promise=new Promise(resolve=>{job.resolve=resolve;});
  officeJobs.set(file,job);officeQueues[family].push(job);
  notifyOfficeJob(file);pumpOfficeQueue(family);pumpQueuedCacheLookups();return job;
}
function cancelInputConversion(file){
  const job=officeJobs.get(file);
  if(!job||!['queued','running'].includes(job.state))return;
  job.state='cancelled';job.controller.abort();job.resolve(job);notifyOfficeJob(file);
}
function prefetchMixed(files){
  for(const file of files)startOfficeJob(file);
}
function prepareOfficeResult(file,job,readyOnly){
  if(job.state==='ready'){
    const converted=job.value;
    return {id:file.id,name:file.name,formatName:'converted.pdf',bytes:converted.bytes,skippedTrailingBlankPages:converted.skipped,duplicateChecked:file.duplicateChecked};
  }
  const deferred=readyOnly&&['queued','running'].includes(job.state);
  const reason=deferred?'仍在转换，完成后可更新打印稿':job.state==='cancelled'?'已取消，可单独重试':'转换失败：'+job.value;
  return {id:file.id,name:file.name,retryInput:file,deferred,error:reason};
}
async function prepareMixed(files,{quiet=false,readyOnly=false}={}){
  const jobs=files.map(file=>startOfficeJob(file,{retryFailed:!quiet&&!readyOnly}));
  const total=jobs.filter(Boolean).length;
  let completed=0;
  const report=()=>{if(total&&!quiet&&!readyOnly)uploadNotice('正在转换文件，请稍候','已完成 '+completed+' / '+total,'progress');};
  report();
  return Promise.all(files.map(async(file,i)=>{
    const job=jobs[i];
    if(job&&!readyOnly)await job.promise;
    const prepared=job?prepareOfficeResult(file,job,readyOnly):file;
    if(job){completed++;report();}
    // Use only the wait for other files. A ready-only build must return immediately.
    if(!quiet&&!readyOnly&&!prepared.error&&typeof warmPrintSource==='function'&&
       jobs.some(other=>other?.state==='queued'||other?.state==='running')){
      warmPrintSource(prepared);
    }
    return prepared;
  }));
}
