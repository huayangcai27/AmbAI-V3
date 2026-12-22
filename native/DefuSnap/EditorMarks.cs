using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Collections.Generic;
using System.Windows.Forms;

namespace DefuSnap
{
    internal sealed partial class EditorForm
    {
        sealed class Change
        {
            public Rectangle Rect;
            public List<Decal> Overlay;
            public int Next, Ratio, Rounding;
            public Outline Profile;
            public PointF[] Path;
        }
        readonly List<Change> undo=new List<Change>(), redo=new List<Change>();
        static void Clear(List<Change> steps) { steps.Clear(); }
        void Remember(Change c)
        {
            c.Next=numberNext;
            Clear(redo); undo.Add(c);
            if (undo.Count>100) undo.RemoveAt(0);
            // Bitmap resources are shared by snapshots. Drop oldest changes when
            // masks/lenses alone cost more than the previous pixel-undo limit.
            long bytes=0;
            foreach (Bitmap b in assets) bytes+=(long)b.Width*b.Height*4;
            if (bytes>128L*1024*1024 && undo.Count>1) {
                var used=new HashSet<Bitmap>();
                foreach (var item in decals) used.Add(item.Image);
                long kept=0;
                for(int i=undo.Count-1;i>=0;i--) {
                    if(undo[i].Overlay!=null)foreach(var item in undo[i].Overlay)
                        if(item.Image!=null && used.Add(item.Image)) kept+=(long)item.Image.Width*item.Image.Height*4;
                    if(kept>128L*1024*1024){undo.RemoveRange(0,i+1);break;}
                }
            }
            PruneAssets();
        }
        Change SelectionState(){
            return new Change{Rect=selection,Ratio=ratio,Profile=outline,Rounding=rounding,Path=contour};
        }
        void RememberSelection() { Remember(SelectionState()); }
        void RestoreSelection(Change state){
            selection=state.Rect;ratio=state.Ratio;outline=state.Profile;
            rounding=state.Rounding;contour=state.Path;ratios=profileMenu=false;
        }
        void Undo(bool forward)
        {
            List<Change> from=forward?redo:undo;
            if (from.Count==0) return;
            AppLog.Write(forward?"重做":"撤销");
            Change c=from[from.Count-1];
            if(mode==Mode.Sticker || TextSelected) mode=Mode.Select;
            active=-1;
            if (c.Overlay!=null) {
                List<Decal> old=decals; decals=c.Overlay; c.Overlay=old;
                int n=numberNext; numberNext=c.Next; c.Next=n;
            } else {
                var current=SelectionState();RestoreSelection(c);c=current;
                if (panoramic) Fit();else LocateSelection();
            }
            from.RemoveAt(from.Count-1); (forward?undo:redo).Add(c);
            LayoutTools(); RefreshHover(); Invalidate();
        }
        bool IsBrush { get { return mode==Mode.Pen || mode==Mode.Mask && shape==2 || mode==Mode.Eraser && eraseType<2; } }
        void ApplyMark()
        {
            if(mode==Mode.Eraser){Erase();return;}
            Rectangle r=Rect(start,end);
            if (!IsBrush && (start==end || ((mode==Mode.Mask || mode==Mode.Box || mode==Mode.Oval || mode==Mode.Lens) && (r.Width<2 || r.Height<2)))) return;
            CommitVector(IsBrush?points.ToArray():new Point[]{start,end});
        }
        void CommitVector(Point[] coords)
        {
            var d=NewVector(coords);
            if(d.Kind==Mode.Mask || d.Kind==Mode.Lens) {
                if(!SampleMark(ref d,decals.Count))return;
            }
            var previous=Snapshot();
            decals.Add(d);Remember(new Change{Overlay=previous});
            if(mode==Mode.Lens) active=decals.Count-1;
            AppLog.Write("添加标记 "+mode);
        }
        Decal NewVector(Point[] coords)
        {
            int l=coords[0].X,t=coords[0].Y,r=l,b=t;
            foreach(Point p in coords){ l=Math.Min(l,p.X);t=Math.Min(t,p.Y);r=Math.Max(r,p.X);b=Math.Max(b,p.Y); }
            float cx=(l+r)*.5f,cy=(t+b)*.5f;
            PointF[] v=new PointF[coords.Length];
            for(int i=0;i<coords.Length;i++)v[i]=new PointF(coords[i].X-cx,coords[i].Y-cy);
            var d=new Decal{Kind=mode,X=cx,Y=cy,Tint=ink,Nodes=v,Line=stroke,Shape=shape,Style=style,Value=lensZoom};
            float w=Math.Max(1,r-l),h=Math.Max(1,b-t);
            if(mode==Mode.Mask) {
                d.Line=brushes[diameter];
                if(shape==2){w+=d.Line+2;h+=d.Line+2;}
            }
            if(mode==Mode.Lens)d.Shape=lensShape;
            if(mode==Mode.Arrow)d.Value=ArrowId+arrowStyle;
            if(mode==Mode.Number){ w=h=numberSize;d.Value=numberNext;d.Style=numberFormat; }
            d.Extent=new SizeF(w,h);d.Size=Math.Max(w,h);
            return d;
        }
        // Re-sample the underlying source after moving a mask or lens. No
        // sampled bitmap ever enters the saved editable-layer stream.
        bool SampleMark(ref Decal d,int below,bool transient=false)
        {
            if(d.Kind!=Mode.Mask && d.Kind!=Mode.Lens)return true;
            if(d.Kind==Mode.Mask && d.Style==6){d.Image=null;return true;}
            float zoom=d.Kind==Mode.Lens ? lensLevels[d.Value] : 1;
            int w=Bound((int)Math.Ceiling(d.Width/zoom),1,Math.Max(1,source.Width));
            int h=Bound((int)Math.Ceiling(d.Height/zoom),1,Math.Max(1,source.Height));
            Rectangle sample=new Rectangle((int)Math.Round(d.X-w*.5f),(int)Math.Round(d.Y-h*.5f),w,h);
            Rectangle clipped=Rectangle.Intersect(selection,sample);
            Bitmap image=null;
            try {
                double density=transient?Math.Min(1,Math.Min(Math.Min(1.0,scale*zoom),1024.0/Math.Max(w,h))):1;
                int dw=Math.Max(1,(int)Math.Ceiling(w*density)),dh=Math.Max(1,(int)Math.Ceiling(h*density));
                image=new Bitmap(dw,dh,PixelFormat.Format32bppArgb);
                using(Graphics g=Graphics.FromImage(image)){
                    g.Clear(Color.White);
                    if(clipped.Width>0 && clipped.Height>0){
                        g.ScaleTransform(dw/(float)w,dh/(float)h);
                        g.TranslateTransform(-sample.Left,-sample.Top);
                        g.SetClip(clipped);
                        if(IsShaped)using(var shapePath=OutlineAt(selection))g.SetClip(shapePath,CombineMode.Intersect);
                        g.DrawImage(source,clipped,clipped,GraphicsUnit.Pixel);
                        // Never copy a clear crop through an earlier privacy cover.
                        for(int i=0;i<below;i++){
                            var obj=decals[i];
                            if((obj.Permanent || d.Kind==Mode.Lens) && PlacedBounds(obj).IntersectsWith(clipped))
                                RenderLayer(g,obj);
                        }
                    }
                }
                if(d.Kind==Mode.Mask) MaskPixels(image,d.Style);
                d.Image=image;if(!transient)assets.Add(image);return true;
            }catch(Exception){
                if(image!=null)image.Dispose();
                if(transient)return false;
                MessageBox.Show(this,"没有足够的空间生成此标注，请缩小范围后再试。","AmbAI 截图");
                return false;
            }
        }
        static RectangleF NodeBox(Decal d)
        {
            PointF a=d.Nodes[0],b=d.Nodes[d.Nodes.Length-1];
            return new RectangleF(Math.Min(a.X,b.X),Math.Min(a.Y,b.Y),Math.Abs(a.X-b.X),Math.Abs(a.Y-b.Y));
        }
        static PointF[] ArrowHead(PointF a, PointF b,float width,out PointF shaft)
        {
            float x=b.X-a.X,y=b.Y-a.Y,len=(float)Math.Sqrt(x*x+y*y);
            if(len<.001f){shaft=b;return null;}
            x/=len;y/=len;
            // Solid triangular arrowhead, square base and narrow round-ended stem.
            float length=Math.Min(len*.72f,Math.Min(12*width,5*width+len*.036f));
            float wing=length*.32f;
            shaft=new PointF(b.X-x*length,b.Y-y*length);
            return new[]{b,new PointF(shaft.X-y*wing,shaft.Y+x*wing),new PointF(shaft.X+y*wing,shaft.Y-x*wing)};
        }
        static Pen MarkPen(Decal d,Color c,float extra=0)
        {
            Pen p=new Pen(c,d.Line+extra){LineJoin=LineJoin.Round,StartCap=LineCap.Round,EndCap=LineCap.Round};
            if(d.Kind==Mode.Dash){p.DashPattern=new float[]{3.3f,2.05f};p.DashCap=DashCap.Round;}
            return p;
        }
        static GraphicsPath PathOf(Decal d,bool areaOnly,float extra)
        {
            if(d.Kind==Mode.Arrow)return ArrowArea(d,areaOnly?extra:0);
            var path=new GraphicsPath(FillMode.Winding);
            bool filled=true;
            if(!d.IsMark || d.Kind==Mode.Number){
                RectangleF rect=new RectangleF(-d.Width/2,-d.Height/2,d.Width,d.Height);
                if(d.Kind==Mode.Number && d.Style<2)path.AddEllipse(rect);else path.AddRectangle(rect);
                return path;
            }
            RectangleF r=NodeBox(d);
            if(d.Kind==Mode.Mask && d.Shape!=2 || d.Kind==Mode.Lens){
                if(d.Shape==1)path.AddEllipse(r);else path.AddRectangle(r);
            } else if(d.Nodes.Length<2) {
                float width=d.Line+extra;
                path.AddEllipse(-width/2,-width/2,width,width);
            } else {
                filled=false;
                if(d.Kind==Mode.Box) path.AddRectangle(r);
                else if(d.Kind==Mode.Oval)path.AddEllipse(r);
                else path.AddLines(d.Nodes);
            }
            if(!filled && areaOnly){
                using(var pen=MarkPen(d,Color.Black,extra))path.Widen(pen);

            }
            return path;
        }
        static void DrawVector(Graphics g,Decal d)
        {
            if(d.Kind==Mode.Number){PaintNumber(g,d);return;}
            g.ScaleTransform(d.VectorScale,d.VectorScale);
            if(d.Kind==Mode.Mask || d.Kind==Mode.Lens){
                if(d.Kind==Mode.Lens && d.Nodes[0]==d.Nodes[1])return;
                using(var clip=PathOf(d,true,0)) {
                    if(d.Image!=null){
                        var s=g.Save();g.SetClip(clip,CombineMode.Intersect);
                        g.InterpolationMode=d.Kind==Mode.Lens?InterpolationMode.HighQualityBicubic:InterpolationMode.NearestNeighbor;
                        g.PixelOffsetMode=PixelOffsetMode.Half;
                        g.DrawImage(d.Image,-d.Extent.Width/2,-d.Extent.Height/2,d.Extent.Width,d.Extent.Height);
                        g.Restore(s);
                    } else if(d.Kind==Mode.Mask){
                        if(d.Style==6)g.FillPath(Brushes.Black,clip);
                        else using(var hatch=new HatchBrush(HatchStyle.LargeCheckerBoard,Color.FromArgb(197,annotationInk),Color.FromArgb(161,Color.White)))
                            g.FillPath(hatch,clip);
                    }
                    if(d.Kind==Mode.Lens)using(Pen pen=MarkPen(d,d.Tint))g.DrawPath(pen,clip);
                }
                return;
            }
            using(Pen pen=MarkPen(d,d.Tint))
            using(Brush brush=new SolidBrush(d.Tint)){
                if(d.Kind==Mode.Arrow)DrawArrow(g,d,pen,brush);
                else using(var path=PathOf(d,false,0)){
                    if(d.Nodes.Length==1)g.FillPath(brush,path);else g.DrawPath(pen,path);
                }
            }
        }
        void DrawMark(Graphics g)
        {
            if(mode==Mode.Eraser){PaintErase(g);return;}
            if(!IsBrush && (start==end || ((mode==Mode.Oval || mode==Mode.Box || mode==Mode.Mask || mode==Mode.Lens)
                && (start.X==end.X || start.Y==end.Y))))return;
            var d=NewVector(IsBrush?points.ToArray():new[]{start,end});
            if(mode==Mode.Lens){
                Rectangle r=Rect(start,end);
                if(r.Width<2 || r.Height<2)return;
                float k=lensLevels[lensZoom];
                var s=g.Save();
                using(var path=new GraphicsPath()){
                    if(lensShape==1)path.AddEllipse(r);else path.AddRectangle(r);
                    g.SetClip(path,CombineMode.Intersect);
                    g.DrawImage(source,r,d.X-r.Width/k/2,d.Y-r.Height/k/2,r.Width/k,r.Height/k,GraphicsUnit.Pixel);
                }
                g.Restore(s);
            }
            RenderLayer(g,d);
        }
        // Work on a cropped 32-bit copy. Blur has bounded scratch space even for tall captures.
        static unsafe void BlurPass(byte* first, int jump,int lines,int count,int lineStep,int radius)
        {
            int n=2*radius+1;
            byte[] temp=new byte[count*3];
            for (int l=0;l<lines;l++,first+=lineStep)
            {
                int b=0,g=0,r=0;
                for (int i=-radius;i<=radius;i++)
                {
                    byte* p=first+Bound(i,0,count-1)*jump;
                    b+=p[0]; g+=p[1]; r+=p[2];
                }
                for (int x=0;x<count;x++)
                {
                    temp[x*3]=(byte)(b/n); temp[x*3+1]=(byte)(g/n); temp[x*3+2]=(byte)(r/n);
                    byte* prev=first+Math.Max(0,x-radius)*jump;
                    byte* next=first+Math.Min(count-1,x+radius+1)*jump;
                    b+=next[0]-prev[0]; g+=next[1]-prev[1]; r+=next[2]-prev[2];
                }
                byte* dst=first;
                for (int x=0;x<count;x++,dst+=jump)
                { dst[0]=temp[x*3]; dst[1]=temp[x*3+1]; dst[2]=temp[x*3+2]; dst[3]=255; }
            }
        }
        static unsafe void MaskPixels(Bitmap img,int type)
        {
            int w=img.Width,h=img.Height;
            BitmapData data=img.LockBits(new Rectangle(0,0,w,h),ImageLockMode.ReadWrite,PixelFormat.Format32bppArgb);
            try
            {
                byte* first=(byte*)data.Scan0;
                if (type==2) {
                    for (int n=0;n<2;n++) {
                        BlurPass(first,4,h,w,data.Stride,10);
                        BlurPass(first,data.Stride,w,h,4,10);
                    }
                    return;
                }
                int tile=type==0?8:type==1?24:type==5?27:16;
                int height=type==5?9:tile;
                for (int y=0;y<h;y+=height)
                for (int x=type==5 && y/height%2==1 ? -tile/2 : 0; x<w; x+=tile)
                {
                    int l=Math.Max(x,0),right=Math.Min(x+tile,w),bottom=Math.Min(y+height,h);
                    int n=(right-l)*(bottom-y),r=0,g=0,b=0;
                    for (int row=y;row<bottom;row++) {
                        byte* p=first+data.Stride*row+l*4;
                        for (int col=l;col<right;col++,p+=4) { b+=p[0]; g+=p[1]; r+=p[2]; }
                    }
                    b/=n; g/=n; r/=n;
                    int avg=unchecked((int)0xFF000000)|(r<<16)|(g<<8)|b;
                    int high=unchecked((int)0xFF000000)|(Math.Min(255,r+32)<<16)|(Math.Min(255,g+32)<<8)|Math.Min(255,b+32);
                    int low=unchecked((int)0xFF000000)|((r*4/5)<<16)|((g*4/5)<<8)|(b*4/5);
                    for (int row=y;row<bottom;row++) {
                        int* p=(int*)(first+data.Stride*row)+l;
                        for (int col=l;col<right;col++,p++) {
                            int dx=2*(col-x)+1-tile, dy=2*(row-y)+1-height;
                            if (type==3) *p=dx*dx+dy*dy<tile*tile*.78 ? avg : unchecked((int)0xFF253445);
                            else if (type==4) *p=dy< -Math.Abs(dx)?high:dy>Math.Abs(dx)?low:avg;
                            else if (type==5) *p=(row==y || col==x)?low:avg;
                            else *p=avg;
                        }
                    }
                }
            }
            finally { img.UnlockBits(data); }
        }
    }
}
