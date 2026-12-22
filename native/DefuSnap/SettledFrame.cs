using System;
using System.Drawing;

namespace DefuSnap
{
    // 间隔采样连续稳定的画面，容忍光标闪烁和少量动态图标。
    internal sealed class SettledFrame
    {
        const int Width=32, Height=20;
        readonly int[] colors=new int[Width*Height];
        long since=-1;
        internal void Reset() {since=-1;}
        internal bool Ready(Bitmap frame,long now)
        {
            int changed=0;
            for(int y=0;y<Height;y++) for(int x=0;x<Width;x++){
                int i=y*Width+x;
                int color=frame.GetPixel((2*x+1)*frame.Width/(2*Width),(2*y+1)*frame.Height/(2*Height)).ToArgb();
                if((color&0x00f8f8f8)!=(colors[i]&0x00f8f8f8))changed++;
                colors[i]=color;
            }
            if(since<0 || changed>colors.Length/64)since=now;
            return now-since>=75;
        }
    }
}
