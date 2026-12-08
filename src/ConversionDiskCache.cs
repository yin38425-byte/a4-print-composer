using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using Microsoft.Win32;

internal sealed class ConversionDiskCache {
    const long MaxBytes=128L*1024*1024;
    const int MaxFiles=24;
    static readonly TimeSpan Lifetime=TimeSpan.FromDays(7);
    readonly object gate=new object();
    readonly string directory, converterDigest;

    public ConversionDiskCache(string directory,string converter) {
        this.directory=directory;
        try {converterDigest=Hash(File.ReadAllBytes(converter));Trim(false);}
        catch(IOException) {}catch(UnauthorizedAccessException) {}
    }

    public static string Hash(byte[] bytes) {
        using(var sha=SHA256.Create())return BitConverter.ToString(sha.ComputeHash(bytes)).Replace("-","").ToLowerInvariant();
    }

    // Fall back to a fresh export when the local engine cannot be identified.
    public string Key(string engine,string extension,string digest) {
        if(converterDigest==null)return null;
        try {
            var clsid=Registry.GetValue(@"HKEY_CLASSES_ROOT\"+engine+@"\CLSID","",null) as string;
            if(String.IsNullOrEmpty(clsid))return null;
            var command=Registry.GetValue(@"HKEY_CLASSES_ROOT\CLSID\"+clsid+@"\LocalServer32","",null) as string;
            if(String.IsNullOrEmpty(command))return null;
            var match=Regex.Match(command.Trim(),@"^(?:""([^""]+)""|(.+?\.exe)(?=\s|$))",RegexOptions.IgnoreCase);
            if(!match.Success)return null;
            var exe=new FileInfo(Environment.ExpandEnvironmentVariables(match.Groups[1].Success?match.Groups[1].Value:match.Groups[2].Value));
            if(!exe.Exists)return null;
            var version=FileVersionInfo.GetVersionInfo(exe.FullName).FileVersion;
            var printer=extension=="ppt"||extension=="pptx"?"":new System.Drawing.Printing.PrinterSettings().PrinterName;
            return Hash(Encoding.UTF8.GetBytes(String.Join("\n",new[]{"v1",converterDigest,engine,exe.FullName,version,exe.Length.ToString(),exe.LastWriteTimeUtc.Ticks.ToString(),printer,extension,digest})));
        } catch(Exception) {return null;}
    }

    public byte[] Read(string key) {
        if(key==null)return null;
        lock(gate)try {
            var file=new FileInfo(Path.Combine(directory,key+".pdf"));
            if(!file.Exists||file.Length>MaxBytes)return null;
            if(DateTime.UtcNow-file.LastWriteTimeUtc>Lifetime){file.Delete();return null;}
            var data=File.ReadAllBytes(file.FullName);
            if(IsPdf(data))return data;
            file.Delete();
        } catch(IOException) {}catch(UnauthorizedAccessException) {}
        return null;
    }

    public void Write(string key,byte[] pdf) {
        if(key==null||pdf.LongLength>MaxBytes||!IsPdf(pdf))return;
        lock(gate){
            var target=Path.Combine(directory,key+".pdf");
            var staging=Path.Combine(directory,key+"-"+Guid.NewGuid().ToString("N")+".tmp");
            try {
                Directory.CreateDirectory(directory);
                if(!File.Exists(target)){
                    File.WriteAllBytes(staging,pdf);
                    File.Move(staging,target);
                }
                Trim(false);
            } catch(IOException) {}catch(UnauthorizedAccessException) {}
            finally {try {File.Delete(staging);}catch(IOException){}catch(UnauthorizedAccessException){}}
        }
    }

    public void Clear() {lock(gate)Trim(true);}

    void Trim(bool clear) {
        if(!Directory.Exists(directory))return;
        var now=DateTime.UtcNow;
        var files=new DirectoryInfo(directory).EnumerateFiles("*.pdf")
            .Where(f=>Regex.IsMatch(f.Name,@"\A[a-f0-9]{64}\.pdf\z")).OrderByDescending(f=>f.LastWriteTimeUtc);
        long bytes=0;int count=0;
        foreach(var file in files){
            if(clear||now-file.LastWriteTimeUtc>Lifetime||count==MaxFiles||file.Length>MaxBytes-bytes)file.Delete();
            else{bytes+=file.Length;count++;}
        }
        foreach(var file in new DirectoryInfo(directory).EnumerateFiles("*.tmp"))
            if(now-file.LastWriteTimeUtc>TimeSpan.FromHours(1)&&Regex.IsMatch(file.Name,@"\A[a-f0-9]{64}-[a-f0-9]{32}\.tmp\z"))file.Delete();
    }

    static bool IsPdf(byte[] data) {
        if(data.Length<10||data[0]!=37||data[1]!=80||data[2]!=68||data[3]!=70||data[4]!=45)return false;
        int offset=Math.Max(0,data.Length-1024);
        return Encoding.ASCII.GetString(data,offset,data.Length-offset).Contains("%%EOF");
    }
}
