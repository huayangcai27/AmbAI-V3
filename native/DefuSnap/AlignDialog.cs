using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Windows.Forms;

namespace DefuSnap
{
    // Both frames belong to the caller. All offsets use source-image pixels,
    // independent of the zoom factor or the monitor's display scale.
    internal sealed class AlignDialog : Form
    {
        readonly SnapUi u=new SnapUi(996,690);
        readonly Bitmap previous,current;
        readonly int axis;
        readonly Rectangle viewport;
        readonly List<Point> history=new List<Point>();
        readonly SnapButton confirm,undo,reset;
        readonly string tip;
        readonly ImageAttributes overlay=new ImageAttributes();
        readonly SnapHover hover;
        Point start,original;
        PointF origin,initialOrigin;
        double zoom=1;
        bool moving,panning;
        public Point Offset { get; private set; }

        public AlignDialog(Bitmap previous,Bitmap current,int axis,int hint)
        {
            this.previous=previous; this.current=current; this.axis=axis;
            Text="手动对齐 · AmbAI 截图";
            AutoScaleMode=AutoScaleMode.None;
            StartPosition=FormStartPosition.CenterScreen;
            FormBorderStyle=FormBorderStyle.FixedDialog;
            ShowInTaskbar=false;
            BackColor=SnapUi.Background; DoubleBuffered=true;
            MinimizeBox=MaximizeBox=false;
            ClientSize=new Size(u.P(996),u.P(690));
            viewport=u.R(22,86,952,468);
            hover=new SnapHover(this,false,delegate{
                int pad=u.P(6);
                // Repaint the border only, without resampling both large frames during a fade.
                using(var edge=new Region(Rectangle.Inflate(viewport,pad,pad))){
                    edge.Exclude(viewport);
                    Invalidate(edge);
                }
            });
            string where=hint>=0 && hint<4 && (axis==2 || hint%2==axis)
                ? new[]{"向下","向右","向上","向左"}[hint] : "";
            string target=axis==0?"同一行":axis==1?"同一列":"同一个位置";
            tip=where+"拖动当前帧，让两帧的"+target+"重合，直到文字或线条不再有重影。";
            overlay.SetColorMatrix(new ColorMatrix{ Matrix33=.50f });
            overlay.SetWrapMode(WrapMode.TileFlipXY);
            undo=u.Button(this,"撤销","","normal",u.R(549,26,71,35),Undo);
            reset=u.Button(this,"归零","","normal",u.R(627,26,71,35),ResetOffset);
            var minus=u.Button(this,"","minus","normal",u.R(716,26,36,35),delegate{ZoomAt(Centre,.8);});
            minus.AccessibleName="缩小";
            var plus=u.Button(this,"","plus","normal",u.R(829,26,36,35),delegate{ZoomAt(Centre,1.25);});
            plus.AccessibleName="放大";
            u.Button(this,"适应","fit","normal",u.R(874,26,100,35),Fit);
            string[] directions={"← 左","↑ 上","↓ 下","→ 右"};
            for(int i=0;i<4;i++){
                int d=i;
                var btn=u.Button(this,directions[i],"","normal",u.R(23+i*73,626,65,39),
                    delegate {Nudge(d,(ModifierKeys&Keys.Shift)!=0?10:1);});
                btn.Enabled=axis==2 || (axis==0 ? i==1 || i==2 : i==0 || i==3);
            }
            var cancel=u.Button(this,"取消","","normal",u.R(747,625,94,41),delegate{DialogResult=DialogResult.Cancel;});
            confirm=u.Button(this,"确认对齐","check","primary",u.R(851,625,123,41),Confirm);
            AcceptButton=confirm;CancelButton=cancel;
            Fit(); RefreshState();
        }
        Point Centre { get {return new Point(viewport.Left+viewport.Width/2,viewport.Top+viewport.Height/2);} }
        Rectangle Before { get {return new Rectangle(Point.Empty,previous.Size);} }
        Rectangle After { get {return new Rectangle(Offset,current.Size);} }
        Rectangle Overlap { get {return Rectangle.Intersect(Before,After);} }
        bool Valid { get {return !Offset.IsEmpty && Overlap.Width>0 && Overlap.Height>0;} }
        void RefreshState()
        {
            confirm.Enabled=Valid;undo.Enabled=history.Count>0;reset.Enabled=!Offset.IsEmpty;
            Invalidate();
        }
        void Confirm()
        {
            if(Valid && !moving && !panning)DialogResult=DialogResult.OK;
        }
        void Remember(Point old)
        {
            if(old==Offset)return;
            if(history.Count==128)history.RemoveAt(0);
            history.Add(old);
        }
        void MoveTo(int x,int y,bool save)
        {
            var old=Offset;
            x=axis==0 ? 0 : Math.Max(1-current.Width,Math.Min(previous.Width-1,x));
            y=axis==1 ? 0 : Math.Max(1-current.Height,Math.Min(previous.Height-1,y));
            Offset=new Point(x,y);
            if(save)Remember(old);
            RefreshState();
        }
        void Undo()
        {
            if(history.Count==0 || moving || panning)return;
            Offset=history[history.Count-1]; history.RemoveAt(history.Count-1);
            RefreshState();
        }
        void ResetOffset(){MoveTo(0,0,true); Fit();}
        void Nudge(int dir,int amount)
        {
            if(moving || panning)return;
            int dx=dir==0 ? -amount : dir==3 ? amount : 0;
            int dy=dir==1 ? -amount : dir==2 ? amount : 0;
            MoveTo(Offset.X+dx,Offset.Y+dy,true);
        }
        void Fit()
        {
            Rectangle all=Rectangle.Union(Before,After);
            zoom=Math.Min((viewport.Width-u.P(28))/(double)all.Width,(viewport.Height-u.P(28))/(double)all.Height);
            zoom=Math.Min(4,zoom);
            origin=new PointF((float)(Centre.X-zoom*(all.Left+all.Width/2.0)),(float)(Centre.Y-zoom*(all.Top+all.Height/2.0)));
            Invalidate();
        }
        void ZoomAt(Point p,double ratio)
        {
            if(moving || panning)return;
            double minZoom=Math.Min(viewport.Width/(double)Math.Max(current.Width,previous.Width),
                viewport.Height/(double)Math.Max(current.Height,previous.Height))*.2;
            double next=Math.Min(16,Math.Max(Math.Min(.12,minZoom),zoom*ratio));
            double factor=next/zoom;
            origin=new PointF((float)(p.X-(p.X-origin.X)*factor),(float)(p.Y-(p.Y-origin.Y)*factor));
            zoom=next; Invalidate();
        }
        protected override void OnMouseWheel(MouseEventArgs e)
        {
            if(viewport.Contains(e.Location))ZoomAt(e.Location,Math.Pow(1.25,e.Delta/120.0));
        }
        protected override void OnMouseDown(MouseEventArgs e)
        {
            base.OnMouseDown(e);
            if(!viewport.Contains(e.Location) || moving || panning)return;
            moving=e.Button==MouseButtons.Left;
            panning=e.Button==MouseButtons.Right || e.Button==MouseButtons.Middle;
            if(!moving && !panning)return;
            start=e.Location; original=Offset; initialOrigin=origin; Capture=true;
        }
        void DragTo(Point p)
        {
            if(moving)MoveTo(original.X+(int)Math.Round((p.X-start.X)/zoom),
                original.Y+(int)Math.Round((p.Y-start.Y)/zoom),false);
            if(panning){
                origin=new PointF(initialOrigin.X+p.X-start.X,initialOrigin.Y+p.Y-start.Y);
                Invalidate();
            }
        }
        protected override void OnMouseMove(MouseEventArgs e)
        {
            base.OnMouseMove(e);
            hover.Set(viewport.Contains(e.Location));
            Cursor=panning ? Cursors.Hand : !moving && !viewport.Contains(e.Location) ? Cursors.Default :
                axis==0 ? Cursors.SizeNS : axis==1 ? Cursors.SizeWE : Cursors.SizeAll;
            DragTo(e.Location);
        }
        protected override void OnMouseLeave(EventArgs e)
        {
            base.OnMouseLeave(e);hover.Set(false);
        }
        void EndDrag()
        {
            if(moving)Remember(original);
            moving=panning=false;
            if(Capture)Capture=false;
            RefreshState();
        }
        protected override void OnMouseUp(MouseEventArgs e)
        {
            base.OnMouseUp(e);
            if(moving || panning){DragTo(e.Location); EndDrag();}
        }
        protected override void OnMouseCaptureChanged(EventArgs e)
        {
            base.OnMouseCaptureChanged(e);
            if(!Capture && (moving || panning))EndDrag();
        }
        protected override bool ProcessCmdKey(ref Message msg,Keys key)
        {
            if(key==Keys.Escape){DialogResult=DialogResult.Cancel;return true;}
            if(key==Keys.Enter){Confirm();return true;}
            if(key==(Keys.Control|Keys.Z)){Undo();return true;}
            if(key==(Keys.Control|Keys.D0)){Fit();return true;}
            if(key==Keys.Home){ResetOffset();return true;}
            int amount=(key&Keys.Shift)!=0 ? 10 : 1;
            switch(key&Keys.KeyCode){
                case Keys.Left:Nudge(0,amount);return true;
                case Keys.Up:Nudge(1,amount);return true;
                case Keys.Down:Nudge(2,amount);return true;
                case Keys.Right:Nudge(3,amount);return true;
            }
            return base.ProcessCmdKey(ref msg,key);
        }

        Rectangle Display(Rectangle source)
        {
            int l=(int)Math.Round(origin.X+source.Left*zoom), t=(int)Math.Round(origin.Y+source.Top*zoom);
            int r=(int)Math.Round(origin.X+source.Right*zoom), b=(int)Math.Round(origin.Y+source.Bottom*zoom);
            return Rectangle.FromLTRB(l,t,Math.Max(l+1,r),Math.Max(t+1,b));
        }
        // Restrict rasterization to the on-screen pixels, even for an enlarged
        // high-resolution frame. No full-size intermediate image is allocated.
        void DrawFrame(Graphics g,Bitmap image,Rectangle target,ImageAttributes attrs)
        {
            var clip=Rectangle.Intersect(target,viewport);
            if(clip.Width<=0 || clip.Height<=0)return;
            float sx=image.Width/(float)target.Width,sy=image.Height/(float)target.Height;
            g.DrawImage(image,clip,(clip.Left-target.Left)*sx,(clip.Top-target.Top)*sy,
                clip.Width*sx,clip.Height*sy,GraphicsUnit.Pixel,attrs);
        }
        void DrawFrames(Graphics g)
        {
            var state=g.Save();
            g.SetClip(viewport);
            using(var b=new SolidBrush(Color.FromArgb(235,240,247)))g.FillRectangle(b,viewport);
            var before=Display(Before); var after=Display(After);
            g.InterpolationMode=zoom>=1 ? InterpolationMode.NearestNeighbor : InterpolationMode.Bilinear;
            g.PixelOffsetMode=PixelOffsetMode.Half;
            DrawFrame(g,previous,before,null);
            var outside=g.Save();
            g.SetClip(before,CombineMode.Exclude);
            DrawFrame(g,current,after,null);
            g.Restore(outside);
            var inside=g.Save();
            g.SetClip(before,CombineMode.Intersect);
            DrawFrame(g,current,after,overlay);
            g.Restore(inside);
            using(var p=new Pen(SnapUi.Ink,Math.Max(1f,u.Scale*1.6f)))g.DrawRectangle(p,before);
            using(var p=new Pen(SnapUi.Accent,Math.Max(1f,u.Scale*1.6f))){p.DashStyle=DashStyle.Dash;g.DrawRectangle(p,after);}
            g.Restore(state);
        }
        protected override void OnPaint(PaintEventArgs e)
        {
            base.OnPaint(e); var g=e.Graphics; g.SmoothingMode=SmoothingMode.AntiAlias;
            u.Text(g,"手动对齐",u.Title,SnapUi.Ink,u.R(23,10,108,36));
            u.Box(g,u.R(136,15,68,25),9,SnapUi.Mint,Color.Empty);
            u.Text(g,axis==0?"竖向":axis==1?"横向":"全向",u.Mid,SnapUi.Dark,u.R(136,15,68,25),ContentAlignment.MiddleCenter);
            u.Text(g,tip,u.Mid,SnapUi.Muted,u.R(24,46,517,27));
            u.Text(g,(zoom*100).ToString("0.#")+"%",u.Mid,SnapUi.Ink,u.R(753,26,75,35),ContentAlignment.MiddleCenter);
            u.Box(g,Rectangle.Inflate(viewport,u.P(5),u.P(5)),9,Color.White,
                SnapUi.Mix(SnapUi.Line,SnapUi.Accent,hover.Value));
            if(g.IsVisible(viewport))DrawFrames(g);
            u.Box(g,u.R(23,576,14,14),4,SnapUi.Ink,Color.Empty);
            u.Text(g,"上一帧",u.Mid,SnapUi.Muted,u.R(45,567,59,32));
            u.Box(g,u.R(114,576,14,14),4,SnapUi.Accent,Color.Empty);
            u.Text(g,"当前帧",u.Mid,SnapUi.Muted,u.R(136,567,65,32));
            string position=Valid
                ? String.Format("偏移 X {0:+0;-0;0}   Y {1:+0;-0;0} px     ·     重叠 {2} × {3} px",Offset.X,Offset.Y,Overlap.Width,Overlap.Height)
                : "请拖动当前帧，保留一部分重叠区域。";
            u.Text(g,position,u.Strong,Valid?SnapUi.Dark:SnapUi.Muted,u.R(201,565,497,36),ContentAlignment.MiddleCenter);
            u.Text(g,"滚轮缩放   ·   按住右键平移画面",u.Mid,SnapUi.Muted,u.R(710,567,265,32),ContentAlignment.MiddleRight);
            u.Text(g,"方向键微调 1 像素，按住 Shift 每次移动 10 像素。",u.Mid,SnapUi.Muted,u.R(332,626,401,39));
        }
        protected override void Dispose(bool disposing)
        {
            base.Dispose(disposing);
            if(disposing){overlay.Dispose();u.Dispose();}
        }
    }
}
