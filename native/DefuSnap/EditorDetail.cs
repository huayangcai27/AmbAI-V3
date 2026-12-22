using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Windows.Forms;

namespace DefuSnap
{
    internal sealed partial class EditorForm
    {
        static readonly int[] DetailScales={10,20,30,50};
        int detailIndex=1;
        bool ShowingDetail { get { return drag==Drag.Resize || drag==Drag.New || drag==Drag.Crop || drag==Drag.Vertex; } }
        bool ChangeDetail(int delta)
        {
            if(!ShowingDetail)return false;
            detailIndex=Bound(detailIndex+Math.Sign(delta),0,DetailScales.Length-1);
            Invalidate();return true;
        }
        // End is an edge in pixel coordinates. Right/bottom are exclusive,
        // so center the crosshair on the boundary, not a half-pixel past it.
        void PaintDetail(Graphics g)
        {
            Rectangle bounds=PointerMonitor();
            int zoom=DetailScales[detailIndex], margin=U(10), gap=U(23);
            int side=Math.Min(Math.Min(bounds.Width,bounds.Height-U(63))-2*margin,U(200));
            if(side<90)return;
            side-=side%2;
            int width=side+U(8),height=width+U(45);
            int x=mouse.X+gap,y=mouse.Y+gap;
            if(x+width+margin>bounds.Right)x=mouse.X-gap-width;
            if(y+height+margin>bounds.Bottom)y=mouse.Y-gap-height;
            x=Bound(x,bounds.Left+margin,bounds.Right-width-margin);
            y=PreviewTop(bounds,x,y,width,height,margin);
            Rectangle frame=new Rectangle(x,y,width,height);
            pointerObstacles.Add(frame);
            Rectangle glass=new Rectangle(x+U(4),y+U(4),side,side);
            int cx=glass.Left+side/2,cy=glass.Top+side/2;
            FillRound(g,Expanded(frame,U(2)),U(11),Color.FromArgb(65,0,0,0));
            FillRound(g,frame,U(9),dark);
            var selected=drag==Drag.Crop?Rect(start,end):selection;
            Point focus=end;
            if(drag==Drag.Resize){
                if((handle&3)==0)focus.X=Bound(focus.X,before.Left,before.Right);
                if((handle&12)==0)focus.Y=Bound(focus.Y,before.Top,before.Bottom);
            }
            int n=side/(zoom*2)+2;
            Rectangle sample=Rectangle.Intersect(whole,new Rectangle(focus.X-n,focus.Y-n,n*2,n*2));
            var state=g.Save();
            g.SetClip(glass);
            g.SmoothingMode=SmoothingMode.None;
            g.InterpolationMode=InterpolationMode.NearestNeighbor;
            g.PixelOffsetMode=PixelOffsetMode.Half;
            g.FillRectangle(Brushes.DimGray,glass);
            if(sample.Width>0 && sample.Height>0){
                var target=new Rectangle(cx+(sample.Left-focus.X)*zoom,cy+(sample.Top-focus.Y)*zoom,sample.Width*zoom,sample.Height*zoom);
                g.DrawImage(source,target,sample,GraphicsUnit.Pixel);
            }
            Rectangle inside=new Rectangle(cx+(selected.Left-focus.X)*zoom,cy+(selected.Top-focus.Y)*zoom,
                selected.Width*zoom,selected.Height*zoom);
            using(var grid=new Pen(Color.FromArgb(47,71,90,102),1)){
                for(int i=-n;i<=n;i++) {
                    g.DrawLine(grid,cx+i*zoom,glass.Top,cx+i*zoom,glass.Bottom);
                    g.DrawLine(grid,glass.Left,cy+i*zoom,glass.Right,cy+i*zoom);
                }
            }
            using(var path=drag==Drag.Vertex?OutlineAt(inside):null){
                var v=g.Save();
                if(path!=null)g.SetClip(path,CombineMode.Exclude);
                else g.ExcludeClip(inside);
                using(Brush veil=new SolidBrush(Color.FromArgb(69,23,38,58)))g.FillRectangle(veil,glass);
                g.Restore(v);
                using(var cross=new Pen(Color.FromArgb(210,dark),Math.Max(1,U(1)))) {
                    cross.DashStyle=DashStyle.Dash;
                    using(var guide=new Pen(Color.FromArgb(205,Color.White),cross.Width)){
                        g.DrawLine(guide,glass.Left,cy,glass.Right,cy);
                        g.DrawLine(guide,cx,glass.Top,cx,glass.Bottom);
                    }
                    g.DrawLine(cross,glass.Left,cy,glass.Right,cy);
                    g.DrawLine(cross,cx,glass.Top,cx,glass.Bottom);
                }
                using(var border=new Pen(accent,Math.Max(2,U(2)))){
                    if(path!=null)g.DrawPath(border,path);
                    else g.DrawRectangle(border,inside);
                }
            }
            g.Restore(state);
            Label(g,zoom+"×",new Rectangle(x+U(8),glass.Bottom+U(2),U(46),U(21)),Color.FromArgb(133,192,255),13,true);
            Label(g,selected.Width+" × "+selected.Height+" px",new Rectangle(x+U(53),glass.Bottom+U(2),width-U(60),U(21)),Color.White,13,true);
            Label(g,drag==Drag.Vertex?"拖动调整顶点 · 滚轮调倍数":"蓝线为选区边缘 · 滚轮调倍数",new Rectangle(x,glass.Bottom+U(22),width,U(21)),edge,11);
        }

        internal string EditLabel {get;set;}
        Bitmap FlattenSelection()
        {
            var result=IsShaped?new Bitmap(selection.Width,selection.Height,System.Drawing.Imaging.PixelFormat.Format32bppArgb):source.Clone(selection,source.PixelFormat);
            try {
                if(IsShaped)using(var g=Graphics.FromImage(result)){
                    g.CompositingMode=CompositingMode.SourceCopy;
                    g.DrawImageUnscaled(source,-selection.X,-selection.Y);
                }
                if (decals.Count>0) using (Graphics g=Graphics.FromImage(result)) {
                    g.TranslateTransform(-selection.X,-selection.Y); RenderDecals(g);
                }
                MaskShape(result);
                return result;
            }catch{result.Dispose();throw;}
        }
    }
}
