using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;

namespace DefuSnap
{
    // Snapshot z-order before showing the overlay. Do not query text, automation
    // providers or send messages to an unresponsive application while selecting.
    internal sealed class WindowTargets {
        [StructLayout(LayoutKind.Sequential)]
        struct Bounds {public int l,t,r,b;public Rectangle Rect{get{return Rectangle.FromLTRB(l,t,r,b);}}}
        delegate bool Visitor(IntPtr h,IntPtr param);
        [DllImport("user32.dll")]static extern bool EnumWindows(Visitor visit,IntPtr l);
        [DllImport("user32.dll")]static extern bool EnumChildWindows(IntPtr h,Visitor visit,IntPtr l);
        [DllImport("user32.dll")]static extern bool IsWindowVisible(IntPtr h);
        [DllImport("user32.dll")]static extern bool IsIconic(IntPtr h);
        [DllImport("user32.dll")]static extern bool GetWindowRect(IntPtr h,out Bounds r);
        [DllImport("dwmapi.dll")]static extern int DwmGetWindowAttribute(IntPtr h,int attr,out Bounds r,int size);
        [DllImport("dwmapi.dll",EntryPoint="DwmGetWindowAttribute")]static extern int DwmValue(IntPtr h,int attr,out int r,int size);
        sealed class Target {internal IntPtr Handle; internal Rectangle Box; internal List<Rectangle> Children;}
        readonly List<Target> top=new List<Target>();
        readonly Rectangle area;
        readonly Bitmap screen;
        public WindowTargets(Rectangle desktop,Bitmap frozen){
            area=desktop;screen=frozen;
            EnumWindows(delegate(IntPtr h,IntPtr unused){
                if(!IsWindowVisible(h)||IsIconic(h))return true;
                int hidden;
                if(DwmValue(h,14,out hidden,4)==0 && hidden!=0)return true;
                Bounds r;
                if(DwmGetWindowAttribute(h,9,out r,16)!=0 && !GetWindowRect(h,out r))return true;
                var b=Relative(r.Rect);
                if(b.Width>=12&&b.Height>=12)top.Add(new Target{Box=b,Handle=h});
                return top.Count<512;
            },IntPtr.Zero);
        }
        Rectangle Relative(Rectangle r){r.Intersect(area);r.Offset(-area.X,-area.Y);return r;}
        public List<Rectangle> At(Point p,Rectangle display){
            var options=new List<Rectangle>();
            foreach(var target in top)if(target.Box.Contains(p)){
                if(target.Children==null){
                    var list=target.Children=new List<Rectangle>();int remaining=720;
                    EnumChildWindows(target.Handle,delegate(IntPtr h,IntPtr unused){
                        Bounds r;
                        if(IsWindowVisible(h)&&GetWindowRect(h,out r)){
                            var b=Rectangle.Intersect(Relative(r.Rect),target.Box);
                            if(b.Width>=38&&b.Height>=22&&b!=target.Box)list.Add(b);
                        }
                        return --remaining>0;
                    },IntPtr.Zero);
                    list.Sort(delegate(Rectangle a,Rectangle b){return ((long)a.Width*a.Height).CompareTo((long)b.Width*b.Height);});
                }
                foreach(var child in target.Children)if(child.Contains(p)&&!options.Contains(child))options.Add(child);
                options.Add(target.Box);
                break;
            }
            if(!options.Contains(display))options.Add(display);
            return options;
        }
        // Detect panel boundaries in owner-drawn applications (browsers, WPF).
        // Use only strong lines spanning several samples so character strokes
        // don't cause frequent target switches.
        static unsafe bool Line(byte* start,int along,int step){
            int found=0;
            for(int j=-5;j<=5;j++){
                var a=start+j*along;var b=a-step;
                int delta=Math.Abs(a[0]-b[0])+Math.Abs(a[1]-b[1])+Math.Abs(a[2]-b[2]);
                if(delta>=39)found++;
                if(found+(5-j)<9)return false;
            }
            return found>=9;
        }
        static unsafe int Seek(byte* p,int along,int step,int pos,int min,int max,int sign){
            for(int i=pos+(sign>0?1:0);i>min && i<max;i+=sign)
                if(Line(p+(i-pos)*step,along,step))return i;
            return sign<0?min:max;
        }
        public unsafe Rectangle PanelAt(Point p,Rectangle box){
            box.Intersect(new Rectangle(Point.Empty,screen.Size));
            if(box.Width<110||box.Height<80 || !box.Contains(p) || screen.PixelFormat!=PixelFormat.Format32bppRgb)return Rectangle.Empty;
            var bits=screen.LockBits(new Rectangle(0,0,screen.Width,screen.Height),ImageLockMode.ReadOnly,screen.PixelFormat);
            try{
                byte* src=(byte*)bits.Scan0;int stride=bits.Stride;
                int x=Math.Max(box.Left+25,Math.Min(box.Right-26,p.X)),y=Math.Max(box.Top+20,Math.Min(box.Bottom-21,p.Y));
                byte* vertical=src+stride*y+4*p.X;
                byte* horizontal=src+stride*p.Y+4*x;
                int left=Seek(vertical,stride*4,4,p.X,box.Left,box.Right,-1),right=Seek(vertical,stride*4,4,p.X,box.Left,box.Right,1);
                int t=Seek(horizontal,20,stride,p.Y,box.Top,box.Bottom,-1),b=Seek(horizontal,20,stride,p.Y,box.Top,box.Bottom,1);
                var r=Rectangle.FromLTRB(left,t,right,b);
                if(r.Width<70||r.Height<36||!r.Contains(p)||r.Width>=box.Width-9&&r.Height>=box.Height-9)return Rectangle.Empty;
                return r;
            }finally{screen.UnlockBits(bits);}
        }
    }
}
