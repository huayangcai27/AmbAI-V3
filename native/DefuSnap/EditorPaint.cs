using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Windows.Forms;

namespace DefuSnap
{
    internal sealed partial class EditorForm
    {
        static GraphicsPath Rounded(RectangleF r,float radius)
        {
            GraphicsPath p=new GraphicsPath();
            float d=Math.Min(Math.Min(r.Width,r.Height),2*radius);
            p.AddArc(r.Left,r.Top,d,d,180,90); p.AddArc(r.Right-d,r.Top,d,d,270,90);
            p.AddArc(r.Right-d,r.Bottom-d,d,d,0,90); p.AddArc(r.Left,r.Bottom-d,d,d,90,90);
            p.CloseFigure(); return p;
        }
        static void FillRound(Graphics g,RectangleF r,float radius,Color color)
        { using (GraphicsPath p=Rounded(r,radius)) using (Brush b=new SolidBrush(color)) g.FillPath(b,p); }
        void PanelFace(Graphics g,Rectangle r)
        {
            if (r.IsEmpty) return;
            pointerObstacles.Add(r);
            for (int i=5;i>0;i--) {
                Rectangle s=Expanded(r,U(i)); s.Offset(0,U(2));
                FillRound(g,s,U(12+i),Color.FromArgb(5+2*(5-i),6,24,52));
            }
            FillRound(g,r,U(12),Color.White);
            using (GraphicsPath p=Rounded(r,U(12))) using (Pen line=new Pen(edge,Math.Max(1,dpi)))
                g.DrawPath(line,p);
        }
        void Label(Graphics g,string text,Rectangle r,Color c,int size,bool bold=false,bool left=false)
        {
            using (Font font=new Font("Microsoft YaHei UI",size*dpi,bold?FontStyle.Bold:FontStyle.Regular,GraphicsUnit.Pixel))
            using (StringFormat fmt=new StringFormat(StringFormat.GenericTypographic))
            using (Brush inkBrush=new SolidBrush(c)) {
                fmt.LineAlignment=StringAlignment.Center; fmt.Alignment=left?StringAlignment.Near:StringAlignment.Center;
                fmt.FormatFlags|=StringFormatFlags.NoWrap; fmt.Trimming=StringTrimming.EllipsisCharacter;
                g.TextRenderingHint=System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
                g.DrawString(text,font,inkBrush,r,fmt);
            }
        }
        void Badge(Graphics g,string text,Point at)
        {
            Size sz;
            using (Font font=new Font("Microsoft YaHei UI",13*dpi,GraphicsUnit.Pixel)) sz=TextRenderer.MeasureText(text,font);
            Rectangle r=new Rectangle(at.X,at.Y,sz.Width+U(16),U(29));
            r.X=Bound(r.X,monitor.Left+U(5),monitor.Right-r.Width-U(5));
            r.Y=Bound(r.Y,monitor.Top+U(5),monitor.Bottom-r.Height-U(5));
            pointerObstacles.Add(r);
            FillRound(g,r,U(6),badgeInk);
            Label(g,text,r,Color.White,13);
        }
        Color ChoiceFace(Graphics g,Rectangle r,bool selected,float hover)
        {
            if(!selected && hover<=0)return dark;
            Color fill=selected?pale:SnapUi.Mix(Color.White,SnapUi.Hover,hover);
            var face=new RectangleF(r.X+.5f,r.Y+.5f,r.Width-1,r.Height-1);
            using(var path=Rounded(face,U(8)))
            using(var brush=new SolidBrush(fill)){
                g.FillPath(brush,path);
                if(hover>0)using(var line=new Pen(Color.FromArgb((int)(hover*(selected?105:58)),accent),Math.Max(1,dpi)))
                    g.DrawPath(line,path);
            }
            return selected?sea:SnapUi.Mix(dark,sea,hover);
        }
        void PaintButton(Graphics g,ButtonItem b)
        {
            Rectangle r=b.R;
            float hover=hovered==b && !b.Off?buttonHover.Value:0;
            Color c=b.Off?Color.FromArgb(162,174,193):dark;
            float cx=r.X+r.Width*.5f,cy=r.Y+r.Height*.5f;
            if (b.Key=="|") {
                using (Pen line=new Pen(edge,dpi)) g.DrawLine(line,cx,cy-U(10),cx,cy+U(10));
                return;
            }
            if(b.Key=="uiSlider"){PaintSlider(g,r,drag==Drag.Slider?1:hover);return;}
            if (b.Key=="confirm") {
                FillRound(g,r,U(8),SnapUi.Mix(SnapUi.Primary,sea,hover));c=Color.White;
            }
            else if(hover>0 && (b.Key=="remove" || b.Key=="uiClearAll")){
                c=SnapUi.Mix(dark,SnapUi.Danger,hover);
                FillRound(g,r,U(8),SnapUi.Mix(Color.White,Color.FromArgb(255,239,239),hover));
            }
            else if(!b.Off && !b.Key.StartsWith("color") && b.Key!="more")
                c=ChoiceFace(g,r,b.Lit || openMenuButton==r || (b.Key=="ratio" && ratios),hover);
            if(b.Key=="uiArrow" || b.Key=="uiStyle" || b.Key=="uiZoom"){
                var label=r;label.Width-=U(15);
                Label(g,b.Label.TrimEnd('▾',' '),label,c,13,true);
                using(var p=new Pen(c,Math.Max(1,dpi*1.6f)){StartCap=LineCap.Round,EndCap=LineCap.Round,LineJoin=LineJoin.Round}){
                    float x=r.Right-U(11);
                    g.DrawLines(p,new[]{new PointF(x-U(3),cy-U(1)),new PointF(x,cy+U(2)),new PointF(x+U(3),cy-U(1))});
                }
                return;
            }
            if(b.Key.StartsWith("ui") || b.Key=="ratio"){Label(g,b.Label,r,c,b.Key=="uiPrev" || b.Key=="uiNext"?18:13,b.Lit);return;}
            if(b.Key=="Number"){
                using(var border=new Pen(c,Math.Max(1f,dpi*1.5f)))g.DrawEllipse(border,cx-U(10),cy-U(10),2*U(10),2*U(10));
                Label(g,"序",r,c,12,true);return;
            }
            if (b.Key.StartsWith("txt")) { PaintTextTool(g,b,c); return; }
            if (b.Key=="%") { Label(g, (scale*100).ToString(scale<.1f?"0.0":"0")+"%",r,dark,13,true); return; }
            if (b.Key.StartsWith("color") || b.Key=="more")
            {
                float size=(9+hover)*dpi;
                if (b.Key=="more" && !b.Lit) {
                    Color[] colors={Color.Red,Color.Orange,Color.Yellow,Color.LimeGreen,Color.DeepSkyBlue,Color.MediumPurple};
                    for (int i=0;i<colors.Length;i++) using (Brush brush=new SolidBrush(colors[i]))
                        g.FillPie(brush,cx-size,cy-size,size*2,size*2,i*60,61);
                    g.FillEllipse(Brushes.White,cx-U(4),cy-U(4),U(8),U(8));
                } else {
                    Color col=b.Key=="more"?ink:palette[int.Parse(b.Key.Substring(5))];
                    using (Brush brush=new SolidBrush(col))g.FillEllipse(brush,cx-size,cy-size,2*size,2*size);
                    bool light=col.GetBrightness()>.87f;
                    if (light)using (Pen p=new Pen(Color.FromArgb(188,201,218),dpi))
                        g.DrawEllipse(p,cx-size,cy-size,2*size,2*size);
                    if (b.Lit)using (Pen p=new Pen(light?accent:col,1.8f*dpi)){
                        float ring=size+2.6f*dpi;
                        g.DrawEllipse(p,cx-ring,cy-ring,2*ring,2*ring);
                    }
                }
                return;
            }
            if (b.Key.StartsWith("diam")) {
                int i=int.Parse(b.Key.Substring(4));
                float radius=dpi*(2+i*2);
                using (Brush brush=new SolidBrush(c)) g.FillEllipse(brush,cx-radius,cy-radius,radius*2,radius*2);
                return;
            }
            if (b.Key.StartsWith("style") || b.Key=="place" || b.Key=="fit" || b.Key=="one")
            { Label(g,b.Label,r,c,13,b.Lit); return; }
            if (b.Label!="") {
                cx=r.X+U(b.Width>72?18:16);
                Label(g,b.Label,Rectangle.FromLTRB(r.X+U(b.Width>72?30:27),r.Y,r.Right-U(5),r.Bottom),c,13,b.Lit || b.Key=="confirm");
            }
            var state=g.Save();
            g.TranslateTransform(cx,cy);
            float factor=dpi*(1+.045f*hover);
            g.ScaleTransform(factor,factor);
            IconShape(g,b.Key,c);
            g.Restore(state);
        }
        internal static void DrawToolbarIcon(Graphics g,string key,Color color,float cx,float cy,float factor)
        {
            var state=g.Save();
            g.TranslateTransform(cx,cy);g.ScaleTransform(factor,factor);
            if(key=="Number"){
                using(var pen=new Pen(color,1.4f))
                using(var font=new Font("Microsoft YaHei UI",12,FontStyle.Bold,GraphicsUnit.Pixel))
                using(var ink=new SolidBrush(color))
                using(var fmt=new StringFormat{Alignment=StringAlignment.Center,LineAlignment=StringAlignment.Center}){
                    g.DrawEllipse(pen,-10,-10,20,20);
                    g.DrawString("序",font,ink,PointF.Empty,fmt);
                }
            }else if(key=="ratio"){
                using(var pen=new Pen(color,1.5f)){
                    g.DrawRectangle(pen,-9,-8,13,13);g.DrawEllipse(pen,-4,-3,13,13);
                }
            }else IconShape(g,key,color);
            g.Restore(state);
        }
        static void IconShape(Graphics g,string key,Color c)
        {
            using (Pen p=new Pen(c,1.8f))
            using (Brush fill=new SolidBrush(c))
            {
                p.StartCap=p.EndCap=LineCap.Round; p.LineJoin=LineJoin.Round;
                switch (key) {
                    case "pin":
                        g.RotateTransform(35);
                        g.DrawPolygon(p,new Point[]{new Point(-5,-8),new Point(5,-8),new Point(4,-6),new Point(4,-2),
                            new Point(7,2),new Point(-7,2),new Point(-4,-2),new Point(-4,-6)});
                        g.DrawLine(p,0,2,0,10);break;
                    case "customize":
                        for(int x=-7;x<=7;x+=7)g.FillEllipse(fill,x-1.85f,-1.85f,3.7f,3.7f);
                        break;
                    case "grip":
                        using(var dot=new SolidBrush(c==dark?dim:c))
                            for (int y=-5;y<=5;y+=5) for (int x=-2;x<=2;x+=4)
                                g.FillEllipse(dot,x-1.15f,y-1.15f,2.3f,2.3f); break;
                    case "Box": case "shape0":
                        using(var box=Rounded(new RectangleF(-8,-7,16,14),2))g.DrawPath(p,box);
                        break;
                    case "Oval": case "shape1": g.DrawEllipse(p,-8,-7,16,14); break;
                    case "Arrow": g.DrawLine(p,-7,7,7,-7); g.DrawLine(p,7,-7,7,1); g.DrawLine(p,7,-7,-1,-7); break;
                    case "Polyline":
                        g.DrawLines(p,new[]{new Point(-9,6),new Point(-3,-6),new Point(4,3),new Point(9,-8)});
                        g.FillEllipse(fill,-5,-8,4,4);g.FillEllipse(fill,2,1,4,4);break;
                    case "Lens":
                        g.DrawEllipse(p,-9,-9,14,14);g.DrawLine(p,3,3,9,9);
                        g.DrawLine(p,-5,-2,1,-2);g.DrawLine(p,-2,-5,-2,1);break;
                    case "Eraser":
                        g.DrawPolygon(p,new[]{new Point(-9,2),new Point(1,-8),new Point(9,0),new Point(1,8),new Point(-3,8)});
                        g.DrawLine(p,-5,-2,3,6);g.DrawLine(p,-3,8,9,8);break;
                    case "Line": g.DrawLine(p,-7,7,7,-7); break;
                    case "Dash": p.DashPattern=new float[]{2.25f,1.4f}; g.DrawLine(p,-8,7,8,-7); break;
                    case "Pen": case "shape2":
                        g.DrawPolygon(p,new Point[]{new Point(-8,8),new Point(-7,3),new Point(4,-8),new Point(8,-4),new Point(-3,7)});
                        g.DrawLine(p,1,-5,5,-1); break;
                    case "Text": g.DrawLine(p,-7,-7,7,-7); g.DrawLine(p,0,-7,0,7); g.DrawLine(p,-4,7,4,7);
                        g.DrawLine(p,-7,-7,-7,-4); g.DrawLine(p,7,-7,7,-4); break;
                    case "Mask":
                        for (int i=0;i<3;i++) for (int j=0;j<3;j++)
                            using (Brush tile=new SolidBrush(Color.FromArgb((i+j)%2==0?230:80,c)))
                                g.FillRectangle(tile,-8+i*5,-8+j*5,5,5);
                        break;
                    case "Long":
                        g.DrawLine(p,-7,-8,7,-8); g.DrawLine(p,-7,8,7,8);
                        g.DrawLine(p,-6,-4,-6,4); g.DrawLine(p,6,-4,6,4);
                        g.DrawLine(p,0,-4,0,4); g.DrawLine(p,0,4,3,1); g.DrawLine(p,0,4,-3,1); break;
                    case "Crop":
                        g.DrawLine(p,-5,-8,-5,5); g.DrawLine(p,-5,5,8,5);
                        g.DrawLine(p,5,8,5,-5); g.DrawLine(p,5,-5,-8,-5); break;
                    case "history": g.DrawArc(p,-7,-7,14,14,209,300); g.DrawLine(p,-7,-7,-7,-2); g.DrawLine(p,-7,-2,-3,-2);
                        g.DrawLine(p,0,-4,0,0); g.DrawLine(p,0,0,3,2); break;
                    case "undo": case "redo":
                        if (key=="redo") g.ScaleTransform(-1,1);
                        g.DrawLine(p,-7,-3,2,-3); g.DrawArc(p,-2,-3,9,9,270,180); g.DrawLine(p,-7,-3,-3,-7); g.DrawLine(p,-7,-3,-3,1);
                        g.DrawLine(p,2,6,-4,6); break;
                    case "save":
                        g.DrawLine(p,0,-8,0,2); g.DrawLine(p,0,2,-4,-2); g.DrawLine(p,0,2,4,-2);
                        g.DrawLine(p,-7,3,-7,7); g.DrawLine(p,-7,7,7,7); g.DrawLine(p,7,7,7,3); break;
                    case "cancel": g.DrawLine(p,-6,-6,6,6); g.DrawLine(p,6,-6,-6,6); break;
                    case "confirm": p.Width=2.3f; g.DrawLine(p,-7,0,-2,5); g.DrawLine(p,-2,5,7,-5); break;
                    case "pick":
                        g.DrawEllipse(p,-8,-8,16,16); g.FillEllipse(fill,-4,-3,2,3); g.FillEllipse(fill,2,-3,2,3); g.DrawArc(p,-4,-3,8,7,25,130); break;
                    case "in": case "larger": g.DrawLine(p,0,-6,0,6); goto case "out";
                    case "out": case "smaller": g.DrawLine(p,-6,0,6,0); break;
                    case "axis0": case "axis1": case "axis2":
                        if (key=="axis1") g.RotateTransform(90);
                        for (int i=0;i<(key=="axis2"?4:2);i++) {
                            g.DrawLine(p,0,0,0,-8); g.DrawLine(p,0,-8,-3,-5); g.DrawLine(p,0,-8,3,-5); g.RotateTransform(i==1?90:180);
                        }
                        break;
                    case "rotateL": case "rotateR":
                        if (key=="rotateR") g.ScaleTransform(-1,1);
                        g.DrawArc(p,-7,-7,14,14,220,300); g.DrawLine(p,-6,-7,-6,-3); g.DrawLine(p,-6,-3,-2,-3); break;
                    case "duplicate": g.DrawRectangle(p,-3,-3,10,10); g.DrawLine(p,-7,3,-7,-7); g.DrawLine(p,-7,-7,3,-7); break;
                    case "remove": g.DrawLine(p,-7,-5,7,-5); g.DrawLine(p,-2,-8,2,-8);
                        g.DrawRectangle(p,-5,-5,10,12); g.DrawLine(p,0,-1,0,3); break;
                }
            }
        }
        Bitmap preview;
        Rectangle previewRegion;
        void ResetPreview()
        {
            if (preview==null) return;
            preview.Dispose(); preview=null;
        }
        void PaintPanorama(Graphics g,Rectangle r)
        {
            // Reuse the downsampled image on large pages when only controls or overlays change.
            bool cache=scale<.7f && (long)selection.Width*selection.Height>4000000 &&
                       (long)r.Width*r.Height<=6000000 && Math.Max(r.Width,r.Height)<24000;
            if (preview!=null && (!cache || preview.Size!=r.Size || previewRegion!=selection)) ResetPreview();
            if (cache && preview==null)
            {
                long from=PreviewTrace.Now;
                preview=new Bitmap(r.Width,r.Height);
                previewRegion=selection;
                using (Graphics small=Graphics.FromImage(preview))
                {
                    small.InterpolationMode=InterpolationMode.HighQualityBilinear;
                    small.PixelOffsetMode=PixelOffsetMode.Half;
                    small.DrawImage(source,new Rectangle(Point.Empty,r.Size),selection,GraphicsUnit.Pixel);
                }
                AppLog.Stage("编辑预览","缩放缓存已生成",PreviewTrace.Now-from,r.Width,r.Height);
            }
            if (preview!=null) g.DrawImageUnscaled(preview,r.Location);
            else {
                g.InterpolationMode=scale>=1?InterpolationMode.NearestNeighbor:InterpolationMode.HighQualityBilinear;
                g.PixelOffsetMode=PixelOffsetMode.Half;
                g.DrawImage(source,r,selection,GraphicsUnit.Pixel);
            }
        }
        protected override void OnPaintBackground(PaintEventArgs e) { }
        protected override void OnPaint(PaintEventArgs e)
        {
            long now=PreviewTrace.Now;
            try{
                DrawEditor(e);
                if(firstFrame!=null)firstFrame.Painted(now,Width,Height);
            }catch{
                if(firstFrame!=null)firstFrame.Failed(now);
                throw;
            }
        }
        void DrawEditor(PaintEventArgs e)
        {
            // Animation ticks invalidate just this button. The white toolbar
            // beneath it is opaque, so a tick need not redraw the desktop.
            if(hovered!=null && hovered.R==e.ClipRectangle && drag==Drag.None &&
               !ratios && input==null && !PickingColor && tip==null && status==null &&
               !selection.IsEmpty &&
               !lastPointerBox.IntersectsWith(hovered.R)){
                e.Graphics.SmoothingMode=SmoothingMode.AntiAlias;
                e.Graphics.FillRectangle(Brushes.White,hovered.R);
                PaintButton(e.Graphics,hovered);
                return;
            }
            pointerObstacles.Clear();
            DrawCanvas(e.Graphics);
            if(!panoramic && whole.Contains(mouse))PaintPointer(e.Graphics);
            else lastPointerBox=Rectangle.Empty;
        }
        void DrawCanvas(Graphics g)
        {
            Rectangle r=View(selection);
            Rectangle actual=drag==Drag.Crop?View(Rect(start,end)):r;
            g.SmoothingMode=SmoothingMode.None;
            if (!panoramic) g.DrawImageUnscaled(source,0,0);
            else
            {
                g.Clear(Color.FromArgb(30,39,54));
                var a=g.Save();
                g.SetClip(canvas,CombineMode.Intersect);
                PaintPanorama(g,r);
                g.Restore(a);
            }
            if (!selection.IsEmpty)
            {
                GraphicsState s=g.Save();
                g.SetClip(Rectangle.Intersect(r,canvas),CombineMode.Intersect);
                if(IsShaped && r.Width>0 && r.Height>0)using(var clip=OutlineAt(r))g.SetClip(clip,CombineMode.Intersect);
                g.SmoothingMode=SmoothingMode.AntiAlias;
                g.TranslateTransform(origin.X,origin.Y); g.ScaleTransform(scale,scale);
                if (decals.Count!=0) {
                    if(drag==Drag.Mark && mode==Mode.Eraser && eraseType>0) {
                        var previewState=g.Save();
                        using(var path=ErasePath())if(path.PointCount>0)g.SetClip(path,CombineMode.Exclude);
                        RenderDecals(g);
                        g.Restore(previewState);
                    }else RenderDecals(g);
                }
                if (drag==Drag.Mark) DrawMark(g);
                if (bends.Count>0) PaintBends(g);
                g.Restore(s);
            }
            if (!panoramic || drag==Drag.Crop) {
                GraphicsState a=g.Save(); g.SetClip(canvas,CombineMode.Intersect);
                if(IsShaped && actual.Width>0 && actual.Height>0)using(var path=OutlineAt(actual))g.SetClip(path,CombineMode.Exclude);
                else g.ExcludeClip(actual);
                using (Brush b=new SolidBrush(shade)) g.FillRectangle(b,canvas);
                g.Restore(a);
            }
            g.SmoothingMode=SmoothingMode.AntiAlias;
            if (selection.IsEmpty && drag!=Drag.New && drag!=Drag.Resize) {
                if(trace.Count>0){PaintTrace(g);return;}
                PaintCandidate(g);
                if(OverProfiles(mouse))return;
                int px=mouse.X+U(22),py=mouse.Y+U(26);
                if (px+U(385)>monitor.Right) px=mouse.X-U(400);
                if (py+U(32)>monitor.Bottom) py=mouse.Y-U(44);
                Badge(g,SelectionHint(),new Point(px,py));
                if(status!=null)PaintEditorExtras(g);
                return;
            }
            if (actual.Width>0 && actual.Height>0)
            {
                GraphicsState a=g.Save();
                g.SetClip(canvas,CombineMode.Intersect);
                if (!panoramic || drag==Drag.Crop)
                {
                    using (Pen p=new Pen(accent,Math.Max(1,U(1.8f)))){
                        if(IsShaped){
                            using(var path=OutlineAt(actual))g.DrawPath(p,path);
                            p.DashStyle=DashStyle.Dot;p.Width=Math.Max(1,dpi);
                        }
                        g.DrawRectangle(p,actual);
                    }
                    if (mode==Mode.Select && drag!=Drag.New){
                        DrawHandles(g,actual);
                        if(outline==Outline.Round)DrawRadius(g,actual);
                    }
                }
                if (active>=0 && input==null) DecalFrame(g);
                if (((mode==Mode.Mask && shape==2) || (mode==Mode.Eraser && eraseType<2)) && drag==Drag.None && r.Contains(mouse) && !OverTool(mouse)) {
                    float radius=(mode==Mode.Eraser?eraseSize:brushes[diameter])*scale/2;
                    using (Pen p=new Pen(Color.White,3)) g.DrawEllipse(p,mouse.X-radius,mouse.Y-radius,2*radius,2*radius);
                    g.DrawEllipse(Pens.Black,mouse.X-radius,mouse.Y-radius,2*radius,2*radius);
                }
                g.Restore(a);
                if (!panoramic && (mode==Mode.Select || drag==Drag.New || drag==Drag.Crop)) {
                    Rectangle real=drag==Drag.Crop?Rect(start,end):selection;
                    string info=real.Width+" × "+real.Height+(IsShaped?" · 透明 PNG":"");
                    if(hoveredCorner!=0 && drag==Drag.None){
                        Point point=CaptureCoordinates.Corner(DesktopOrigin.Value,hoveredCorner);
                        info+="   ·   角点 ("+point.X+", "+point.Y+")   右键改坐标";
                    }else if(outline==Outline.Triangle && drag==Drag.None)info+=" · 拖蓝点调顶点";
                    Badge(g,info,new Point(actual.Left,actual.Top-U(38)));
                }
                // At the screen edge the size badge can overlap the apex.
                // Keep the three drag handles visible above that badge.
                if(!panoramic && mode==Mode.Select && drag!=Drag.New && outline==Outline.Triangle)
                    DrawVertices(g,actual);
            }
            if (panoramic) PaintTop(g);
            if(ShowingDetail)PaintDetail(g);
            if ((drag==Drag.None || drag==Drag.Panel || drag==Drag.Pan || drag==Drag.Slider) && input==null && !PickingColor) {
                if(mode==Mode.Polyline && bends.Count>0)Badge(g,"继续点选折点 · 双击或回车结束 · Esc 取消",new Point(monitor.Left+U(20),panoramic?canvas.Top+U(10):monitor.Top+U(10)));
                if (mode==Mode.Crop) Badge(g,"拖动框选保留范围，松开应用裁剪    Esc 取消",
                    new Point(monitor.Left+(monitor.Width-U(287))/2,panoramic?canvas.Top+U(8):monitor.Top+U(8)));
                PanelFace(g,bar); PanelFace(g,pop);
                foreach (ButtonItem b in buttons) PaintButton(g,b);
                if (tip!=null && tip.Help!="") {
                    Rectangle u=pop.IsEmpty?bar:Rectangle.Union(bar,pop);
                    int top=u.Top-U(36);
                    if (top<monitor.Top) top=u.Bottom+U(6);
                    if (panoramic && tip.R.Y<canvas.Top) top=canvas.Top+U(4);
                    Badge(g,tip.Help,new Point(tip.R.X-U(8),top));
                }
            } else if (input!=null) {
                pointerObstacles.Add(input.Bounds);
                int y=input.Top-U(34);
                if (y<monitor.Top) y=input.Bottom+U(4);
                Badge(g,"滚轮调字号 "+textLook.Pixels+" px    回车应用    Shift+回车换行    Esc 取消",new Point(input.Left,y));
            }
            PaintEditorExtras(g);
            if(PickingColor)PreviewSample(g);
        }
        void PaintTop(Graphics g)
        {
            g.FillRectangle(Brushes.White,0,0,area.Width,canvas.Top);
            Label(g,EditLabel??"长图编辑",new Rectangle(U(18),0,U(91),canvas.Top),dark,16,true,true);
            Label(g,selection.Width+" × "+selection.Height+" px",new Rectangle(U(108),0,U(164),canvas.Top),dim,13,false,true);
            if (area.Width>U(1030)) Label(g,"滚轮浏览  ·  Ctrl + 滚轮缩放  ·  空格拖动画面",new Rectangle(U(283),0,area.Width-U(610),canvas.Top),dim,13);
        }
        void DrawHandles(Graphics g, Rectangle r)
        {
            int d=U(4);
            using (Pen p=new Pen(accent,Math.Max(1,1.9f*dpi)))
            using (Brush hot=new SolidBrush(accent))
            using (Pen ring=new Pen(Color.White,Math.Max(1,1.9f*dpi)))
                for (int i=0;i<9;i++) {
                    if (i==4 || (i%3==1 && r.Width<U(36)) || (i/3==1 && r.Height<U(36))) continue;
                    int x=r.Left+(i%3)*r.Width/2-d,y=r.Top+(i/3)*r.Height/2-d;
                    if(outline==Outline.Triangle && VertexAt(new Point(x+d,y+d))>=0)continue;
                    var box=new Rectangle(x,y,2*d,2*d);
                    bool focus=drag==Drag.None && hotHandle.Contains(x+d,y+d);
                    using(var path=Rounded(box,U(2))){
                        g.FillPath(focus?hot:Brushes.White,path);
                        g.DrawPath(focus?ring:p,path);
                    }
                }
        }
    }
}
