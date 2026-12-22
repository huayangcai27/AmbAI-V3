using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Runtime.CompilerServices;

namespace DefuSnap
{
    // Translation-only registration.  The last accepted frame remains the
    // reference after an uncertain match: the user can always scroll back.
    internal sealed class Stitcher : IDisposable
    {
        // Scroll coordinates and registration stay at native resolution.
        // Only the final bitmap must fit in the editor / image import budget.
        // 240000 px occupies at most 1876 columns, below TileKey's stride.
        const int Side=128, OutputSide=60000, OutputPixels=64000000;
        const int CanvasSide=240000;
        static readonly int CanvasPixels=Environment.Is64BitProcess?256000000:96000000;
        internal bool AtLimit {get;private set;}
        internal Size RequestedSize {get;private set;}
        internal static bool FitsCanvas(Size size){
            return size.Width>0 && size.Height>0 && size.Width<=CanvasSide && size.Height<=CanvasSide &&
                   (long)size.Width*size.Height<=CanvasPixels;
        }
        internal static Size OutputSize(Size source,int pixelLimit=OutputPixels){
            double scale=Math.Min(1,Math.Min(OutputSide/(double)Math.Max(source.Width,source.Height),
                                             Math.Sqrt((double)pixelLimit/source.Width/source.Height)));
            return new Size(Math.Max(1,(int)Math.Floor(source.Width*scale)),
                            Math.Max(1,(int)Math.Floor(source.Height*scale)));
        }

        [StructLayout(LayoutKind.Sequential)]
        struct MemoryStatus {
            public uint length,load;
            public ulong ram,available,commit,availableCommit,address,availableAddress,extended;
        }
        [DllImport("kernel32.dll")]static extern bool GlobalMemoryStatusEx(ref MemoryStatus state);
        static bool Room(long bytes){
            var state=new MemoryStatus{length=(uint)Marshal.SizeOf(typeof(MemoryStatus))};
            if(!GlobalMemoryStatusEx(ref state))return false;
            return (ulong)bytes<=Math.Min(state.available,Math.Min(state.availableCommit,state.availableAddress));
        }
        // Allocate new tiles before changing geometry. A failed reservation
        // leaves the last accepted frame and every painted pixel intact.
        bool Reserve(Rectangle view,Size total,bool first){
            var fresh=new List<int>();
            for(int y=view.Top>>7;y<=((view.Bottom-1)>>7);y++)
            for(int x=view.Left>>7;x<=((view.Right-1)>>7);x++){
                int id=TileKey(x*Side,y*Side);
                if(!tiles.ContainsKey(id))fresh.Add(id);
            }
            if(fresh.Count==0)return true;
            var output=OutputSize(total);
            long bytes=fresh.Count*(Side*Side*6L+256)+4L*output.Width*output.Height;
            // Two reference arrays during startup, plus a new screen frame,
            // rendering space, transient registration data and system headroom.
            bytes+=(first?12L:4L)*w*h+256L*1024*1024;
            if(!Room(bytes))return false;
            try{
                foreach(int id in fresh)tiles.Add(id,new Tile());
                return true;
            }catch(OutOfMemoryException){
                foreach(int id in fresh)tiles.Remove(id);
                return false;
            }
        }
        readonly int w, h, axis;
        int[] before, after, samples, votes, matches;
        int sampleCount;
        bool rejected;
        Point? rejectedOffset;
        Point rejectedNative;
        public Point NativeHint {get;set;}
        int rejectedDirection;
        bool rejectedLock;
        readonly Dictionary<int,int> uniqueLines=new Dictionary<int,int>();
        readonly Dictionary<int,int> currentLines=new Dictionary<int,int>();
        readonly int[] prefixes;
        readonly Dictionary<int,int> uniqueVotes=new Dictionary<int,int>();
        int x0,y0,x1,y1;
        readonly List<Rectangle> gaps = new List<Rectangle>();
        readonly Dictionary<int,Tile> tiles = new Dictionary<int,Tile>();
        sealed class Tile
        {
            public readonly int[] color = new int[Side * Side];
            public readonly ushort[] weight = new ushort[Side * Side];
        }
        public string Status {get; private set;}
        public bool Unchanged {get; private set;}
        public bool LockBounds {get;set;}
        public int DirectionHint {get;set;}
        public Point? ExpectedOffset {get;set;}
        public Point Position {get; private set;}
        public Rectangle Bounds {get; private set;}
        public Size Size {get { return Bounds.Size; }}
        public bool HasHoles { get { return gaps.Count > 0; } }
        public double Coverage {get; private set;}
        public Point? Gap
        {
            get
            {
                int area = 0;
                Point? p = null;
                foreach (Rectangle r in gaps)
                {
                    if (area < r.Width*r.Height)
                    {
                        area = r.Width*r.Height;
                        p = new Point(r.Left + r.Width/2, r.Top + r.Height/2);
                    }
                }
                return p;
            }
        }
        public Stitcher(Bitmap first, int axis)
        {
            this.axis = axis; w = first.Width; h = first.Height;
            DirectionHint=-1;
            Bounds = new Rectangle(0,0,w,h);
            if(w<32 || h<32 || w>OutputSide || h>OutputSide || (long)w*h>OutputPixels)
                throw new ArgumentException("首帧应至少 32 × 32，总计不超过 6400 万像素，请重新框选。");
            if(!Reserve(Bounds,Size,true))throw new OutOfMemoryException("可用内存不足，请缩小选区后重试。");
            before = new int[w*h]; after = new int[w*h];
            samples = new int[240000];
            votes = new int[2*Math.Max(w,h) + 1]; matches = new int[Math.Max(w,h)];
            prefixes=new int[matches.Length];
            Read(first, before);
            Paint(before,Point.Empty);
            Coverage = 1;
            Status = "请缓慢滚动，保留重叠区域";
        }
        unsafe bool Read(Bitmap b, int[] buffer,bool compare=false)
        {
            if (b.Width != w || b.Height != h) throw new ArgumentException("截图尺寸发生变化");
            PixelFormat f = b.PixelFormat == PixelFormat.Format32bppRgb ?
                PixelFormat.Format32bppRgb : PixelFormat.Format32bppArgb;
            BitmapData data = b.LockBits(new Rectangle(0,0,w,h), ImageLockMode.ReadOnly, f);
            try
            {
                if(compare && data.Stride==w*4) {
                    // A stationary rejected frame must not keep running landmark
                    // search while the user considers the preview. Check all bits.
                    fixed(int* old=buffer) {
                        int* src=(int*)data.Scan0;
                        int n=w*h,j=0;
                        for(;j+1<n;j+=2)if(*(long*)(old+j)!=*(long*)(src+j))break;
                        if(j>=n || j==n-1 && old[j]==src[j])return false;
                    }
                }
                if (data.Stride == w*4) Marshal.Copy(data.Scan0, buffer, 0, w*h);
                else for(int y=0;y<h;y++) Marshal.Copy(IntPtr.Add(data.Scan0,y*data.Stride),buffer,y*w,w);
            }
            finally { b.UnlockBits(data); }
            return true;
        }

        [MethodImpl(MethodImplOptions.AggressiveInlining)]
        static int Dist(int a,int b)
        {
            int r = ((a>>16)&255) - ((b>>16)&255);
            int g = ((a>>8)&255) - ((b>>8)&255);
            int v = (a&255) - (b&255);
            return (r<0?-r:r)+(g<0?-g:g)+(v<0?-v:v);
        }

        // Deterministic, distributed sampling prevents large flat areas from
        // dominating the estimate. Only changed pixels can propose a motion.
        bool Prepare()
        {
            sampleCount=0;
            int step=Math.Max(1,(int)Math.Ceiling(Math.Sqrt(w*h/160000.0)));
            int mx=Math.Min(21,Math.Max(7,w/26)),my=Math.Min(21,Math.Max(7,h/26));
            int cx=w/8,cy=h/8;
            x0=w; y0=h; x1=y1=0;
            int[] a=before,b=after;
            for(int y=my;y<h-my;y+=step)
            {
                int start=mx+(y/step*53%step),stop=w-mx;
                for(int x=start,p=y*w+x;x<stop;x+=step,p+=step)
                {
                    if(a[p]==b[p] || Dist(a[p],b[p])<19) continue;
                    if(y>=cy && y<h-cy) {if(x<x0)x0=x; if(x>=x1)x1=x+1;}
                    if(x>=cx && x<w-cx) {if(y<y0)y0=y; if(y>=y1)y1=y+1;}
                    samples[sampleCount++]=p;
                }
            }
            int limit=Math.Max(7,w*h/(step*step*18000));
            Unchanged=sampleCount<limit;
            if(!Unchanged && (!ExpectedOffset.HasValue || ExpectedOffset.Value.IsEmpty))
                Unchanged=OverlayOnly(step,mx,my);
            if(!Unchanged && overlay!=null)
            {
                int n=0;
                for(int i=0;i<sampleCount;i++)
                    if(!overlay[samples[i]])samples[n++]=samples[i];
                sampleCount=n;
                if(n<limit)Unchanged=true;
            }
            if(x1<=x0 || w<160) {x0=w<160?2:mx; x1=w-x0;}
            if(y1<=y0 || h<160) {y0=h<160?2:my; y1=h-y0;}
            x0=Math.Min(x0,w/3); y0=Math.Min(y0,h/3);
            x1=Math.Max(x1,w-w/3); y1=Math.Max(y1,h-h/3);
            return !Unchanged;
        }
        const int Bands=48;
        bool[] overlay;
        void ClearOverlay()
        {
            if(overlay==null)overlay=new bool[w*h];
            else Array.Clear(overlay,0,overlay.Length);
        }
        void Mask(int left,int top,int right,int bottom,int pad)
        {
            if(right<left || bottom<top)return;
            left=Math.Max(0,left-pad);right=Math.Min(w-1,right+pad);
            top=Math.Max(0,top-pad);bottom=Math.Min(h-1,bottom+pad);
            for(int y=top;y<=bottom;y++)
                for(int p=y*w+left,end=y*w+right;p<=end;p++)overlay[p]=true;
        }
        readonly int[] columnActivity=new int[Bands], rowActivity=new int[Bands];
        static int MiddleGap(int[] bins)
        {
            int first=0,last=bins.Length-1;
            while(first<last && bins[first]==0)first++;
            while(last>first && bins[last]==0)last--;
            int gap=0,mid=-1,record=1;
            for(int i=first;i<=last;i++)
            {
                if(bins[i]>0){gap=0;continue;}
                if(++gap>record){record=gap;mid=i-gap/2;}
            }
            return mid;
        }
        bool PopupBox(int minX,int minY,int maxX,int maxY,int pixels,int step)
        {
            if(pixels==0)return true;
            int width=maxX-minX+1,height=maxY-minY+1;
            return width*2<w && height*2<h && width*height<w*h/7 &&
                (long)pixels*step*step*7>width*height;
        }
        bool LocalBoxes(bool vertical,int split,int step)
        {
            int minX=w,minY=h,maxX=0,maxY=0;
            int left=w,top=h,right=0,bottom=0,n=0;
            for(int i=0;i<sampleCount;i++)
            {
                int p=samples[i],x=p%w,y=p/w;
                if((vertical?y:x)<split)
                {
                    n++;
                    if(x<left)left=x;if(y<top)top=y;
                    if(x>right)right=x;if(y>bottom)bottom=y;
                }
                else
                {
                    if(x<minX)minX=x;if(y<minY)minY=y;
                    if(x>maxX)maxX=x;if(y>maxY)maxY=y;
                }
            }
            if(!PopupBox(left,top,right,bottom,n,step) ||
               !PopupBox(minX,minY,maxX,maxY,sampleCount-n,step))return false;
            ClearOverlay();
            Mask(left,top,right,bottom,step+2);
            Mask(minX,minY,maxX,maxY,step+2);
            return true;
        }
        // Entering, moving across, or leaving a table can repaint one or
        // two complete rows/columns or a pair of small tooltip rectangles.
        // Those changes are not evidence of scrolling. Keep the reference.
        bool OverlayOnly(int step,int mx,int my)
        {
            int width=w-2*mx,height=h-2*my;
            double lattice=width*(double)height/(step*step);
            if(sampleCount>lattice*0.48 || width<72 || height<64)return false;
            Array.Clear(columnActivity,0,Bands);Array.Clear(rowActivity,0,Bands);
            for(int i=0;i<sampleCount;i++)
            {
                int p=samples[i],x=p%w,y=p/w;
                columnActivity[(x-mx)*Bands/width]++;
                rowActivity[(y-my)*Bands/height]++;
            }
            int dense=(int)(lattice*0.57/Bands),rows=0,cols=0;
            for(int i=0;i<Bands;i++)
            {
                if(columnActivity[i]>dense)cols++;
                if(rowActivity[i]>dense)rows++;
            }
            if((rows>0 || cols>0) && rows<=12 && cols<=16)
            {
                int other=0,flat=0;
                for(int i=0;i<sampleCount;i++)
                {
                    int p=samples[i],x=(p%w-mx)*Bands/width,y=(p/w-my)*Bands/height;
                    bool col=columnActivity[x]>dense || (x>0&&columnActivity[x-1]>dense) ||
                        (x+1<Bands && columnActivity[x+1]>dense);
                    bool row=rowActivity[y]>dense || (y>0&&rowActivity[y-1]>dense) ||
                        (y+1<Bands && rowActivity[y+1]>dense);
                    if(!col && !row)other++;
                    if(Dist(before[p],before[p+1])<25 && Dist(after[p],after[p+1])<25 &&
                       Dist(before[p],before[p+w])<25 && Dist(after[p],after[p+w])<25)flat++;
                }
                if(other<=Math.Max(4,sampleCount/100) && flat*3>sampleCount)
                {
                    ClearOverlay();
                    for(int j=0;j<Bands;j++)
                    {
                        if(columnActivity[j]>dense)
                            Mask(mx+j*width/Bands,0,mx+(j+1)*width/Bands,h,width/Bands+1);
                        if(rowActivity[j]>dense)
                            Mask(0,my+j*height/Bands,w,my+(j+1)*height/Bands,height/Bands+1);
                    }
                    return true;
                }
            }
            if(sampleCount>lattice*0.28)return false;
            int gx=MiddleGap(columnActivity),gy=MiddleGap(rowActivity);
            if(LocalBoxes(false,gx<0?0:mx+gx*width/Bands,step))return true;
            return gy>=0 && LocalBoxes(true,my+gy*height/Bands,step);
        }
        struct Proposal
        {
            public Point delta;
            public int strength;
            public double error;
            public Proposal(int x,int y,int score) { delta = new Point(x,y); strength = score; error=1; }
        }
        readonly List<Proposal> candidates = new List<Proposal>();
        static void KeepBest(List<Proposal> best,Proposal item,int limit)
        {
            int n = best.Count;
            if (item.strength <= 0 || (n >= limit && item.strength <= best[n-1].strength)) return;
            int i = 0;
            while (i<n && best[i].strength >= item.strength) i++;
            best.Insert(i,item);
            if (n >= limit) best.RemoveAt(n);
        }
        [MethodImpl(MethodImplOptions.AggressiveInlining)]
        static bool Edge(int[] data,int p,int stride)
        {
            int c = data[p];
            return Dist(c,data[p-stride]) > 45 || Dist(c,data[p+stride]) > 45 ||
                Dist(c,data[p-stride*3]) > 65 || Dist(c,data[p+stride*3]) > 65;
        }
        [MethodImpl(MethodImplOptions.AggressiveInlining)]
        static bool Compatible(int[] a, int p, int[] b, int q, int s,int cross)
        {
            if (Dist(a[p],b[q]) > 96) return false;
            int error = Dist(a[p-s],b[q-s]) + Dist(a[p+s],b[q+s]);
            if (error > 205) return false;
            error += Dist(a[p-3*s],b[q-3*s]) + Dist(a[p+3*s],b[q+3*s]);
            if (error > 310) return false;
            return error + Dist(a[p-cross],b[q-cross]) + Dist(a[p+cross],b[q+cross]) <= 375;
        }
        void AxisCandidates(bool vertical, int drift)
        {
            int length = vertical ? h : w, s = vertical ? w : 1, cross = vertical ? 1 : w;
            int range = length - Math.Max(18,length/11);
            Array.Clear(votes,0,2*length+1);
            int budget = drift==0 ? Math.Min(144,Math.Max(58,150000/length)) : 58;
            for (int reverse=0;reverse<2;reverse++)
            {
                int[] a = reverse==0? before : after, b = reverse==0? after : before;
                int eligible = 0;
                for (int i=0;i<sampleCount;i++) if (Edge(a,samples[i],s)) eligible++;
                if (eligible==0) continue;
                int accumulator = eligible/2;
                for (int i=0;i<sampleCount;i++)
                {
                    int p = samples[i];
                    if (!Edge(a,p,s)) continue;
                    accumulator += budget;
                    if (accumulator < eligible) continue;
                    accumulator -= eligible;
                    int coord = vertical ? p/w : p%w;
                    int n=0, low = Math.Max(coord-range,4), high = Math.Min(length-4,coord+range+1);
                    int shift=(reverse==0?-drift:drift)*cross;
                    for (int k=low,q=p+s*(low-coord)+shift; k<high;k++,q+=s)
                    {
                        if (k==coord || !Compatible(a,p,b,q,s,cross)) continue;
                        matches[n++] = (reverse==0?coord-k:k-coord);
                    }
                    int value = 256/Math.Max(1,n);
                    for (int j=0;j<n;j++) votes[length+matches[j]] += value;
                }
            }
            List<Proposal> best = new List<Proposal>();
            for (int d=-range;d<=range;d++)
            {
                if (votes[length+d] < 16 || d==0) continue;
                int score = (int)(votes[length+d]*Math.Sqrt((double)length/(length-Math.Abs(d))));
                KeepBest(best,new Proposal(vertical?drift:d, vertical?d:drift, score),24);
            }
            candidates.AddRange(best);
        }
        // A second search for simultaneous X/Y movement uses two-dimensional
        // patch fingerprints. Common descriptors are dropped before voting.
        [MethodImpl(MethodImplOptions.AggressiveInlining)]
        static int Mix(int hash,int c)
        {
            return unchecked(hash*16777619 ^ ((c&0xf0f0f0)>>4));
        }
        int Fingerprint(int[] a,int p) { return Signature(a,p,w); }
        static int Signature(int[] a,int p,int w)
        {
            int v = Mix(37,a[p]);
            v=Mix(v,a[p-1]); v=Mix(v,a[p+1]); v=Mix(v,a[p-w]); v=Mix(v,a[p+w]);
            v=Mix(v,a[p-3*w-3]);v=Mix(v,a[p-3*w+3]);v=Mix(v,a[p+3*w-3]);v=Mix(v,a[p+3*w+3]);
            v=Mix(v,a[p-6*w+1]);v=Mix(v,a[p+6*w-1]);v=Mix(v,a[p+w-6]);v=Mix(v,a[p-w+6]);
            return v^(int)((uint)v>>16);
        }
        readonly int[] heads = new int[65536], links = new int[6500], keys = new int[6500], anchors = new int[6500];
        readonly byte[] frequency = new byte[65536];
        void DiagonalCandidates()
        {
            Array.Clear(heads,0,heads.Length); Array.Clear(frequency,0,frequency.Length);
            int count = 0, skip = Math.Max(1,(sampleCount+6399)/6400);
            for(int i=0;i<sampleCount;i+=skip)
            {
                int p=samples[i];
                if (!Edge(before,p,1) || !Edge(before,p,w)) continue;
                int key=Fingerprint(before,p), index=key&65535;
                if (frequency[index] >= 14) continue;
                frequency[index]++;
                count++;
                keys[count]=key; anchors[count]=p;
                links[count]=heads[index]; heads[index]=count;
            }
            if (count<3) return;
            Dictionary<int,int> bins = new Dictionary<int,int>();
            for (int y=7;y<h-7;y++)
            {
                int p=y*w+7;
                for (int x=7;x<w-7;x++,p++)
                {
                    if (after[p]==before[p] || !Edge(after,p,1) || !Edge(after,p,w)) continue;
                    int key=Fingerprint(after,p), index=key&65535;
                    if (frequency[index]>=14) continue;
                    for(int j=heads[index];j>0;j=links[j])
                    {
                        if (key!=keys[j]) continue;
                        int q=anchors[j];
                        int dy=q/w-y, dx=q%w-x;
                        if (dx==0 || dy==0 || Math.Abs(dy)>h*6/7 || Math.Abs(dx)>w*6/7) continue;
                        int id=(dy+h)*(w*2)+dx+w;
                        int n;
                        if (!bins.TryGetValue(id,out n) && bins.Count>64000) continue;
                        bins[id]=n+1;
                    }
                }
            }
            List<Proposal> best=new List<Proposal>();
            foreach(KeyValuePair<int,int> item in bins)
            {
                if (item.Value>=3) KeepBest(best,new Proposal(item.Key%(2*w)-w,item.Key/(2*w)-h,item.Value),8);
            }
            candidates.AddRange(best);
        }

        [MethodImpl(MethodImplOptions.AggressiveInlining)]
        static int Energy(int d) { return d<22 ? 0 : (d>320?298:d-22); }

        // Cheap bidirectional probe over actual changes. An all-white margin
        // cannot win simply by accounting for most of the overlapping area.
        double Probe(Point d)
        {
            int stride=d.Y*w+d.X;
            int startX=x0+Math.Max(0,-d.X),endX=x1-Math.Max(0,d.X);
            int startY=y0+Math.Max(0,-d.Y),endY=y1-Math.Max(0,d.Y);
            int error=0,signal=0,skip=Math.Max(1,sampleCount/1250),n=0;
            for(int i=skip/2;i<sampleCount;i+=skip)
            {
                int p=samples[i],x=p%w,y=p/w;
                int change=Energy(Dist(before[p],after[p]));
                if(x>=startX && x<endX && y>=startY && y<endY && (overlay==null || !overlay[p+stride]))
                {
                    error+=Energy(Dist(before[p+stride],after[p]));
                    signal+=change;n++;
                }
                if(x-d.X>=startX && x-d.X<endX && y-d.Y>=startY && y-d.Y<endY && (overlay==null || !overlay[p-stride]))
                {
                    error+=Energy(Dist(before[p],after[p-stride]));
                    signal+=change;n++;
                }
            }
            return signal<300 || n<8 ? 2.0 : (double)error/signal;
        }

        [MethodImpl(MethodImplOptions.AggressiveInlining)]
        static int Sum3(int a,int b,int c,int shift)
        { return ((a>>shift)&255)+((b>>shift)&255)+((c>>shift)&255); }

        // Fractional compositor movement redistributes ink between adjacent
        // pixels. Compare the integrated edge as well as the centre pixel.
        int EdgeError(int q,int p,int step)
        {
            int r=0;
            for(int k=0;k<24;k+=8)
            {
                int a=Sum3(before[q-step],before[q],before[q+step],k);
                int b=Sum3(after[p-step],after[p],after[p+step],k);
                r+=a>b?a-b:b-a;
            }
            return r;
        }
        double Validate(Point d)
        {
            int dx=d.X,dy=d.Y;
            int left=x0+Math.Max(0,-dx),top=y0+Math.Max(0,-dy);
            int right=x1-Math.Max(0,dx),bottom=y1-Math.Max(0,dy);
            int width=right-left,height=bottom-top;
            if(width<10 || height<10) return 2.0;
            if(!ExpectedOffset.HasValue && (width*7 < x1-x0 || height*7 < y1-y0))return 2.0;
            if(dx!=0 && y0>h/11 && width>260)
            {
                int edge=Math.Min(64,width/5);
                left+=edge; width-=edge;
            }
            int step=Math.Max(1,(int)Math.Sqrt(width*height/35000.0));
            int stride=dy*w+dx,dir=Math.Abs(dx)>Math.Abs(dy)?1:w;
            int bad=0,firstBadX=right,lastBadX=left,firstBadY=bottom,lastBadY=top;
            int count=0,corners=0,texture=0;
            int xMin=right,xMax=left,yMin=bottom,yMax=top;
            long residual=0,signal=0,edgeSignal=0;
            for(int y=top;y<bottom;y+=step)
            {
                int start=left+((y/step*37)%step);
                for(int x=start,p=y*w+start;x<right;x+=step,p+=step)
                {
                    int q=p+stride,source=before[q],dest=after[p];
                    if(overlay!=null && (overlay[p] || overlay[q]))continue;
                    if(source==dest && source==before[p] && source==after[q])continue;
                    int diff=Energy(Dist(source,dest));
                    int movement=Energy(Dist(before[p],dest))+Energy(Dist(source,after[q]));
                    if(diff==0 && movement==0)continue;
                    if(diff>84)
                    {
                        int smooth=EdgeError(q,p,dir);
                        if(smooth>455 && diff>215)
                        {
                            bad++;
                            if(x<firstBadX) firstBadX=x; if(x>lastBadX) lastBadX=x;
                            if(y<firstBadY) firstBadY=y; if(y>lastBadY) lastBadY=y;
                        }
                        if(smooth<430) diff=(diff+smooth/4)/3;
                    }
                    residual+=2*diff; signal+=movement;
                    if(movement<55)continue;
                    count++;
                    if(diff*3>movement)continue;
                    bool gx=Dist(source,before[q+1])>38 || Dist(source,before[q-1])>38;
                    bool gy=Dist(source,before[q+w])>38 || Dist(source,before[q-w])>38;
                    if(!gx && !gy)continue;
                    texture++;
                    if(gx && gy){corners++;edgeSignal+=movement;}
                    if(x<xMin)xMin=x;if(x>xMax)xMax=x;if(y<yMin)yMin=y;if(y>yMax)yMax=y;
                }
            }
            if(signal<1150 || count<8 || texture<6 || corners<4 || edgeSignal<530 ||
               xMax-xMin<Math.Min(12,width/14) || yMax-yMin<Math.Min(12,height/14)) return 2.0;
            if(bad>Math.Max(1,count/650))
            {
                if(overlay!=null)return 2.0;
                // A transient hover band can span several columns. Repeated
                // table rows with different labels instead disagree throughout
                // the viewport. Never discard a whole differing column.
                int badWidth=lastBadX-firstBadX,badHeight=lastBadY-firstBadY;
                if(badHeight*5>height || badWidth<width/4 && bad>Math.Max(3,count/70))
                    return 2.0;
            }
            return (double)residual/signal;
        }

        bool AlignedWithHint(Point d)
        {
            switch(DirectionHint)
            {
                case 0:return d.Y>0;case 1:return d.X>0;
                case 2:return d.Y<0;case 3:return d.X<0;
                default:return true;
            }
        }
        bool NearExpected(Point expected,out Point delta)
        {
            delta=Point.Empty;
            if(Math.Abs((long)expected.X)>w+3 || Math.Abs((long)expected.Y)>h+3) return false;
            bool horizontal=expected.X!=0,vertical=expected.Y!=0;
            double measured=Probe(expected);
            double best=0.52;
            int bestDistance=7;
            for(int i=horizontal?-3:0;i<=(horizontal?3:0);i++)
            for(int j=vertical?-3:0;j<=(vertical?3:0);j++)
            {
                Point d=new Point(expected.X+i,expected.Y+j);
                if(d.IsEmpty || Math.Abs(d.X)>=w || Math.Abs(d.Y)>=h) continue;
                double probe=Probe(d);
                if(probe>0.95)continue;
                int distance=Math.Abs(i)+Math.Abs(j);
                if(distance!=0 && (probe>measured+0.005 || probe>0.30))continue;
                double e=Validate(d);
                // Only correct Excel's native location if the nearby offset
                // is supported by much more than a blurred grid line.
                if(distance!=0 && e>0.15)continue;
                if(e+0.002<best || e<0.52 && Math.Abs(e-best)<0.002 && distance<bestDistance)
                {best=e;delta=d;bestDistance=distance;}
            }
            return !delta.IsEmpty;
        }
        static int ByError(Proposal a,Proposal b)
        {
            int c=a.error.CompareTo(b.error);
            return c==0?b.strength.CompareTo(a.strength):c;
        }
        bool Choose(out Point delta,out bool ambiguous)
        {
            delta=Point.Empty; ambiguous=false;
            for(int i=0;i<candidates.Count;i++)
            {
                Proposal c=candidates[i];
                c.error=Probe(c.delta);
                if(!AlignedWithHint(c.delta))c.error+=0.00001;
                candidates[i]=c;
            }
            candidates.Sort(ByError);
            double best=0.50,second=2.0;
            int tried=0,support=0;
            foreach(Proposal c in candidates)
            {
                if(c.error>0.86 || tried>=8 || (best<0.002 && c.error>0.008))break;
                tried++;
                double score=Validate(c.delta);
                if(score<0.002 && best<0.002 && support>0)
                {
                    int area=(w-Math.Abs(c.delta.X))*(h-Math.Abs(c.delta.Y));
                    int strongest=(w-Math.Abs(delta.X))*(h-Math.Abs(delta.Y));
                    if(area*3<strongest && c.strength*5<support)continue;
                }
                if(score<best)
                {
                    second=best;
                    best=score;
                    delta=c.delta;
                    support=c.strength;
                }
                else if(score<second) second=score;
            }
            ambiguous=!delta.IsEmpty && second-best<Math.Max(0.0015,best*0.025);
            return !delta.IsEmpty && !ambiguous;
        }
        bool Find(out Point delta,out bool ambiguous)
        {
            ambiguous=false;
            if(ExpectedOffset.HasValue) return NearExpected(ExpectedOffset.Value,out delta);
            candidates.Clear();
            if(axis!=1) AxisCandidates(true,0);
            if(axis!=0) AxisCandidates(false,0);
            if(Choose(out delta,out ambiguous))return true;
            if(ambiguous)return false;
            if(axis==2)
            {
                candidates.Clear();
                DiagonalCandidates();
                return Choose(out delta,out ambiguous);
            }
            candidates.Clear();
            for(int k=1;k<=3;k++)
            {
                AxisCandidates(axis==0,k);AxisCandidates(axis==0,-k);
            }
            return Choose(out delta,out ambiguous);
        }
        // Index sparse, distinctive corners of already pasted pixels on
        // demand. Never retain a list of full frame bitmaps. A jump back to
        // an old position must agree with the actual canvas, not only a hash.
        Dictionary<int,Point> landmarkIndex;
        static readonly Point Repeated=new Point(Int32.MinValue,Int32.MinValue);
        int Landmark(int[] a,int p,int stride)
        {
            int f=Signature(a,p,stride);
            if(w<120)return f;
            // A single Excel digit repeats in a whole column. Include both
            // sides of its cell to link that digit to the neighbouring text.
            for(int offset=9;offset<=30;offset+=3)
            {
                f=Mix(f,a[p-offset]);f=Mix(f,a[p+offset]);
                f=Mix(f,a[p-offset+stride*2]);f=Mix(f,a[p+offset-stride*2]);
            }
            return f;
        }
        void IndexCanvas()
        {
            landmarkIndex=new Dictionary<int,Point>();
            int step=Math.Max(2,(int)Math.Ceiling(Math.Sqrt(Bounds.Width*Bounds.Height/900000.0)));
            int margin=w<120?7:30;
            for(int y=Bounds.Top>>7;y<=((Bounds.Bottom-1)>>7);y++)
            for(int x=Bounds.Left>>7;x<=((Bounds.Right-1)>>7);x++)
            {
                Tile tile;
                if(!tiles.TryGetValue(TileKey(x*Side,y*Side),out tile))continue;
                int[] a=tile.color;
                for(int j=7;j<Side-7;j+=step)
                for(int i=margin+((j/step*17)%step);i<Side-margin;i+=step)
                {
                    int k=j*Side+i;
                    if(a[k]==0 || !Edge(a,k,1) || !Edge(a,k,Side)) continue;
                    int signature=Landmark(a,k,Side);
                    if(landmarkIndex.ContainsKey(signature))landmarkIndex[signature]=Repeated;
                    else landmarkIndex[signature]=new Point(x*Side+i,y*Side+j);
                }
            }
        }
        bool CheckCanvas(Point origin)
        {
            int step=Math.Max(1,(int)Math.Sqrt((w*h)/66000.0)),n=0,different=0,detail=0;
            int edgeX=Math.Max(x0,Math.Max(4,w/18)),edgeY=Math.Max(y0,Math.Max(4,h/18));
            for(int y=edgeY;y<y1 && y<h-3;y+=step)
            {
                int sy=y+origin.Y;
                if(sy<Bounds.Top || sy>=Bounds.Bottom)continue;
                int last=int.MinValue;
                Tile t=null;
                for(int x=edgeX+((y/step*37)%step);x<x1 && x<w-3;x+=step)
                {
                    int sx=x+origin.X;
                    if(sx<Bounds.Left || sx>=Bounds.Right)continue;
                    int id=TileKey(sx,sy);
                    if(last!=id){tiles.TryGetValue(id,out t);last=id;}
                    if(t==null)continue;
                    int c=t.color[(sy&(Side-1))*Side+(sx&(Side-1))];
                    if(c==0)continue;
                    int p=y*w+x;
                    n++;
                    if(Dist(c,after[p])>86)different++;
                    else if(Edge(after,p,1)&&Edge(after,p,w))detail++;
                }
            }
            return n>Math.Min(1300,w*h/5) && detail>=22 && different<=Math.Max(2,detail/65);
        }
        bool Relocate(out Point delta)
        {
            delta=Point.Empty;
            if(ExpectedOffset.HasValue || Bounds.Size==new Size(w,h))return false;
            if(landmarkIndex==null)IndexCanvas();
            Dictionary<long,int> counts=new Dictionary<long,int>();
            int highest=0,second=0;
            long winner=0;
            int margin=w<120?7:30;
            for(int y=7;y<h-7;y++)
            for(int x=margin,p=y*w+x;x<w-margin;x++,p++)
            {
                if(!Edge(after,p,1)||!Edge(after,p,w))continue;
                Point source;
                if(!landmarkIndex.TryGetValue(Landmark(after,p,w),out source) || source==Repeated)continue;
                int dx=source.X-x-Position.X,dy=source.Y-y-Position.Y;
                if((axis==0 && dx!=0)||(axis==1 && dy!=0)||(dx==0&&dy==0))continue;
                long key=((long)dx<<32)|(uint)dy;
                int count;
                if(!counts.TryGetValue(key,out count)&&counts.Count>60000)continue;
                counts[key]=count+1;
            }
            foreach(var b in counts)
            {
                if(b.Value>highest){second=highest;highest=b.Value;winner=b.Key;}
                else if(b.Value>second)second=b.Value;
            }
            if(highest<6 || highest*2<second*3)return false;
            Point move=new Point((int)(winner>>32),unchecked((int)winner));
            Point next=new Point(Position.X+move.X,Position.Y+move.Y);
            if(!CheckCanvas(next))return false;
            delta=move;
            return true;
        }

        // Densely sample the narrow strip often containing row/column
        // numbers. The general matcher ignores margins to suppress borders,
        // which can leave a repetitive grid with no unique anchors at all.
        static int LineHash(int[] pixels,int start,int step,int count){
            int key=29;
            for(int i=0,p=start;i<count;i++,p+=step)
                key=unchecked((key*16777619)^(pixels[p]&0xffffff));
            return key;
        }
        // A periodic list may contain unique-looking boundary fragments.
        // A second exact overlap is a reason to defer to full-frame matching.
        bool Alternative(int[] a,int[] b,int n,int expected){
            prefixes[0]=0;
            for(int i=1,k=0;i<n;i++){
                while(k>0 && b[k]!=b[i])k=prefixes[k-1];
                if(b[k]==b[i])k++;
                prefixes[i]=k;
            }
            int matched=0;
            for(int i=0;i<n;i++){
                while(matched>0 && b[matched]!=a[i])matched=prefixes[matched-1];
                if(b[matched]==a[i])matched++;
            }
            while(matched*4>=n){
                if(n-matched!=expected && matched!=n)return true;
                matched=prefixes[matched-1];
            }
            return false;
        }
        bool EdgeMotion(bool vertical,bool trailing,out Point delta){
            delta=Point.Empty;
            int length=vertical?h:w, across=vertical?w:h;
            int width=Math.Min(68,across/3), step=vertical?1:w, stride=vertical?w:1;
            int origin=step*(trailing?across-width:0);
            if(length<64 || width<16)return false;
            uniqueLines.Clear();currentLines.Clear();
            int changed=0;
            int run=Math.Max(5,Math.Min(32,length/8));
            // Use a band of consecutive scan lines. A glyph can be unique
            // even if each individual row of its bitmap repeats elsewhere.
            int ha=0,hb=0,power=1;
            for(int j=0;j<run;j++)power=unchecked(power*31);
            for(int i=0,p=origin;i<length;i++,p+=stride){
                int a=LineHash(before,p,step,width),b=LineHash(after,p,step,width);
                if(a!=b)changed++;
                ha=unchecked(ha*31+a);hb=unchecked(hb*31+b);
                if(i>=run){ha=unchecked(ha-matches[i-run]*power);hb=unchecked(hb-votes[i-run]*power);}
                matches[i]=a;votes[i]=b;
                if(i<run-1)continue;
                uniqueLines[ha]=uniqueLines.ContainsKey(ha)?-1:i;
                currentLines[hb]=currentLines.ContainsKey(hb)?-1:i;
            }
            if(changed<5 || uniqueLines.Count<6)return false;
            uniqueVotes.Clear();
            int best=0,runner=0,move=0;
            foreach(var line in currentLines){
                int k,i=line.Value;
                if(i<0 || !uniqueLines.TryGetValue(line.Key,out k) || k<0 || k==i)continue;
                int d=k-i;
                if(Math.Abs(d)*4>length*3)continue;
                int n;uniqueVotes.TryGetValue(d,out n);uniqueVotes[d]=++n;
                if(n>best){
                    if(d!=move)runner=best;
                    best=n;move=d;
                }else if(d!=move && n>runner)runner=n;
            }
            if(best<5 || runner*2>=best || Alternative(matches,votes,length,move) || Alternative(votes,matches,length,-move))return false;
            int begin=Math.Max(0,-move),end=Math.Min(length,length-move);
            int first=end,last=begin,count=0;
            // Require distributed exact agreement well beyond a tooltip.
            for(int i=begin;i<end;i++){
                int p=origin+i*stride,q=p+move*stride;
                bool motion=false;
                for(int j=0;j<width;j++,p+=step,q+=step){
                    if(((before[q]^after[p])&0xffffff)!=0)return false;
                    if(Dist(before[p],after[p])>=28)motion=true;
                }
                if(motion){count++;first=Math.Min(i,first);last=i;}
            }
            if(count<5 || last-first<Math.Max(12,(end-begin)/4))return false;
            // Labels alone cannot justify joining unrelated content.
            int shift=move*stride,skip=Math.Max(1,sampleCount/3000);
            for(int j=0;j<sampleCount;j+=skip){
                int p=samples[j],i=vertical?p/w:p%w;
                if(i>=begin && i<end && Dist(before[p+shift],after[p])>14)return false;
                if(i-move>=begin && i-move<end && Dist(before[p],after[p-shift])>14)return false;
            }
            delta=vertical?new Point(0,move):new Point(move,0);
            return true;
        }
        bool EdgeMotion(out Point delta){
            delta=Point.Empty;
            if(ExpectedOffset.HasValue)return false;
            bool vertical=axis==0 || (axis==2 && DirectionHint!=1 && DirectionHint!=3);
            if(EdgeMotion(vertical,false,out delta) || EdgeMotion(vertical,true,out delta))return true;
            return axis==2 && (EdgeMotion(!vertical,false,out delta) || EdgeMotion(!vertical,true,out delta));
        }
        public bool Add(Bitmap frame)
        {
            bool repeat=rejected && rejectedDirection==DirectionHint && rejectedOffset==ExpectedOffset && rejectedLock==LockBounds && rejectedNative==NativeHint;
            if(!Read(frame,after,repeat))return false;
            rejected=AtLimit=false;
            bool prepared=Prepare();
            rejectedNative=NativeHint;
            if(!ExpectedOffset.HasValue && !NativeHint.IsEmpty){
                if(AddNative(NativeHint))return true;
                if(AtLimit)return false;
                // A known displacement with no valid overlap must not collapse
                // to a smaller visually identical repetition.
                if(Math.Abs((long)NativeHint.X)*4>w*3L || Math.Abs((long)NativeHint.Y)*4>h*3L){
                    Unchanged=false;Status="滚动跨度过大，请回滚一点";return false;
                }
            }
            Point guide;
            if(NativeHint.IsEmpty && EdgeMotion(out guide) && AlignedWithHint(guide))
            {
                // Exact movement can exist even if only the row index changes.
                overlay=null;
                x0=y0=0;x1=w;y1=h;
                return Commit(guide,0,0);
            }
            if(!prepared)
            {
                rejected=true;rejectedOffset=ExpectedOffset;rejectedDirection=DirectionHint;rejectedLock=LockBounds;
                Status=Unchanged ? "画面未变化" : "细节不足，请回滚一点";
                return false;
            }
            Point delta;
            bool ambiguous;
            ambiguous=false;
            if (NativeHint.IsEmpty ? (!Find(out delta,out ambiguous) && !Relocate(out delta)) : !NearExpected(NativeHint,out delta))
            {
                rejected=true; rejectedDirection=DirectionHint; rejectedOffset=ExpectedOffset; rejectedLock=LockBounds;
                Status=ambiguous ? "图案重复，请回滚一点" : "未对齐，请回滚并慢移";
                return false;
            }
            int shiftX=axis==0?delta.X:0,shiftY=axis==1?delta.Y:0;
            if(shiftX!=0 || shiftY!=0)
            {
                delta.Offset(-shiftX,-shiftY);
                if(Math.Abs(driftX+shiftX)>8 || Math.Abs(driftY+shiftY)>8)
                {Status="请回到原来的滚动方向";return false;}
            }
            return Commit(delta,shiftX,shiftY);
        }
        // A natively reported scroll distance may resolve a perfectly
        // repeated list. It never bypasses an independent overlap check.
        // Called only after Add has loaded this candidate into 'after'.
        bool AddNative(Point d){
            if(d.IsEmpty || (axis==0 && d.X!=0) || (axis==1 && d.Y!=0) ||
               Math.Abs((long)d.X)*4>w*3L || Math.Abs((long)d.Y)*4>h*3L)return false;
            int l=Math.Max(0,-d.X),r=w-Math.Max(0,d.X);
            int t=Math.Max(0,-d.Y),b=h-Math.Max(0,d.Y);
            int n=0,bad=0,details=0,stride=w*d.Y+d.X;
            int step=Math.Max(1,(int)Math.Sqrt((r-l)*(b-t)/50000.0));
            for(int y=t+1;y<b-1;y+=step){
                for(int x=l+1+((y/step*17)%step);x<r-1;x+=step){
                    int p=y*w+x;
                    if(Dist(after[p],before[p+stride])>28)bad++;
                    else if(Dist(after[p],after[p+1])>40 || Dist(after[p],after[p+w])>40)details++;
                    n++;
                }
            }
            if(n<350 || details<20 || bad>Math.Max(2,details/90))return false;
            return Commit(d,0,0);
        }
        public bool AddAt(Bitmap frame,Point offset)
        {
            AtLimit=false;
            if(Math.Abs((long)offset.X)>w || Math.Abs((long)offset.Y)>h)
            {
                Unchanged=false; Status="位移超出视口，请回滚一点";
                return false;
            }
            Read(frame,after);
            Prepare();
            return Commit(offset,0,0);
        }
        int driftX,driftY;
        bool Commit(Point delta,int shiftX,int shiftY)
        {
            rejected=false;
            Unchanged=delta.IsEmpty;
            if(Unchanged){Status="画面未变化";return false;}
            Point next=new Point(Position.X+delta.X,Position.Y+delta.Y);
            Rectangle view = new Rectangle(next.X,next.Y,w,h);
            Rectangle combined = LockBounds ? Bounds : Rectangle.Union(Bounds,view);
            bool alreadyCovered=combined==Bounds && !HasHoles;
            bool fits=FitsCanvas(combined.Size);
            var visible=Rectangle.Intersect(view,combined);
            if(!fits || (!alreadyCovered && !visible.IsEmpty && !Reserve(visible,combined.Size,false))){
                AtLimit=true;
                RequestedSize=combined.Size;
                Status=!fits?"已达长图上限，可完成已截部分":"内存余量不足，可完成已截部分";
                return false;
            }
            Cover(combined,view);
            Position=next;
            driftX+=shiftX;driftY+=shiftY;
            if(!alreadyCovered) {Paint(after,delta);landmarkIndex=null;}
            overlay=null;
            int[] buffer=before; before=after; after=buffer;
            Status=HasHoles ? "已对齐，请继续补齐空白" : "已对齐";
            return true;
        }
        void GapRect(int l,int t,int r,int b)
        {
            if (l<r && t<b) gaps.Add(Rectangle.FromLTRB(l,t,r,b));
        }
        void Cover(Rectangle total, Rectangle view)
        {
            Rectangle a=Bounds;
            GapRect(total.Left,total.Top,total.Right,a.Top);
            GapRect(total.Left,a.Bottom,total.Right,total.Bottom);
            GapRect(total.Left,a.Top,a.Left,a.Bottom);
            GapRect(a.Right,a.Top,total.Right,a.Bottom);
            for(int i=gaps.Count-1;i>=0;i--)
            {
                Rectangle r=gaps[i], common=Rectangle.Intersect(r,view);
                if(common.Width<=0 || common.Height<=0) continue;
                gaps.RemoveAt(i);
                GapRect(r.Left,r.Top,r.Right,common.Top);
                GapRect(r.Left,common.Bottom,r.Right,r.Bottom);
                GapRect(r.Left,common.Top,common.Left,common.Bottom);
                GapRect(common.Right,common.Top,r.Right,common.Bottom);
            }
            Bounds=total;
            int missing=0;
            foreach (Rectangle r in gaps) missing+=r.Width*r.Height;
            Coverage=1.0-(double)missing/(Bounds.Width*Bounds.Height);
        }
        static int TileKey(int x,int y) { return (y>>7)*2048+(x>>7); }
        // Keep the pixels furthest from the moving edges. This handles sticky
        // headers and footers without resampling text or keeping every frame.
        void Paint(int[] frame,Point delta)
        {
            int maxX=Math.Min(w,Bounds.Right-Position.X),maxY=Math.Min(h,Bounds.Bottom-Position.Y);
            bool cropX=delta.X!=0 && (x0>26 || x1<w-26);
            bool cropY=delta.Y!=0 && (y0>26 || y1<h-26);
            for(int y=Math.Max(0,Bounds.Top-Position.Y);y<maxY;y++)
            {
                int sy=Position.Y+y, yOffset=(sy&(Side-1))*Side;
                int wy=axis==1 ? 0 : Math.Min(y,h-1-y);
                int oldY=y+delta.Y;
                bool pinnedY=cropY && (y<y0 || y>=y1);
                bool replaceY=cropY && oldY>=0 && oldY<h && (oldY<y0 || oldY>=y1);
                for(int x=Math.Max(0,Bounds.Left-Position.X);x<maxX;)
                {
                    int sx=Position.X+x, offset=sx&(Side-1);
                    int id=TileKey(sx,sy);
                    Tile tile=tiles[id];
                    int limit = Math.Min(maxX,x+Side-offset);
                    int[] color=tile.color;
                    ushort[] weight=tile.weight;
                    int row=Math.Max(0,Math.Min(h-1,y-driftY))*w;
                    for(int p=yOffset+offset,i=row+x;x<limit;x++,p++,i++)
                    {
                        int v=1+wy+(axis==0?0:Math.Min(x,w-1-x));
                        if(weight[p]!=0)
                        {
                            // Near a large scroll step, the midpoint of the
                            // overlap can lie inside a frozen Excel column.
                            // Prefer content visible on the moving side.
                            if(pinnedY || (cropX && (x<x0 || x>=x1)))continue;
                            int oldX=x+delta.X;
                            if(weight[p]>=v && !replaceY &&
                               !(cropX && oldX>=0 && oldX<w && (oldX<x0 || oldX>=x1))) continue;
                        }
                        weight[p]=(ushort)v;
                        int k=driftX==0?i:row+Math.Max(0,Math.Min(w-1,x-driftX));
                        color[p]=frame[k] | unchecked((int)0xff000000);
                    }
                }
            }
        }
        // Assemble a single row. Missing regions remain white if the user
        // deliberately completes an unfinished two-dimensional capture.
        void ReadRow(int y,int[] line){
            int row=(y&(Side-1))*Side;
            for(int x=Bounds.Left;x<Bounds.Right;){
                int offset=x&(Side-1),length=Math.Min(Bounds.Right-x,Side-offset),at=x-Bounds.Left;
                Tile t;
                if(!tiles.TryGetValue(TileKey(x,y),out t)){
                    for(int i=0;i<length;i++)line[at+i]=-1;
                }else{
                    Array.Copy(t.color,row+offset,line,at,length);
                    if(HasHoles)for(int i=0;i<length;i++)if(line[at+i]==0)line[at+i]=-1;
                }
                x+=length;
            }
        }
        // Separable area resampling. Use integer overlap lengths instead of
        // sampling one pixel per block, which loses fine text and grid lines.
        // At most one input line and a handful of output-width buffers are live.
        static void ShrinkRow(int[] src,int[] dst){
            int w=src.Length,ow=dst.Length;
            int from=0,left=ow;
            for(int x=0;x<ow;x++){
                int r=w/2,g=r,b=r,need=w;
                do{
                    int n=Math.Min(left,need),c=src[from];
                    r+=((c>>16)&255)*n;g+=((c>>8)&255)*n;b+=(c&255)*n;
                    left-=n;need-=n;
                    if(left==0){left=ow;from++;}
                }while(need>0);
                dst[x]=((r/w)<<16)|((g/w)<<8)|(b/w);
            }
        }
        void RenderScaled(BitmapData data,Size output){
            int oh=output.Height,ow=output.Width,height=Bounds.Height;
            var input=new int[Bounds.Width];
            var row=new int[ow];var line=new int[ow];
            var r=new int[ow];var g=new int[ow];var b=new int[ow];
            int y=0,need=height;
            for(int sy=Bounds.Top;sy<Bounds.Bottom;sy++){
                ReadRow(sy,input);
                ShrinkRow(input,row);
                int left=oh;
                do{
                    int n=Math.Min(left,need);
                    for(int x=0;x<ow;x++){
                        int c=row[x];
                        r[x]+=((c>>16)&255)*n;g[x]+=((c>>8)&255)*n;b[x]+=(c&255)*n;
                    }
                    left-=n;need-=n;
                    if(need==0){
                        for(int x=0;x<ow;x++){
                            line[x]=unchecked((int)0xff000000)|(((r[x]+height/2)/height)<<16)|
                                    (((g[x]+height/2)/height)<<8)|((b[x]+height/2)/height);
                            r[x]=g[x]=b[x]=0;
                        }
                        Marshal.Copy(line,0,IntPtr.Add(data.Scan0,y*data.Stride),ow);
                        y++;need=height;
                    }
                }while(left>0);
            }
        }
        public Bitmap Render(int pixelLimit=OutputPixels)
        {
            Size output=OutputSize(Size,pixelLimit);
            var result=new Bitmap(output.Width,output.Height,PixelFormat.Format32bppArgb);
            try{
                BitmapData data=result.LockBits(new Rectangle(Point.Empty,output),ImageLockMode.WriteOnly,PixelFormat.Format32bppArgb);
                try{
                    if(output==Size){
                        int[] line=new int[Bounds.Width];
                        for(int y=Bounds.Top;y<Bounds.Bottom;y++){
                            ReadRow(y,line);
                            Marshal.Copy(line,0,IntPtr.Add(data.Scan0,(y-Bounds.Top)*data.Stride),line.Length);
                        }
                    }else RenderScaled(data,output);
                }finally{result.UnlockBits(data);}
                return result;
            }catch{result.Dispose();throw;}
        }
        public Bitmap Preview(int maxW,int maxH)
        {
            double scale=Math.Min(1.0,Math.Min(maxW/(double)Bounds.Width,maxH/(double)Bounds.Height));
            int pw=Math.Max(1,(int)Math.Round(Bounds.Width*scale)),ph=Math.Max(1,(int)Math.Round(Bounds.Height*scale));
            Bitmap result=new Bitmap(pw,ph,PixelFormat.Format32bppArgb);
            BitmapData data=result.LockBits(new Rectangle(0,0,pw,ph),ImageLockMode.WriteOnly,PixelFormat.Format32bppArgb);
            try
            {
                // Average a small, evenly distributed grid of source samples
                // so scaled-down text remains visible between scroll steps.
                int grid=scale>=0.95 ? 1 : scale>=0.42 ? 2 : 3, n=grid*grid;
                int[] xs=new int[pw*grid], row=new int[pw],rb=new int[pw],green=new int[pw];
                for(int k=0;k<xs.Length;k++) xs[k]=Bounds.Left+(int)((k+0.5)*Bounds.Width/xs.Length);
                for(int y=0;y<ph;y++)
                {
                    Array.Clear(rb,0,pw); Array.Clear(green,0,pw);
                    for(int sub=0;sub<grid;sub++)
                    {
                        int sy=Bounds.Top+(int)((y*grid+sub+0.5)*Bounds.Height/(ph*grid));
                        int iy=(sy&(Side-1))*Side;
                        int last=int.MinValue; Tile tile=null;
                        for(int x=0,k=0;x<pw;x++)
                        {
                            for(int i=0;i<grid;i++,k++)
                            {
                                int sx=xs[k], id=TileKey(sx,sy);
                                if(id!=last) {tiles.TryGetValue(id,out tile);last=id;}
                                int c=tile==null ? 0 : tile.color[iy+(sx&(Side-1))];
                                if(c==0) c=((x+y)%10<5)?0xeaa446:0xffdf9a;
                                rb[x]+=c&0xff00ff;
                                green[x]+=(c>>8)&255;
                            }
                        }
                    }
                    for(int x=0;x<pw;x++)
                        row[x]=unchecked((int)0xff000000)|(((rb[x]>>16)/n)<<16)|((green[x]/n)<<8)|((rb[x]&65535)/n);
                    Marshal.Copy(row,0,IntPtr.Add(data.Scan0,y*data.Stride),pw);
                }
            }
            finally {result.UnlockBits(data);}
            using(Graphics g=Graphics.FromImage(result))
            using(Pen pen=new Pen(SnapUi.Accent,2))
            {
                g.DrawRectangle(pen,(float)(Position.X-Bounds.Left)*pw/Bounds.Width,
                    (float)(Position.Y-Bounds.Top)*ph/Bounds.Height,
                    Math.Max(1,(float)w*pw/Bounds.Width-1),Math.Max(1,(float)h*ph/Bounds.Height-1));
            }
            return result;
        }
        public void Dispose()
        {
            overlay=null; landmarkIndex=null; tiles.Clear(); gaps.Clear(); before=after=samples=matches=votes=null;
        }
    }
}
