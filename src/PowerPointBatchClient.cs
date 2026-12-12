using System;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Threading;

// Serialized by the same gate as the one-file presentation converter.
internal sealed class PowerPointBatchClient {
    readonly object gate;
    readonly string executable;
    readonly int timeoutMs,idleMs;
    Process worker;
    Timer idle;
    string batchId;
    int idleRevision;

    internal PowerPointBatchClient(object gate,string executable,int timeoutMs=300000,int idleMs=2500){
        this.gate=gate;this.executable=executable;this.timeoutMs=timeoutMs;this.idleMs=idleMs;
    }

    internal void Convert(string batch,string input,string output,Action<byte[]> send,bool preview=false){
        if(worker!=null&&(batchId!=batch||worker.HasExited))Close();
        CancelIdle();
        if(worker==null){
            worker=Process.Start(new ProcessStartInfo(executable){UseShellExecute=false,CreateNoWindow=true,RedirectStandardInput=true,RedirectStandardOutput=true});
            batchId=batch;
        }
        bool keep=false;
        try {
            worker.StandardInput.WriteLine(Field(input)+" "+Field(output)+(preview?" --preview":""));
            worker.StandardInput.Flush();
            string status=ReadStatus();
            if(status=="OK"){
                try{send(File.ReadAllBytes(output));}
                finally{
                    // A PDF already sent remains valid even if Office fails to close it.
                    try{keep=ReadStatus()=="DONE";}catch(IOException){}
                }
                return;
            }
            keep=status.StartsWith("ERROR ",StringComparison.Ordinal);
            if(keep||status.StartsWith("STOP ",StringComparison.Ordinal))
                throw new IOException("PowerPoint 转换失败："+Encoding.UTF8.GetString(System.Convert.FromBase64String(status.Substring(status.IndexOf(' ')+1))));
            throw new IOException("PowerPoint 转换助手返回了无法识别的状态，请重试");
        } finally {if(keep)ScheduleIdle();else Close();}
    }

    string ReadStatus(){
        var read=worker.StandardOutput.ReadLineAsync();
        try{if(!read.Wait(timeoutMs))throw new IOException("PowerPoint 转换超时，请检查办公软件是否弹窗，或重试当前文件");}
        catch(AggregateException error){throw new IOException("PowerPoint 转换助手的连接中断，请重试",error.InnerException);}
        if(read.Result==null)throw new IOException("PowerPoint 转换助手已退出，请重试");
        return read.Result;
    }

    static string Field(string value){return System.Convert.ToBase64String(Encoding.UTF8.GetBytes(value));}

    void CancelIdle(){
        idleRevision++;
        if(idle!=null){idle.Dispose();idle=null;}
    }

    void ScheduleIdle(){
        int revision=idleRevision;
        idle=new Timer(_=>{lock(gate){if(revision==idleRevision)Close();}},null,idleMs,Timeout.Infinite);
    }

    internal void Close(){
        CancelIdle();
        var process=worker;
        worker=null;batchId=null;
        if(process==null)return;
        using(process){
            try{process.StandardInput.Close();}catch(IOException){}
            try{if(!process.WaitForExit(5000)){process.Kill();process.WaitForExit(1000);}}
            catch(InvalidOperationException){}
            catch(System.ComponentModel.Win32Exception){}
        }
    }
}
