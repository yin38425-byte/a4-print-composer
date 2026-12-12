// Presentation adapter: keep the existing import, editor, and export elements alive.
const conversionRows=new WeakMap();
const readyFirstButton=document.createElement('button');
readyFirstButton.type='button';
readyFirstButton.className='text-button build-ready';
readyFirstButton.textContent='先排已就绪文件';
readyFirstButton.hidden=true;
readyFirstButton.onclick=()=>generateWithSegmentForm({readyOnly:true});
$('#build').after(readyFirstButton);

function attachConversionRow(li,file){
  if(!officeType(file).family)return;
  const wrap=document.createElement('span'),label=document.createElement('span'),action=document.createElement('button');
  wrap.className='file-task';
  label.className='file-task-state';label.setAttribute('role','status');
  action.className='text-button file-task-action';action.type='button';
  wrap.append(label,action);li.append(wrap);
  conversionRows.set(file,{label,action});
  paintConversionRow(file);
}
function syncConversionControls(){
  if(typeof syncSlidePreview==='function')syncSlidePreview();
  const retries=new Set(preparedForAdjustment?.filter(item=>item.retryInput).map(item=>item.retryInput));
  const pending=new Set(inputs.slice(preparedInputCount));
  const candidates=visibleInputs().filter(file=>pending.has(file)||retries.has(file));
  const waiting=candidates.some(file=>['queued','running'].includes(inputTaskState(file)));
  const ready=candidates.some(file=>inputTaskState(file)==='ready');
  readyFirstButton.hidden=busy||!waiting||!ready;
  if(candidates.some(file=>retries.has(file)&&inputTaskState(file)==='ready')&&!busy)
    $('#build span').textContent='更新打印稿';
  syncSourceJump();
}

const sourceJump=document.createElement('div');
sourceJump.className='source-jump';
sourceJump.innerHTML='<button type="button" class="tool-button" aria-expanded="false">定位原页</button><form class="source-jump-form" hidden><label>文件<select name="inputId" required></select></label><label>原页码<input name="page" type="number" min="1" step="1" required></label><button type="submit" class="text-button">定位</button><span role="status"></span></form>';
const sourceJumpToggle=sourceJump.querySelector('button'),sourceJumpForm=sourceJump.querySelector('form');
const sourceJumpFile=sourceJumpForm.elements.inputId,sourceJumpPage=sourceJumpForm.elements.page;
const sourceJumpStatus=sourceJumpForm.querySelector('[role="status"]');
$('#view-fit').after(sourceJump);
const narrowPreviewJump=document.createElement('button');
narrowPreviewJump.type='button';narrowPreviewJump.className='text-button narrow-preview-jump';
narrowPreviewJump.textContent='查看打印稿';narrowPreviewJump.hidden=true;
readyFirstButton.after(narrowPreviewJump);
function syncSourceJump(){
  const available=!!preparedForAdjustment&&adjustmentRows.length>0&&!busy&&!layoutSettingsPending();
  narrowPreviewJump.hidden=!available;
  sourceJump.hidden=!available;
  if(!available)closeSourceJump();
}
function closeSourceJump(restoreFocus=false){
  if(sourceJumpForm.hidden)return;
  sourceJumpForm.hidden=true;sourceJumpToggle.setAttribute('aria-expanded','false');
  if(restoreFocus)sourceJumpToggle.focus();
}
sourceJumpToggle.onclick=()=>{
  if(!sourceJumpForm.hidden){closeSourceJump();return;}
  const selected=adjustmentRows.find(row=>row.sequence===selectedSource),files=new Map();
  for(const row of activeSourceRows())if(!files.has(row.inputId))files.set(row.inputId,row.file);
  const names=new Map();for(const name of files.values())names.set(name,(names.get(name)||0)+1);
  sourceJumpFile.replaceChildren(...[...files].map(([id,name],i)=>new Option(names.get(name)>1?name+' · 第 '+(i+1)+' 份':name,String(id))));
  if(selected)sourceJumpFile.value=String(selected.inputId);
  sourceJumpPage.value=String(selected?.sourcePage||1);
  sourceJumpStatus.textContent='';sourceJumpForm.hidden=false;sourceJumpToggle.setAttribute('aria-expanded','true');
  sourceJumpPage.focus();sourceJumpPage.select();
};
sourceJumpFile.onchange=()=>{sourceJumpPage.value='1';sourceJumpStatus.textContent='';};
sourceJumpForm.onsubmit=event=>{
  event.preventDefault();
  const id=Number(sourceJumpFile.value),originalPage=Number(sourceJumpPage.value);
  const row=adjustmentRows.find(item=>item.inputId===id&&item.sourcePage===originalPage);
  if(!row){
    sourceJumpStatus.textContent=activeSourceRows().some(item=>item.inputId===id&&item.sourcePage===originalPage)?'这页已从打印稿移除。':'这个文件没有此原页码。';
    return;
  }
  const record=paperRecords.get(row.outputPage);
  if(!record)return;
  closeSourceJump();mountPaper(record);
  record.paper.scrollIntoView({block:'center',inline:'nearest'});
  selectDirectSource(row.sequence);editorNodes.get(row.sequence)?.clip.focus({preventScroll:true});
};
document.addEventListener('pointerdown',event=>{if(!sourceJump.contains(event.target))closeSourceJump();});
document.addEventListener('keydown',event=>{if(event.key==='Escape'&&!sourceJumpForm.hidden){event.preventDefault();closeSourceJump(true);}},true);
narrowPreviewJump.onclick=()=>{
  const target=document.querySelector('.editable-paper');if(!target)return;
  target.scrollIntoView({block:'start',inline:'nearest'});
  target.tabIndex=-1;target.focus({preventScroll:true});
};
function paintConversionRow(file){
  const row=conversionRows.get(file);
  if(row){
    const job=officeJobs.get(file),state=job?.state||'queued';
    const active=state==='queued'||state==='running';
    row.label.textContent={queued:'排队中',running:'转换中',ready:'已就绪',failed:'转换失败',cancelled:'已取消'}[state];
    row.label.title=state==='failed'?job.value:'';
    row.action.hidden=state==='ready';
    row.action.textContent=active?'取消':'重试';
    row.action.setAttribute('aria-label',row.action.textContent+' '+file.name);
    row.action.onclick=()=>{if(active)cancelInputConversion(file);else if(!busy)startOfficeJob(file,{retryFailed:true,retryCancelled:true});};
  }
  syncConversionControls();
}

function swissChoices(selectId,options,className=''){
  const select=document.getElementById(selectId),field=select.closest('.field');
  select.classList.add('swiss-select-source');
  select.setAttribute('aria-hidden','true');
  select.tabIndex=-1;
  const group=document.createElement('div');
  group.className='swiss-choices '+className;
  group.setAttribute('role','group');
  group.setAttribute('aria-label',field.querySelector('label').textContent);
  const buttons=options.map(([value,text])=>{
    const button=document.createElement('button');
    button.type='button';button.dataset.value=value;button.textContent=text;
    button.onclick=()=>{
      if(button.disabled)return;
      select.value=value;
      select.dispatchEvent(new Event('change',{bubbles:true}));
      sync();
    };
    group.append(button);return button;
  });
  function sync(){
    for(const button of buttons){
      button.setAttribute('aria-pressed',String(button.dataset.value===select.value));
      button.disabled=select.disabled;
    }
  }
  select.addEventListener('change',sync);
  new MutationObserver(sync).observe(select,{attributes:true,attributeFilter:['disabled']});
  field.append(group);sync();
}
swissChoices('layout',[[2,'2 页'],[4,'4 页'],[6,'6 页'],[8,'8 页']]);
swissChoices('orientation',[['portrait','纵向'],['landscape','横向']],'swiss-orientation');
swissChoices('page-number-mode',[['off','不显示'],['inside','页内'],['outside','页外']],'swiss-page-number');
document.getElementById('page-number-mode').closest('.field').after(document.querySelector('.segment-settings'));

const previewHead=document.querySelector('.preview-head');
const adjustmentToolbar=document.getElementById('adjustment');
const previewViewTools=adjustmentToolbar.querySelector('.view-tools');
previewHead.querySelector('#preview-title').remove();
document.querySelector('.preview-area').removeAttribute('aria-labelledby');
document.querySelector('.preview-area').setAttribute('aria-label','打印预览');
const previewActions=document.createElement('div');
previewActions.className='preview-head-actions';
previewHead.append(previewActions);
previewActions.append(document.getElementById('downloads'),document.getElementById('preview-expand'),document.getElementById('preview-close'));
function syncPreviewToolbar(){
  const generated=!adjustmentToolbar.hidden;
  previewHead.hidden=generated;
  (generated?previewViewTools:previewActions).append(document.getElementById('downloads'),document.getElementById('preview-expand'),document.getElementById('preview-close'));
}
new MutationObserver(syncPreviewToolbar).observe(adjustmentToolbar,{attributes:true,attributeFilter:['hidden']});
syncPreviewToolbar();
const manifestExport=document.createElement('div');
manifestExport.id='manifest-export';
document.getElementById('manifest-details').append(manifestExport);
const downloads=document.getElementById('downloads');
new MutationObserver(()=>{
  const secondary=downloads.querySelector('.secondary-link');
  if(secondary)manifestExport.replaceChildren(secondary);
  else if(!downloads.querySelector('.primary'))manifestExport.replaceChildren();
}).observe(downloads,{childList:true});

function showLocalLaunchNotice(){
  uploadNotice('请通过启动程序打开','当前直接打开了 index.html，浏览器无法加载 PDF 预览。请关闭此页，在同一文件夹双击「启动文档拼版.exe」，使用自动打开的网页。');
  document.getElementById('upload-notice-close').hidden=true;
}
if(location.protocol==='file:'){
  document.body.classList.add('needs-local-launch');
  document.getElementById('choose-label').textContent='请先启动本机程序';
  document.getElementById('files').disabled=true;
  document.getElementById('layout').disabled=true;
  document.getElementById('orientation').disabled=true;
  document.getElementById('page-number-mode').disabled=true;
  document.getElementById('segments-toggle').disabled=true;
  document.getElementById('build').disabled=true;
  const dropzone=document.getElementById('dropzone');
  dropzone.setAttribute('aria-disabled','true');
  for(const eventName of ['dragover','drop'])dropzone.addEventListener(eventName,event=>{
    event.preventDefault();event.stopImmediatePropagation();showLocalLaunchNotice();
  },true);
  showLocalLaunchNotice();
}
