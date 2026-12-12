using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

internal static class OfficeBatchEntry {
    [STAThread]
    public static int Main() {return OfficeConvert.RunPowerPointBatch();}
}

public static partial class OfficeConvert {
    internal static int RunPowerPointBatch() {
        dynamic app=null;
        uint officePid=0;
        try {
            string line;
            while((line=Console.ReadLine())!=null) {
                var paths=line.Split(' ');
                bool preview=paths.Length==3&&paths[2]=="--preview";
                if(paths.Length!=2&&!preview)return 2;
                string input=DecodeBatchField(paths[0]),output=DecodeBatchField(paths[1]);
                try {
                    var ext=Path.GetExtension(input).ToLowerInvariant();
                    if(ext!=".ppt"&&ext!=".pptx")throw new Exception("仅支持 PPT 或 PPTX");
                    if(new FileInfo(input).Length>100*1024*1024)throw new Exception("文件超过100MB");
                    Validate(input,ext);
                } catch(Exception error) {WriteBatchError("ERROR",error.Message);continue;}

                if(app==null) {
                    var existing=Process.GetProcessesByName("POWERPNT");
                    try {
                        int session=Process.GetCurrentProcess().SessionId;
                        foreach(var process in existing)if(process.SessionId==session&&!process.HasExited)
                            throw new Exception("PowerPoint 已打开，请保存并关闭后重试");
                    }
                    finally{foreach(var process in existing)process.Dispose();}
                    var type=Type.GetTypeFromProgID("PowerPoint.Application");
                    if(type==null)throw new Exception("未找到 PowerPoint 桌面版");
                    app=Activator.CreateInstance(type);
                    try{GetWindowThreadProcessId(new IntPtr((int)app.HWND),out officePid);}catch{}
                }
                if(!IsUnattendedPresentationApp(app))throw new Exception("PowerPoint 有已打开的窗口，请保存并关闭后重试");
                if(!ConvertBatchPresentation(app,input,output,preview))return 1;
            }
            return 0;
        } catch(Exception error) {WriteBatchError("STOP",error.Message);return 1;}
        finally {
            if(app!=null){
                bool quit=false;
                try{if(IsUnattendedPresentationApp(app)){app.Quit();quit=true;}}catch{}
                try{Marshal.FinalReleaseComObject((object)app);}catch{}
                if(quit&&officePid!=0)try{using(var process=Process.GetProcessById((int)officePid))process.WaitForExit(3000);}catch{}
            }
        }
    }

    static bool IsUnattendedPresentationApp(dynamic app) {
        return (int)app.Presentations.Count==0&&(int)app.Visible==0;
    }

    static bool ConvertBatchPresentation(dynamic app,string input,string output,bool preview) {
        dynamic doc=null;
        Exception failure=null;
        bool cleanupFailed=false;
        int oldAlerts=(int)app.DisplayAlerts,oldSecurity=(int)app.AutomationSecurity;
        try {
            app.DisplayAlerts=1;
            app.AutomationSecurity=3;
            doc=OpenPresentation(app,input);
            ExportPresentation(doc,output,null,preview);
            if(!File.Exists(output)||new FileInfo(output).Length<5)throw new Exception("没有生成PDF");
            WriteBatchLine("OK");
        } catch(Exception error) {failure=error;}
        finally {
            if(doc!=null){
                try{doc.Saved=-1;doc.Close();}catch{cleanupFailed=true;}
                try{Marshal.FinalReleaseComObject((object)doc);}catch{cleanupFailed=true;}
            }
            try{app.AutomationSecurity=oldSecurity;app.DisplayAlerts=oldAlerts;}catch{cleanupFailed=true;}
        }
        if(failure!=null)WriteBatchError(cleanupFailed?"STOP":"ERROR",failure.Message);
        else WriteBatchLine(cleanupFailed?"STOP":"DONE");
        return !cleanupFailed;
    }

    static string DecodeBatchField(string value){return Encoding.UTF8.GetString(Convert.FromBase64String(value));}
    static void WriteBatchError(string kind,string message){
        WriteBatchLine(kind+" "+Convert.ToBase64String(Encoding.UTF8.GetBytes(message)));
    }
    static void WriteBatchLine(string line){Console.WriteLine(line);Console.Out.Flush();}
}
