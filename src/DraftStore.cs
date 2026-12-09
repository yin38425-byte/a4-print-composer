using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;

internal sealed class DraftStore : IDisposable {
    internal const int MaxManifestBytes=2*1024*1024;
    const long MaxDraftBytes=1024L*1024*1024;
    const long MaxStorageBytes=2*MaxDraftBytes;
    static readonly Regex DigestPattern=new Regex(@"\A[a-f0-9]{64}\z");
    static readonly Regex RevisionPattern=new Regex(@"\A[a-f0-9]{32}\z");
    readonly string directory,manifest;
    readonly Mutex gate;

    internal sealed class Header {
        public int version {get;set;}
        public string revision {get;set;}
        public string[] blobs {get;set;}
    }

    internal DraftStore(string directory){
        this.directory=Path.GetFullPath(directory);
        manifest=Path.Combine(this.directory,"draft.json");
        var key=ConversionDiskCache.Hash(Encoding.UTF8.GetBytes(this.directory.ToUpperInvariant()));
        gate=new Mutex(false,@"Local\A4PrintComposerDraft-"+key);
    }

    internal static bool IsDigest(string value){return value!=null&&DigestPattern.IsMatch(value);}
    internal static bool IsRevision(string value){return value=="none"||(value!=null&&RevisionPattern.IsMatch(value));}
    internal string CreateStage(){Directory.CreateDirectory(directory);return Path.Combine(directory,Guid.NewGuid().ToString("N")+".tmp");}
    string Blob(string digest){return Path.Combine(directory,digest+".bin");}

    T Locked<T>(Func<T> operation){
        bool acquired=false;
        try{
            try{acquired=gate.WaitOne(3000);}catch(AbandonedMutexException){acquired=true;}
            if(!acquired)throw new IOException("本机草稿正在保存，请重试");
            return operation();
        }finally{if(acquired)gate.ReleaseMutex();}
    }

    byte[] ReadManifest(){
        var file=new FileInfo(manifest);
        if(!file.Exists)return null;
        if(file.Length>MaxManifestBytes)throw new IOException("草稿记录过大");
        return File.ReadAllBytes(manifest);
    }

    static Header Parse(byte[] bytes){
        if(bytes==null)return null;
        Header header;
        try{header=new JavaScriptSerializer{MaxJsonLength=MaxManifestBytes}.Deserialize<Header>(Encoding.UTF8.GetString(bytes));}
        catch(ArgumentException){throw new IOException("草稿记录损坏");}
        if(header==null||header.version!=1||!IsRevision(header.revision)||header.revision=="none"||header.blobs==null||header.blobs.Length>200||header.blobs.Any(x=>!IsDigest(x))||header.blobs.Distinct().Count()!=header.blobs.Length)
            throw new IOException("草稿记录无效");
        return header;
    }

    internal byte[] Read(){return Locked(()=>ReadManifest());}

    internal FileStream OpenBlob(string digest){
        if(!IsDigest(digest))return null;
        return Locked(()=>{
            var current=Parse(ReadManifest());
            var path=Blob(digest);
            return current!=null&&current.blobs.Contains(digest)&&File.Exists(path)?new FileStream(path,FileMode.Open,FileAccess.Read,FileShare.Read|FileShare.Delete):null;
        });
    }

    internal void PutBlob(string digest,string stage){
        if(!IsDigest(digest))throw new IOException("草稿文件标识无效");
        Locked(()=>{
            string destination=Blob(digest);
            if(File.Exists(destination)){File.Replace(stage,destination,null);return true;}
            TrimStale(Parse(ReadManifest()),false);
            long usage=Directory.EnumerateFiles(directory,"*.bin").Sum(path=>new FileInfo(path).Length);
            if(usage+new FileInfo(stage).Length>MaxStorageBytes)throw new IOException("本机草稿存储空间不足");
            File.Move(stage,destination);
            return true;
        });
    }

    internal bool Publish(string expected,byte[] bytes){
        var next=Parse(bytes);
        return Locked(()=>{
            var previous=Parse(ReadManifest());
            if(expected!=(previous==null?"none":previous.revision))return false;
            if(next==null){
                if(previous!=null)File.Delete(manifest);
                TrimStale(null,true);
                return true;
            }
            long size=0;
            foreach(var digest in next.blobs){
                var file=new FileInfo(Blob(digest));
                if(!file.Exists)throw new IOException("草稿缺少原文件，请重新保存");
                size+=file.Length;
            }
            if(size>MaxDraftBytes)throw new IOException("草稿文件合计超过 1 GB");
            var stage=CreateStage();
            try{
                File.WriteAllBytes(stage,bytes);
                if(previous!=null)File.Replace(stage,manifest,null);else File.Move(stage,manifest);
            }finally{try{File.Delete(stage);}catch(IOException){}}
            TrimStale(next,false);
            return true;
        });
    }

    void TrimStale(Header header,bool clear){
        if(!Directory.Exists(directory))return;
        var retained=new HashSet<string>(header==null?new string[0]:header.blobs);
        var cutoff=DateTime.UtcNow.AddHours(-24);
        foreach(var path in Directory.EnumerateFiles(directory)){
            var name=Path.GetFileNameWithoutExtension(path);
            bool blob=Path.GetExtension(path)==".bin"&&IsDigest(name);
            bool stage=Path.GetExtension(path)==".tmp"&&RevisionPattern.IsMatch(name);
            try{
                if((blob&&!retained.Contains(name)&&(clear||File.GetLastWriteTimeUtc(path)<cutoff))||
                    (stage&&File.GetLastWriteTimeUtc(path)<cutoff))File.Delete(path);
            }catch(IOException){}catch(UnauthorizedAccessException){}
        }
    }

    public void Dispose(){gate.Dispose();}
}
