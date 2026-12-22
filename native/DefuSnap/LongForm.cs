using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Windows.Forms;
using System.Diagnostics;
using System.Threading.Tasks;

namespace DefuSnap
{
    internal sealed partial class LongForm:Form
    {
        public event Action<Bitmap> Finished;
        readonly int axis;
        readonly Rectangle rect,work;
        readonly SnapUi u;
        readonly Timer timer=new Timer {Interval=34};
        readonly Stopwatch clock=Stopwatch.StartNew();
        readonly ContextMenuStrip popup=new ContextMenuStrip();
        readonly SnapHover toolHover;
        readonly string[] names={"竖向","横向","全向"};
        readonly string[] arrows={"↓ 向下","→ 向右","↑ 向上","← 向左"};
        readonly Rectangle[] boxes;
        readonly ScrollPopup popupSnapshot;
        readonly ScrollPopup.Popup popupTarget;
        PopupMouseRelay relay;
        long retryPopupAt;
        bool popupMissing;
        Stitcher engine;
        ScrollBridge bridge;
        Outline outline;
        Bitmap preview;
        readonly PreviewTrace previewTrace;
        // The stitcher is single-owner even while building on a worker thread.
        // Sample progress rather than logging every 34 ms frame.
        long previewNext, stitchNext, grabIssueNext;
        Size previousRequest;
        string message="正在准备第一帧…";
        bool protectedBar,drag,disposed,large,finishing,started,working,enter,esc,pauseMenu,notice;
        bool holes,refreshPreview,verticalDone,horizontalDone;
        Point offset;
        int phase,direction,hover=-1,automation,verticalDir,horizontalDir=1;
        Size total,output;
        double fill;
        long readyAt,finalAt;
        int BarHeight {get{return axis==2?108:84;}}
        public LongForm(Rectangle selected,int mode,ScrollPopup snapshot=null)
        {
            previewTrace=new PreviewTrace(this,"长截图预览");
            popupSnapshot=snapshot;
            if(snapshot!=null)popupTarget=snapshot.Match(selected);
            axis=mode;rect=selected;total=rect.Size;work=Screen.FromRectangle(rect).WorkingArea;
            u=new SnapUi(786,390,work);
            phase=axis==2?-1:axis;direction=axis==1?1:0;
            int y=axis==2?57:22;
            boxes=new[]{u.R(12,11,84,BarHeight-22),u.R(338,y,104,39),u.R(451,y,122,39),
                u.R(584,y,125,39),u.R(717,(BarHeight-40)/2,38,40),
                u.R(338,11,67,36),u.R(408,11,76,36),u.R(497,11,67,36),u.R(567,11,76,36),u.R(654,11,55,36)};
            FormBorderStyle=FormBorderStyle.None;ShowInTaskbar=false;StartPosition=FormStartPosition.Manual;
            AutoScaleMode=AutoScaleMode.None;
            DoubleBuffered=true;BackColor=Color.White;
            Text="AmbAI 截图 · "+names[axis]+"长截图";
            LightMenu.Style(popup);
            toolHover=new SnapHover(this,false,delegate{if(hover>=0)Invalidate(boxes[hover]);});
            popup.Closed+=delegate{pauseMenu=false;readyAt=clock.ElapsedMilliseconds+110;Invalidate(boxes[1]);};
            LayoutBar();
            timer.Tick+=OnTick;
        }
        void LayoutBar(){
            int w=u.P(764),h=u.P(BarHeight+(large?260:0));
            int y=rect.Bottom+u.P(7);
            if(y+h>work.Bottom)y=rect.Top-u.P(7)-h;
            if(y<work.Top)y=work.Bottom-h-u.P(9);
            int x=rect.Right-w;
            if(IsHandleCreated){
                x=Left;
                // Prefer a location outside the capture when expanding.
                if(!large || (Top+h<=work.Bottom && (Top>=rect.Bottom || Top+h<=rect.Top)))y=Top;
            }
            Bounds=new Rectangle(Math.Max(work.Left,Math.Min(work.Right-w,x)),Math.Max(work.Top,Math.Min(work.Bottom-h,y)),w,h);
            using(var r=Rounded()){ Region=new Region(r); }
            Invalidate();
        }
        GraphicsPath Rounded(){
            var p=new GraphicsPath();float d=u.P(24);
            p.AddArc(0,0,d,d,180,90);p.AddArc(Width-d,0,d,d,270,90);
            p.AddArc(Width-d,Height-d,d,d,0,90);p.AddArc(0,Height-d,d,d,90,90);p.CloseFigure();return p;
        }
        protected override bool ShowWithoutActivation {get{return true;}}
        protected override CreateParams CreateParams{
            get{var p=base.CreateParams;p.ExStyle|=0x08000008|0x80;return p;}
        }
        protected override void OnShown(EventArgs e){
            base.OnShown(e);
            protectedBar=ScrollBridge.SetWindowDisplayAffinity(Handle,0x11);
            outline=new Outline(rect,Math.Max(2,u.P(2)));outline.Show(this);
            if(popupSnapshot!=null && popupSnapshot.HasPopup)
                relay=new PopupMouseRelay(this,popupSnapshot,OnMouseDown,OnMouseMove,OnMouseUp,OnMouseWheel);
            Hotkeys(true);
            readyAt=clock.ElapsedMilliseconds+145;
            timer.Start();
        }
        protected override void WndProc(ref Message m){
            if(m.Msg==0x312 && !pauseMenu && !notice){
                if(m.WParam.ToInt32()==21){Finish();return;}
                if(m.WParam.ToInt32()==22){Close();return;}
            }
            if(m.Msg==0x21){m.Result=new IntPtr(3);return;}
            base.WndProc(ref m);
        }
        Bitmap Grab(){
            if(protectedBar || !Bounds.IntersectsWith(rect))return Program.Grab(rect);
            try{Hide();ScrollBridge.DwmFlush();return Program.Grab(rect);}
            finally{Show();if(outline!=null)outline.Show();}
        }

        void Hotkeys(bool on){
            if(!IsHandleCreated)return;
            if(on){
                if(!enter)enter=ScrollBridge.RegisterHotKey(Handle,21,0x4000,(uint)Keys.Enter);
                if(!esc)esc=ScrollBridge.RegisterHotKey(Handle,22,0x4000,(uint)Keys.Escape);
            }else{
                if(enter)ScrollBridge.UnregisterHotKey(Handle,21);
                if(esc)ScrollBridge.UnregisterHotKey(Handle,22);
                enter=esc=false;
            }
        }
        void Say(string text){
            if(message!=text){message=text;Invalidate();}
        }
        string IdleMessage(){
            if(axis==2){
                if(phase<0)return "先选竖向，再截横向，最后补齐";
                if(phase==2)return holes?"点全向自动，补齐橙色区域":"区域已完整，可继续或完成";
                return phase==0?"滚到目标行，点竖向完成":"滚到目标列，点横向完成";
            }
            if(popupTarget!=null)return "仅截下拉栏，移入列表滚动";
            return direction%2==1?"可横滚、拖动滚动条或自动截":"滚动滚轮或拖动滚动条";
        }
        string AutoLabel{
            get{
                if(repairing)return "停止补接";
                if(automation==2)return "停止补齐";
                if(automation==1)return "停止"+names[direction%2];
                if(axis!=2)return "自动滚动";
                return phase<0?"自动截图":names[phase]+"自动";
            }
        }
        void SelectPhase(int value){
            if(!started || finishing || (axis!=2 && value!=axis))return;
            Halt();
            AppLog.Write("长截图 · 切换"+names[value]);
            phase=value;
            if(phase==0){direction=verticalDir;verticalDone=false;}
            if(phase==1){direction=horizontalDir;horizontalDone=false;}
            bridge.Horizontal=direction%2==1;
            Say(IdleMessage());Invalidate();
        }
        void CompletePhase(){
            if(phase==0){verticalDone=true;SelectPhase(1);}
            else if(phase==1){horizontalDone=true;SelectPhase(2);}
        }
        void ToggleAuto(){
            if(!started || finishing || popupMissing)return;
            AppLog.Write(repairing || automation!=0?"长截图 · 停止自动":"长截图 · 开始自动");
            if(repairing || automation!=0){
                bool horizontal=automation==1 && phase==1 && axis==2;
                Halt();
                if(horizontal)CompletePhase();else Say("已停止，可继续手动滚动");
                return;
            }
            if(phase<0)SelectPhase(0);
            Halt();automation=phase==2?2:1;
            nextStep=clock.ElapsedMilliseconds+110;
            Say(automation==2?"正在检查缺口…":"准备自动滚动…");Invalidate();
        }
        Size PreviewSize(){
            // Keep the sampling budget bounded even on a 250% desktop.
            return large?new Size(Math.Min(920,u.P(725)),Math.Min(305,u.P(240))):new Size(u.P(112),u.P(92));
        }
        Bitmap BuildPreview(Size target){
            bool sampled=target!=previousRequest || clock.ElapsedMilliseconds>=previewNext;
            bool resized=!previousRequest.IsEmpty && previousRequest!=target;
            if(sampled)AppLog.Stage("长截图预览",resized?"切换尺寸后生成":"开始生成",-1,target.Width,target.Height);
            long from=clock.ElapsedMilliseconds;
            Bitmap ready;
            try { ready=engine.Preview(target.Width,target.Height); }
            catch {
                AppLog.Stage("长截图预览","生成失败",clock.ElapsedMilliseconds-from,target.Width,target.Height);
                throw;
            }
            long elapsed=clock.ElapsedMilliseconds-from;
            if(sampled || elapsed>=150){
                AppLog.Stage("长截图预览",elapsed>=150?"生成较慢":resized?"新尺寸已生成":"生成成功",elapsed,ready.Width,ready.Height);
                previewNext=clock.ElapsedMilliseconds+5000;
            }
            previousRequest=target;
            return ready;
        }
        void PreviewReady(Bitmap ready){
            if(preview!=null)preview.Dispose();
            preview=ready;
            previewTrace.Expect();
            Invalidate();
        }
        void UpdatePreview(Bitmap ready=null){
            total=engine.Size;output=Stitcher.OutputSize(total);holes=engine.HasHoles;fill=engine.Coverage;
            if(ready==null)ready=BuildPreview(PreviewSize());
            PreviewReady(ready);
        }
        public void Finish(){
            if(!started || finishing || pauseMenu || notice || disposed)return;
            AppLog.Write("长截图 · 请求完成");
            if(repairing){
                finishAfterRepair=true;automation=0;sweep=null;
                Say("正在补齐跳过的行，稍后完成");return;
            }
            Halt();finishing=true;finalAt=clock.ElapsedMilliseconds+230;
            Say("正在检查最后一帧…");
        }
        bool ConfirmScale(Size target,string reason){
            Hotkeys(false);
            bridge.Pace=false;
            return MessageBox.Show(this,reason+"。原图 "+total.Width+" × "+total.Height+
                "，是否同意缩放到 "+target.Width+" × "+target.Height+" 后编辑？\n取消可返回滚动预览。",
                "AmbAI 长截图",MessageBoxButtons.OKCancel,MessageBoxIcon.Question,
                MessageBoxDefaultButton.Button2)==DialogResult.OK;
        }
        async Task FinishFrame(){
            finishing=false;notice=true;
            bool pace=bridge.Pace;
            try{
                if(incomplete!=null){
                    Hotkeys(false);bridge.Pace=false;
                    var result=MessageBox.Show(this,incomplete+"。\n本次结果可能缺少最后一段。\n\n选「是」仅保留已接入内容，选「否」可回滚到上一段继续补接。",
                        "长截图尚未接全",MessageBoxButtons.YesNo,MessageBoxIcon.Warning,MessageBoxDefaultButton.Button2);
                    if(result!=DialogResult.Yes){Say("回滚到上一段，或手动微调");return;}
                }
                if(holes){
                    Hotkeys(false);bridge.Pace=false;
                    DialogResult r=MessageBox.Show(this,"预览中还有 "+Math.Max(1,Math.Ceiling((1-fill)*100))+"% 的区域尚未截到。是否自动滚动补齐？\n\n选「否」保留空白进入编辑，选「取消」可继续滚动。","全向长截图",MessageBoxButtons.YesNoCancel,MessageBoxIcon.Question);
                    if(r==DialogResult.Yes){SelectPhase(2);ToggleAuto();return;}
                    if(r!=DialogResult.No){Say(IdleMessage());return;}
                }
                if(output!=total && !ConfirmScale(output,"图片超过编辑器可处理的尺寸")){
                    Say("可撤回最近一段，或取消后分段截图");return;
                }
                timer.Stop();
                AppLog.Stage("长截图成图","开始渲染",-1,total.Width,total.Height);
                long from=clock.ElapsedMilliseconds;
                Say(output==total?"正在生成长图…":"正在等比缩放完整长图…");
                Bitmap b=null;
                int budget=64000000;
                // Render on the stitcher's single worker while the toolbar can
                // repaint. A failed output allocation must not drop the tiles.
                while(b==null){
                    try{b=await Task.Run(()=>engine.Render(budget));}
                    catch(OutOfMemoryException ex){
                        if(disposed)return;
                        AppLog.Fault("长截图成图 · 内存不足",ex);
                        Size actual=Stitcher.OutputSize(total,budget);
                        int pixels=actual.Width*actual.Height;
                        if(pixels<=1000000){
                            Say("内存不足，释放内存后再点完成");timer.Start();return;
                        }
                        budget=pixels/2;
                        if(!ConfirmScale(Stitcher.OutputSize(total,budget),"当前可用内存不足")){
                            Say("释放内存后可再次尝试生成长图");timer.Start();return;
                        }
                        Say("内存不足，正在缩小成图…");
                    }
                }
                if(disposed){b.Dispose();return;}
                AppLog.Stage("长截图成图",b.Size==total?"渲染成功":"等比缩放完成",clock.ElapsedMilliseconds-from,b.Width,b.Height);
                if(Finished!=null)Finished(b);else b.Dispose();
                Close();
            }finally{
                notice=false;
                if(!disposed){Hotkeys(true);if(bridge!=null)bridge.Pace=pace;}
            }
        }
        void ChooseDirection(){
            Halt();pauseMenu=true;popup.Items.Clear();
            for(int i=0;i<4;i++){
                if(axis!=2 && axis!=i%2)continue;
                int d=i;
                var item=new ToolStripMenuItem(arrows[d]+"  "+names[d%2]);
                item.Checked=d==direction;
                item.Click+=delegate{
                    if(d%2==0)verticalDir=d;else horizontalDir=d;
                    SelectPhase(d%2);
                };
                popup.Items.Add(item);
            }
            if(axis!=0 && sheet==null){
                popup.Items.Add(new ToolStripSeparator());
                string[] captions={"横移方式  ·  横向滚轮","横移方式  ·  Shift + 滚轮","横移方式  ·  横滚动条"};
                for(int i=0;i<3;i++){
                    int method=i;var item=new ToolStripMenuItem(captions[i]);item.Checked=i==bridge.Method;
                    item.Click+=delegate{bridge.Method=method;SelectPhase(1);};
                    popup.Items.Add(item);
                }
            }
            popup.Items.Add(new ToolStripSeparator());
            var step=new ToolStripMenuItem("滚轮分步接图"){Checked=bridge.Pace,Enabled=bridge.Hooked};
            step.Click+=delegate{bridge.Pace=!bridge.Pace;Say(bridge.Pace?IdleMessage():"已使用系统原始滚轮");};
            popup.Items.Add(step);
            if(sheet!=null){
                var native=new ToolStripMenuItem("关闭 Excel 定位，改用画面识别");
                native.Click+=delegate{sheet.Dispose();sheet=null;Say("已切换到画面识别");Invalidate();};
                popup.Items.Add(native);
            }
            var align=new ToolStripMenuItem("手动微调拼接位置…");
            align.Click+=delegate{alignRequested=true;};
            popup.Items.Add(align);
            popup.Show(this,new Point(boxes[1].Left,boxes[1].Bottom));
        }
        int Hit(Point p){
            if(large && p.Y>=u.P(BarHeight))return 0;
            for(int i=0;i<(axis==2?10:5);i++)if(boxes[i].Contains(p))return i;
            return -1;
        }
        protected override void OnMouseMove(MouseEventArgs e){
            base.OnMouseMove(e);
            if(drag){
                Point screen=PointToScreen(e.Location);
                Location=new Point(Math.Max(work.Left,Math.Min(work.Right-Width,screen.X-offset.X)),Math.Max(work.Top,Math.Min(work.Bottom-Height,screen.Y-offset.Y)));return;
            }
            int i=Hit(e.Location);
            HoverButton(i);
            Cursor=i<0?Cursors.SizeAll:Cursors.Hand;
        }
        void HoverButton(int i){
            if(i==hover || disposed)return;
            if(hover>=0)Invalidate(boxes[hover]);
            hover=i;
            toolHover.Reset();
            if(i>=0)toolHover.Set(true);
        }
        protected override void OnMouseLeave(EventArgs e){base.OnMouseLeave(e);HoverButton(-1);}
        protected override void OnMouseDown(MouseEventArgs e){
            base.OnMouseDown(e);
            if(e.Button!=MouseButtons.Left)return;
            if(Hit(e.Location)==-1){drag=true;offset=e.Location;if(relay==null || !relay.Routing)Capture=true;}
        }
        protected override void OnMouseUp(MouseEventArgs e){
            base.OnMouseUp(e);
            if(drag){Capture=false;drag=false;return;}
            if(e.Button!=MouseButtons.Left)return;
            int i=Hit(e.Location);

            if(i==4){Close();return;}
            if(!started || finishing || notice)return;
            if(popupMissing && i!=3 && i!=0)return;
            switch(i){
                case 0:
                    large=!large;refreshPreview=true;
                    AppLog.Write(large?"长截图 · 放大预览":"长截图 · 收起预览");
                    LayoutBar();break;
                case 1: ChooseDirection();break;
                case 2: ToggleAuto();break;
                case 3: Finish();break;
                case 5: SelectPhase(0);break;
                case 6: if(phase==0)CompletePhase();break;
                case 7: SelectPhase(1);break;
                case 8: if(phase==1)CompletePhase();break;
                case 9: SelectPhase(2);break;
            }
        }
        void Picture(Graphics g,Rectangle box){
            if(!g.IsVisible(box))return;
            float hot=hover==0 && box==boxes[0]?toolHover.Value:0;
            u.Box(g,box,8,SnapUi.Mix(SnapUi.Background,SnapUi.Hover,hot),SnapUi.Mix(SnapUi.Line,SnapUi.Accent,hot));
            if(preview==null)return;
            float zoom=Math.Min((box.Width-6f)/preview.Width,(box.Height-6f)/preview.Height);
            int w=Math.Max(1,(int)Math.Round(preview.Width*zoom)),h=Math.Max(1,(int)Math.Round(preview.Height*zoom));
            g.DrawImage(preview,new Rectangle(box.Left+(box.Width-w)/2,box.Top+(box.Height-h)/2,w,h));
        }

        protected override void OnPaint(PaintEventArgs e){
            long from=PreviewTrace.Now;
            try {
                PaintToolbar(e.Graphics);
                if(preview!=null)previewTrace.Painted(from,preview.Width,preview.Height);
            }catch{previewTrace.Failed(from);throw;}
        }
        void PaintToolbar(Graphics g){
            g.SmoothingMode=SmoothingMode.AntiAlias;
            u.Box(g,ClientRectangle,12,Color.White,SnapUi.Line);
            Picture(g,boxes[0]);
            int y=axis==2?12:15;
            bool scaled=started && !output.IsEmpty && total!=output;
            var dimensions=scaled?output:total;
            string title=(scaled?"等比缩放  ":names[axis]+"  ")+dimensions.Width+" × "+dimensions.Height;
            if(axis==2 && started)title+="   "+Math.Floor(fill*100)+"%";
            u.Text(g,title,scaled?u.Mid:u.Strong,scaled?Color.FromArgb(165,88,15):SnapUi.Ink,u.R(110,y,222,25));
            u.Text(g,message,u.Mid,SnapUi.Muted,u.R(110,y+26,224,25));
            if(axis==2){
                var info=sheet!=null?"Excel 定位":"画面识别";
                u.Text(g,info+"  ·  "+(holes?"橙色为待补区域":"点预览可放大"),u.Small,holes?Color.FromArgb(181,96,15):SnapUi.Dark,u.R(110,68,224,25));
            }
            string[] labels={"",arrows[direction]+"  ▾",AutoLabel,"完成截图","×","竖向",verticalDone?"已完成":"竖向完成","横向",horizontalDone?"已完成":"横向完成","全向"};
            for(int i=1;i<(axis==2?10:5);i++){
                bool enabled=i==4 || (started && !finishing && (i!=6 || phase==0) && (i!=8 || phase==1));
                bool active=(i==1 && pauseMenu)||(i==5 && phase==0)||(i==7 && phase==1)||(i==9 && phase==2);
                float hot=enabled && hover==i?toolHover.Value:0;
                Color bg=active?SnapUi.Mint:SnapUi.Mix(Color.White,SnapUi.Hover,hot);
                Color border=i==4?Color.Empty:active?SnapUi.Accent:SnapUi.Mix(SnapUi.Line,SnapUi.Accent,hot);
                Color ink=active || i==2?SnapUi.Dark:SnapUi.Mix(SnapUi.Ink,SnapUi.Dark,hot);
                if(i==3){bg=SnapUi.Mix(SnapUi.Primary,SnapUi.Dark,hot);border=Color.Empty;ink=Color.White;}
                if(i==2 && (automation!=0 || repairing)){
                    bg=SnapUi.Mix(Color.FromArgb(255,238,235),Color.FromArgb(255,223,217),hot);
                    ink=SnapUi.Danger;border=SnapUi.Mix(SnapUi.Line,SnapUi.Danger,hot);
                }
                if(!enabled){bg=SnapUi.Background;ink=Color.FromArgb(148,159,169);border=SnapUi.Line;}
                u.Box(g,boxes[i],8,bg,border);
                u.Text(g,labels[i],i==4?u.Title:i==6 || i==8?u.Mid:u.Strong,ink,boxes[i],ContentAlignment.MiddleCenter);
            }
            if(large)Picture(g,u.R(12,BarHeight,740,248));
        }
        protected override void Dispose(bool managed){
            if(managed && !disposed){
                disposed=true;timer.Dispose();Hotkeys(false);
                if(relay!=null)relay.Dispose();
                if(bridge!=null)bridge.Dispose();
                if(sheet!=null)sheet.Dispose();
                if(outline!=null)outline.Dispose();
                if(!working)ReleaseCapture();
                if(preview!=null)preview.Dispose();
                popup.Dispose();u.Dispose();
            }
            base.Dispose(managed);
        }
    }
}
