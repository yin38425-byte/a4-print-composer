// Early slides are a view of the source only. Never pass these bytes to
// prepareMixed, the draft store, the conversion cache or the export worker.
let earlySlides=null;
async function releaseSlideRenderer(state){
  const {task,worker}=state;
  state.task=null;state.worker=null;
  try{await task?.destroy();}catch{/* The preview may have been cancelled. */}
  finally{worker?.destroy();}
}
async function warmSlideRenderer(state){
  const renderer=await import('./assets/pdfjs/pdf.min.mjs');
  if(state!==earlySlides||state.rendering||state.worker)return;
  renderer.GlobalWorkerOptions.workerSrc=new URL('./assets/pdfjs/pdf.worker.min.mjs',location.href).href;
  const worker=state.worker=new renderer.PDFWorker();
  try{await worker.promise;}
  catch{
    if(state.worker===worker&&!state.rendering){
      state.worker=null;
      worker.destroy();
    }
  }
}
function dropSlidePreview(state=earlySlides){
  if(!state||state!==earlySlides)return;
  earlySlides=null;
  clearTimeout(state.timer);
  clearTimeout(state.warmTimer);
  state.controller.abort();
  void releaseSlideRenderer(state);
  state.panel?.remove();
  $('#empty').classList.remove('showing-early-slides');
}
function syncSlidePreview(){
  const state=earlySlides;
  if(!state)return;
  const {job,panel}=state;
  if(preparedForAdjustment||!inputs.includes(job.file)||officeJobs.get(job.file)!==job||
     job.state==='cancelled'||job.state==='failed'||(!panel&&job.state==='ready')){
    dropSlidePreview(state);return;
  }
  if(!panel)return;
  const waiting=visibleInputs().some(file=>['queued','running'].includes(inputTaskState(file)));
  state.message.textContent=waiting?'正在转换 · 只读预览':busy?'正在排版 · 只读预览':'只读预览 · 点击「生成打印稿」开始编辑';
}
function requestSlidePreview(job){
  if(preparedForAdjustment||earlySlides)return null;
  const id=crypto.randomUUID().replace(/-/g,'');
  const state=earlySlides={job,controller:new AbortController()};
  const poll=async()=>{
    if(state!==earlySlides||job.state!=='running')return;
    try{
      const start=performance.now();
      // A held preview request gives us time to start the renderer. Avoid
      // speculative workers on immediate replies from queued jobs and WPS.
      state.warmTimer=setTimeout(()=>{void warmSlideRenderer(state).catch(()=>{});},350);
      const response=await fetch('./slide-preview/'+id,{headers:{'X-Local-Token':'__SESSION_TOKEN__'},signal:state.controller.signal});
      clearTimeout(state.warmTimer);
      if(state!==earlySlides)return;
      if(response.status===204){
        // Renew a completed long poll quickly. A job still in the queue or
        // a converter without previews returns immediately and needs backoff.
        state.timer=setTimeout(poll,performance.now()-start>=7500?75:850);
        return;
      }
      if(!response.ok)throw Error('预览暂不可用');
      await showSlidePreview(state,new Uint8Array(await response.arrayBuffer()));
    }catch{dropSlidePreview(state);}
  };
  state.timer=setTimeout(poll,2000);
  return id;
}
async function showSlidePreview(state,data){
  state.rendering=true;
  const renderer=await import('./assets/pdfjs/pdf.min.mjs');
  if(state!==earlySlides)return;
  renderer.GlobalWorkerOptions.workerSrc=new URL('./assets/pdfjs/pdf.worker.min.mjs',location.href).href;
  const task=state.task=renderer.getDocument({data,worker:state.worker,isEvalSupported:false,stopAtErrors:true,useWasm:false,
    cMapUrl:new URL('./assets/pdfjs/cmaps/',location.href).href,cMapPacked:true,
    standardFontDataUrl:new URL('./assets/pdfjs/standard_fonts/',location.href).href});
  const doc=await task.promise;
  if(doc.numPages!==8)throw Error('预览页数不符');
  const panel=document.createElement('section');
  panel.className='early-slides';
  panel.setAttribute('aria-label','原稿只读预览');
  panel.innerHTML='<header><strong></strong><span role="status"></span></header><div></div>';
  const title=panel.querySelector('strong');
  title.textContent=state.job.file.name+' · 前 8 页';
  title.title=title.textContent;
  state.message=panel.querySelector('span');
  for(let i=1;i<=doc.numPages;i++){
    if(state!==earlySlides)return;
    const page=await doc.getPage(i);
    const original=page.getViewport({scale:1});
    const viewport=page.getViewport({scale:1000/Math.max(original.width,original.height)});
    const canvas=document.createElement('canvas');
    canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height);
    canvas.setAttribute('aria-label','原稿第 '+i+' 页');
    await page.render({canvasContext:canvas.getContext('2d'),viewport}).promise;
    page.cleanup();
    if(state!==earlySlides)return;
    panel.lastElementChild.append(canvas);
    if(i===1){
      state.panel=panel;
      $('#empty').before(panel);
      $('#empty').classList.add('showing-early-slides');
      syncSlidePreview();
    }
  }
  await releaseSlideRenderer(state);
}
