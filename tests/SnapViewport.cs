using System;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Drawing;
using System.Windows.Forms;

internal sealed class Viewport : Form
{
    const BindingFlags Flags=BindingFlags.Public|BindingFlags.Static|BindingFlags.NonPublic|BindingFlags.Instance;
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point point);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hwnd,uint mode);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd,out int pid);
    [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr hwnd,ref Point point);
    [DllImport("dwmapi.dll")] static extern int DwmFlush();
    protected override bool ShowWithoutActivation {get{return true;}}
    protected override void OnPaint(PaintEventArgs e) {
        e.Graphics.Clear(Color.FromArgb(34,110,70));
        using(var blue=new SolidBrush(Color.FromArgb(50,80,190)))e.Graphics.FillRectangle(blue,Width/2,0,Width/2,Height);
    }
    static void Displays(Assembly engine) {
        foreach(var l in Screen.AllScreens)foreach(var r in Screen.AllScreens) {
            if(l.Bounds.Right!=r.Bounds.Left) continue;
            var y=Math.Max(l.WorkingArea.Top,r.WorkingArea.Top)+120;
            if(y+180>=Math.Min(l.WorkingArea.Bottom,r.WorkingArea.Bottom))continue;
            var area=new Rectangle(r.Bounds.Left-164,y,328,156);
            using(var sample=new Viewport{TopMost=true,FormBorderStyle=FormBorderStyle.None,ShowInTaskbar=false,
                StartPosition=FormStartPosition.Manual,AutoScaleMode=AutoScaleMode.None,Bounds=area}){
                sample.Show();sample.Bounds=area;
                sample.Refresh(); Application.DoEvents(); DwmFlush();
                if(sample.Bounds!=area)throw new Exception("Test window repositioned");
                var inner=area;inner.Inflate(-16,-16);
                for(int x=inner.Left;x<inner.Right;x+=12)for(int j=inner.Top;j<inner.Bottom;j+=12)
                    if(WindowFromPoint(new Point(x,j))!=sample.Handle)throw new Exception("Test window occluded");
                // 只读本进程有色测试矩形的内区。不保存屏幕文件。
                var grab=engine.GetType("DefuSnap.Program").GetMethod("Grab",Flags);
                using(var image=(Bitmap)grab.Invoke(null,new object[]{inner})){
                    var a=image.GetPixel(inner.Width/2-1,50);
                    var b=image.GetPixel(inner.Width/2,50);
                    if(a.G<=a.B || b.G>=b.B)throw new Exception("Cross-monitor boundary mismatch");
                }
                var scale=engine.GetType("DefuSnap.SnapUi").GetMethod("MonitorScale",Flags);
                Console.WriteLine("PASS physical cross-monitor seam, origin={0}, scales={1} / {2}",l.Bounds.Location,
                    scale.Invoke(null,new object[]{l.Bounds.Location}), scale.Invoke(null,new object[]{r.Bounds.Location}));
                return;
            }
        }
        Console.WriteLine("SKIP adjacent monitors not present");
    }

    static void CheckWindow(IntPtr hwnd,int pid,Rectangle area) {
        int current;
        if(GetWindowThreadProcessId(hwnd,out current)==0 || current!=pid)throw new Exception("Isolated browser moved or closed");
        for(int x=area.Left;x<area.Right;x+=16)for(int y=area.Top;y<area.Bottom;y+=16)
            if(GetAncestor(WindowFromPoint(new Point(x,y)),2)!=hwnd)throw new Exception("Isolated viewport is occluded");
    }
    // 局限到本次 Chromium 子进程的自建样张，任何窗口切换立即失败。图像只存在于内存。
    static void Live(Assembly engine,string[] args) {
        var hwnd=new IntPtr(long.Parse(args[2]));
        var pid=int.Parse(args[3]);
        var origin=new Point(315,150);
        if(!ClientToScreen(hwnd,ref origin))throw new Exception("No client area");
        var area=new Rectangle(origin,new Size(585,555));
        CheckWindow(hwnd,pid,area);
        var bridgeType=engine.GetType("DefuSnap.ScrollBridge");
        var stitchType=engine.GetType("DefuSnap.Stitcher");
        var grab=engine.GetType("DefuSnap.Program").GetMethod("Grab",Flags);
        using(var bridge=(IDisposable)Activator.CreateInstance(bridgeType,area,IntPtr.Zero,0,IntPtr.Zero)){
            bridgeType.GetProperty("Pace").SetValue(bridge,false,null);
            CheckWindow(hwnd,pid,area);
            using(var frame=(Bitmap)grab.Invoke(null,new object[]{area}))
            using(var stitch=(IDisposable)Activator.CreateInstance(stitchType,frame,0)){
                int height=frame.Height;
                for(int i=0;i<3;i++){
                    CheckWindow(hwnd,pid,area);
                    if(!(bool)bridgeType.GetMethod("TargetVisible",Flags).Invoke(bridge,null))throw new Exception("Window guard");
                    if(!(bool)bridgeType.GetMethod("Step",new Type[]{typeof(bool),typeof(int)}).Invoke(bridge,new object[]{false,1}))
                        throw new Exception("Window rejected scroll");
                    System.Threading.Thread.Sleep(550);
                    DwmFlush();
                    CheckWindow(hwnd,pid,area);
                    using(var next=(Bitmap)grab.Invoke(null,new object[]{area})){
                        if(!(bool)stitchType.GetMethod("Add",Flags).Invoke(stitch,new object[]{next}))throw new Exception("No new frame");
                        var size=(Size)stitchType.GetProperty("Size").GetValue(stitch,null);
                        if(size.Height<=height || size.Width!=frame.Width)throw new Exception("No native scroll");
                        height=size.Height;
                    }
                }
                if((bool)stitchType.GetProperty("HasHoles").GetValue(stitch,null))throw new Exception("Native stitch gap");
                Console.WriteLine("PASS native WM_MOUSEWHEEL + Grab + Stitcher, {0} x {1}",frame.Width,height);
            }
        }
    }
    static void Stitch(Assembly engine,string[] args) {
        Type type=engine.GetType("DefuSnap.Stitcher");
        using(var first=new Bitmap(args[1]))
        using(var stitch=(IDisposable)Activator.CreateInstance(type,first,0)){
            int height=first.Height;
            for(int i=2;i<args.Length;i++){
                using(var image=new Bitmap(args[i])){
                    if(!(bool)type.GetMethod("Add",Flags).Invoke(stitch,new object[]{image}))
                        throw new Exception("Frame not joined: "+i+" "+type.GetProperty("Status").GetValue(stitch,null));
                    var size=(Size)type.GetProperty("Size").GetValue(stitch,null);
                    if(size.Height<=height || size.Width!=first.Width)throw new Exception("No vertical advance");
                    height=size.Height;
                }
            }
            if((bool)type.GetProperty("HasHoles").GetValue(stitch,null))throw new Exception("Unexpected gaps");
            using(var output=(Bitmap)type.GetMethod("Render",Flags).Invoke(stitch,new object[]{64000000})){
                if(output.Height!=height)throw new Exception("Unexpected output size");
                Console.WriteLine("PASS joined {0} frames, {1} x {2}",args.Length-1,output.Width,height);
            }
        }
    }
    [STAThread] static int Main(string[] args) {
        try{
            SetProcessDpiAwarenessContext(new IntPtr(-4));
            var engine=Assembly.LoadFrom(args[0]);
            if(args.Length==1)Displays(engine);
            else if(args[1]=="live")Live(engine,args);
            else Stitch(engine,args);
            return 0;
        } catch(Exception e){Console.Error.WriteLine(e);return 1;}
    }
}
