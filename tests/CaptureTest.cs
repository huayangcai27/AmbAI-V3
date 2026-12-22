using System;
using System.Drawing;
using System.IO;
using System.Windows.Forms;
using System.Reflection;
using System.Collections.Generic;

public sealed class SampleSheetWindow {
    public object ActiveSheet=new object();
    public int Zoom=125,SplitColumn=1,SplitRow=2;
    public bool FreezePanes=true;
}

// 直接加载本次待验的程序文件，不在生产入口引入测试参数或更换屏幕采集实现。
// 不显示桌面、不读取真实画面，所有测试输入都是合成位图。
internal static class CaptureTest {
    static Assembly engine;
    const BindingFlags Static = BindingFlags.NonPublic | BindingFlags.Static;
    const BindingFlags Instance = BindingFlags.NonPublic | BindingFlags.Public | BindingFlags.Instance;
    static Type Component(string name) { return engine.GetType("DefuSnap." + name, true); }
    static void Check(bool ok,string label){ if(!ok) throw new Exception(label); }
    static object Call(object target,string name,params object[] args){
        return target.GetType().GetMethod(name,Instance).Invoke(target,args);
    }
    static void Selection(){
        var editorType = Component("EditorForm");
        using(var source = new Bitmap(1250,750))
        using(var editor = (Form)Activator.CreateInstance(editorType, source,new Rectangle(Point.Empty,source.Size),false)) {
            using(var g = Graphics.FromImage(source)) g.Clear(Color.White);
            Call(editor,"OnMouseDown",new MouseEventArgs(MouseButtons.Left,1,80,60,0));
            Call(editor,"OnMouseMove",new MouseEventArgs(MouseButtons.Left,1,620,360,0));
            Call(editor,"OnMouseUp",new MouseEventArgs(MouseButtons.Left,1,620,360,0));
            var selection = (Rectangle)editorType.GetField("selection",Instance).GetValue(editor);
            Check(selection==new Rectangle(80,60,540,300),"selection");
            Call(editor,"InvokeTool","Arrow");
            Call(editor,"CommitVector",new []{new Point(130,110),new Point(300,110)});
            Call(editor,"InvokeTool","Mask");
            Call(editor,"CommitVector",new []{new Point(200,180),new Point(350,290)});
            using (var output=(Bitmap)Call(editor,"FlattenSelection")){
                Check(output.Size==selection.Size,"crop");
                Check(output.GetPixel(180,170).ToArgb()==Color.Black.ToArgb(),"opaque mask");
                Check(output.GetPixel(120,50).ToArgb()!=Color.White.ToArgb(),"arrow");
            }
            Call(editor,"Undo",false);
            using(var output=(Bitmap)Call(editor,"FlattenSelection"))
                Check(output.GetPixel(180,170).ToArgb()==Color.White.ToArgb(),"undo");
            Call(editor,"Undo",true);
            using(var output=(Bitmap)Call(editor,"FlattenSelection"))
                Check(output.GetPixel(180,170).ToArgb()==Color.Black.ToArgb(),"redo");
        }
    }
    static void Stitch(int axis){
        int dx=axis==0?0:97,dy=axis==1?0:89;
        using(var page=new Bitmap(400+dx,280+dy)) {
            var r=new Random(42);
            for(int y=0;y<page.Height;y++)for(int x=0;x<page.Width;x++)
                page.SetPixel(x,y,Color.FromArgb(r.Next(256),r.Next(256),r.Next(256)));
            using(var first=page.Clone(new Rectangle(0,0,400,280),page.PixelFormat))
            using(var last=page.Clone(new Rectangle(dx,dy,400,280),page.PixelFormat))
            using(var stitch=(IDisposable)Activator.CreateInstance(Component("Stitcher"),first,axis)){
                Check((bool)Call(stitch,"Add",last),"scroll "+axis);
                using(var image=(Bitmap)Call(stitch,"Render",64000000)){
                    Check(image.Size==page.Size,"scroll size");
                    Check(image.GetPixel(36,36)==page.GetPixel(36,36),"scroll start");
                    Check(image.GetPixel(350+dx,250+dy)==page.GetPixel(350+dx,250+dy),"scroll end");
                }
            }
        }
    }
    static void Encode(Bitmap image,List<byte[]> parts,int slots,int budget){
        var rect = new Rectangle(Point.Empty,image.Size);
        Component("Program").GetMethod("Encode",Static).Invoke(null,new object[] { image,rect,parts,slots,budget });
    }
    static void Reject(Bitmap image,int slots,int budget){
        try { Encode(image,new List<byte[]>(),slots,budget); }
        catch(TargetInvocationException ex) {
            if(ex.InnerException is InvalidOperationException)return;
            throw;
        }
        throw new Exception("slot or byte budget");
    }
    static void Split() {
        using(var page=new Bitmap(90,18001)){
            page.SetPixel(0,0,Color.Red);page.SetPixel(0,18000,Color.Blue);
            int budget=40*1024*1024;
            var parts=new List<byte[]>();
            Encode(page,parts,2,budget);
            Check(parts.Count==2,"split count");
            using(var preview=(Form)Activator.CreateInstance(Component("SlicePreview"),Instance,null,
                new object[]{parts,new Rectangle(0,0,1440,900)},null)){
                var picture=(PictureBox)preview.GetType().GetField("picture",Instance).GetValue(preview);
                Check(((Bitmap)picture.Image).GetPixel(0,0).ToArgb()==Color.Red.ToArgb(),"first preview");
                Call(preview,"ShowPage",1);
                Check(((Bitmap)picture.Image).GetPixel(0,picture.Image.Height-1).ToArgb()==Color.Blue.ToArgb(),"second preview");
                Call(preview,"ShowPage",0);
                Check(((Bitmap)picture.Image).GetPixel(0,0).ToArgb()==Color.Red.ToArgb(),"previous preview");
            }
            using(var s0=new MemoryStream(parts[0]))
            using(var s1=new MemoryStream(parts[1]))
            using(var a=new Bitmap(s0))
            using(var b=new Bitmap(s1)){
                Check(a.Height+b.Height==page.Height && a.Width==page.Width && b.Width==page.Width,"split resolution");
                Check(a.GetPixel(0,0).ToArgb()==Color.Red.ToArgb() && b.GetPixel(0,b.Height-1).ToArgb()==Color.Blue.ToArgb(),"split order");
            }
            Reject(page,1,budget);
            Reject(page,2,1);
        }
    }
    static void LayoutAndFrames() {
        // 左侧 150% 屏在物理坐标 -2880 至 0，右侧 100% 屏从 x=0 开始、顶边低 180。
        var left=new Rectangle(-2880,-180,2880,1620);
        var right=new Rectangle(0,0,1920,1080);
        var desktop=Rectangle.Union(left,right);
        var visible=Component("Program").GetMethod("VisiblePart",Static);
        Check((Rectangle)visible.Invoke(null,new object[]{desktop,right})==new Rectangle(2880,180,1920,1080),"negative origin");
        var area=new Rectangle(-300,100,800,100);
        Check((Rectangle)visible.Invoke(null,new object[]{area,left})==new Rectangle(0,0,300,100),"mixed DPI left");
        Check((Rectangle)visible.Invoke(null,new object[]{area,right})==new Rectangle(300,0,500,100),"mixed DPI right");
        Check((Rectangle)visible.Invoke(null,new object[]{new Rectangle(50,-140,50,50),right})==Rectangle.Empty,"gap");
        var state=Activator.CreateInstance(Component("SettledFrame"),true);
        using(var img=new Bitmap(320,200)) {
            Check(!(bool)Call(state,"Ready",img,1L),"first");
            using(var g=Graphics.FromImage(img))g.Clear(Color.White);
            Check(!(bool)Call(state,"Ready",img,95L),"redrawing");
            Check(!(bool)Call(state,"Ready",img,120L),"still settling");
            Check((bool)Call(state,"Ready",img,181L),"stable");
        }
    }
    static void SheetGuard(){
        Type type=Component("ExcelViewport");
        var rect=Activator.CreateInstance(type.GetNestedType("NativeRect",BindingFlags.NonPublic));
        using(var viewport=(IDisposable)Activator.CreateInstance(type,Instance,null,new object[]{IntPtr.Zero,Point.Empty,rect},null)){
            var view=new SampleSheetWindow();
            type.GetField("window",Instance).SetValue(viewport,view);
            type.GetField("sheet",Instance).SetValue(viewport,view.ActiveSheet);
            type.GetField("zoom",Instance).SetValue(viewport,125.0);
            type.GetProperty("MinColumn",Instance).SetValue(viewport,2,null);
            type.GetProperty("MinRow",Instance).SetValue(viewport,3,null);
            Check((bool)Call(viewport,"SameSheet"),"frozen grid");
            view.SplitColumn=2;
            Check(!(bool)Call(viewport,"SameSheet"),"changed frozen columns");
            view.SplitColumn=1;view.Zoom=100;
            Check(!(bool)Call(viewport,"SameSheet"),"changed zoom");
            view.Zoom=125;view.ActiveSheet=new object();
            Check(!(bool)Call(viewport,"SameSheet"),"changed active sheet");
        }
    }
    [STAThread] public static int Main(string[] args){
        try{
            engine = Assembly.LoadFrom(args[0]);
            Component("Program").GetProperty("DataFolder",Static).SetValue(null,Path.GetFullPath("capture-profile"),null);
            Selection();
            Console.WriteLine("PASS selection, crop, arrow, redaction, undo, redo");
            for(int axis=0;axis<3;axis++) Stitch(axis);
            Console.WriteLine("PASS vertical, horizontal and two-axis stitch");
            Split();
            Console.WriteLine("PASS lossless split, ordering, count and byte limits");
            LayoutAndFrames();
            Console.WriteLine("PASS ordered preview, mixed-DPI physical coordinates, animation settling");
            SheetGuard();
            Console.WriteLine("PASS simulated Excel sheet, zoom and frozen pane guards");
            return 0;
        }catch(Exception ex){Console.Error.WriteLine(ex);return 1;}
    }
}
