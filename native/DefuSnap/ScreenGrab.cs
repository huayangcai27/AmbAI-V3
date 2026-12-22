using System;
using System.IO;
using System.Drawing;
using System.Drawing.Imaging;
using System.Windows.Forms;
using System.Runtime.InteropServices;
namespace DefuSnap {
    internal static partial class Program
    {
        [DllImport("user32.dll")] internal static extern IntPtr GetDC(IntPtr window);
        [DllImport("user32.dll")] internal static extern int ReleaseDC(IntPtr window,IntPtr dc);
        [DllImport("gdi32.dll")] static extern bool BitBlt(IntPtr dest,int x,int y,int w,int h,IntPtr source,int sx,int sy,uint op);
        static bool CopyWithLayers(Graphics canvas,Rectangle area,Point offset){
            // CAPTUREBLT includes our per-pixel-alpha pin windows. The mouse is never drawn.
            const uint SRCCOPY=0x00CC0020, CAPTUREBLT=0x40000000;
            IntPtr screen=GetDC(IntPtr.Zero);
            if(screen==IntPtr.Zero)return false;
            try{
                IntPtr target=canvas.GetHdc();
                try{return BitBlt(target,offset.X,offset.Y,area.Width,area.Height,screen,area.Left,area.Top,SRCCOPY|CAPTUREBLT);}
                finally{canvas.ReleaseHdc(target);}
            }finally{ReleaseDC(IntPtr.Zero,screen);}
        }
        // PerMonitorV2 下相交矩形已是桌面物理像素。保留负原点，分屏取帧不重复乘 DPI。
        internal static Rectangle VisiblePart(Rectangle area, Rectangle display)
        {
            Rectangle part=Rectangle.Intersect(area,display);
            if (part.Width<=0 || part.Height<=0) return Rectangle.Empty;
            part.Offset(-area.Left,-area.Top);
            return part;
        }

        internal static Bitmap Grab(Rectangle area)
        {
            var image = new Bitmap(area.Width,area.Height,PixelFormat.Format32bppRgb);
            try {
                bool copied=false;
                using(var g=Graphics.FromImage(image)){
                    var displays=Screen.AllScreens;
                    if(displays.Length>1)g.Clear(Color.Black);
                    foreach(var display in displays){
                        Rectangle part=VisiblePart(area,display.Bounds);
                        if(part.IsEmpty)continue;
                        Point offset=part.Location;
                        part.Offset(area.Location);
                        if(!CopyWithLayers(g,part,offset))
                            g.CopyFromScreen(part.Location,offset,part.Size,CopyPixelOperation.SourceCopy);
                        copied=true;
                    }
                }
                if(!copied)throw new InvalidOperationException("选区不在可用显示器内，请重新选择。");
                HdrCapture.Correct(image,area);
                return image;
            } catch { image.Dispose();throw; }
        }

        internal static uint Modifiers(Keys keys){
            uint mod=0x4000; // MOD_NOREPEAT
            if((keys&Keys.Alt)!=0)mod|=1;
            if((keys&Keys.Control)!=0)mod|=2;
            if((keys&Keys.Shift)!=0)mod|=4;
            return mod;
        }
    }
}
