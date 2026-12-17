const assert=require('assert/strict'),fs=require('fs'),vm=require('vm'),path=require('path');
const code=fs.readFileSync(path.join(__dirname,'conversion-jobs.js'),'utf8');
function context(fetch){
 const ctx=vm.createContext({WeakMap,Map,Set,Uint8Array,Array,Promise,AbortController,crypto:require('crypto').webcrypto,
  status(){},uploadNotice(){},trimWordTrailingBlankPages:async bytes=>({bytes,skipped:0}),fetch});
 vm.runInContext(code,ctx);
 return ctx;
}
const file=(name,digest,value)=>({name,bytes:new Uint8Array([value]).buffer,digest,duplicateChecked:true});
(async()=>{
 let calls=0,fail=false;
 const ctx=context(async()=>{calls++;return fail?{ok:false,text:async()=> 'temporary failure'}:
  {ok:true,arrayBuffer:async()=>new Uint8Array([1,2,3]).buffer};});
 const word=file('long.docx','same',8);
 const first=await ctx.prepareMixed([word]),second=await ctx.prepareMixed([word]);
 assert.equal(calls,1,'same imported file must not run Office twice');
 assert.equal(first[0].bytes,second[0].bytes,'regeneration reuses the converted PDF');
 const reimported=file('renamed.docx','same',8);
 assert.equal((await ctx.prepareMixed([reimported]))[0].formatName,'converted.pdf');
 assert.equal(calls,1,'re-importing identical bytes in the same tab reuses conversion');
 fail=true;const broken=file('retry.docx','retry',7);
 assert.match((await ctx.prepareMixed([broken]))[0].error,/temporary failure/);
 fail=false;assert.equal((await ctx.prepareMixed([broken]))[0].formatName,'converted.pdf');
 assert.equal(calls,3,'failed conversions can be retried');

 const digest='a'.repeat(64),hitCalls=[];
 const diskHit=context(async (url,options)=>{
  hitCalls.push({url,method:options.method});
  return {status:200,arrayBuffer:async()=>new Uint8Array([5]).buffer};
 });
 assert.equal(new Uint8Array((await diskHit.prepareMixed([file('cached.pptx',digest,5)]))[0].bytes)[0],5);
 assert.deepEqual(hitCalls,[{url:'./conversion-cache/pptx/'+digest,method:undefined}]);
 for(const cacheFailure of [false,true]){
  const requests=[];
  const ctx=context(async(url,options)=>{
   requests.push(url);
   if(!options.method){if(cacheFailure)throw Error('cache unavailable');return {status:204};}
   return {ok:true,arrayBuffer:async()=>new Uint8Array([6]).buffer};
  });
  assert.equal((await ctx.prepareMixed([file('cold.pptx',digest,6)]))[0].formatName,'converted.pdf');
  assert.deepEqual(requests,['./conversion-cache/pptx/'+digest,'./convert/pptx']);
 }

 let resolvePrefetch,prefetchCalls=0;
 const prefetched=context(()=>{prefetchCalls++;return new Promise(resolve=>{resolvePrefetch=resolve;});});
 const ahead=file('ahead.docx','ahead',9);
 prefetched.prefetchMixed([ahead]);
 await new Promise(setImmediate);
 assert.equal(prefetchCalls,1,'Office conversion starts after import, before Generate');
 const awaited=prefetched.prepareMixed([ahead]);
 assert.equal(prefetchCalls,1,'Generate awaits the already running conversion');
 resolvePrefetch({ok:true,arrayBuffer:async()=>new Uint8Array([9]).buffer});
 assert.equal((await awaited)[0].formatName,'converted.pdf');

 const requests=[];
 const parallel=context((url,options)=>new Promise(resolve=>{
  requests.push({url,value:new Uint8Array(options.body)[0],resolve});
 }));
 const mixed=[
  file('first.docx','word-1',11),file('second.docx','word-2',12),
  file('sheet.xlsx','excel-1',21),file('slides.pptx','ppt-1',31),
  file('picture.png','image-1',41)
 ];
 const pending=parallel.prepareMixed(mixed);
 await new Promise(setImmediate);
 assert.deepEqual(requests.map(r=>r.url),['./convert/docx','./convert/xlsx','./convert/pptx'],
  'different Office families start together, second Word waits');
 const answer=request=>request.resolve({ok:true,arrayBuffer:async()=>new Uint8Array([request.value]).buffer});
 answer(requests[0]);
 await new Promise(setImmediate);
 assert.equal(requests.length,4,'second Word starts after first Word finishes');
 assert.equal(requests[3].url,'./convert/docx');
 answer(requests[1]);answer(requests[2]);answer(requests[3]);
 const result=await pending;
 assert.deepEqual(result.map(r=>r.name),mixed.map(r=>r.name),'source order is preserved');
 assert.deepEqual(result.slice(0,4).map(r=>new Uint8Array(r.bytes)[0]),[11,12,21,31]);
 assert.equal(result[4],mixed[4],'non-Office files pass through untouched');

 const sameFamilyPosts=[];
 const secondDigest='b'.repeat(64),hitDigest='c'.repeat(64);
 const cachedBehindCold=context((url,options)=>{
  if(options.method==='POST')return new Promise(resolve=>sameFamilyPosts.push({value:new Uint8Array(options.body)[0],batch:options.headers['X-Layout-Batch'],resolve}));
  return url.endsWith(hitDigest)?{status:200,arrayBuffer:async()=>new Uint8Array([53]).buffer}:{status:204};
 });
 const presentations=[file('cold-first.pptx',digest,51),file('cold-second.pptx',secondDigest,52),file('cached-third.pptx',hitDigest,53)];
 cachedBehindCold.prefetchMixed(presentations);
 const warmed=[];
 cachedBehindCold.warmPrintSource=prepared=>warmed.push(prepared);
 const full=cachedBehindCold.prepareMixed(presentations);
 await new Promise(setImmediate);
 assert.deepEqual(sameFamilyPosts.map(r=>r.value),[51],'only the first uncached PPT starts converting');
 const ready=await cachedBehindCold.prepareMixed(presentations,{readyOnly:true});
 assert.deepEqual(ready.map(r=>r.deferred),[true,true,undefined]);
 assert.equal(new Uint8Array(ready[2].bytes)[0],53,'the cache hit is ready while conversion is blocked');
 answer(sameFamilyPosts[0]);
 await new Promise(setImmediate);
 assert.deepEqual(sameFamilyPosts.map(r=>r.value),[51,52],'cache misses preserve the queue order');
 assert.match(sameFamilyPosts[0].batch,/^[a-f0-9]{32}$/);
 assert.equal(sameFamilyPosts[1].batch,sameFamilyPosts[0].batch,'files added together share the same PowerPoint batch ID');
 answer(sameFamilyPosts[1]);
 const finalOrder=await full;
 assert.deepEqual(finalOrder.map(r=>new Uint8Array(r.bytes)[0]),[51,52,53]);
 assert.deepEqual(warmed,[finalOrder[2],finalOrder[0]],'only PDFs ready during another conversion are prepared early');
 assert.equal(warmed[0],finalOrder[2],'the worker can reuse the exact prepared file');
 assert.equal(warmed[1],finalOrder[0]);

 const separated=[];
 const continuous=context(async(url,options)=>new Promise(resolve=>separated.push({
   value:new Uint8Array(options.body)[0],batch:options.headers['X-Layout-Batch'],resolve})));
 const one=file('one.pptx','one',61),two=file('two.ppt','two',62);
 continuous.prefetchMixed([one]);
 await new Promise(setImmediate);
 continuous.prefetchMixed([two]);
 const both=continuous.prepareMixed([one,two]);
 await new Promise(setImmediate);
 assert.deepEqual(separated.map(r=>r.value),[61]);
 answer(separated[0]);
 await new Promise(setImmediate);
 assert.match(separated[0].batch,/^[a-f0-9]{32}$/);
 assert.equal(separated[0].batch,separated[1].batch,'separate additions reuse the active PowerPoint worker');
 assert.notEqual(separated[0].batch,sameFamilyPosts[0].batch,'separate tabs do not share a batch');
 answer(separated[1]);
 assert.deepEqual((await both).map(f=>f.name),['one.pptx','two.ppt']);

 let restarted=0;
 const controlled=context((url,{signal})=>new Promise((resolve,reject)=>{
   if(++restarted===1)signal.addEventListener('abort',()=>reject(Error('aborted')));
   else resolve({ok:true,arrayBuffer:async()=>new Uint8Array([44]).buffer});
 }));
 const slow=file('slow.pptx','slow',42),pdf=file('ready.pdf','ready',43);
 controlled.prefetchMixed([slow,pdf]);
 await new Promise(setImmediate);
 const partial=await controlled.prepareMixed([slow,pdf],{readyOnly:true});
 assert.equal(partial[0].deferred,true);assert.equal(partial[1],pdf);
 const waiting=controlled.prepareMixed([slow,pdf]);
 controlled.cancelInputConversion(slow);
 assert.match((await waiting)[0].error,/已取消/);
 assert.match((await controlled.prepareMixed([slow]))[0].error,/已取消/);
 assert.equal(restarted,1,'Generate does not silently restart a cancelled file');
 await controlled.startOfficeJob(slow,{retryCancelled:true}).promise;
 assert.equal((await controlled.prepareMixed([slow]))[0].formatName,'converted.pdf');
 assert.equal(restarted,2);
 console.log('PASS: cache, retry, family queues, ready-only generation, and targeted cancellation');
})().catch(e=>{console.error(e);process.exitCode=1});
