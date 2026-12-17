let printWorker=null,workerPending=null,workerDisabled=false,workerRequest=0;
const workerKeys=new WeakMap();
let nextWorkerKey=0,workerKnown=new Set();

function stopPrintWorker(reason='后台排版已重置',disable=false){
  const pending=workerPending;
  workerPending=null;workerKnown=new Set();
  printWorker?.terminate();printWorker=null;workerDisabled=disable;
  if(pending){clearTimeout(pending.timeout);pending.reject(Object.assign(new Error(reason),{workerTransport:true}));}
}
function startPrintWorker(){
  const worker=new Worker('./assets/print-worker.js');
  worker.onmessage=({data})=>{
    const pending=workerPending;
    if(worker!==printWorker||!pending||data.request!==pending.request)return;
    workerPending=null;clearTimeout(pending.timeout);workerKnown=pending.keys;
    if(data.error)pending.reject(new Error(data.error));else pending.resolve(data.result);
  };
  worker.onerror=event=>{event.preventDefault();if(worker===printWorker)stopPrintWorker('后台排版组件不可用',true);};
  worker.onmessageerror=()=>{if(worker===printWorker)stopPrintWorker('后台排版结果未能读取',true);};
  return worker;
}
function toWorkerKey(file){
  if(!workerKeys.has(file))workerKeys.set(file,++nextWorkerKey);
  return workerKeys.get(file);
}
function workerSource(key,file){
  return {key,file:{id:file.id,name:file.name,formatName:file.formatName,bytes:file.bytes,error:file.error,duplicateChecked:file.duplicateChecked}};
}
function warmPrintSource(file){
  if(typeof Worker!=='function'||workerDisabled||workerPending||!file.bytes||
     !/\.pdf$/i.test(file.formatName||file.name)||file.bytes.byteLength>100*1024*1024)return;
  try{
    const key=toWorkerKey(file);
    if(workerKnown.has(key))return;
    if(!printWorker)printWorker=startPrintWorker();
    // The worker stores the source synchronously before it starts parsing.
    // Its message queue preserves order even if the last conversion finishes now.
    printWorker.postMessage({warm:workerSource(key,file)});
    workerKnown.add(key);
  }catch{/* Normal generation will send the original bytes or use the main thread. */}
}
async function arrangeForPrint(prepared,perPage,options){
  if(typeof Worker!=='function'||workerDisabled)return InvoicePrototype.arrange(PDFLib,prepared,perPage,options);
  if(workerPending)throw Error('后台排版尚未结束，请重试。');
  try{
    if(!printWorker)printWorker=startPrintWorker();
  }catch{workerDisabled=true;return InvoicePrototype.arrange(PDFLib,prepared,perPage,options);}
  const keys=prepared.map(toWorkerKey),added=[];
  for(const [i,file] of prepared.entries()){
    const key=keys[i];
    if(!workerKnown.has(key))added.push(workerSource(key,file));
  }
  try{
    return await new Promise((resolve,reject)=>{
      const request=++workerRequest;
      const timeout=setTimeout(()=>stopPrintWorker('后台排版超时，请重试。',true),90000);
      workerPending={request,keys:new Set(keys),timeout,resolve,reject};
      try{printWorker.postMessage({request,keys,added,perPage,options});}
      catch{stopPrintWorker('无法发送后台排版任务',true);}
    });
  }catch(error){
    if(error.workerTransport&&workerDisabled)return InvoicePrototype.arrange(PDFLib,prepared,perPage,options);
    throw error;
  }
}
