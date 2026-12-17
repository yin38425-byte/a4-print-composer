const sources=new Map();
self.onmessage=async({data})=>{
  if(data.warm){
    const {key,file}=data.warm;
    sources.set(key,file);
    try{await InvoicePrototype.warmPdf(PDFLib,file);}
    catch{/* arrange reports errors per file, including password-protected PDFs. */}
    return;
  }
  const {request,keys,added,perPage,options}=data;
  try{
    const selected=new Set(keys);
    for(const key of sources.keys())if(!selected.has(key))sources.delete(key);
    for(const {key,file} of added)sources.set(key,file);
    const inputs=keys.map(key=>{
      if(!sources.has(key))throw Error('后台排版缺少原稿，请重试。');
      return sources.get(key);
    });
    const result=await InvoicePrototype.arrange(PDFLib,inputs,perPage,options);
    const transferable=[result.bytes?.buffer,result.previewBytes?.buffer].filter(Boolean);
    self.postMessage({request,result},transferable);
  }catch(error){self.postMessage({request,error:error?.message||String(error)});}
};
