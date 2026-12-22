using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Windows.Forms;

namespace DefuSnap
{
    internal sealed partial class EditorForm
    {
        // Before 1.4, the unused fields of an arrow inherited the current mask
        // style and lens index (0..5). Keep that representation as "classic".
        const int ArrowId=100;
        int arrowStyle,preferredArrow;
        static readonly string[] arrowNames={"经典","渐宽实心","双向","空心折角","直角横折","直角竖折","90° 弧线","180° 回转","圆角折线"};
        static int ArrowStyle(Decal d)
        { return d.Value>=ArrowId && d.Value<ArrowId+arrowNames.Length?d.Value-ArrowId:0; }
        static float Distance(PointF start,PointF end)
        {
            double dx=end.X-start.X,dy=end.Y-start.Y;
            return (float)Math.Sqrt(dx*dx+dy*dy);
        }
        static PointF Towards(PointF a,PointF b,float t)
        {return new PointF(a.X+(b.X-a.X)*t,a.Y+(b.Y-a.Y)*t);}
        static PointF ArrowTip(GraphicsPath heads,PointF from,PointF tip,float width)
        {
            PointF shaft;
            var triangle=ArrowHead(from,tip,width,out shaft);
            if(triangle!=null)heads.AddPolygon(triangle);
            return shaft;
        }
        static void ArrowParts(Decal d,GraphicsPath stem,GraphicsPath heads)
        {
            PointF a=d.Nodes[0],b=d.Nodes[1];
            float dx=b.X-a.X,dy=b.Y-a.Y,len=Distance(a,b),width=d.Line;
            if(len<.001f)return;
            int style=ArrowStyle(d);
            if(style==1){
                float hx=dx/len,hy=dy/len;
                float reach=Math.Min(len*.55f,Math.Min(13*width,6*width+.08f*len));
                float wing=reach*.40f,neck=wing*.39f,tail=Math.Min(.8f,neck*.3f);
                PointF shoulder=new PointF(b.X-hx*reach,b.Y-hy*reach);
                PointF inside=new PointF(shoulder.X+hx*reach*.06f,shoulder.Y+hy*reach*.06f);
                heads.AddPolygon(new[]{
                    new PointF(a.X-hy*tail,a.Y+hx*tail),
                    new PointF(inside.X-hy*neck,inside.Y+hx*neck),
                    new PointF(shoulder.X-hy*wing,shoulder.Y+hx*wing), b,
                    new PointF(shoulder.X+hy*wing,shoulder.Y-hx*wing),
                    new PointF(inside.X+hy*neck,inside.Y-hx*neck),
                    new PointF(a.X+hy*tail,a.Y-hx*tail)});
            }else if(style==2){
                PointF middle=Towards(a,b,.5f);
                stem.AddLine(ArrowTip(heads,middle,a,width),ArrowTip(heads,middle,b,width));
            }else if(style==3){
                PointF shaft;
                var tip=ArrowHead(a,b,width,out shaft);
                if(tip!=null){
                    stem.AddLine(a,b);stem.StartFigure();
                    stem.AddLines(new[]{tip[1],b,tip[2]});
                }
            }else if((style==4 || style==5 || style==8) && Math.Abs(dx)>width*2 && Math.Abs(dy)>width*2){
                PointF corner=style==5?new PointF(a.X,b.Y):new PointF(b.X,a.Y);
                PointF shaft=ArrowTip(heads,corner,b,width);
                if(style==8){
                    float radius=Math.Min(58,Math.Min(Distance(a,corner)*.6f,Distance(corner,shaft)*.8f));
                    PointF before=Towards(corner,a,radius/Distance(a,corner));
                    PointF after=Towards(corner,shaft,radius/Distance(corner,shaft));
                    stem.AddLine(a,before);
                    stem.AddBezier(before,Towards(before,corner,.5523f),Towards(after,corner,.5523f),after);
                    stem.AddLine(after,shaft);
                }else stem.AddLines(new[]{a,corner,shaft});
            }else if(style==6 || style==7){
                // A circular arc through the two chosen points. The pointer
                // always marks the tip, including after rotation or scaling.
                const float k=.55228475f;
                PointF mid=new PointF((a.X+b.X)*.5f,(a.Y+b.Y)*.5f);
                if(style==6){
                    var t1=new PointF(.5f*(dx+dy),.5f*(dy-dx));
                    var t2=new PointF(.5f*(dx-dy),.5f*(dy+dx));
                    var end=ArrowTip(heads,new PointF(b.X-t2.X,b.Y-t2.Y),b,width);
                    var last=Towards(end,b,.45f);
                    stem.AddBezier(a,new PointF(a.X+k*t1.X,a.Y+k*t1.Y),
                        new PointF(last.X-k*.8f*t2.X,last.Y-k*.8f*t2.Y),last);
                }else{
                    PointF apex=new PointF(mid.X+.5f*dy,mid.Y-.5f*dx);
                    PointF end=ArrowTip(heads,new PointF(b.X+.5f*dy,b.Y-.5f*dx),b,width);
                    PointF last=Towards(end,b,.45f);
                    stem.AddBezier(a,new PointF(a.X+k*.5f*dy,a.Y-k*.5f*dx),
                        new PointF(apex.X-k*.5f*dx,apex.Y-k*.5f*dy),apex);
                    stem.AddBezier(apex,new PointF(apex.X+k*.5f*dx,apex.Y+k*.5f*dy),
                        new PointF(last.X+k*.4f*dy,last.Y-k*.4f*dx),last);
                }
            }else stem.AddLine(a,ArrowTip(heads,a,b,width));
        }
        static GraphicsPath ArrowArea(Decal d,float extra){
            var shape=new GraphicsPath(FillMode.Winding);
            using(var stem=new GraphicsPath())
            using(var heads=new GraphicsPath(FillMode.Winding)){
                ArrowParts(d,stem,heads);
                if(stem.PointCount>1){
                    using(var pen=MarkPen(d,Color.Black,extra))stem.Widen(pen);
                    shape.AddPath(stem,false);
                }
                if(heads.PointCount>0)shape.AddPath(heads,false);
            }
            return shape;
        }
        static void DrawArrow(Graphics g,Decal d,Pen pen,Brush brush){
            using(var stroke=new GraphicsPath())
            using(var heads=new GraphicsPath(FillMode.Winding)){
                ArrowParts(d,stroke,heads);
                if(stroke.PointCount>1)g.DrawPath(pen,stroke);
                if(heads.PointCount>0)g.FillPath(brush,heads);
            }
        }
        // The chosen default is independent of an old annotation being edited.
        void PickArrowStyle(int index,string path=null)
        {
            if(index<0 || index>=arrowNames.Length)return;
            arrowStyle=preferredArrow=index;
            StoreDrawingStyle(path,5);
            if(MarkSelected && decals[active].Kind==Mode.Arrow){
                var d=decals[active];d.Value=ArrowId+index;ModifyMark(d);
            }
            LayoutTools();RefreshHover();Invalidate();
        }
        void ShowArrows()
        {
            ButtonItem item=buttons.Find(b=>b.Key=="uiArrow");if(item==null)return;
            if(textPopup!=null)textPopup.Dispose();
            var menu=textPopup=new ContextMenuStrip{ShowImageMargin=true,ShowCheckMargin=false,ImageScalingSize=new Size(U(68),U(29))};
            LightMenu.Style(menu);
            for(int i=0;i<arrowNames.Length;i++){
                int index=i;
                var icon=new Bitmap(menu.ImageScalingSize.Width,menu.ImageScalingSize.Height);
                using(var g=Graphics.FromImage(icon)){
                    g.SmoothingMode=SmoothingMode.AntiAlias;
                    g.ScaleTransform(icon.Width/68f,icon.Height/29f);
                    PointF a=new PointF(7,15),b=new PointF(60,15);
                    if(i==4||i==5||i==8){a.Y=5;b.Y=24;}
                    if(i==6){a.Y=b.Y=21;}
                    if(i==7){a=new PointF(16,25);b=new PointF(52,25);}
                    var mark=new Decal{Line=2,Tint=i==arrowStyle?accent:dark,Kind=Mode.Arrow,Nodes=new[]{a,b},Value=ArrowId+i};
                    using(var p=MarkPen(mark,mark.Tint))using(var fill=new SolidBrush(mark.Tint))DrawArrow(g,mark,p,fill);
                }
                var entry=new ToolStripMenuItem(arrowNames[i]+(i==arrowStyle?"  ✓":""),icon);
                entry.Disposed+=delegate{icon.Dispose();};
                entry.Click+=delegate{PickArrowStyle(index);};
                menu.Items.Add(entry);
            }
            ShowToolPopup(menu,item.R,5);
        }
    }
}
