const fs=require('fs'),path=require('path'),{spawnSync}=require('child_process');
const root=path.resolve(__dirname,'..'),dest=path.join(root,'dist'),version=require(path.join(root,'package.json')).version;
function run(exe,args){const r=spawnSync(exe,args,{cwd:root,stdio:'inherit',windowsHide:true});if(r.error)throw r.error;if(r.status!==0)throw Error('Build command failed: '+exe);}
if(process.platform!=='win32')throw Error('The Office helper requires Windows.');
const compiler=['Framework64','Framework'].map(f=>path.join(process.env.WINDIR||'C:\\Windows','Microsoft.NET',f,'v4.0.30319','csc.exe')).find(f=>fs.existsSync(f));
if(!compiler)throw Error('Install the .NET Framework 4.x compiler before building.');
run(process.execPath,[path.join(root,'src/build.cjs'),dest]);
const converterArgs=['/nologo','/target:exe','/r:Microsoft.CSharp.dll','/r:System.Core.dll','/r:System.IO.Compression.dll','/r:System.IO.Compression.FileSystem.dll'];
const {createHash}=require('node:crypto');
const digest=data=>createHash('sha256').update(data).digest('hex');
const compilerHash=digest(fs.readFileSync(compiler));
function buildConverter(name,files,flags=[]){
  const output=path.join(dest,name);
  const sources=files.map(file=>path.join(root,'src',file));
  const args=[...converterArgs,...flags];
  // The framework compiler changes binary IDs even on identical rebuilds.
  // Keep build inputs stable across folders, and check actual binaries at startup.
  const source=digest(JSON.stringify([compilerHash,name,args,files,sources.map(f=>digest(fs.readFileSync(f)))]));
  run(compiler,[...args,'/out:'+output,...sources]);
  return {source,binary:digest(fs.readFileSync(output))};
}
const single=buildConverter('OfficeConvert.exe',['OfficeConvert.cs']);
const batch=buildConverter('OfficeBatch.exe',['OfficeConvert.cs','OfficeBatch.cs'],['/main:OfficeBatchEntry']);
const helperSource=path.join(dest,'LocalLayout.generated.cs');
const helperTemplate=fs.readFileSync(path.join(root,'src/LocalLayout.cs'),'utf8');
const fingerprints={
  __APP_VERSION__:version,
  __CONVERTER_SOURCE__:single.source,
  __CONVERTER_BINARY__:single.binary,
  __BATCH_SOURCE__:batch.source,
  __BATCH_BINARY__:batch.binary
};
let generated=helperTemplate;
for(const [marker,value] of Object.entries(fingerprints)){
  if(!generated.includes(marker))throw Error('Missing launcher build marker '+marker);
  generated=generated.replaceAll(marker,value);
}
fs.writeFileSync(helperSource,generated);
try{run(compiler,['/nologo','/target:winexe','/r:System.Windows.Forms.dll','/r:System.Drawing.dll','/r:System.Web.Extensions.dll','/out:'+path.join(dest,'启动文档拼版.exe'),helperSource,path.join(root,'src/ConversionDiskCache.cs'),path.join(root,'src/PowerPointBatchClient.cs'),path.join(root,'src/DraftStore.cs')]);}
finally{fs.rmSync(helperSource,{force:true});}
const guide=fs.readFileSync(path.join(root,'src/使用说明.txt'),'utf8');
fs.writeFileSync(path.join(dest,'使用说明.txt'),guide.replace(/^文档拼版[^\r\n]*\r?\n/,'文档拼版 v'+version+' · 本地使用说明\n'));
fs.cpSync(path.join(root,'licenses'),path.join(dest,'第三方许可说明'),{recursive:true});
fs.unlinkSync(path.join(dest,'core.cjs'));
console.log('Ready: '+dest);
