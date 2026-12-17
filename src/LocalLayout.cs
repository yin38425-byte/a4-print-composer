using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

public static class LocalLayout {
    static TcpListener listener;
    static string root, token, origin;
    static ConversionDiskCache conversionCache;
    static PowerPointBatchClient powerPointBatch;
    static DraftStore drafts;
    static readonly System.Collections.Concurrent.ConcurrentDictionary<string,string> previews=new System.Collections.Concurrent.ConcurrentDictionary<string,string>();
    static volatile bool running=true;
    // Each Office family has its own COM server. Keep conversions within one
    // family serialized while allowing mixed Word/Excel/PowerPoint batches.
    static readonly object wordConversionLock=new object();
    static readonly object sheetConversionLock=new object();
    static readonly object slideConversionLock=new object();
    const int MaxBytes=100*1024*1024;
    const string AppVersion="__APP_VERSION__";
    [STAThread]
    public static int Main(string[] args) {
        string statePath=null, url=null;
        bool headless=args.Length>0 && args[0]=="--headless";
        try {
            root=AppDomain.CurrentDomain.BaseDirectory;
            if(!File.Exists(Path.Combine(root,"index.html")) || !File.Exists(Path.Combine(root,"OfficeConvert.exe")))
                throw new FileNotFoundException("请先完整解压交付包，再打开启动程序。index.html与OfficeConvert.exe需要和启动程序放在一起。");
            string runtime=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"LocalLayout");
            Directory.CreateDirectory(runtime);
            var cachePath=headless&&args.Length>1?Path.GetFullPath(args[1]):Path.Combine(runtime,"ConversionCache");
            conversionCache=new ConversionDiskCache(cachePath,root,
                "__CONVERTER_SOURCE__","__CONVERTER_BINARY__","__BATCH_SOURCE__","__BATCH_BINARY__");
            if(!headless||args.Length>2)drafts=new DraftStore(headless?args[2]:Path.Combine(runtime,"Draft"));
            var batchExe=Path.Combine(root,"OfficeBatch.exe");
            if(File.Exists(batchExe))powerPointBatch=new PowerPointBatchClient(slideConversionLock,batchExe);
            token=Guid.NewGuid().ToString("N");
            listener=new TcpListener(IPAddress.Loopback,0); listener.Start(8);
            origin="http://127.0.0.1:"+((IPEndPoint)listener.LocalEndpoint).Port;
            url=origin+"/"+token+"/";
            // Installation folders may be read-only; never write runtime state there.
            statePath=Path.Combine(runtime,"session-"+Process.GetCurrentProcess().Id+".txt");
            File.WriteAllText(statePath,url,Encoding.UTF8);
            var thread=new Thread(Accept); thread.IsBackground=true; thread.Start();
            if(headless) {Thread.Sleep(30*60*1000);}
            else {
                Application.EnableVisualStyles();
                var form=new Form {Text="文档拼版 v"+AppVersion+" · 本地助手",Width=550,Height=240,StartPosition=FormStartPosition.CenterScreen};
                var text=new Label {Text="本地助手正在运行 · v"+AppVersion+"\n\nWord、Excel、PPT、PDF、图片可在浏览器中一起排版。\n处理文件时请保留此窗口；关闭后停止转换服务。",Dock=DockStyle.Fill,Padding=new Padding(20),AutoSize=false};
                var address=new TextBox {Text=url,ReadOnly=true,Dock=DockStyle.Bottom};
                var button=new Button {Text="打开排版页面",Dock=DockStyle.Bottom,Height=38};
                var clearCache=new Button {Text="清除转换缓存",Dock=DockStyle.Bottom,Height=32};
                clearCache.Click+=(s,e)=>{
                    try {conversionCache.Clear();MessageBox.Show("已清除本机现有的转换缓存。","文档拼版");}
                    catch(IOException){MessageBox.Show("缓存正在使用中，请稍后再试。","文档拼版");}
                    catch(UnauthorizedAccessException){MessageBox.Show("暂时没有清除缓存的权限。","文档拼版");}
                };
                button.Click+=(s,e)=>OpenBrowser(url); form.Controls.Add(text); form.Controls.Add(address); form.Controls.Add(clearCache); form.Controls.Add(button);
                form.Shown+=(s,e)=>OpenBrowser(url); Application.Run(form);
            }
        } catch(Exception e) {
            string error="无法启动文档拼版：\n"+e.Message;
            Console.Error.WriteLine(error);
            if(!headless)MessageBox.Show(error,"启动失败",MessageBoxButtons.OK,MessageBoxIcon.Error);
            return 1;
        } finally {
            running=false;if(listener!=null)listener.Stop();
            if(Monitor.TryEnter(slideConversionLock))try{if(powerPointBatch!=null)powerPointBatch.Close();}finally{Monitor.Exit(slideConversionLock);}
            try{if(statePath!=null && File.ReadAllText(statePath,Encoding.UTF8)==url)File.Delete(statePath);}catch{}
        }
        return 0;
    }
    static void OpenBrowser(string url) {
        try{Process.Start(new ProcessStartInfo(url){UseShellExecute=true});}
        catch(Exception){MessageBox.Show("本地助手已启动。浏览器未能自动打开，请复制窗口中的地址，粘贴到Edge或Chrome地址栏。","打开浏览器",MessageBoxButtons.OK,MessageBoxIcon.Information);}
    }
    static void Accept() {
        while(running)try {var client=listener.AcceptTcpClient();Task.Run(()=>Handle(client));}catch{if(!running)return;}
    }
    static void ReplyHeader(NetworkStream stream,int status,string type,long length) {
        string headers="HTTP/1.1 "+status+" Result\r\nContent-Type: "+type+"\r\nContent-Length: "+length+"\r\nConnection: close\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nContent-Security-Policy: default-src 'self' blob: data:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; frame-src blob:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'\r\n\r\n";
        byte[] h=Encoding.ASCII.GetBytes(headers);stream.Write(h,0,h.Length);
    }
    static void Reply(NetworkStream stream,int status,string type,byte[] body) {
        ReplyHeader(stream,status,type,body.Length);stream.Write(body,0,body.Length);
    }
    static void Fail(NetworkStream s,int code,string message){Reply(s,code,"text/plain; charset=utf-8",Encoding.UTF8.GetBytes(message));}
    static bool SupportedExtension(string ext) {
        return ext=="docx"||ext=="doc"||ext=="rtf"||ext=="xls"||ext=="xlsx"||ext=="ppt"||ext=="pptx";
    }
    static string OfficeEngine(string ext) {
        if(ext=="ppt"||ext=="pptx")return Type.GetTypeFromProgID("PowerPoint.Application")!=null?"PowerPoint.Application":"KWPP.Application";
        if(ext=="xls"||ext=="xlsx")return Type.GetTypeFromProgID("Excel.Application")!=null?"Excel.Application":"KET.Application";
        return Type.GetTypeFromProgID("Word.Application")!=null?"Word.Application":"KWPS.Application";
    }
    static bool ClientDisconnected(TcpClient client) {
        try {return client.Client.Poll(0,SelectMode.SelectRead)&&client.Client.Available==0;}
        catch(SocketException){return true;}
        catch(ObjectDisposedException){return true;}
    }
    static string ReceiveInput(NetworkStream stream,string path,int remaining) {
        var buffer=new byte[64*1024];
        using(var file=File.Create(path))
        using(var hash=System.Security.Cryptography.SHA256.Create()){
            while(remaining>0){
                int read=stream.Read(buffer,0,Math.Min(remaining,buffer.Length));
                if(read==0)throw new IOException("文件未传完");
                file.Write(buffer,0,read);
                hash.TransformBlock(buffer,0,read,null,0);
                remaining-=read;
            }
            hash.TransformFinalBlock(buffer,0,0);
            return BitConverter.ToString(hash.Hash).Replace("-","").ToLowerInvariant();
        }
    }
    static bool WaitForConversionSlot(object gate,TcpClient client) {
        var timer=Stopwatch.StartNew();
        while(!ClientDisconnected(client)&&timer.ElapsedMilliseconds<300000)
            if(Monitor.TryEnter(gate,250))return true;
        return false;
    }
    static async Task Handle(TcpClient client) {
        using(client) {client.ReceiveTimeout=15000;client.SendTimeout=15000;using(var s=client.GetStream())try {
            var header=new List<byte>();int b;
            while((b=s.ReadByte())!=-1) {header.Add((byte)b);int n=header.Count;
                if(n>16384){Fail(s,431,"请求头过长");return;}
                if(n>=4 && header[n-4]==13 && header[n-3]==10 && header[n-2]==13 && header[n-1]==10)break;
            }
            var lines=Encoding.ASCII.GetString(header.ToArray()).Split(new[]{"\r\n"},StringSplitOptions.None);
            var req=lines[0].Split(' ');if(req.Length!=3){Fail(s,400,"请求无效");return;}
            var fields=new Dictionary<string,string>(StringComparer.OrdinalIgnoreCase);
            for(int i=1;i<lines.Length;i++){int p=lines[i].IndexOf(':');if(p>0){string key=lines[i].Substring(0,p);if(fields.ContainsKey(key)){Fail(s,400,"请求头重复");return;}fields[key]=lines[i].Substring(p+1).Trim();}}
            string host;if(!fields.TryGetValue("Host",out host)||host!=origin.Substring(7)){Fail(s,403,"仅允许本机页面访问");return;}
            string suppliedOrigin;if(fields.TryGetValue("Origin",out suppliedOrigin)&&suppliedOrigin!=origin){Fail(s,403,"来源不匹配");return;}
            if(fields.ContainsKey("Transfer-Encoding")){Fail(s,400,"不支持分块请求");return;}
            if(req[0]=="GET" && req[1]=="/"+token+"/") {
                string html=File.ReadAllText(Path.Combine(root,"index.html"),Encoding.UTF8).Replace("__SESSION_TOKEN__",token)
                    .Replace("__LOCAL_DRAFT_AVAILABLE__",drafts==null?"0":"1");
                Reply(s,200,"text/html; charset=utf-8",Encoding.UTF8.GetBytes(html));return;
            }
            if(req[0]=="GET" && req[1]=="/"+token+"/health") {Reply(s,200,"application/json",Encoding.UTF8.GetBytes("{\"local\":true,\"version\":\""+AppVersion+"\"}"));return;}
            if(req[0]=="GET" && req[1]=="/"+token+"/assets/print-worker.js"){
                var file=Path.Combine(root,"assets","print-worker.js");
                if(!File.Exists(file)){Fail(s,404,"缺少后台排版资源，请完整解压交付包");return;}
                Reply(s,200,"text/javascript; charset=utf-8",File.ReadAllBytes(file));return;
            }
            string assetPrefix="/"+token+"/assets/pdfjs/";
            if(req[0]=="GET" && req[1].StartsWith(assetPrefix)) {
                string name=req[1].Substring(assetPrefix.Length);
                if(!System.Text.RegularExpressions.Regex.IsMatch(name,@"\A(pdf\.min\.mjs|pdf\.worker\.min\.mjs|cmaps/[A-Za-z0-9_.-]+\.bcmap|standard_fonts/[A-Za-z0-9_.-]+\.(pfb|ttf))\z")) {Fail(s,404,"资源不存在");return;}
                string file=Path.Combine(root,"assets","pdfjs",name.Replace('/',Path.DirectorySeparatorChar));
                if(!File.Exists(file)){Fail(s,404,"缺少预览资源，请完整解压交付包");return;}
                Reply(s,200,name.EndsWith(".mjs")?"text/javascript; charset=utf-8":"application/octet-stream",File.ReadAllBytes(file));return;
            }
            string auth;
            if(!fields.TryGetValue("X-Local-Token",out auth)||auth!=token){Fail(s,403,"请求未授权");return;}
            var draftPath="/"+token+"/draft";
            if(req[1]==draftPath||req[1].StartsWith(draftPath+"/",StringComparison.Ordinal)){
                HandleDraft(s,req[0],req[1].Substring(draftPath.Length),fields);return;
            }
            var previewPrefix="/"+token+"/slide-preview/";
            if(req[0]=="GET"&&req[1].StartsWith(previewPrefix,StringComparison.Ordinal)){
                // Wait only for a registered conversion. The converter publishes
                // the complete preview by rename. Never hold a thread or Office
                // lock while waiting for it, or follow a reused ticket to a new job.
                string ticket=req[1].Substring(previewPrefix.Length),path,active;
                if(previews.TryGetValue(ticket,out path)){
                    var wait=Stopwatch.StartNew();
                    while(!File.Exists(path)&&wait.ElapsedMilliseconds<8000){
                        if(!running||ClientDisconnected(client))return;
                        await Task.Delay(65).ConfigureAwait(false);
                        if(!previews.TryGetValue(ticket,out active)||active!=path)break;
                    }
                    byte[] data=null;
                    try{
                        var file=new FileInfo(path);
                        if(file.Exists&&file.Length>0&&file.Length<=MaxBytes)data=File.ReadAllBytes(path);
                    }catch(IOException){}
                    if(data!=null){Reply(s,200,"application/pdf",data);return;}
                }
                Reply(s,204,"application/pdf",new byte[0]);return;
            }
            var cachePrefix="/"+token+"/conversion-cache/";
            if(req[0]=="GET"&&req[1].StartsWith(cachePrefix,StringComparison.Ordinal)){
                var parts=req[1].Substring(cachePrefix.Length).Split('/');
                if(parts.Length!=2||!SupportedExtension(parts[0])||!System.Text.RegularExpressions.Regex.IsMatch(parts[1],@"\A[a-f0-9]{64}\z")){
                    Fail(s,400,"转换缓存请求无效");return;
                }
                var cached=conversionCache.Read(conversionCache.Key(OfficeEngine(parts[0]),parts[0],parts[1]));
                if(cached!=null)Reply(s,200,"application/pdf",cached);
                else Reply(s,204,"application/pdf",new byte[0]);
                return;
            }
            if(req[0]!="POST"||!req[1].StartsWith("/"+token+"/convert/",StringComparison.Ordinal)){Fail(s,403,"请求未授权");return;}
            string ext=req[1].Substring(("/"+token+"/convert/").Length);
            if(!SupportedExtension(ext)){Fail(s,415,"支持 DOCX、DOC、RTF、XLS、XLSX、PPT、PPTX");return;}
            int length;string len;
            if(!fields.TryGetValue("Content-Length",out len)||!int.TryParse(len,out length)||length<1||length>MaxBytes){Fail(s,413,"文件应为1字节至100MB");return;}
            object conversionLock=ext=="ppt"||ext=="pptx"?slideConversionLock:
                ext=="xls"||ext=="xlsx"?sheetConversionLock:wordConversionLock;
            string job=Path.Combine(Path.GetTempPath(),"local-layout-"+Guid.NewGuid().ToString("N"));Directory.CreateDirectory(job);
            try{
                var input=Path.Combine(job,"input."+ext);var output=Path.Combine(job,"output.pdf");
                var digest=ReceiveInput(s,input,length);
                // A second file of the same family waits for Office to close. A cancelled
                // request leaves the queue without starting an Office process.
                if(!WaitForConversionSlot(conversionLock,client)){
                    if(!ClientDisconnected(client))Fail(s,409,"同类型文档仍在转换，请稍后重试");
                    return;
                }
                try{
                    if(ClientDisconnected(client))return;
                    var engine=OfficeEngine(ext);
                    var key=conversionCache.Key(engine,ext,digest);
                    var cached=conversionCache.Read(key);
                    if(cached!=null){Reply(s,200,"application/pdf",cached);return;}
                    Action<byte[]> send=pdf=>{
                        if(ClientDisconnected(client))return;
                        conversionCache.Write(key,pdf);
                        Reply(s,200,"application/pdf",pdf);
                    };
                    string batch,previewId=null;
                    bool preview=engine=="PowerPoint.Application"&&fields.TryGetValue("X-Layout-Preview",out previewId)&&
                        System.Text.RegularExpressions.Regex.IsMatch(previewId,@"\A[a-f0-9]{32}\z")&&previews.TryAdd(previewId,output+".preview.pdf");
                    try{
                        if(powerPointBatch!=null&&engine=="PowerPoint.Application"&&fields.TryGetValue("X-Layout-Batch",out batch)&&System.Text.RegularExpressions.Regex.IsMatch(batch,@"\A[a-f0-9]{32}\z"))
                            powerPointBatch.Convert(batch,input,output,send,preview);
                        else {
                            if(conversionLock==slideConversionLock&&powerPointBatch!=null)powerPointBatch.Close();
                            ConvertDocument(input,output,engine,send,preview);
                        }
                    }finally{
                        string ignored;
                        if(preview)previews.TryRemove(previewId,out ignored);
                    }
                }finally{Monitor.Exit(conversionLock);}
            }finally{try{Directory.Delete(job,true);}catch{}}
        }catch(Exception e){try{Fail(s,422,e.Message);}catch{}}}}
    static void HandleDraft(NetworkStream stream,string method,string path,Dictionary<string,string> headers){
        if(drafts==null){Fail(stream,404,"本机草稿不可用");return;}
        if(path==""&&method=="GET"){
            var manifest=drafts.Read();
            Reply(stream,manifest==null?204:200,"application/json; charset=utf-8",manifest??new byte[0]);return;
        }
        if(path==""&&(method=="PUT"||method=="DELETE")){
            string expected;
            if(!headers.TryGetValue("X-Layout-Draft-Base",out expected)||!DraftStore.IsRevision(expected)){
                Fail(stream,400,"草稿版本请求无效");return;
            }
            byte[] data=null;
            if(method=="PUT"){
                int length=DraftBodyLength(headers,DraftStore.MaxManifestBytes);
                data=new byte[length];
                for(int offset=0;offset<length;){
                    int read=stream.Read(data,offset,length-offset);
                    if(read==0)throw new IOException("草稿未传完");
                    offset+=read;
                }
            }
            if(!drafts.Publish(expected,data))Fail(stream,409,"另一窗口已更新草稿");
            else Reply(stream,204,"text/plain",new byte[0]);
            return;
        }
        const string prefix="/blob/";
        string digest=path.StartsWith(prefix,StringComparison.Ordinal)?path.Substring(prefix.Length):null;
        if(!DraftStore.IsDigest(digest)){Fail(stream,404,"草稿资源不存在");return;}
        if(method=="GET"){
            using(var blob=drafts.OpenBlob(digest)){
                if(blob==null){Fail(stream,404,"草稿文件不存在");return;}
                ReplyHeader(stream,200,"application/octet-stream",blob.Length);blob.CopyTo(stream);
            }
        }else if(method=="PUT"){
            int length=DraftBodyLength(headers,MaxBytes);
            var stage=drafts.CreateStage();
            try{
                if(ReceiveInput(stream,stage,length)!=digest){Fail(stream,422,"草稿文件校验不一致");return;}
                drafts.PutBlob(digest,stage);
                Reply(stream,204,"text/plain",new byte[0]);
            }finally{try{File.Delete(stage);}catch(IOException){}}
        }else Fail(stream,405,"草稿操作不受支持");
    }
    static int DraftBodyLength(Dictionary<string,string> headers,int maximum){
        string value;int length;
        if(!headers.TryGetValue("Content-Length",out value)||!int.TryParse(value,out length)||length<=0||length>maximum)
            throw new IOException("草稿文件大小超出限制");
        return length;
    }
    static void ConvertDocument(string input,string output,string engine,Action<byte[]> onReady,bool preview) {
            var info=new ProcessStartInfo(Path.Combine(root,"OfficeConvert.exe"),"\""+input+"\" \""+output+"\" "+engine) {UseShellExecute=false,CreateNoWindow=true,RedirectStandardError=true,RedirectStandardOutput=true};
            if(preview)info.Arguments+=" --preview";
            using(var process=Process.Start(info)) {
                var errors=new StringBuilder();
                process.ErrorDataReceived+=(sender,e)=>{if(e.Data!=null)lock(errors){if(errors.Length<8192)errors.AppendLine(e.Data);}};
                process.BeginErrorReadLine();
                var ready=Task.Factory.StartNew(()=>process.StandardOutput.ReadLine());
                if(!ready.Wait(300000)){process.Kill();throw new Exception("文档转换超时，未生成结果。请检查是否有办公软件弹窗，或文档过于复杂。");}
                if(ready.Result!="OK") {
                    if(process.WaitForExit(5000))process.WaitForExit();else process.Kill();
                    string error;lock(errors)error=errors.ToString();
                    throw new Exception(String.IsNullOrWhiteSpace(error)?"办公软件转换失败，请确认相应桌面版可正常使用":error);
                }
                // The export is complete, but Office shutdown can take many seconds,
                // especially for presentations with embedded media. Send the PDF now.
                try {onReady(File.ReadAllBytes(output));}
                finally {
                    try {if(!process.WaitForExit(300000))process.Kill();}catch{}
                }
            }
    }
}
