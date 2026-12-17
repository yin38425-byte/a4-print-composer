/* PROTOTYPE: Can a fixed, local workflow handle mixed files without per-order support? */
(function(root){
  const MAX_SOURCE_PAGES=5000,MAX_OUTPUT_SHEETS=Math.ceil(MAX_SOURCE_PAGES/2);
  // The dedicated print worker can process one request without yielding to UI timers.
  // Keep pdf-lib's cooperative defaults when arranging on the main thread.
  const inPrintWorker=typeof WorkerGlobalScope!=='undefined'&&root instanceof WorkerGlobalScope;
  function inputError(message){const error=new Error(message);error.userMessage=message;return error;}
  function scaleAxes(value=100){
    const axes=typeof value==='number'?{x:value,y:value}:value;
    if(!axes||!Number.isFinite(axes.x)||!Number.isFinite(axes.y)||axes.x<25||axes.x>1000||axes.y<25||axes.y>1000)
      throw new Error('宽度和高度比例需要在 25% 至 1000% 之间');
    return {x:axes.x,y:axes.y};
  }
  function paperLayout(perPage=2,orientation='portrait'){
    if(![2,4,6,8].includes(perPage))throw new Error('每张纸可排 2、4、6 或 8 页内容');
    if(!['portrait','landscape'].includes(orientation))throw new Error('纸张方向无效');
    const landscape=orientation==='landscape',cols=landscape?(perPage===8?4:perPage===6?3:2):(perPage===2?1:2);
    return {W:landscape?841.89:595.28,H:landscape?595.28:841.89,cols,rows:perPage/cols};
  }
  function normalizeSegments(segments=[]){
    if(!Array.isArray(segments))throw new Error('分段设置无效');
    const seen=new Set();
    return segments.map(rule=>{
      if(!rule||!Number.isInteger(rule.fromSheet)||rule.fromSheet<2||rule.fromSheet>MAX_OUTPUT_SHEETS)throw new Error('分段起点请输入 2 至 '+MAX_OUTPUT_SHEETS+' 的整数；第 1 张使用上方默认版式');
      paperLayout(rule.perPage);
      if(rule.orientation&&!['inherit','portrait','landscape'].includes(rule.orientation))throw new Error('分段纸张方向无效');
      if(seen.has(rule.fromSheet))throw new Error('同一张 A4 不能设置两个分段起点');
      seen.add(rule.fromSheet);return {fromSheet:rule.fromSheet,perPage:rule.perPage,...(rule.orientation&&rule.orientation!=='inherit'?{orientation:rule.orientation}:{})};
    }).sort((a,b)=>a.fromSheet-b.fromSheet);
  }
  function pagePlan(count,perPage=2,segments=[],orientation){
    paperLayout(perPage);const rules=normalizeSegments(segments),plan=[];
    if(!Number.isInteger(count)||count<0||count>MAX_SOURCE_PAGES)throw new Error('来源页数无效');
    let cursor=0,current=perPage,outputPage=0,direction=orientation||'portrait';
    while(plan.length<count){
      outputPage++;
      if(rules[cursor]?.fromSheet===outputPage){const rule=rules[cursor++];current=rule.perPage;direction=rule.orientation||orientation||'portrait';}
      for(let slot=1;slot<=current&&plan.length<count;slot++)plan.push({outputPage,slot,perPage:current,...(orientation!==undefined||rules.some(r=>r.orientation)?{orientation:direction}:{})});
    }
    if(count&&cursor<rules.length)throw new Error('第 '+rules[cursor].fromSheet+' 张分段未生效：按前面的规则仅能排成 '+outputPage+' 张 A4，请调整分段起点');
    return plan;
  }
  function geometry(perPage,slot,width,height,zoomPercent=100,options={}){
    const {W,H,cols,rows}=paperLayout(perPage,options.orientation),margin=24,gap=16;
    const cw=(W-margin*2-gap*(cols-1))/cols,ch=(H-margin*2-gap*(rows-1))/rows;
    const col=slot%cols,row=Math.floor(slot/cols),x=margin+col*(cw+gap),y=H-margin-(row+1)*ch-row*gap;
    const fit=Math.min((cw-12)/width,(ch-12)/height),axes=scaleAxes(zoomPercent);
    const clip={x:x+6,y:y+6,width:cw-12,height:ch-12},w=width*fit*axes.x/100,h=height*fit*axes.y/100;
    const requested=options.offset||{x:0,y:0};
    if(!Number.isFinite(requested.x)||!Number.isFinite(requested.y))throw new Error('内容位置无效');
    // Small content stays inside its cell; oversized content can pan to reveal cropped edges.
    const clamp=(value,limit)=>Math.max(-limit,Math.min(limit,value));
    const offset=options.clampOffset===false?{x:requested.x,y:requested.y}:{x:clamp(requested.x,Math.abs(clip.width-w)/2),y:clamp(requested.y,Math.abs(clip.height-h)/2)};
    return {W,H,x,y,cw,ch,fit,clip,offset,
      content:{x:clip.x+(clip.width-w)/2+offset.x,y:clip.y+(clip.height-h)/2+offset.y,width:w,height:h}};
  }
  function rotationAngle(value=0){
    if(!Number.isFinite(value))throw new Error('旋转角度无效');
    return ((value%360)+360)%360;
  }
  function imagePlacement(box,angle){
    const radians=-rotationAngle(angle)*Math.PI/180,co=Math.cos(radians),si=Math.sin(radians);
    const cx=box.x+box.width/2,cy=box.y+box.height/2;
    return {x:cx-co*box.width/2+si*box.height/2,y:cy-si*box.width/2-co*box.height/2};
  }
  function pageNumberSize(box,mode){
    const side=Math.min(box.width,box.height);
    return mode==='inside'?Math.max(7,Math.min(12,side/20)):Math.max(7,Math.min(9,side/24));
  }
  function pageNumberPlacement(box,angle,mode,size,textWidth=0){
    if(!['inside','outside'].includes(mode))throw new Error('页码位置无效');
    const radians=-rotationAngle(angle)*Math.PI/180,co=Math.cos(radians),si=Math.sin(radians);
    const cx=box.x+box.width/2,cy=box.y+box.height/2;
    if(mode==='outside'){
      const right=cx+(Math.abs(co)*box.width+Math.abs(si)*box.height)/2;
      const bottom=cy-(Math.abs(si)*box.width+Math.abs(co)*box.height)/2;
      return {x:right-textWidth,y:bottom-size-4,rotate:0};
    }
    const pad=Math.max(5,size*.65),x=box.x+box.width-pad-textWidth,y=box.y+pad;
    const dx=x-cx,dy=y-cy;
    return {x:cx+co*dx-si*dy,y:cy+si*dx+co*dy,rotate:-rotationAngle(angle)};
  }
  const sourceCache=new WeakMap();
  const artworkCache=new WeakMap();
  // Office templates can repeat thousands of identical gradient stops.
  // Share only self-contained numeric functions within this in-memory source.
  function shareGradientStops(lib,ctx){
    const {PDFName,PDFDict,PDFNumber,PDFArray,PDFRef}=lib;
    const type=PDFName.of('FunctionType'),functions=PDFName.of('Functions');
    const fields=new Set(['FunctionType','Domain','C0','C1','N','Range'].map(k=>PDFName.of(k)));
    const seen=new Map(),checked=new Map();
    const numeric=value=>value instanceof PDFNumber||
      (value instanceof PDFArray&&value.size()<=32&&value.asArray().every(n=>n instanceof PDFNumber));
    for(const [,obj] of ctx.enumerateIndirectObjects()){
      if(!(obj instanceof PDFDict)||obj.get(type)?.asNumber?.()!==3)continue;
      const stops=obj.get(functions);
      if(!(stops instanceof PDFArray))continue;
      for(let i=0;i<stops.size();i++){
        const ref=stops.get(i);
        if(!(ref instanceof PDFRef))continue;
        if(!checked.has(ref)){
          const fn=ctx.lookup(ref);
          let canonical=ref;
          if(fn instanceof PDFDict&&fn.get(type)?.asNumber?.()===2&&
             fn.keys().every(k=>fields.has(k))&&fn.values().every(numeric)){
            const key=fn.toString();
            canonical=seen.get(key)??ref;
            seen.set(key,canonical);
          }
          checked.set(ref,canonical);
        }
        const replacement=checked.get(ref);
        if(replacement!==ref)stops.set(i,replacement);
      }
    }
  }
  function readSource(PDFLib,input,bytes,formatName){
    const cached=sourceCache.get(input);
    if(cached&&cached.bytes===input.bytes&&cached.formatName===formatName)return cached.pages;
    const pages=(async()=>{
      if(/\.pdf$/i.test(formatName)){
        const doc=await PDFLib.PDFDocument.load(bytes,inPrintWorker?{parseSpeed:PDFLib.ParseSpeeds.Fastest}:undefined);
        if(doc.getPageCount()>MAX_SOURCE_PAGES)throw inputError('单文件超过'+MAX_SOURCE_PAGES+'页，请拆分后重试');
        shareGradientStops(PDFLib,doc.context);
        return doc.getPages().map((page,i)=>{
          const media=page.getMediaBox();
          const clip={left:media.x,bottom:media.y,right:media.x+media.width,top:media.y+media.height};
          if(clip.right<=clip.left||clip.top<=clip.bottom)throw inputError('第 '+(i+1)+' 页的裁切范围无效');
          const angle=(page.getRotation().angle%360+360)%360;
          if(angle%90)throw inputError('第 '+(i+1)+' 页的旋转角度无效');
          const {left,bottom,right,top}=clip,swap=angle===90||angle===270;
          const matrix=angle===90?[0,-1,1,0,-bottom,right]:angle===180?[-1,0,0,-1,right,top]:angle===270?[0,1,-1,0,top,-left]:[1,0,0,1,-left,-bottom];
          return {kind:'pdf',page,clip,matrix,sourcePage:i+1,width:swap?top-bottom:right-left,height:swap?right-left:top-bottom};
        });
      }
      if(/\.(png|jpe?g)$/i.test(formatName)){
        const embedder=await (/\.png$/i.test(formatName)?PDFLib.PngEmbedder:PDFLib.JpegEmbedder).for(bytes);
        return [{kind:'image',embedder,sourcePage:1,width:embedder.width,height:embedder.height}];
      }
      throw inputError('格式不支持，请选择PDF、PNG或JPG文件');
    })();
    sourceCache.set(input,{bytes:input.bytes,formatName,pages});
    return pages;
  }
  async function warmPdf(PDFLib,input){
    const pages=await readSource(PDFLib,input,new Uint8Array(input.bytes),input.formatName||input.name);
    // Reuse the exact page nodes later, without generating a partial print or
    // copying their fonts and images into a second document.
    for(const entry of pages)pageArtwork(PDFLib,entry.page);
  }
  // Flatten visible text highlights only. Never copy annotation dictionaries,
  // which can link to comments, authors and other original pages.
  function addHighlights(lib,original,node){
    const ctx=node.context,key=lib.PDFName.of,annotations=original.Annots();
    if(!annotations)return;
    const commands=[],states=new Map();
    const numbers=value=>value instanceof lib.PDFArray?value.asArray().map(ref=>ctx.lookup(ref)?.asNumber?.()):[];
    const fmt=n=>lib.PDFNumber.of(n).toString();
    for(let i=0;i<annotations.size();i++){
      const a=annotations.lookup(i);
      if(!(a instanceof lib.PDFDict)||a.lookup(key('Subtype'))!==key('Highlight'))continue;
      if((a.lookup(key('F'))?.asNumber?.()||0)&35)continue;
      const pts=numbers(a.lookup(key('QuadPoints'))),color=numbers(a.lookup(key('C')));
      const alpha=a.lookup(key('CA'))?.asNumber?.()??1;
      if(!(alpha>0&&alpha<=1)||!pts.length||pts.length%8||!pts.every(n=>Number.isFinite(n)&&Math.abs(n)<1e7))continue;
      const rgb=color.length===3&&color.every(n=>n>=0&&n<=1)?color:[1,1,0];
      if(!states.size){
        const res=node.Resources().clone(ctx),gs=res.lookup(key('ExtGState'));
        res.set(key('ExtGState'),gs instanceof lib.PDFDict?gs.clone(ctx):ctx.obj({}));
        node.set(key('Resources'),res);
        const streams=node.Contents();
        if(streams instanceof lib.PDFArray)node.set(key('Contents'),streams.clone(ctx));
        drawingBytes.delete(node);
      }
      if(!states.has(alpha))states.set(alpha,node.newExtGState('Highlight',ctx.obj({Type:'ExtGState',BM:'Multiply',ca:alpha})));
      commands.push('q '+states.get(alpha)+' gs '+rgb.map(fmt).join(' ')+' rg');
      for(let j=0;j<pts.length;j+=8){
        const [x,y,u,v,w,z,s,t]=pts.slice(j,j+8);
        const reverse=(u-x)*(s-w)+(v-y)*(t-z)>0;
        const order=reverse?[0,2,6,4]:[0,2,4,6];
        commands.push(order.map((k,i)=>fmt(pts[j+k])+' '+fmt(pts[j+k+1])+(i?' l':' m')).join(' ')+' h');
      }
      commands.push('f Q');
    }
    if(commands.length)node.wrapContentStreams(ctx.register(ctx.flateStream('q\n')),ctx.register(ctx.flateStream('\nQ\n'+commands.join('\n')+'\n')));
  }

  function pageArtwork(PDFLib,page){
    const cached=artworkCache.get(page);
    if(cached)return cached;
    const {PDFName,PDFPageLeaf}=PDFLib,original=page.node,ctx=original.context;
    const contents=original.get(PDFName.of('Contents'))||ctx.obj([]);
    const resources=original.Resources()||ctx.obj({});
    // Embed only artwork, excluding annotations and references to other pages.
    const node=PDFPageLeaf.fromMapWithContext(new Map([
      [PDFName.of('Type'),PDFName.of('Page')],
      [PDFName.of('MediaBox'),original.MediaBox()],
      [PDFName.of('Contents'),contents]
    ]),ctx,false);
    const decoded=cacheOriginalDrawing(PDFLib,node);
    node.set(PDFName.of('Resources'),removeUnusedXObjects(PDFLib,ctx,resources,contents,decoded));
    addHighlights(PDFLib,original,node);
    artworkCache.set(page,node);
    return node;
  }
  function removeUnusedXObjects(lib,ctx,resources,contents,decoded){
    const {PDFName,PDFArray,PDFDict,PDFRawStream,PDFContentStream}=lib;
    const xObjectKey=PDFName.of('XObject'),fontsKey=PDFName.of('Font');
    try{
      const xObjects=resources.lookupMaybe(xObjectKey,PDFDict);
      if(!xObjects?.entries().length||resources.lookupMaybe(PDFName.of('Pattern'),PDFDict)?.entries().length)return resources;
      const effects=resources.lookupMaybe(PDFName.of('ExtGState'),PDFDict);
      if(effects?.entries().some(([,ref])=>ctx.lookup(ref)?.get?.(PDFName.of('SMask')) instanceof PDFDict))return resources;
      const fonts=resources.lookupMaybe(fontsKey,PDFDict);
      if(fonts?.entries().some(([,ref])=>ctx.lookup(ref)?.get?.(PDFName.of('Subtype'))===PDFName.of('Type3')))return resources;
      const names=new Set(),scanned=new Set();
      const scan=value=>{
        const stream=ctx.lookup(value);
        if(scanned.has(stream))return;
        scanned.add(stream);
        if(stream instanceof PDFArray){for(let i=0;i<stream.size();i++)scan(stream.get(i));return;}
        const bytes=decoded??(stream instanceof PDFRawStream?lib.decodePDFRawStream(stream).decode():stream instanceof PDFContentStream?stream.getUnencodedContents():null);
        if(!bytes)throw new Error('Unsupported content stream');
        const source=new TextDecoder().decode(bytes);
        if(source.includes('\uFFFD'))throw new Error('Non-ASCII content name');
        // Looking for all name tokens is conservative, including names in strings and comments.
        for(const match of source.matchAll(/\/([^\s\x00()[\]<>/%]+)/g))names.add(PDFName.of(match[1]));
      };
      scan(contents);
      const chosen=xObjects.clone(ctx);
      for(const [key,ref] of xObjects.entries()){
        if(!names.has(key)){chosen.delete(key);continue;}
        const stream=ctx.lookup(ref);
        if(stream?.dict.get(PDFName.of('Subtype'))===PDFName.of('Form'))return resources;
      }
      const copy=resources.clone(ctx);copy.set(xObjectKey,chosen);return copy;
    }catch{return resources;}
  }
  // Keep only the compressed drawing commands. A cached Form or resource
  // dictionary would retain the entire previous output and its other pages.
  const drawingBytes=new WeakMap();
  // A single zlib stream can be the Form body as-is. Only reuse the
  // drawing bytes. Resources are still filtered and copied into each export.
  function cacheOriginalDrawing(lib,node){
    const stream=node.Contents();
    if(!(stream instanceof lib.PDFRawStream)||stream.getContentsSize()>65536||
       stream.dict.get(lib.PDFName.of('Filter'))!==lib.PDFName.of('FlateDecode')||
       stream.dict.keys().length!==2||!stream.dict.has(lib.PDFName.of('Length')))return;
    const raw=stream.getContents();
    if(raw.length<8||raw[0]!==0x78||(raw[1]&32))return;
    // pdf-lib can tolerate missing or damaged zlib trailers. In that case
    // let the usual embedder re-encode the stream for stricter PDF readers.
    const decoded=lib.decodePDFRawStream(stream).decode();
    let a=1,b=0;
    for(let i=0;i<decoded.length;){
      const end=Math.min(i+5552,decoded.length);
      while(i<end){a+=decoded[i++];b+=a;}
      a%=65521;b%=65521;
    }
    const checksum=new DataView(raw.buffer,raw.byteOffset+raw.length-4,4).getUint32(0);
    if(checksum===b*65536+a)drawingBytes.set(node,raw);
    return decoded;
  }

  async function reuseDrawings(lib,dest,group,images){
    if(!group.every(({node})=>drawingBytes.has(node)))return false;
    const ctx=dest.context,copy=lib.PDFObjectCopier.for(group[0].node.context,ctx).copy;
    for(const {id,node,clip,matrix} of group){
      const {left,bottom,right,top}=clip;
      const ref=ctx.register(ctx.stream(drawingBytes.get(node),{
        Type:'XObject',Subtype:'Form',FormType:1,Filter:'FlateDecode',
        BBox:[left,bottom,right,top],Matrix:matrix,Resources:copy(node.Resources())
      }));
      const embedder=await lib.PDFPageEmbedder.for(node,clip,matrix);
      images.set(id,lib.PDFEmbeddedPage.of(ref,dest,embedder));
    }
    return true;
  }

  async function embedSelected(PDFLib,dest,entries,ids){
    const {PDFImage}=PDFLib;
    const images=new Map(),pdfGroups=new Map();
    for(const id of ids){
      const entry=entries[id-1];
      if(entry.kind==='image'){
        const image=PDFImage.of(dest.context.nextRef(),dest,entry.embedder);
        await image.embed();images.set(id,image);continue;
      }
      const node=pageArtwork(PDFLib,entry.page),ctx=node.context;
      if(!pdfGroups.has(ctx))pdfGroups.set(ctx,[]);
      pdfGroups.get(ctx).push({id,node,clip:entry.clip,matrix:entry.matrix});
    }
    for(const group of pdfGroups.values()){
      if(await reuseDrawings(PDFLib,dest,group,images))continue;
      const forms=await dest.embedPages(group,group.map(x=>x.clip),group.map(x=>x.matrix));
      for(const [i,{id,node}] of group.entries()){
        const form=forms[i];
        images.set(id,form);
        await form.embed();
        const stream=dest.context.lookup(form.ref);
        if(stream.dict.get(PDFLib.PDFName.of('Filter'))===PDFLib.PDFName.of('FlateDecode')&&stream.getContentsSize()<=65536)
          drawingBytes.set(node,stream.getContents());
      }
    }
    return images;
  }
  function drawSource(page,entry,image,box){
    if(entry.kind==='image')page.drawImage(image,box);
    else{
      const {width,height,...placement}=box;
      page.drawPage(image,{...placement,xScale:width/entry.width,yScale:height/entry.height});
    }
  }
  async function saveReachable(PDFLib,doc,{useObjectStreams=true}={}){
    await doc.flush();
    const {PDFRef,PDFDict,PDFArray,PDFStream}=PDFLib,objects=new Set(),liveRefs=new Set();
    const pending=Object.values(doc.context.trailerInfo);
    while(pending.length){
      const obj=pending.pop();
      if(!obj||objects.has(obj))continue;
      objects.add(obj);
      if(obj instanceof PDFRef){liveRefs.add(obj);pending.push(doc.context.lookup(obj));}
      else if(obj instanceof PDFDict)for(const [,value] of obj.entries())pending.push(value);
      else if(obj instanceof PDFArray)for(let i=0;i<obj.size();i++)pending.push(obj.get(i));
      else if(obj instanceof PDFStream)pending.push(obj.dict);
    }
    for(const [ref] of doc.context.enumerateIndirectObjects())if(!liveRefs.has(ref))doc.context.delete(ref);
    const options={updateFieldAppearances:false,useObjectStreams};
    if(inPrintWorker)options.objectsPerTick=Infinity;
    return doc.save(options);
  }
  async function saveSourcePreview(PDFLib,entries,print,artwork){
    // The final PDF bytes are already independent. Reuse embedded forms only
    // when every source was printed. Undo needs even the pages left out of a print.
    const reuse=artwork?.size===entries.length;
    const preview=reuse?print:await PDFLib.PDFDocument.create();
    if(reuse){
      for(let i=preview.getPageCount()-1;i>=0;i--)preview.removePage(i);
    }
    const images=reuse?artwork:await embedSelected(PDFLib,preview,entries,entries.map((_,i)=>i+1));
    let paint;
    entries.forEach((entry,i)=>{
      const {width,height}=entry;
      const page=preview.addPage([width,height]),image=images.get(i+1);
      if(entry.kind==='image'){
        page.drawImage(image,{x:0,y:0,width,height});
        return;
      }
      // Forms already include the source rotation and origin. At native size
      // every preview page can share the same command with its own resources.
      if(!paint)paint=preview.context.register(preview.context.stream('q\n/Src Do\nQ\n'));
      page.node.setXObject(PDFLib.PDFName.of('Src'),image.ref);
      page.node.addContentStream(paint);
    });
    // The temporary PDF stays in memory. Keep image and page streams compressed,
    // but skip packing the object dictionaries for this short-lived reader.
    return saveReachable(PDFLib,preview,{useObjectStreams:false});
  }
  function orderByFile(items,fileIds,getFileId){
    if(!fileIds?.length)return items;
    const ranks=new Map(fileIds.map((id,index)=>[id,index]));
    const rank=item=>ranks.get(getFileId(item))??ranks.size;
    return [...items].sort((a,b)=>rank(a)-rank(b));
  }
  function insertAddedPages(order,added,fileIds,getFileId){
    const ranks=new Map((fileIds||[]).map((id,index)=>[id,index]));
    for(const id of added){
      const rank=ranks.get(getFileId(id));
      const slot=rank===undefined?-1:order.findIndex(current=>(ranks.get(getFileId(current))??ranks.size)>rank);
      order.splice(slot<0?order.length:slot,0,id);
    }
  }
  async function arrange(PDFLib, inputs, perPage=2, options={}) {
    const {PDFDocument}=PDFLib;
    const out=await PDFDocument.create();
    const entries=[], rejected=[], seen=new Set();
    const checkDuplicates=inputs.some(input=>!input.duplicateChecked&&!input.error);
    const pageNumberMode=options.pageNumberMode||'off';
    if(!['off','inside','outside'].includes(pageNumberMode))throw new Error('原文件页码选项无效');
    paperLayout(perPage,options.orientation);
    for (const input of inputs) {
      try {
        if(input.error) throw inputError(input.error);
        const bytes=new Uint8Array(input.bytes),formatName=input.formatName||input.name;
        if (bytes.length>100*1024*1024) throw inputError('文件超过100MB，请压缩文件或拆分后重试');
        if(checkDuplicates){
          const key=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))).map(v=>v.toString(16).padStart(2,'0')).join('');
          if (seen.has(key)&&!input.duplicateChecked) { rejected.push({file:input.name,reason:'完全相同的文件，本次不重复排入'}); continue; }
          seen.add(key);
        }
        const pages=await readSource(PDFLib,input,bytes,formatName);
        for(const page of pages)entries.push({...page,file:input.name,inputId:input.id});
      } catch(e) { rejected.push({file:input.name,inputId:input.id,reason: e.userMessage || (/encrypted/i.test(String(e))?'加密PDF暂不支持，请使用可直接打开的非加密文件':'无法读取文件内容，请确认原文件能正常打开；若仍失败，请重新导出为PDF、PNG或JPG')}); }
    }
    const removed=options.removedInputIds;
    if(entries.filter(entry=>!removed?.has(entry.inputId)).length>MAX_SOURCE_PAGES)throw new Error('本次累计超过'+MAX_SOURCE_PAGES+'页，请分批处理');
    if(removed?.size)for(let i=rejected.length-1;i>=0;i--)if(removed.has(rejected[i].inputId))rejected.splice(i,1);
    if(!entries.length) return {bytes:null,manifest:[],rejected};
    const validIds=ids=>Array.isArray(ids)&&ids.length<=entries.length&&new Set(ids).size===ids.length&&!ids.some(id=>!Number.isInteger(id)||id<1||id>entries.length);
    if(options.order!==undefined&&!validIds(options.order))throw new Error('页顺序无效，请重新生成');
    let order=options.order===undefined?entries.map((_,i)=>i+1):[...options.order];
    if(options.appendRemaining){
      const included=new Set(order),added=[];
      for(let id=options.appendRemaining===true?1:options.appendRemaining;id<=entries.length;id++)if(!included.has(id))added.push(id);
      insertAddedPages(order,added,options.appendFileOrder,id=>entries[id-1].inputId);
    }
    order=orderByFile(order,options.fileOrder,id=>entries[id-1].inputId);
    if(!order.length)return {bytes:null,manifest:[],rejected,previewBytes:options.includePreview?await saveSourcePreview(PDFLib,entries):undefined};
    let segments=options.segments;
    if(options.appendRemaining&&segments?.length){
      const active=[];
      for(const rule of normalizeSegments(segments)){
        const prior=pagePlan(order.length,perPage,active,options.orientation||'portrait');
        if(rule.fromSheet>(prior.at(-1)?.outputPage||0))break;
        active.push(rule);
      }
      segments=active;
    }
    const manifest=[],plan=pagePlan(order.length,perPage,segments,options.orientation||'portrait');
    const layerOrder=options.layerOrder===undefined?entries.map((_,i)=>i+1):[...options.layerOrder];
    if(!validIds(layerOrder))throw new Error('层次顺序无效，请重新生成');
    if(options.appendRemaining){const included=new Set(layerOrder);for(let id=1;id<=entries.length;id++)if(!included.has(id))layerOrder.push(id);}
    if(layerOrder.length!==entries.length)throw new Error('层次顺序无效，请重新生成');
    const exportImages=await embedSelected(PDFLib,out,entries,order);
    const layerRank=new Map(layerOrder.map((id,i)=>[id,i])),sheetRows=new Map();
    const numberFont=pageNumberMode==='off'?null:await out.embedFont(PDFLib.StandardFonts.Helvetica);
    for(let i=0;i<order.length;i++) {
      const sequence=order[i],e=entries[sequence-1],placement=plan[i],slot=placement.slot-1;
      const axes=scaleAxes(options.scales?.[sequence]??100),zoomPercent=axes.x===axes.y?axes.x:null,angle=rotationAngle(options.angles?.[sequence]??0);
      const {W,H,content:b,offset}=geometry(placement.perPage,slot,e.width,e.height,axes,{orientation:placement.orientation,offset:options.offsets?.[sequence],clampOffset:options.clampOffsets!==false});
      if(!sheetRows.has(placement.outputPage))sheetRows.set(placement.outputPage,{W,H,rows:[]});
      sheetRows.get(placement.outputPage).rows.push({sequence,e,b,angle});
      manifest.push({sequence,position:i+1,file:e.file,inputId:e.inputId,sourcePage:e.sourcePage,...placement,layer:layerRank.get(sequence)+1,zoomPercent,zoomXPercent:axes.x,zoomYPercent:axes.y,rotationDegrees:angle,offset,width:e.width,height:e.height});
    }
    for(const sheet of sheetRows.values()){
      const page=out.addPage([sheet.W,sheet.H]);
      for(const {sequence,e,b,angle} of sheet.rows.sort((a,b)=>layerRank.get(a.sequence)-layerRank.get(b.sequence))){
        const rotated=angle?{...imagePlacement(b,angle),width:b.width,height:b.height,rotate:PDFLib.degrees(-angle)}:b;
        drawSource(page,e,exportImages.get(sequence),rotated);
        if(numberFont){
          const label=String(e.sourcePage),size=pageNumberSize(b,pageNumberMode);
          const point=pageNumberPlacement(b,angle,pageNumberMode,size,numberFont.widthOfTextAtSize(label,size));
          page.drawText(label,{x:point.x,y:point.y,size,font:numberFont,color:PDFLib.rgb(.16,.16,.16),rotate:PDFLib.degrees(point.rotate)});
        }
      }
    }
    const bytes=await saveReachable(PDFLib,out);
    const previewBytes=options.includePreview?await saveSourcePreview(PDFLib,entries,out,exportImages):undefined;
    return {bytes,manifest,rejected,previewBytes};
  }
  root.InvoicePrototype={arrange,warmPdf,geometry,paperLayout,normalizeSegments,pagePlan,pageNumberSize,pageNumberPlacement,orderByFile,insertAddedPages,MAX_SOURCE_PAGES,MAX_OUTPUT_SHEETS};
  if(typeof module!=='undefined')module.exports=root.InvoicePrototype;
})(typeof globalThis!=='undefined'?globalThis:this);
