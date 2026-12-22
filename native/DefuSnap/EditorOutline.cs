using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Windows.Forms;

namespace DefuSnap
{
    internal sealed partial class EditorForm
    {
        enum Outline { Rect,Round,Circle,Ellipse,Triangle,Free,Polygon }
        static readonly string[] profiles={"rect","round","circle","ellipse","triangle","free","polygon"};
        static readonly string[] profileNames={"普通矩形","圆角矩形","正圆","椭圆","三角形","手绘套索","多边形"};
        Outline outline;
        PointF[] contour;
        readonly List<Point> trace=new List<Point>();
        bool profileMenu;
        int rounding=22,previousRounding;
        Change pendingShape;
        bool NeedsTrace {get{return outline==Outline.Free || outline==Outline.Polygon;}}
        internal bool IsShaped {get{return outline!=Outline.Rect;}}

        internal void SetInitialShape(string key)
        {
            if(panoramic)return;
            int kind=Array.IndexOf(profiles,key);
            if(kind>=0)SetOutline((Outline)kind);
        }
        void SetOutline(Outline next)
        {
            if(!selection.IsEmpty){
                if(next==Outline.Free || next==Outline.Polygon){
                    pendingShape=SelectionState();
                    selection=Rectangle.Empty;
                }else if(next!=outline || (next==Outline.Triangle && contour!=null))RememberSelection();
            }
            outline=next;
            contour=null;trace.Clear();ratios=profileMenu=false;
            if(outline==Outline.Circle){
                ratio=1;
                if(!selection.IsEmpty)selection=InsideRatio(selection,1);
            }else ratio=0;
            if(NeedsTrace && protecting)EnableEditing();
            mode=Mode.Select;active=-1;
            LayoutTools();RefreshHover();Invalidate();
        }
        void ClearTrace()
        {
            trace.Clear();contour=null;drag=Drag.None;if(Capture)Capture=false;
            if(pendingShape!=null){RestoreSelection(pendingShape);pendingShape=null;}
            else {outline=Outline.Rect;ratio=0;}
            LayoutTools();UpdateTarget(true);RefreshHover();Invalidate();
        }
        Rectangle ShapeButton(Rectangle panel){
            return new Rectangle(panel.Left+U(411),panel.Top+U(5),U(104),panel.Height-U(10));
        }
        Rectangle ProfileBox(){
            Rectangle panel=RatioBox();
            int y=panel.Top-U(51);
            if((!selection.IsEmpty && y<bar.Bottom && panel.Top>bar.Top) || y<monitor.Top+U(4))y=panel.Bottom+U(9);
            return new Rectangle(panel.Left,y,panel.Width,U(42));
        }
        Rectangle ProfileOption(Rectangle r,int i){
            int step=(r.Width-U(10))/profiles.Length;
            return new Rectangle(r.Left+U(6)+step*i,r.Top+U(5),step-U(2),r.Height-U(10));
        }
        bool OverProfiles(Point p){return RatioBox().Contains(p) || profileMenu&&ProfileBox().Contains(p);}
        void DrawProfileOptions(Graphics g,Rectangle panel){
            Rectangle button=ShapeButton(panel);
            ChoiceFace(g,button,IsShaped||profileMenu,button.Contains(mouse)?1:0);
            Label(g,(IsShaped?profileNames[(int)outline]:"异形截图")+" ▾",button,sea,13,true);
            var coordinates=CoordinateButton(panel);
            ChoiceFace(g,coordinates,false,coordinates.Contains(mouse)?1:0);
            using(var divider=new Pen(edge,dpi))
                g.DrawLine(divider,panel.Left+U(517),panel.Top+U(11),panel.Left+U(517),panel.Bottom-U(11));
            Label(g,"坐标截图",coordinates,sea,13,true);
            if(!profileMenu)return;
            Rectangle r=ProfileBox();PanelFace(g,r);
            for(int i=0;i<profiles.Length;i++){
                Rectangle cell=ProfileOption(r,i);
                Color text=ChoiceFace(g,cell,i==(int)outline,cell.Contains(mouse)?1:0);
                Label(g,profileNames[i],cell,text,13,i==(int)outline);
            }
        }
        string SelectionHint(){
            if(outline==Outline.Free)return "按住左键画轮廓 · 松开自动闭合 · Esc 返回";
            if(outline==Outline.Polygon)return "逐点单击 · 双击或回车闭合 · 退格撤回";
            if(outline==Outline.Round)return "框选后拖动右上蓝色圆点调圆角";
            if(outline==Outline.Ellipse)return "拖动框选椭圆 · 拉动边框可调整宽高";
            if(outline==Outline.Triangle)return "框选后可单独拖动三个蓝色顶点";
            return (IsShaped?profileNames[(int)outline]+" · ":"")+"单击选窗口 · 拖动框选 · Tab 切换区域 · Esc 退出";
        }
        bool ProfilePress(Rectangle panel){
            if(ShapeButton(panel).Contains(mouse)){
                profileMenu=!profileMenu;tip=null;Invalidate();return true;
            }
            if(profileMenu && ProfileBox().Contains(mouse)){
                for(int i=0;i<profiles.Length;i++)if(ProfileOption(ProfileBox(),i).Contains(mouse)){
                    SetOutline((Outline)i);break;
                }
                return true;
            }
            return false;
        }

        // Store the closed path as unit coordinates so changing the bounding box
        // or undoing a move does not resample, round or leak the original image.
        static GraphicsPath OutlinePath(Outline kind,Rectangle box,int radius,PointF[] units)
        {
            if(box.Width<1 || box.Height<1)return new GraphicsPath();
            if(kind==Outline.Round && radius>0)
                return Rounded(box,Math.Min(box.Width,box.Height)*radius/100f);
            var p=new GraphicsPath(FillMode.Alternate);
            if(kind==Outline.Circle || kind==Outline.Ellipse)p.AddEllipse(box);
            else if(kind==Outline.Triangle)p.AddPolygon(TrianglePoints(box,units));
            else if(kind==Outline.Polygon || kind==Outline.Free){
                if(units!=null && units.Length>=3){
                    var points=new PointF[units.Length];
                    for(int i=0;i<points.Length;i++)points[i]=new PointF(box.Left+units[i].X*box.Width,box.Top+units[i].Y*box.Height);
                    p.AddPolygon(points);
                }
            }else p.AddRectangle(box);
            return p;
        }
        GraphicsPath OutlineAt(Rectangle box){return OutlinePath(outline,box,rounding,contour);}
        void MaskShape(Bitmap target)
        {
            if(!IsShaped)return;
            using(var path=OutlineAt(new Rectangle(Point.Empty,target.Size)))ApplyOutline(target,path);
        }
        // GDI+ path clipping can leave jagged edges or hidden colour data in a
        // fully transparent pixel. Rasterize coverage in bounded strips and clear
        // RGB as well as alpha for every pixel outside the user's selection.
        internal static unsafe void ApplyOutline(Bitmap target,GraphicsPath path)
        {
            int w=target.Width,h=target.Height,band=Math.Min(h,Math.Max(1,1024*1024/w));
            using(var mask=new Bitmap(w,band,PixelFormat.Format32bppArgb)){
                for(int top=0;top<h;top+=band){
                    int rows=Math.Min(band,h-top);
                    using(Graphics g=Graphics.FromImage(mask)){
                        g.Clear(Color.Transparent);
                        g.SmoothingMode=SmoothingMode.AntiAlias;
                        g.TranslateTransform(0,-top);
                        if(path.PointCount>0)g.FillPath(Brushes.White,path);
                    }
                    var clip=mask.LockBits(new Rectangle(0,0,w,rows),ImageLockMode.ReadOnly,PixelFormat.Format32bppArgb);
                    try{
                        var pixels=target.LockBits(new Rectangle(0,top,w,rows),ImageLockMode.ReadWrite,PixelFormat.Format32bppArgb);
                        try{
                            for(int y=0;y<rows;y++){
                                byte* p=(byte*)pixels.Scan0+y*pixels.Stride;
                                byte* a=(byte*)clip.Scan0+y*clip.Stride;
                                for(int x=0;x<w;x++,p+=4,a+=4){
                                    if(a[3]==0 || p[3]==0)*(int*)p=0;
                                    else if(a[3]<255)p[3]=(byte)((p[3]*a[3]+127)/255);
                                }
                            }
                        }finally{target.UnlockBits(pixels);}
                    }finally{mask.UnlockBits(clip);}
                }
            }
        }
        bool OutlineContains(RectangleF bounds)
        {
            if(!IsShaped)return true;
            bounds.Inflate(2,2);
            using(var path=OutlineAt(selection))
            using(var outside=new Region(bounds))
            using(var g=Graphics.FromImage(source)){
                outside.Exclude(path);return outside.IsEmpty(g);
            }
        }
        void AddTracePoint(Point p)
        {
            if(trace.Count>=30000)return;
            if(trace.Count==0 || trace[trace.Count-1]!=p)trace.Add(p);
        }
        bool TracePress(MouseEventArgs e){
            if(!NeedsTrace || !selection.IsEmpty || drag!=Drag.None)return false;
            if(e.Button==MouseButtons.Right){
                if(trace.Count>2)FinishTrace();else ClearTrace();
                return true;
            }
            if(e.Button!=MouseButtons.Left)return false;
            Point p=Clamp(Local(mouse),whole);
            bool close=trace.Count>2 && Math.Abs(p.X-trace[0].X)<U(9) && Math.Abs(p.Y-trace[0].Y)<U(9);
            if(!close)AddTracePoint(p);
            if(outline==Outline.Free){drag=Drag.Trace;Capture=true;}
            else if(close || e.Clicks>1){FinishTrace();return true;}
            Invalidate();return true;
        }
        bool TraceKey(Keys key)
        {
            if(!NeedsTrace || !selection.IsEmpty)return false;
            if(key==Keys.Escape)ClearTrace();
            else if(key==Keys.Enter && drag==Drag.None)FinishTrace();
            else if(key==Keys.Back || key==(Keys.Control|Keys.Z)){
                if(trace.Count>0)trace.RemoveAt(trace.Count-1);Invalidate();
            }
            return true;
        }
        void FinishTrace(){
            drag=Drag.None;if(Capture)Capture=false;
            if(trace.Count<3){trace.Clear();BadgeNote("请画出轮廓或至少选择三个顶点");return;}
            int l=source.Width,t=source.Height,r=0,b=0;
            foreach(var q in trace){l=Math.Min(l,q.X);t=Math.Min(t,q.Y);r=Math.Max(r,q.X);b=Math.Max(b,q.Y);}
            int w=r-l,h=b-t;
            bool valid=w>=2 && h>=2;
            if(valid)using(var path=new GraphicsPath()){
                path.AddPolygon(trace.ToArray());
                using(var region=new Region(path))using(var g=Graphics.FromImage(source))valid=!region.IsEmpty(g);
            }
            if(!valid){trace.Clear();BadgeNote("轮廓太小，请重新圈选");return;}
            contour=new PointF[trace.Count];
            for(int i=0;i<trace.Count;i++)contour[i]=new PointF((trace[i].X-l)/(float)w,(trace[i].Y-t)/(float)h);
            selection=Rectangle.FromLTRB(l,t,r,b);trace.Clear();
            if(pendingShape!=null){Remember(pendingShape);pendingShape=null;}
            PickMonitor(mouse);LayoutTools();RefreshHover();Invalidate();
        }
        void PaintTrace(Graphics g){
            var points=new List<Point>(trace);
            if(outline==Outline.Polygon)points.Add(Clamp(mouse,whole));
            if(points.Count>2){
                using(var path=new GraphicsPath()){
                    path.AddPolygon(points.ToArray());
                    var s=g.Save();g.SetClip(path,CombineMode.Intersect);
                    g.DrawImageUnscaled(source,0,0);g.Restore(s);
                }
            }
            using(var p=new Pen(accent,Math.Max(1,U(2)))){
                if(points.Count>1){
                    g.DrawLines(p,points.ToArray());
                    p.DashStyle=DashStyle.Dash;g.DrawLine(p,points[points.Count-1],points[0]);p.DashStyle=DashStyle.Solid;
                }
                if(outline==Outline.Polygon)foreach(var q in trace){
                    int size=U(4);var rr=new Rectangle(q.X-size,q.Y-size,2*size,2*size);
                    g.FillEllipse(Brushes.White,rr);g.DrawEllipse(p,rr);
                }
            }
            Badge(g,SelectionHint(),new Point(monitor.X+U(20),monitor.Y+U(12)));
        }
        // Drag in source coordinates, then renormalize against the new tight
        // bounds. The other two vertices never follow the pointer. Store a new
        // array for each change so that undo snapshots remain immutable.
        Change triangleStart;
        int vertexIndex;
        static PointF[] TrianglePoints(Rectangle box,PointF[] units){
            if(units==null || units.Length!=3)return new[]{
                new PointF(box.Left+box.Width*.5f,box.Top),new PointF(box.Right,box.Bottom),new PointF(box.Left,box.Bottom)};
            var result=new PointF[3];
            for(int i=0;i<result.Length;i++)result[i]=new PointF(box.Left+units[i].X*box.Width,box.Top+units[i].Y*box.Height);
            return result;
        }
        int VertexAt(Point pt){
            if(outline!=Outline.Triangle || selection.IsEmpty || panoramic || mode!=Mode.Select)return -1;
            PointF[] vertices=TrianglePoints(View(selection),contour);
            int index=-1;
            float nearest=Math.Max(5,U(10));
            for(int i=0;i<3;i++){
                float d=Distance(vertices[i],pt);
                if(d<=nearest){nearest=d;index=i;}
            }
            return index;
        }
        bool BeginVertex(){
            vertexIndex=VertexAt(mouse);
            if(vertexIndex<0)return false;
            triangleStart=SelectionState();
            drag=Drag.Vertex;
            return true;
        }
        void AdjustVertex(){
            var initial=triangleStart.Rect;
            var p=TrianglePoints(initial,triangleStart.Path);
            Point cursor=Clamp(Local(mouse),whole);
            PointF v=p[vertexIndex];
            v.X=Math.Max(whole.Left,Math.Min(whole.Right,v.X+cursor.X-start.X));
            v.Y=Math.Max(whole.Top,Math.Min(whole.Bottom,v.Y+cursor.Y-start.Y));
            if(v==p[vertexIndex]){
                RestoreSelection(triangleStart);
            }else{
                p[vertexIndex]=v;
                int left=(int)Math.Floor(Math.Min(p[0].X,Math.Min(p[1].X,p[2].X))+.005);
                int top=(int)Math.Floor(Math.Min(p[0].Y,Math.Min(p[1].Y,p[2].Y))+.005);
                int right=(int)Math.Ceiling(Math.Max(p[0].X,Math.Max(p[1].X,p[2].X))-.005);
                int bottom=(int)Math.Ceiling(Math.Max(p[0].Y,Math.Max(p[1].Y,p[2].Y))-.005);
                float twiceArea=Math.Abs((p[1].X-p[0].X)*(p[2].Y-p[0].Y)-(p[1].Y-p[0].Y)*(p[2].X-p[0].X));
                if(right-left<2 || bottom-top<2 || twiceArea<Math.Max(right-left,bottom-top))return;
                var box=Rectangle.FromLTRB(left,top,right,bottom);
                var units=new PointF[3];
                for(int i=0;i<3;i++)units[i]=new PointF(Math.Max(0f,Math.Min(1f,(p[i].X-left)/box.Width)),Math.Max(0f,Math.Min(1f,(p[i].Y-top)/box.Height)));
                selection=box;contour=units;
            }
            end=Point.Round(v);Invalidate();
        }
        void EndVertex(bool commit){
            if(!commit)RestoreSelection(triangleStart);
            else if(contour!=triangleStart.Path)Remember(triangleStart);
            triangleStart=null;
        }
        void DrawVertices(Graphics g,Rectangle box){
            var v=TrianglePoints(box,contour);
            int current=drag==Drag.Vertex?vertexIndex:VertexAt(mouse);
            using(var rim=new Pen(Color.White,Math.Max(1,U(2))))
            using(var normal=new SolidBrush(accent))
            using(var focus=new SolidBrush(sea)){
                for(int i=0;i<v.Length;i++){
                    int radius=Math.Max(3,U(i==current?7:6));
                    var dot=new RectangleF(v[i].X-radius,v[i].Y-radius,radius*2,radius*2);
                    g.FillEllipse(i==current?focus:normal,dot);g.DrawEllipse(rim,dot);
                }
            }
        }
        Point RadiusDot(Rectangle r)
        {
            int radius=(int)Math.Round(Math.Min(r.Width,r.Height)*rounding/100.0);
            return new Point(r.Right-radius,r.Top+Math.Min(U(16),r.Height/3));
        }
        bool HitRadius(){
            if(outline!=Outline.Round || selection.IsEmpty || mode!=Mode.Select || panoramic)return false;
            var p=RadiusDot(View(selection));
            return Math.Abs(mouse.X-p.X)<=U(8) && Math.Abs(mouse.Y-p.Y)<=U(8);
        }
        void DrawRadius(Graphics g,Rectangle r){
            Point p=RadiusDot(r);
            bool hot=drag==Drag.Radius||HitRadius();
            int side=U(hot?7:6);
            using(var brush=new SolidBrush(hot?sea:accent))
            using(var pen=new Pen(Color.White,Math.Max(1,U(2)))){
                g.FillEllipse(brush,p.X-side,p.Y-side,2*side,2*side);
                g.DrawEllipse(pen,p.X-side,p.Y-side,2*side,2*side);
            }
            if(hot)
                Badge(g,"圆角 "+(r.Right-p.X)+" px · 左右拖动",new Point(p.X+U(14),p.Y+U(12)));
        }
        void SetRadius(){
            var r=View(selection);
            rounding=Bound((int)Math.Round((r.Right-mouse.X)*100d/Math.Max(1,Math.Min(r.Width,r.Height))),0,50);
            Invalidate();
        }
        internal static Rectangle ExpandToPoint(Rectangle bounds,Rectangle prior,Point p,int aspect)
        {
            Rectangle box=Rectangle.Intersect(bounds,Rectangle.Union(prior,new Rectangle(p,new Size(1,1))));
            if(aspect==0)return box;
            int x=rx[aspect],y=ry[aspect],k=Math.Max((box.Width+x-1)/x,(box.Height+y-1)/y);
            int n=Math.Min(k,Math.Min(bounds.Width/x,bounds.Height/y));
            int width=n*x,height=n*y;
            int l=p.X<prior.Left?prior.Right-width:p.X>=prior.Right?prior.Left:prior.Left+(prior.Width-width)/2;
            int t=p.Y<prior.Top?prior.Bottom-height:p.Y>=prior.Bottom?prior.Top:prior.Top+(prior.Height-height)/2;
            return new Rectangle(Bound(l,bounds.Left,bounds.Right-width),Bound(t,bounds.Top,bounds.Bottom-height),width,height);
        }
    }
}
