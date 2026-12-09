let duplicateDecision=null,nextInputId=1;
function visibleInputs(){return inputs.filter(file=>typeof draftRemovedFiles==='undefined'||!draftRemovedFiles.has(file.id));}
function askDuplicate(file,original){
  uploadNotice();
  $('#duplicate-message').textContent='「'+file.name+'」与已添加的「'+original.name+'」内容相同。';
  $('#duplicate-choice').hidden=false;
  return new Promise(resolve=>{duplicateDecision=resolve;});
}
function decideDuplicate(keep){
  if(!duplicateDecision)return;
  const resolve=duplicateDecision;duplicateDecision=null;$('#duplicate-choice').hidden=true;resolve(keep);
}
$('#duplicate-skip').onclick=()=>decideDuplicate(false);
$('#duplicate-keep').onclick=()=>decideDuplicate(true);
async function loadFiles(files){
  if(typeof location!=='undefined'&&location.protocol==='file:'){
    if(typeof showLocalLaunchNotice==='function')showLocalLaunchNotice();
    return;
  }
  if(busy)return;const batch=[...files];if(!batch.length)return;
  setBusy(true);uploadNotice('正在读取并检查文件','','progress');status('正在读取本地文件…');
  try{
    if(batch.length>100)throw Error('一次最多选择 100 个文件，请分批处理。');
    const next=[],issues=[];
    let remainingBytes=512*1024*1024-inputs.reduce((n,f)=>n+(f.size??f.bytes.byteLength),0);
    for(const f of batch){
      let reason;
      if(!/\.(?:pdf|png|jpe?g|docx?|rtf|xlsx?|pptx?)$/i.test(f.name))reason='此文件格式暂不支持。';
      else if(f.size>100*1024*1024)reason='大小 '+(Math.ceil(f.size/1024/1024*100)/100)+' MB，超过单文件 100 MB 上限。';
      else if(f.size>remainingBytes)reason='当前工作已达到 512 MB 的原文件容量。请下载当前打印稿，再打开新一批。';
      else if(f.size===0)reason='文件为空。';
      if(reason){issues.push('「'+f.name+'」'+reason);continue;}
      try{
        const bytes=await f.arrayBuffer();
        const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))).map(b=>b.toString(16).padStart(2,'0')).join('');
        next.push({id:nextInputId++,name:f.name,bytes,digest,size:f.size,duplicateChecked:true});
        remainingBytes-=f.size;
      }catch{issues.push('「'+f.name+'」读取失败，请确认文件已下载到本机且可以正常打开。');}
    }
    const active=visibleInputs(),uniqueDigests=new Set(active.map(f=>f.digest));
    for(const file of next)uniqueDigests.add(file.digest);
    const extraUnique=uniqueDigests.size-new Set(active.map(f=>f.digest)).size;
    if(active.length+extraUnique>100)throw Error('添加后不能超过 100 个文件；原有文件已保留。');
    uploadNotice();
    const known=new Map(active.map(f=>[f.digest,f])),addedFiles=[];
    let pendingUnique=extraUnique,skipped=0;
    for(const file of next){
      const original=known.get(file.digest);
      if(original){
        if(!await askDuplicate(file,original)){skipped++;continue;}
        if(active.length+addedFiles.length+pendingUnique>=100){skipped++;uploadNotice('未添加重复文件','已达到 100 个文件上限。');continue;}
      }else{pendingUnique--;known.set(file.digest,file);}
      addedFiles.push(file);
    }
    if(addedFiles.length){inputs=inputs.concat(addedFiles);show(true);}
    if(issues.length){
      const detail=issues.join('\n');
      uploadNotice(addedFiles.length?'部分文件已添加':'本次没有添加文件',detail);status(detail,'error');
    }else status('已添加 '+addedFiles.length+' 个文件'+(skipped?'，跳过 '+skipped+' 个重复文件':'')+'。');
    if(typeof prefetchMixed==='function')prefetchMixed(addedFiles);
  }catch(err){uploadNotice('本次文件未添加',err.message+'\n原有文件和已生成的打印稿已保留。');status(err.message,'error');}
  finally{$('#files').value='';setBusy(false);}
}
