using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Collections.Generic;
using System.Windows.Forms;

namespace DefuSnap
{
    internal sealed partial class EditorForm
    {
        struct Decal
        {
            public Bitmap Image;
            public Mode Kind;
            public int Line,Shape,Style,Value;
            public Color Tint;
            public PointF[] Nodes;
            public Cutout[] Cuts;
            public bool IsMark { get {return Nodes!=null;} }
            public bool Permanent {get{return !IsText && (!IsMark || Kind==Mode.Mask);}}
            public float VectorScale { get {return Size/Math.Max(1f,Math.Max(Extent.Width,Extent.Height));} }
            public string Caption;
            public TextLook Look;
            public SizeF Extent;
            public bool IsText { get { return Caption!=null; } }
            public float X,Y,Size,Angle;
            public float Width { get { return IsText?Extent.Width:IsMark?Extent.Width*VectorScale:Image.Width*Size/Math.Max(Image.Width,Image.Height); } }
            public float Height { get { return IsText?Extent.Height:IsMark?Extent.Height*VectorScale:Image.Height*Size/Math.Max(Image.Width,Image.Height); } }
            public PointF Offset(float x,float y)
            {
                double a=Angle*Math.PI/180;
                return new PointF((float)(x*Math.Cos(a)-y*Math.Sin(a)),(float)(x*Math.Sin(a)+y*Math.Cos(a)));
            }
        }
        int active=-1;
        List<Decal> decals=new List<Decal>();
        readonly List<Bitmap> assets=new List<Bitmap>();
        Decal decalStart;
        bool IsDecalDrag { get { return drag==Drag.Sticker || drag==Drag.Rotate || drag==Drag.Scale; } }

        void PruneAssets()
        {
            if (assets.Count==0) return;
            HashSet<Bitmap> live=new HashSet<Bitmap>();
            foreach (Decal d in decals) live.Add(d.Image);
            foreach (Change c in undo) if (c.Overlay!=null) foreach (Decal d in c.Overlay) live.Add(d.Image);
            for (int i=assets.Count-1;i>=0;i--) if (!live.Contains(assets[i])) {
                assets[i].Dispose(); assets.RemoveAt(i);
            }
        }
        List<Decal> Snapshot() { return new List<Decal>(decals); }
        void PickSticker()
        {
            using (var f=new StickerPicker(false))
            {
                if (f.ShowDialog(this)!=DialogResult.OK) return;
                Bitmap img=f.TakeSticker();
                if (img==null) return;
                PlaceSticker(img);
            }
        }
        void PlaceSticker(Bitmap img)
        {
            assets.Add(img);
            Rectangle visible=Rectangle.Intersect(View(selection),canvas);
            Point center=Local(new Point(visible.Left+visible.Width/2,visible.Top+visible.Height/2));
            float size=Math.Min(U(152),Math.Min(visible.Width,visible.Height)*.45f)/scale;
            List<Decal> prev=Snapshot();
            decals.Add(new Decal { Image=img, X=center.X, Y=center.Y, Size=Math.Max(1,Math.Min(1600,size)) });
            Remember(new Change { Overlay=prev });
            active=decals.Count-1;
            Choose(Mode.Sticker);
        }
        bool WheelLayer(MouseEventArgs e){return WheelLayer(e,ModifierKeys);}
        bool WheelLayer(MouseEventArgs e,Keys modifiers)
        {
            if(e.Delta==0 || drag!=Drag.None || modifiers!=Keys.None || selection.IsEmpty || PickingColor)return false;
            int steps=Math.Sign(e.Delta)*Math.Max(1,Math.Abs(e.Delta)/120);
            if(input!=null){
                if(input.Composing)return false;
                textLook.Pixels=Bound(textLook.Pixels+steps*2,MinTextPx,MaxTextPx);
                int px=Bound((int)Math.Round(textLook.Pixels*scale),Math.Max(13,U(13)),Math.Max(48,U(54)));
                var old=input.Font;input.Font=CaptionFont(textLook,px);old.Dispose();
                SizeInput();Invalidate();return true;
            }
            if(!canvas.Contains(e.Location) && !pop.Contains(e.Location))return false;
            if(panoramic && active>=0 && !pop.Contains(e.Location) && DecalHit(e.Location)!=active)return false;
            if(mode==Mode.Text) {
                var look=textLook;
                look.Pixels+=steps*Math.Max(1,(int)Math.Round(.08*look.Pixels));
                SetLook(look);return true;
            }
            if(mode==Mode.Number){
                int next=Bound(numberSize+steps*Math.Max(2,(int)Math.Round(.08*numberSize)),14,240);
                if(MarkSelected){var layer=decals[active];layer.Size=next;ModifyMark(layer);}
                numberSize=next;SaveToolSize();Invalidate();return true;
            }
            if(active>=0){
                DecalCommand(steps>0?"larger":"smaller");
                return true;
            }
            if(panoramic && !pop.Contains(e.Location))return false;
            if(mode==Mode.Eraser || mode>=Mode.Box && mode<=Mode.Pen || mode==Mode.Polyline || mode==Mode.Lens){
                SetSliderValue(Bound(SliderValue+steps*(mode==Mode.Eraser?4:1),SliderMin,SliderMax));
                SaveToolSize();
                Invalidate();return true;
            }
            return false;
        }
        void DecalCommand(string key)
        {
            if (active<0) return;
            List<Decal> prev=Snapshot();
            Decal d=decals[active];
            if (key=="remove") { decals.RemoveAt(active); active=-1; mode=Mode.Select; }
            else
            {
                if (key=="duplicate") {
                    float offset=Math.Min(d.Size*.58f,U(36)/scale);
                    d.X+=d.X+offset+d.Width/2>selection.Right?-offset:offset;
                    d.Y+=d.Y+offset+d.Height/2>selection.Bottom?-offset:offset;
                    active=decals.Count; decals.Add(d);
                }
                if (key=="larger" || key=="smaller") {
                    float ratio=key=="larger"?1.2f:1/1.2f;
                    if (d.IsText) ScaleCaption(ref d,ratio);
                    else d.Size*=ratio;
                }
                if (key=="rotateL") d.Angle-=15;
                if (key=="rotateR") d.Angle+=15;
                d=ClampDecal(d);
                if(!SampleMark(ref d,active)){decals=prev;active=-1;Choose(Mode.Select);return;}
                decals[active]=d;
            }
            Remember(new Change { Overlay=prev });
            LayoutTools(); RefreshHover(); Invalidate();
        }
        Decal ClampDecal(Decal d)
        {
            d.X=Math.Max(selection.Left,Math.Min(selection.Right,d.X));
            d.Y=Math.Max(selection.Top,Math.Min(selection.Bottom,d.Y));
            if(d.IsMark && d.Kind==Mode.Number)d.Size=Math.Max(14,Math.Min(240,d.Size));
            else if (!d.IsText) d.Size=Math.Min(Math.Max(selection.Width,selection.Height)*1.5f,Math.Max(5,d.Size));
            d.Angle=(d.Angle%360+360)%360;
            return d;
        }
        PointF DecalCenter(Decal d) { return new PointF(origin.X+d.X*scale, origin.Y+d.Y*scale); }
        PointF RelativeToDecal(Decal d,Point p)
        {
            PointF c=DecalCenter(d);
            d.Angle=-d.Angle;
            return d.Offset(p.X-c.X,p.Y-c.Y);
        }
        Drag DecalControl(Point p)
        {
            if (active<0) return Drag.None;
            Decal d=decals[active];
            PointF rel=RelativeToDecal(d,p);
            float w=d.Width*scale*.5f+U(3),h=d.Height*scale*.5f+U(3);
            if (Math.Abs(rel.X)<U(10) && Math.Abs(rel.Y+h+U(23))<U(10)) return Drag.Rotate;
            if (Math.Abs(Math.Abs(rel.X)-w)<U(8) && Math.Abs(Math.Abs(rel.Y)-h)<U(8)) return Drag.Scale;
            return Drag.None;
        }
        int DecalHit(Point p)
        {
            if (!View(selection).Contains(p)) return -1;
            for (int i=decals.Count-1;i>=0;i--)
            {
                Decal d=decals[i];
                if(mode!=Mode.Select && d.IsMark && mode!=d.Kind)continue;
                if(mode==Mode.Number && d.Kind!=Mode.Number)continue;
                PointF rel=RelativeToDecal(d,p);
                rel.X/=scale;rel.Y/=scale;
                float pad=(d.Kind==Mode.Arrow?d.Line*5:d.Line)*d.VectorScale+U(4)/scale;
                if(d.Kind!=Mode.Arrow && (Math.Abs(rel.X)>d.Width*.5f+pad || Math.Abs(rel.Y)>d.Height*.5f+pad))continue;
                if(d.Cuts!=null && IsCut(d,rel))continue;
                if(!d.IsMark)return i;
                float factor=d.Kind==Mode.Number?1:d.VectorScale;
                using(var path=PathOf(d,true,U(5)/scale/factor))
                    if(path.IsVisible(rel.X/factor,rel.Y/factor))return i;
            }
            return -1;
        }
        bool GrabDecal()
        {
            drag=DecalControl(mouse);
            if (drag==Drag.None) {
                int i=DecalHit(mouse); if (i<0) return false;
                active=i;
                Decal selected=decals[i];
                mode=selected.IsText ? Mode.Text : selected.IsMark ? selected.Kind : Mode.Sticker;
                if(selected.IsMark) LoadMarkStyle(selected);
                drag=Drag.Sticker;
                if (decals[i].IsText) textLook=decals[i].Look;
            }
            decalStart=decals[active];
            return true;
        }
        void AdjustDecal()
        {
            Decal d=decalStart;
            PointF c=DecalCenter(d);
            double x=mouse.X-c.X,y=mouse.Y-c.Y,x0=down.X-c.X,y0=down.Y-c.Y;
            if (drag==Drag.Sticker) { d.X+=(float)(x-x0)/scale; d.Y+=(float)(y-y0)/scale; }
            else if (drag==Drag.Rotate)
                d.Angle+=(float)((Math.Atan2(y,x)-Math.Atan2(y0,x0))*180/Math.PI);
            else {
                float ratio=(float)(Math.Sqrt(x*x+y*y)/Math.Max(1,Math.Sqrt(x0*x0+y0*y0)));
                if (d.IsText) ScaleCaption(ref d,ratio);
                else d.Size*=ratio;
            }
            decals[active]=ClampDecal(d);
        }
        void CommitDecal()
        {
            if (decals[active].Equals(decalStart)) return;
            Decal obj=decals[active];
            if(!SampleMark(ref obj,active)){decals[active]=decalStart;return;}
            decals[active]=obj;
            if(obj.Kind==Mode.Number && obj.Size!=decalStart.Size){
                numberSize=(int)Math.Round(obj.Size);SaveToolSize();
            }
            List<Decal> prev=Snapshot(); prev[active]=decalStart;
            Remember(new Change { Overlay=prev });
        }
        void RenderDecals(Graphics g)
        {
            GraphicsState state=g.Save();
            g.InterpolationMode=InterpolationMode.HighQualityBicubic;
            g.PixelOffsetMode=PixelOffsetMode.HighQuality;
            g.SmoothingMode=SmoothingMode.AntiAlias;
            for (int i=0;i<decals.Count;i++)
            {
                if (editing==i && input!=null) continue;
                var item=decals[i];
                if(i==active && IsDecalDrag && item.Kind==Mode.Lens && !item.Equals(decalStart)) {
                    // The temporary view uses current world coordinates. It never
                    // enters assets or undo; mouse-up commits one full-size sample.
                    if(SampleMark(ref item,i,true)){
                        using(item.Image)RenderLayer(g,item);
                        continue;
                    }
                    item.Image=null;
                }
                RenderLayer(g,item);
            }
            g.Restore(state);
        }
        static void RenderLayer(Graphics g,Decal d)
        {
            GraphicsState a=g.Save();
            try{
                g.SmoothingMode=SmoothingMode.AntiAlias;
                g.TranslateTransform(d.X,d.Y); g.RotateTransform(d.Angle);
                if(d.Cuts!=null)foreach(var cut in d.Cuts)
                    using(var path=cut.Restore(d))g.SetClip(path,CombineMode.Exclude);
                if(d.IsText)DrawCaption(g,d);
                else if(d.IsMark)DrawVector(g,d);
                else g.DrawImage(d.Image,-d.Width/2,-d.Height/2,d.Width,d.Height);
            }finally{g.Restore(a);}
        }
        void DecalFrame(Graphics g)
        {
            if (active<0) return;
            Decal d=decals[active];
            PointF c=DecalCenter(d);
            GraphicsState a=g.Save();
            g.TranslateTransform(c.X,c.Y); g.RotateTransform(d.Angle);
            float w=d.Width*scale*.5f+U(3),h=d.Height*scale*.5f+U(3);
            using (Pen p=new Pen(accent,dpi*1.5f)) {
                g.DrawRectangle(p,-w,-h,2*w,2*h);
                g.DrawLine(p,0,-h,0,-h-U(22));
                for (int i=0;i<4;i++) {
                    float x=(i%2==0?w:-w)-U(4), y=(i<2?h:-h)-U(4);
                    g.FillEllipse(Brushes.White,x,y,U(8),U(8));
                    g.DrawEllipse(p,x,y,U(8),U(8));
                }
                g.FillEllipse(Brushes.White,-U(8),-h-U(31),U(16),U(16));
                g.DrawEllipse(p,-U(8),-h-U(31),U(16),U(16));
                g.DrawArc(p,-U(4),-h-U(27),U(8),U(8),0,275);
                g.DrawLine(p,0,-h-U(27),-U(2),-h-U(25));
            }
            g.Restore(a);
            if(d.Kind==Mode.Number)PaintNumberSteps(g,d);
        }
    }
}
