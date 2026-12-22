using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Windows.Forms;

namespace DefuSnap
{
    internal sealed partial class EditorForm
    {
        // Immutable cut paths in normalized object coordinates. They move, resize,
        // rotate, duplicate and undo with the object instead of painting over it.
        sealed class Cutout
        {
            internal readonly PointF[] Nodes;
            internal readonly byte[] Types;
            internal Cutout(PointF[] nodes,byte[] types){Nodes=nodes;Types=types;}
            internal Cutout(GraphicsPath world,Decal d)
            {
                using(var path=(GraphicsPath)world.Clone())
                using(var matrix=new Matrix()){
                    matrix.Scale(1/d.Width,1/d.Height);
                    matrix.Rotate(-d.Angle);matrix.Translate(-d.X,-d.Y);
                    path.Transform(matrix);Nodes=path.PathPoints;Types=path.PathTypes;
                }
            }
            internal GraphicsPath Restore(Decal d)
            {
                var path=new GraphicsPath(Nodes,Types,FillMode.Winding);
                using(var m=new Matrix()){m.Scale(d.Width,d.Height);path.Transform(m);}
                return path;
            }
        }
        static bool IsCut(Decal d,PointF rel)
        {
            foreach(var cut in d.Cuts) using(var p=cut.Restore(d))if(p.IsVisible(rel))return true;
            return false;
        }
        int eraseType,eraseSize=32;
        static RectangleF PlacedBounds(Decal d)
        {
            if(d.Kind==Mode.Arrow)using(var path=ArrowArea(d,0))using(var matrix=new Matrix()){
                matrix.Translate(d.X,d.Y);matrix.Rotate(d.Angle);matrix.Scale(d.VectorScale,d.VectorScale);
                var bounds=path.GetBounds(matrix);bounds.Inflate(1,1);return bounds;
            }
            float margin=d.IsMark && d.Kind!=Mode.Number && d.Kind!=Mode.Mask ?
                d.Line*d.VectorScale*(d.Kind==Mode.Arrow ? 4f:.5f):0;
            double angle=d.Angle*Math.PI/180;
            float s=(float)Math.Abs(Math.Sin(angle)),c=(float)Math.Abs(Math.Cos(angle));
            float w=(d.Width+margin*2)*.5f,h=(d.Height+margin*2)*.5f;
            float x=w*c+h*s,y=w*s+h*c;
            return new RectangleF(d.X-x,d.Y-y,x*2,y*2);
        }
        GraphicsPath ErasePath()
        {
            var path=new GraphicsPath(FillMode.Winding);
            if(eraseType>=2) {
                Rectangle r=Rect(start,end);
                if(r.Width>0 && r.Height>0){if(eraseType==2)path.AddRectangle(r);else path.AddEllipse(r);}
            }else if(points.Count<2)path.AddEllipse(start.X-eraseSize*.5f,start.Y-eraseSize*.5f,eraseSize,eraseSize);
            else {
                path.AddLines(points.ToArray());
                using(var p=new Pen(Color.Black,eraseSize){StartCap=LineCap.Round,EndCap=LineCap.Round,LineJoin=LineJoin.Round})
                    path.Widen(p);
            }
            return path;
        }
        void PaintErase(Graphics g)
        {
            using(var path=ErasePath())
            using(var p=new Pen(sea,Math.Max(1,1/scale)){DashStyle=DashStyle.Dash})
            using(var b=new SolidBrush(Color.FromArgb(45,accent))){
                if(path.PointCount==0)return;
                g.FillPath(b,path);g.DrawPath(p,path);
            }
        }
        static Region ShapeRegion(Decal d)
        {
            using(var solid=PathOf(d,true,0))
            using(var m=new Matrix()){
                m.Translate(d.X,d.Y);m.Rotate(d.Angle);
                var area=new Region(solid);
                if(d.IsMark && d.Kind!=Mode.Number)
                    using(var resize=new Matrix()){
                        resize.Scale(d.VectorScale,d.VectorScale);area.Transform(resize);
                    }
                if(d.Cuts!=null)foreach(var cut in d.Cuts)
                    using(var hole=cut.Restore(d))area.Exclude(hole);
                area.Transform(m);return area;
            }
        }
        void ClearAllMarks()
        {
            if(selection.IsEmpty || drag!=Drag.None || input!=null || PickingColor)return;
            CommitPolyline();
            if(decals.Count==0)return;
            // Transfer the intact list to undo while its bitmaps are still live.
            // Clearing even a large selection requires no duplicate pixel data.
            Remember(new Change{Overlay=decals});
            decals=new List<Decal>();
            active=-1;
            if(mode==Mode.Sticker)mode=Mode.Select;
            RestoreToolStyle(mode);
            LayoutTools();RefreshHover();
            BadgeNote("已清除全部标注  ·  Ctrl+Z 撤销");
        }
        void Erase()
        {
            var prev=Snapshot();
            bool touched=false;
            using(var path=ErasePath())
            using(var g=Graphics.FromImage(source)){
                if(path.PointCount==0)return;
                var bounds=path.GetBounds();
                for(int i=decals.Count-1;i>=0;i--){
                    Decal d=decals[i];
                    if(!bounds.IntersectsWith(PlacedBounds(d)))continue;
                    using(var exact=ShapeRegion(d)){
                        using(var overlap=exact.Clone()){
                            overlap.Intersect(path); overlap.Intersect(selection);
                            if(overlap.IsEmpty(g))continue;
                        }
                        touched=true;
                        exact.Exclude(path);
                        if(eraseType==0 || exact.IsEmpty(g))decals.RemoveAt(i);
                        else {
                            var cuts=d.Cuts==null?new List<Cutout>():new List<Cutout>(d.Cuts);
                            cuts.Add(new Cutout(path,d));
                            d.Cuts=cuts.ToArray();decals[i]=d;
                        }
                    }
                }
            }
            if(touched){
                active=-1;
                Remember(new Change{Overlay=prev});AppLog.Write("擦除标记 "+eraseType);
            }
        }
    }
}
