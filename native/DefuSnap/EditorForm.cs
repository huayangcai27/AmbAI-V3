using System;
using System.Drawing;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace DefuSnap
{
    internal sealed partial class EditorForm : Form
    {
        public event Action<Bitmap> Confirmed;
        public event Action<Rectangle, int> LongRequested;

        enum Mode { Select, Box, Oval, Arrow, Line, Dash, Pen, Text, Mask, Crop, Long, Sticker, Polyline, Number, Lens, Eraser }
        enum Drag { None, New, Move, Resize, Mark, Crop, Pan, Panel, Sticker, Rotate, Scale, Slider, Radius, Trace, Vertex }
        readonly Bitmap source;
        readonly PreviewTrace firstFrame;
        Rectangle area;
        readonly Rectangle whole;
        readonly bool panoramic;
        readonly Timer tipTimer = new Timer { Interval = 250 };
        SnapHover buttonHover;
        readonly List<Point> points = new List<Point>();
        Rectangle selection, before, canvas, monitor;
        PointF origin, oldOrigin;
        Point mouse, start, down, end, barShift;
        // 对话中的截图可能含工程信息，打码默认完全遮盖，其他样式仍可在工具栏选择。
        int handle, shape = 0, style = 6, diameter = 1;
        float dpi = 1, scale = 1;
        Mode mode;
        Drag drag;
        bool space, manualBar, consumed, disposing;
        CaptionBox input;
        Color ink = Color.FromArgb(239, 64, 70);
        static readonly Color[] palette = {
            Color.FromArgb(239,64,70), Color.FromArgb(248,131,31), Color.FromArgb(255,208,28),
            Color.FromArgb(0,184,111), Color.FromArgb(25,128,246), Color.FromArgb(144,83,230),
            Color.FromArgb(28,35,47), Color.White
        };
        static readonly int[] brushes = { 16, 32, 58 };
        static readonly Color accent = SnapUi.Accent, dark = SnapUi.Ink,
            sea = SnapUi.Dark, dim = SnapUi.Muted, pale = SnapUi.Mint, edge = SnapUi.Line;
        static readonly Color shade = Color.FromArgb(128,8,20,41);
        static readonly Color badgeInk = Color.FromArgb(240,18,26,40);
        // These pixels belong to the annotation, not to the editor's theme.
        static readonly Color annotationInk = Color.FromArgb(31,46,61);
        [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr order, int x, int y, int w, int ht, uint flags);

        public EditorForm(Bitmap image, Rectangle screenBounds, bool isLong)
        {
            source = image; area = screenBounds; panoramic = isLong;
            firstFrame=new PreviewTrace(this,isLong?"图片编辑预览":"截图预览");
            whole = new Rectangle(Point.Empty, source.Size);
            Text = "AmbAI 截图" + (isLong ? " · 长图编辑" : "");
            SetStyle(ControlStyles.OptimizedDoubleBuffer | ControlStyles.AllPaintingInWmPaint |
                     ControlStyles.UserPaint | ControlStyles.ResizeRedraw, true);
            AutoScaleMode = AutoScaleMode.None;
            ShowInTaskbar = false; KeyPreview = true; StartPosition = FormStartPosition.Manual;
            FormBorderStyle = FormBorderStyle.None; TopMost = isLong;
            Bounds = area;
            mouse = new Point(Cursor.Position.X - area.X, Cursor.Position.Y - area.Y);
            PickMonitor(mouse);
            textLook=new TextLook { Family="Microsoft YaHei UI", Pixels=Bound(U(20),18,64),
                                    Color=ink, Fill=Color.Transparent };
            LoadDrawingStyle();
            canvas = new Rectangle(Point.Empty, area.Size);
            if (panoramic)
            {
                selection = whole;
                canvas = Rectangle.FromLTRB(0, U(55), area.Width, area.Height - U(119));
                Fit();
            }
            tipTimer.Tick += delegate { tipTimer.Stop(); tip = hovered; Invalidate(); };
            statusTimer.Tick+=delegate{statusTimer.Stop();status=null;Invalidate();};
            LayoutTools();
        }
        protected override void OnShown(EventArgs e)
        {
            base.OnShown(e);
            firstFrame.Expect();Invalidate();
            SetWindowPos(Handle, new IntPtr(-1), area.X, area.Y, area.Width, area.Height, protecting ? 0x50u : 0x40u);
            if(protecting)StartCaptureKeys();else {Activate();Focus();}
            RefreshHover();
        }
        protected override void Dispose(bool managed)
        {
            if (managed && !disposing)
            {
                disposing = true;
                StopCaptureKeys();statusTimer.Dispose();
                tipTimer.Dispose();
                ResetPreview();
                Clear(undo); Clear(redo);
                foreach (Bitmap img in assets) img.Dispose();
                if (input != null) input.Font.Dispose();
                if (textPopup!=null) textPopup.Dispose();
                source.Dispose();
            }
            base.Dispose(managed);
        }

        void PickMonitor(Point p)
        {
            Point screen = new Point(area.Left + p.X, area.Top + p.Y);
            Rectangle r = Screen.FromPoint(screen).Bounds;
            r.Offset(-area.Left, -area.Top);
            monitor = panoramic ? new Rectangle(Point.Empty, area.Size) : Rectangle.Intersect(r, new Rectangle(Point.Empty, area.Size));
            if (monitor.IsEmpty) monitor = new Rectangle(Point.Empty, area.Size);
            dpi = SnapUi.MonitorScale(screen);
            dpi = Math.Max(.51f, Math.Min(dpi, monitor.Width / 1010f));
        }
        static int Bound(int x, int min, int max) { return Math.Max(min, Math.Min(max, x)); }
        int U(float x) { return (int)Math.Round(x * dpi); }
        static Point Clamp(Point p, Rectangle r)
        { return new Point(Bound(p.X,r.Left,r.Right), Bound(p.Y,r.Top,r.Bottom)); }
        static Rectangle Rect(Point p, Point q)
        { return Rectangle.FromLTRB(Math.Min(p.X,q.X), Math.Min(p.Y,q.Y), Math.Max(p.X,q.X), Math.Max(p.Y,q.Y)); }
        static Rectangle Expanded(Rectangle r, int margin) { r.Inflate(margin,margin); return r; }
        Point Local(Point p) { return new Point((int)Math.Round((p.X - origin.X) / scale), (int)Math.Round((p.Y - origin.Y) / scale)); }
        Rectangle View(Rectangle r)
        {
            Rectangle v=Rectangle.FromLTRB((int)Math.Round(origin.X+r.Left*scale), (int)Math.Round(origin.Y+r.Top*scale),
                                      (int)Math.Round(origin.X+r.Right*scale), (int)Math.Round(origin.Y+r.Bottom*scale));
            if (v.Width==0 && r.Width>0) v.Width=1;
            if (v.Height==0 && r.Height>0) v.Height=1;
            return v;
        }
        float FitScale()
        {
            return Math.Min(1, Math.Min((canvas.Width-U(36f))/(float)Math.Max(1,selection.Width), (canvas.Height-U(36f))/(float)Math.Max(1,selection.Height)));
        }
        void Fit()
        {
            scale = FitScale();
            origin = new PointF(canvas.Left+(canvas.Width-selection.Width*scale)*.5f-selection.X*scale,
                                canvas.Top+(canvas.Height-selection.Height*scale)*.5f-selection.Y*scale);
            ClampPan();
        }
        void ClampPan()
        {
            if (!panoramic) return;
            float w = selection.Width * scale, h = selection.Height * scale;
            origin.X = canvas.X - selection.Left*scale + (w<canvas.Width ? (canvas.Width-w)/2 :
                Math.Min(U(8),Math.Max(canvas.Width-w-U(8),origin.X-canvas.X+selection.Left*scale)));
            origin.Y = canvas.Y - selection.Top*scale + (h<canvas.Height ? (canvas.Height-h)/2 :
                Math.Min(U(8),Math.Max(canvas.Height-h-U(8),origin.Y-canvas.Y+selection.Top*scale)));
        }
        void Zoom(float next, Point anchor)
        {
            next = Math.Max(Math.Min(.1f,FitScale()), Math.Min(5f, next));
            if (!canvas.Contains(anchor)) anchor = new Point(canvas.Width/2,canvas.Top+canvas.Height/2);
            origin = new PointF(anchor.X - (anchor.X-origin.X)*next/scale, anchor.Y - (anchor.Y-origin.Y)*next/scale);
            scale = next;
            ClampPan(); LayoutTools(); Invalidate();
        }
        protected override void OnMouseWheel(MouseEventArgs e)
        {
            mouse=e.Location;
            if (ChangeDetail(e.Delta) || WheelLayer(e)) return;
            if (!panoramic || drag != Drag.None || input != null) return;
            if ((ModifierKeys & Keys.Control) != 0) Zoom(scale * (float)Math.Pow(1.25,e.Delta/120.0),e.Location);
            else
            {
                if ((ModifierKeys & Keys.Shift) != 0 || selection.Height*scale <= canvas.Height) origin.X += U(104f*e.Delta/120f);
                else origin.Y += U(104f*e.Delta/120f);
                ClampPan(); Invalidate();
            }
        }

        // Bits 0,1,2,3 denote the four resize edges.
        int Hit(Point p)
        {
            return panoramic || selection.IsEmpty || mode!=Mode.Select ? 0 : SelectionEdges(p);
        }
        int SelectionEdges(Point p)
        {
            Rectangle r=View(selection);
            int t=Math.Max(4,U(6));
            if(!Expanded(r,t).Contains(p))return 0;
            int left=Math.Abs(p.X-r.Left),right=Math.Abs(p.X-r.Right);
            int top=Math.Abs(p.Y-r.Top),bottom=Math.Abs(p.Y-r.Bottom);
            return (Math.Min(left,right)>t?0:left<=right?1:2) |
                   (Math.Min(top,bottom)>t?0:top<=bottom?4:8);
        }
        int hoveredCorner;
        Rectangle hotHandle;
        void UpdateHandle(int edgeId)
        {
            Rectangle next=Rectangle.Empty;
            if(edgeId!=0 && drag==Drag.None && !OverTool(mouse) && !ratios && !PickingColor){
                var r=View(selection);
                int x=(edgeId&1)!=0?r.Left:(edgeId&2)!=0?r.Right:r.Left+r.Width/2;
                int y=(edgeId&4)!=0?r.Top:(edgeId&8)!=0?r.Bottom:r.Top+r.Height/2;
                if(Math.Abs(mouse.X-x)<=U(6)&&Math.Abs(mouse.Y-y)<=U(6))
                    next=Expanded(new Rectangle(x,y,1,1),Math.Max(5,U(7)));
            }
            if(hotHandle==next)return;
            if(!hotHandle.IsEmpty)Invalidate(hotHandle);
            hotHandle=next;
            if(!hotHandle.IsEmpty)Invalidate(hotHandle);
        }
        void HoverTool(ButtonItem next)
        {
            if(hovered==next)return;
            if(tip!=null)Invalidate(); // The disappearing tip may move the coordinate badge.
            else if(hovered!=null)Invalidate(hovered.R);
            tipTimer.Stop();tip=null;
            if(buttonHover!=null)buttonHover.Reset();
            hovered=next;
            if(next==null)return;
            if(buttonHover==null)buttonHover=new SnapHover(this,false,delegate{
                if(hovered!=null && !disposing)Invalidate(hovered.R);
            });
            if(!next.Off)buttonHover.Set(true);
            if(next.Help!="")tipTimer.Start();
        }
        protected override void OnMouseLeave(EventArgs e)
        {
            base.OnMouseLeave(e);
            if(!disposing && !IsDisposed){HoverTool(null);UpdateHandle(0);}
        }
        void RefreshHover()
        {
            if (disposing || IsDisposed) return;
            ButtonItem b = drag==Drag.None ? FindButton(mouse) : null;
            HoverTool(b);
            Cursor c = Cursors.Cross;
            int h = drag==Drag.Resize ? handle : Hit(mouse);
            UpdateHandle(h);
            int corner=drag==Drag.None && (h&3)!=0 && (h&12)!=0 && !OverTool(mouse) && !ratios && !PickingColor ? h : 0;
            if(corner!=hoveredCorner){hoveredCorner=corner;Invalidate();}
            if (drag==Drag.Panel || drag==Drag.Pan || drag==Drag.Move || drag==Drag.Sticker) c = Cursors.SizeAll;
            else if (b != null) c = b.Off ? Cursors.Default : b.Key=="grip" ? Cursors.SizeAll : Cursors.Hand;
            else if (OverTool(mouse)) c = Cursors.Default;
            else if (drag==Drag.Scale || DecalControl(mouse)==Drag.Scale) c=Cursors.SizeNWSE;
            else if (drag==Drag.Rotate || DecalControl(mouse)==Drag.Rotate) c=Cursors.Hand;
            else if (CanSelectObject && DecalHit(mouse)>=0) c=Cursors.SizeAll;
            else if (h==1 || h==2) c = Cursors.SizeWE;
            else if (h==4 || h==8) c = Cursors.SizeNS;
            else if (h==5 || h==10) c = Cursors.SizeNWSE;
            else if (h==6 || h==9) c = Cursors.SizeNESW;
            else if (panoramic && (space || mode==Mode.Select)) c = Cursors.Hand;
            else if (View(selection).Contains(mouse)) {
                if (mode==Mode.Select) c = Cursors.SizeAll;
                if (mode==Mode.Text) c = Cursors.IBeam;
            }
            if((selection.IsEmpty||ratios)&&drag==Drag.None&&OverProfiles(mouse))c=Cursors.Hand;
            if(drag==Drag.Radius||HitRadius())c=Cursors.SizeWE;
            if(drag==Drag.Vertex || (drag==Drag.None && !OverTool(mouse) && VertexAt(mouse)>=0))c=Cursors.Hand;
            Cursor = PickingColor ? Cursors.Cross : c;
        }
        protected override void OnMouseMove(MouseEventArgs e)
        {
            bool moved=mouse!=e.Location;
            mouse = e.Location;
            if (drag != Drag.None) UpdateDrag();
            else if (selection.IsEmpty) {
                if (!monitor.Contains(mouse))PickMonitor(mouse);
                UpdateTarget(false);Invalidate();
            }
            else if (ratios || outline==Outline.Round || outline==Outline.Triangle || (mode==Mode.Mask && shape==2) || ExtraHover) Invalidate();
            else if(moved && !panoramic)RefreshPointer();
            RefreshHover();
        }
        protected override void OnMouseDown(MouseEventArgs e)
        {
            mouse = e.Location;
            if(RatioPointer(e) || TracePress(e))return;
            if (ExtraPointerDown(e)) return;
            if (e.Button==MouseButtons.Right) { Back(); return; }
            if (drag != Drag.None) return;
            if (input != null) { EndText(true); return; }
            ButtonItem b = FindButton(mouse);
            if (e.Button != MouseButtons.Left && !(e.Button==MouseButtons.Middle && panoramic)) return;
            if(!protecting)Focus();
            down = mouse; start = end = Clamp(Local(mouse),whole); before = selection;
            handle = Hit(mouse); oldOrigin = origin;
            if (b != null) {
                if (b.Off) return;
                if (b.Key=="grip") {
                    manualBar=true; drag=Drag.Panel; barShift=new Point(mouse.X-bar.X,mouse.Y-bar.Y);
                } else { PrepareAction(b.Key); InvokeTool(b.Key); return; }
            }
            else if (OverTool(mouse)) return;
            else if (panoramic && (e.Button==MouseButtons.Middle || space)) drag=Drag.Pan;
            else if (HitRadius()) { previousRounding=rounding;drag=Drag.Radius; }
            else if (BeginVertex()) { /* takes priority over the bounding box */ }
            else if (CanSelectObject && GrabDecal()) {
                if (e.Clicks>1 && drag==Drag.Sticker && TextSelected) {
                    drag=Drag.None; EditCaption(); return;
                }
            }
            else if (mode==Mode.Sticker) { Choose(Mode.Select); return; }
            else if (panoramic && mode==Mode.Select) drag=Drag.Pan;
            else if (handle!=0) drag=Drag.Resize;
            else if (mode==Mode.Long) { Choose(Mode.Select); return; }
            else if (selection.IsEmpty || !View(selection).Contains(mouse)) {
                if (mode!=Mode.Select || panoramic) return;
                drag=Drag.New; manualBar=false;
                selection=Rectangle.Empty;
            }
            else if (mode==Mode.Select) drag=Drag.Move;
            else if (mode==Mode.Crop) drag=Drag.Crop;
            else if (mode==Mode.Text) { StartText(); return; }
            else if (ExtraMarkDown(e)) return;
            else { active=-1; drag=Drag.Mark; points.Clear(); points.Add(start); }
            if(relay==null||!relay.Routing)Capture=true;
            RefreshHover(); Invalidate();
        }
        void UpdateDrag()
        {
            if (drag==Drag.Trace) { AddTracePoint(Clamp(mouse,whole));Invalidate();return; }
            if (drag==Drag.Radius) { SetRadius();return; }
            if (drag==Drag.Vertex) { AdjustVertex();return; }
            if (drag==Drag.Slider) { UpdateSlider(); return; }
            if (IsDecalDrag) { AdjustDecal(); Invalidate(); return; }
            if (drag==Drag.Panel) {
                bar.Location = new Point(mouse.X-barShift.X,mouse.Y-barShift.Y);
                LayoutTools(); Invalidate(); return;
            }
            if (drag==Drag.Pan) {
                origin=new PointF(oldOrigin.X+mouse.X-down.X, oldOrigin.Y+mouse.Y-down.Y);
                ClampPan(); Invalidate(); return;
            }
            end = Clamp(Local(mouse), drag==Drag.Mark || drag==Drag.Crop ? selection : whole);
            bool shift = (ModifierKeys & Keys.Shift)!=0;
            if (shift && (drag==Drag.New || drag==Drag.Crop || (drag==Drag.Mark && (mode==Mode.Box || mode==Mode.Oval || mode==Mode.Lens || (mode==Mode.Eraser && eraseType==3) || mode==Mode.Mask && shape!=2)))) {
                int side = Math.Min(Math.Abs(end.X-start.X),Math.Abs(end.Y-start.Y));
                end = new Point(start.X+Math.Sign(end.X-start.X)*side,start.Y+Math.Sign(end.Y-start.Y)*side);
            }
            if (drag==Drag.Mark)
            {
                if (shift && (mode==Mode.Line || mode==Mode.Dash || mode==Mode.Arrow)) {
                    if (Math.Abs(end.X-start.X) > Math.Abs(end.Y-start.Y)) end.Y=start.Y;
                    else end.X=start.X;
                }
                if (IsBrush && points[points.Count-1]!=end) points.Add(end);
            }
            else if (drag==Drag.New) selection=Rect(start,end);
            else if (drag==Drag.Move)
                selection.Location = new Point(Bound(before.X+end.X-start.X,0,source.Width-before.Width),
                                                Bound(before.Y+end.Y-start.Y,0,source.Height-before.Height));
            else if (drag==Drag.Resize)
                selection=Rect(new Point((handle&1)!=0?end.X:before.Left,(handle&4)!=0?end.Y:before.Top),
                               new Point((handle&2)!=0?end.X:before.Right,(handle&8)!=0?end.Y:before.Bottom));
            EnforceRatio();
            Invalidate();
        }
        protected override void OnMouseUp(MouseEventArgs e)
        {
            if (drag==Drag.None) return;
            mouse=e.Location; UpdateDrag();
            if (drag==Drag.Trace) { FinishTrace(); return; }
            if (IsDecalDrag) CommitDecal();
            Drag old=drag; drag=Drag.None; if(Capture)Capture=false;
            if(old!=Drag.Panel && old!=Drag.Pan)AppLog.Write("编辑 "+old+" · "+mode);
            if(old==Drag.Vertex){EndVertex(true);if(!manualBar)PickMonitor(mouse);}
            else if(old==Drag.Radius && previousRounding!=rounding){var c=SelectionState();c.Rounding=previousRounding;Remember(c);}
            else if (old==Drag.Mark) ApplyMark();
            else if (old==Drag.Slider) FinishSlider(true);
            else if (old==Drag.Crop)
            {
                Rectangle r = Rect(start,end);
                if (r.Width>=2 && r.Height>=2) {
                    RememberSelection(); selection=r; ratio=0;mode=Mode.Select;
                    if (panoramic) Fit();
                }
            }
            else if (old==Drag.New || old==Drag.Resize || old==Drag.Move) {
                if(old==Drag.New && Math.Abs(mouse.X-down.X)<Math.Max(3,U(3)) && Math.Abs(mouse.Y-down.Y)<Math.Max(3,U(3))){
                    if(!before.IsEmpty){
                        selection=ExpandToPoint(whole,before,start,ratio);AppLog.Write("单击扩展选区");
                    }else if(downTarget.Contains(down)){
                        selection=InsideRatio(downTarget,ratio);AppLog.Write("单击锁定识别区域");
                    }
                }
                if (selection.Width<2 || selection.Height<2) selection=before;
                if (!before.IsEmpty && selection!=before) { Rectangle r=selection; selection=before; RememberSelection(); selection=r; }
                if (!manualBar) PickMonitor(mouse);
            }
            LayoutTools(); RefreshHover(); Invalidate();
        }
        protected override void OnMouseCaptureChanged(EventArgs e)
        {
            base.OnMouseCaptureChanged(e);
            if (!Capture && drag!=Drag.None && !disposing) CancelDrag();
        }
        void CancelDrag()
        {
            if(drag==Drag.Trace){ClearTrace();return;}
            if(drag==Drag.Radius)rounding=previousRounding;
            if(drag==Drag.Vertex)EndVertex(false);
            if (drag==Drag.Slider) FinishSlider(false);
            if (IsDecalDrag) {
                decals[active]=decalStart;
                if (decalStart.IsText) textLook=decalStart.Look;
            }
            drag=Drag.None; if(Capture)Capture=false; selection=before; origin=oldOrigin;
            LayoutTools(); RefreshHover(); Invalidate();
        }
        protected override void OnMouseDoubleClick(MouseEventArgs e)
        {
            if (e.Button==MouseButtons.Left && drag==Drag.Sticker && TextSelected) {
                CancelDrag(); EditCaption(); return;
            }
            if (e.Button==MouseButtons.Left && drag==Drag.Move && before.Contains(Local(e.Location)))
            { CancelDrag(); Finish(); }
        }
        void Back()
        {
            if (drag!=Drag.None) CancelDrag();
            else if (input!=null) EndText(false);
            else if (mode!=Mode.Select) Choose(Mode.Select);
            else Close();
        }
        protected override bool ProcessCmdKey(ref Message msg, Keys keyData)
        {
            if((ratios || profileMenu) && keyData==Keys.Escape){ratios=profileMenu=false;Invalidate();return true;}
            if(TraceKey(keyData))return true;
            if(CycleTarget(keyData))return true;
            if(input==null && drag==Drag.None && ExtraShortcut(keyData))return true;
            if (input!=null && input.Composing) return base.ProcessCmdKey(ref msg,keyData);
            if (keyData==Keys.Escape) { Back(); return true; }
            if (input!=null)
            {
                if (keyData==Keys.Enter || keyData==(Keys.Control|Keys.Enter)) { EndText(true); return true; }
                if (keyData==(Keys.Shift|Keys.Enter)) { input.SelectedText=Environment.NewLine; return true; }
                return base.ProcessCmdKey(ref msg,keyData);
            }
            if (drag!=Drag.None) return true;
            if (keyData==(Keys.Control|Keys.A)) {
                if (!selection.IsEmpty && (selection!=whole || IsShaped)) RememberSelection();
                ratio=0;ratios=profileMenu=false;outline=Outline.Rect;contour=null;selection=whole;
                if (panoramic) Fit();
                Choose(Mode.Select);  return true;
            }
            if (selection.IsEmpty) return base.ProcessCmdKey(ref msg,keyData);
            switch (keyData)
            {
                case Keys.Enter: Finish(); return true;
                case Keys.Control|Keys.Z: Undo(false); return true;
                case Keys.Control|Keys.Y: case Keys.Control|Keys.Shift|Keys.Z: Undo(true); return true;
                case Keys.Control|Keys.D: if (active>=0) DecalCommand("duplicate"); return true;
                case Keys.Delete: if (active>=0) DecalCommand("remove"); return true;
                case Keys.F2: if (TextSelected) EditCaption(); return true;
                case Keys.R: Choose(Mode.Box); return true;
                case Keys.E: Choose(Mode.Oval); return true;
                case Keys.A: Choose(Mode.Arrow); return true;
                case Keys.L: Choose(Mode.Line); return true;
                case Keys.D: Choose(Mode.Dash); return true;
                case Keys.T: Choose(Mode.Text); return true;
                case Keys.P: Choose(Mode.Pen); return true;
                case Keys.M: Choose(Mode.Mask); return true;
                case Keys.C: if(panoramic)Choose(Mode.Crop); return true;
                case Keys.Space: if (panoramic) { space=true; RefreshHover(); return true; } break;
            }
            return base.ProcessCmdKey(ref msg,keyData);
        }
        protected override void OnKeyUp(KeyEventArgs e)
        { if (e.KeyCode==Keys.Space) { space=false; RefreshHover(); } base.OnKeyUp(e); }
        protected override void OnDeactivate(EventArgs e) { space=false; base.OnDeactivate(e); }

        void BeginLong(int axis)
        {
            if(IsShaped){BadgeNote("长截图请先切换为普通矩形");return;}
            if (selection.Width<64 || selection.Height<64) { MessageBox.Show(this,"请把选区扩大到至少 64 × 64 像素。","长截图"); return; }
            if (decals.Count>0 &&
                MessageBox.Show(this,"长截图将重新采集屏幕，当前标记会丢失。继续吗？", "开始长截图", MessageBoxButtons.OKCancel,MessageBoxIcon.Question)!=DialogResult.OK) return;
            Rectangle r=selection; r.Offset(area.Location);
            StopCaptureKeys();Hide();
            try { if (LongRequested!=null) LongRequested(r,axis); }
            finally { Close(); }
        }
        void Finish()
        {
            if (selection.IsEmpty || consumed) return;
            AppLog.Checkpoint("开始合成选区 "+selection.Width+"×"+selection.Height+" · 标注数 "+decals.Count);
            CommitPolyline();
            Bitmap result=null;
            try
            {
                var timing=System.Diagnostics.Stopwatch.StartNew();
                result=FlattenSelection();
                if (!Program.PrepareResult(this, result)) { result.Dispose(); return; }
                AppLog.Stage("截图","选区合成完成",timing.ElapsedMilliseconds,result.Width,result.Height);
            }
            catch (Exception ex)
            {
                AppLog.Fault("选区合成或导出",ex);
                if (result!=null) result.Dispose();
                MessageBox.Show(this,"无法添加到对话，请裁剪图片后重试。\n"+ex.Message,"AmbAI 截图");
                return;
            }
            consumed=true; StopCaptureKeys();Hide();
            try {
                if (Confirmed!=null) Confirmed(result);
                else result.Dispose();
            }
            finally { Close(); }
        }
    }
}
