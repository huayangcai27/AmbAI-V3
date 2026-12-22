using System;
using System.Collections.Generic;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace DefuSnap
{
    internal sealed partial class LongForm
    {
        readonly Queue<Bitmap> frames=new Queue<Bitmap>();
        Bitmap previous;
        ExcelViewport sheet;
        SheetView accepted,observed,repairTarget;
        ScrollBridge.NativeView nativeView;
        Sweep sweep;
        bool alignRequested,repairing,unavailable,finishAfterRepair;
        string incomplete;
        int blockedDirection=-1;
        long lastPoll, tickStart;
        bool pendingWarning,limited,resumePace;
        bool obscured;
        readonly SettledFrame settled=new SettledFrame();
        void ResumeIfBack(){
            if(!limited)return;
            limited=false;
            if(resumePace && bridge!=null)bridge.Pace=true;
            resumePace=false;incomplete=null;
            if(!finishing)Say(IdleMessage());
        }
        bool PopupAvailable(long now){
            if(popupTarget==null)return true;
            if(popupMissing && now<retryPopupAt)return false;
            bool gone=!popupTarget.Present();
            if(gone && !popupTarget.TryRestore()){
                if(!popupMissing){
                    Halt();
                    if(bridge!=null)bridge.Pace=false;
                    while(frames.Count>0)frames.Dequeue().Dispose();
                    incomplete="原下拉栏已关闭或移位";
                    AppLog.Write("长截图：下拉栏已关闭，暂停接图");
                }
                popupMissing=true;retryPopupAt=now+200;
                Say("请原位重开下拉栏后继续");return false;
            }
            if(popupMissing || gone){
                popupMissing=false;incomplete=null;
                if(bridge!=null)bridge.Dispose();
                bridge=null;
                if(relay!=null)relay.Dispose();
                relay=new PopupMouseRelay(this,popupSnapshot,OnMouseDown,OnMouseMove,OnMouseUp,OnMouseWheel);
                if(started)bridge=new ScrollBridge(rect,Handle,axis,popupTarget.window);
                nativeView=new ScrollBridge.NativeView();
                readyAt=now+150;Say(started?IdleMessage():"正在准备第一帧…");
                return false;
            }
            return true;
        }
        int minCol,maxCol,minRow,maxRow,across,down;
        int attempts,ticks,lastDir=-1,repairCount;
        long nextStep,stableSince,missSince,lastMoved;

        void ReleaseCapture(){
            if(engine!=null){engine.Dispose();engine=null;}
            if(previous!=null){previous.Dispose();previous=null;}
            while(frames.Count>0)frames.Dequeue().Dispose();
        }
        void BeginCapture(){
            bridge=new ScrollBridge(rect,Handle,axis,popupTarget==null?IntPtr.Zero:popupTarget.window);
            if(!bridge.TargetVisible())throw new InvalidOperationException("没有找到原滚动窗口，请在同一窗口内框选。");
            if(popupTarget==null)sheet=ExcelViewport.TryAttach(rect,Handle,bridge);
            AppLog.Write("长截图开始 "+names[axis]+" "+rect.Width+"×"+rect.Height+(popupTarget==null?"":" 下拉栏"));
            if(sheet!=null && !sheet.Read(out accepted)){sheet.Dispose();sheet=null;}
            if(sheet!=null){
                observed=accepted;minCol=maxCol=accepted.Column;minRow=maxRow=accepted.Row;
                across=sheet.Across;down=sheet.Down;
            }
            ScrollBridge.DwmFlush();
            if(sheet==null)nativeView=bridge.ReadView();
            long start=clock.ElapsedMilliseconds;
            previous=Grab();
            AppLog.Stage("长截图","首帧采集成功",clock.ElapsedMilliseconds-start,previous.Width,previous.Height);
            engine=new Stitcher(previous,axis);
            started=true;
            UpdatePreview();Say(IdleMessage());
        }
        void Halt(){
            automation=attempts=ticks=0;lastDir=-1;sweep=null;
            if(repairing && !accepted.SameCell(repairTarget))incomplete="跳过的表格未全部补齐";
            repairing=false;repairCount=0;missSince=0;finishAfterRepair=false;
            if(bridge!=null)bridge.ClearQueue();
            Invalidate();
        }
        void Stop(string text){
            bool advance=axis==2 && phase==1 && automation==1;
            Halt();if(advance)CompletePhase();Say(text);
        }
        void Record(Bitmap image,SheetView current,Bitmap ready=null){
            if(previous!=null)previous.Dispose();
            previous=image;
            ResumeIfBack();
            incomplete=null;blockedDirection=-1;
            if(current.Valid){
                accepted=current;
                minCol=Math.Min(minCol,current.Column);maxCol=Math.Max(maxCol,current.Column);
                minRow=Math.Min(minRow,current.Row);maxRow=Math.Max(maxRow,current.Row);
            }
            lastMoved=clock.ElapsedMilliseconds;
            if(finishing)finalAt=lastMoved+125;
            attempts=0;missSince=0;
            nextStep=lastMoved+(sheet!=null?30:100);
            UpdatePreview(ready);
            if(repairing && accepted.SameCell(repairTarget) && finishAfterRepair){
                repairing=false;finishAfterRepair=false;Finish();return;
            }
            if(automation==2 && sweep!=null && !holes){Stop("已补齐，点完成截图检查长图");return;}
            if(!finishing && automation==0 && !repairing)Say(IdleMessage());
        }
        void LimitReached(string reason,Size requested){
            bool first=incomplete!=reason;
            Halt();limited=true;
            // Stop swallowing wheel input while the view is outside the
            // accepted canvas. Otherwise Halt clears even reverse wheel steps.
            if(bridge!=null && bridge.Pace){resumePace=true;bridge.Pace=false;}
            if(!finishing)readyAt=clock.ElapsedMilliseconds+145;
            while(frames.Count>0)frames.Dequeue().Dispose();
            if(first)AppLog.Write("长截图 · "+reason+"，已有 "+engine.Size.Width+"×"+engine.Size.Height+
                                  "，请求 "+requested.Width+"×"+requested.Height);
            incomplete=reason;Say(reason);
        }
        void Adjust(){
            alignRequested=false;Halt();
            while(frames.Count>0)frames.Dequeue().Dispose();
            bool pace=bridge.Pace;bridge.Pace=false;notice=true;Hotkeys(false);
            Bitmap image=null;
            try{
                SheetView current=new SheetView();
                if(sheet!=null && !sheet.Read(out current)){Say("请返回原来的表格视图");return;}
                image=Grab();
                using(var dlg=new AlignDialog(previous,image,axis,direction)){
                    if(dlg.ShowDialog(this)!=DialogResult.OK || disposed)return;
                    engine.LockBounds=false;
                    if(engine.AddAt(image,dlg.Offset)){
                        nativeView=new ScrollBridge.NativeView();
                        Record(image,current);image=null;
                    }
                    else if(engine.AtLimit)LimitReached(engine.Status,engine.RequestedSize);
                    else Say("保留已有画面，可继续滚动");
                }
            }finally{
                if(image!=null)image.Dispose();
                notice=false;
                if(!disposed){bridge.Pace=pace;Hotkeys(true);readyAt=clock.ElapsedMilliseconds+150;}
            }
        }
        // If a thumb drag skips entire viewports, retrace just the missing
        // interval in short row/column steps once the user releases the thumb.
        bool PrepareSheet(long now,out SheetView current,out Point delta){
            delta=Point.Empty;
            if(!sheet.Read(out current)){
                if(!unavailable || bridge.Pending>0 || automation!=0 || repairing){
                    Halt();unavailable=true;incomplete="原表格不可见、缩放或冻结窗格已改变";Say("请还原表格、缩放和冻结窗格");
                }
                return false;
            }
            if(unavailable){unavailable=false;incomplete=null;Say(IdleMessage());}
            if(current.Same(accepted)){
                ResumeIfBack();
                if(!observed.Same(accepted) && !finishing && automation==0 && !repairing)Say(IdleMessage());
                observed=current;
                return false;
            }
            if(!observed.Same(current)){
                observed=current;stableSince=now;return false;
            }
            if(now-stableSince<100)return false;
            delta=sheet.Displacement(accepted,current);
            if((axis==0 && delta.X!=0) || (axis==1 && delta.Y!=0)){
                Halt();incomplete="另一方向也有移动，可改用全向";Say(incomplete);return false;
            }
            if(delta.IsEmpty){
                // Never advance the reference cell without a saved frame.
                Halt();incomplete="未能定位新行，请回滚或切换画面识别";Say(incomplete);return false;
            }
            bool farX=Math.Abs(delta.X)>.74*rect.Width,farY=Math.Abs(delta.Y)>.74*rect.Height;
            if(!farX && !farY)return true;
            if(Control.MouseButtons==MouseButtons.Left)return false;
            if((farX && Math.Abs(current.Column-accepted.Column)<=1) ||
               (farY && Math.Abs(current.Row-accepted.Row)<=1)){
                Halt();incomplete="单格跨度较大，请扩大选区";Say(incomplete);return false;
            }
            Rectangle span=Rectangle.Union(engine.Bounds,new Rectangle(engine.Position.X+delta.X,engine.Position.Y+delta.Y,rect.Width,rect.Height));
            if(!Stitcher.FitsCanvas(span.Size)){
                LimitReached("已达长图上限，可完成已截部分",span.Size);return false;
            }
            if(Math.Abs(current.Row-accepted.Row)>down*500 || Math.Abs(current.Column-accepted.Column)>across*500){
                Halt();incomplete="跨度过大，请缩短范围或分段截";Say(incomplete);return false;
            }
            if(automation!=0 || repairing){
                if(farX)across=Math.Max(1,Math.Min(across/2,Math.Abs(current.Column-accepted.Column)/2));
                if(farY)down=Math.Max(1,Math.Min(down/2,Math.Abs(current.Row-accepted.Row)/2));
            }
            if(!repairing){
                repairTarget=current;repairing=true;repairCount=0;bridge.ClearQueue();
                AppLog.Write("长截图：Excel 跳跃，分步补接 "+Math.Abs(current.Row-accepted.Row)+" 行 "+Math.Abs(current.Column-accepted.Column)+" 列");
            }
            if(finishing){finishAfterRepair=true;finishing=false;}
            if(++repairCount>600 || !sheet.Go(accepted)){Halt();incomplete="未能补接，请回到上一段表格";Say(incomplete);return false;}
            observed=accepted;attempts=0;nextStep=now+170;
            Say("跨度较大，正在分段补接…");Invalidate();
            return false;
        }
        // Keep the last accepted reference until overlap is restored.
        // A queued burst must not advance again across an unjoined span.
        void RecoverWheel(long now){
            if(bridge.Pending==0 || now<nextStep || Control.MouseButtons==MouseButtons.Left)return;
            int d=bridge.Dequeue();
            if(d<0)return;
            if(d==blockedDirection){Say("请先反向滚动，找回重叠区域");return;}
            if(bridge.Step(d%2==1,d<2?1:-1)){
                lastDir=d;nextStep=now+235;
            }
        }
        async void OnTick(object sender,EventArgs e){
            long now=clock.ElapsedMilliseconds;
            if(disposed || notice || pauseMenu || now<readyAt)return;
            if(working){
                // The UI can keep responding while the stitching worker stalls.
                if(now-tickStart>=5000 && !pendingWarning && Visible && Enabled && WindowState!=FormWindowState.Minimized){
                    pendingWarning=true;
                    AppLog.Stage("长截图预览","等待后台拼接或生成",now-tickStart,total.Width,total.Height);
                    AppLog.Fault("长截图预览 · 后台处理已超过 5 秒",null);
                }
                // A bounded queue captures intermediate positions while dragging.
                long queuedBytes=(long)rect.Width*rect.Height*4*(frames.Count+1);
                if(sheet==null && !finishing && started && frames.Count<4 && queuedBytes<=56*1024*1024 &&
                   (Control.MouseButtons==MouseButtons.Left || !bridge.Pace) && !drag &&
                   (popupTarget==null || popupTarget.Present()) && bridge.TargetVisible()){
                    try{frames.Enqueue(Grab());}
                    catch(OutOfMemoryException){
                        // This is only a speculative queue. Free it and let
                        // the normal capture path keep the committed image.
                        while(frames.Count>0)frames.Dequeue().Dispose();
                    }
                    catch(ExternalException ex){
                        if(now>=grabIssueNext){
                            grabIssueNext=now+10000;
                            AppLog.Fault("长截图 · 缓冲帧采集失败",ex);
                        }
                    }
                }
                return;
            }
            tickStart=now;pendingWarning=false;working=true;
            Bitmap image=null,ready=null;
            try{
                // The last complete canvas is already available. Do not
                // allocate yet another full screen just to confirm a limit.
                if(finishing && limited){await FinishFrame();return;}
                if(!PopupAvailable(now)){
                    if(finishing && now>=finalAt)await FinishFrame();
                    return;
                }
                if(!started){BeginCapture();return;}
                if(!bridge.TargetVisible()){
                    if(!obscured){
                        Halt();obscured=true;settled.Reset();
                        while(frames.Count>0)frames.Dequeue().Dispose();
                        incomplete="原滚动窗口不可见";Say("已暂停，请还原原窗口和选区");
                    }
                    if(finishing && now>=finalAt)await FinishFrame();
                    return;
                }
                if(obscured){
                    obscured=false;bridge.ClearQueue();
                    if(incomplete=="原滚动窗口不可见")incomplete=null;
                    readyAt=now+180;Say("窗口已恢复，请核对预览后继续");return;
                }
                if(refreshPreview){
                    refreshPreview=false;
                    var px=PreviewSize();
                    ready=await Task.Run(()=>BuildPreview(px));
                    if(disposed)return;
                    PreviewReady(ready);ready=null;
                }
                if(alignRequested){Adjust();return;}
                SheetView current=new SheetView();
                Point delta=Point.Empty;
                if(sheet!=null){
                    // Avoid hammering Excel's UI thread via COM while idle.
                    if(!finishing && now-lastPoll<70 && bridge.Pending==0 && automation==0 && !repairing)return;
                    lastPoll=now;
                    if(!PrepareSheet(now,out current,out delta)){
                        // A changed, unsettled view is not a completed last frame.
                        if(finishing && now>=finalAt && (unavailable || current.Same(accepted) ||
                           (incomplete!=null && now-stableSince>=100)))await FinishFrame();
                        else if(!finishing && !unavailable && current.Same(accepted))Advance();
                        return;
                    }
                }
                bool queued=frames.Count>0;
                bool useNative=!queued && sheet==null && Control.MouseButtons!=MouseButtons.Left;
                var currentView=useNative?bridge.ReadView():new ScrollBridge.NativeView();
                image=queued?frames.Dequeue():Grab();
                if(!bridge.TargetVisible())return;
                // 浏览器平滑滚动和 PDF 分块重绘时，延后使用过渡帧。拖动及手动补接仍保留中间帧。
                if(sheet==null && !queued && popupTarget==null && useNative && !settled.Ready(image,now)){
                    if(finishing && now>finalAt+900){
                        incomplete="最后画面仍在变化，尚未拼接";
                        await FinishFrame();
                    }
                    return;
                }
                if(useNative && !bridge.ReadView().Since(currentView).IsEmpty)currentView=new ScrollBridge.NativeView();
                var nativeDelta=currentView.Since(nativeView);
                if(popupTarget!=null && !popupTarget.Present())return;
                if(sheet!=null){
                    // A scrollbar drag can move the grid between the COM sample
                    // and the screen copy. Do not pin these pixels to stale rows.
                    SheetView check;
                    if(!sheet.Read(out check) || !current.Same(check)){stableSince=now;return;}
                }
                engine.LockBounds=automation==2 && sweep!=null;
                engine.DirectionHint=lastDir>=0 && (automation!=0 || attempts>0) && Control.MouseButtons!=MouseButtons.Left?lastDir:-1;
                engine.ExpectedOffset=sheet!=null?(Point?)delta:null;
                engine.NativeHint=nativeDelta;
                var previewSize=PreviewSize();
                bool good=await Task.Run(delegate{
                    long begin=clock.ElapsedMilliseconds;
                    bool ok=engine.Add(image);
                    if(!ok && !engine.AtLimit && current.Valid && !delta.IsEmpty)ok=engine.AddAt(image,delta);
                    long elapsed=clock.ElapsedMilliseconds-begin;
                    if((ok || elapsed>=150) && clock.ElapsedMilliseconds>=stitchNext){
                        AppLog.Stage("长截图",ok?"拼接成功":"拼接等待",elapsed,engine.Size.Width,engine.Size.Height);
                        stitchNext=clock.ElapsedMilliseconds+5000;
                    }
                    if(ok)ready=BuildPreview(previewSize);
                    return ok;
                });
                if(disposed)return;
                now=clock.ElapsedMilliseconds;
                if(good){nativeView=currentView; Record(image,current,ready);image=null;ready=null;}
                else if(engine.AtLimit){
                    LimitReached(engine.Status,engine.RequestedSize);
                }else if(!engine.Unchanged || !nativeDelta.IsEmpty){
                    if(missSince==0)missSince=now;
                    if(now-missSince>=400 || finishing){
                        if(incomplete==null){
                            blockedDirection=attempts>0?lastDir:-1;
                            bridge.ClearQueue();
                            AppLog.Write("长截图：暂停未确认位移 "+engine.Status);
                        }
                        if(automation!=0 || repairing)Stop("已暂停，保留上一段");
                        incomplete="当前画面未与上一段可靠重叠";
                        Say("未接入，请回滚一点或手动微调");
                        if(!finishing && frames.Count==0)RecoverWheel(now);
                    }
                }else if(missSince!=0 || limited){
                    ResumeIfBack();
                    missSince=0;blockedDirection=-1;
                    if(incomplete=="当前画面未与上一段可靠重叠")incomplete=null;
                    if(!finishing && automation==0)Say(IdleMessage());
                }
                if(finishing){
                    if(!queued && now>=finalAt && frames.Count==0)await FinishFrame();
                }else if(!notice && !pauseMenu && frames.Count==0){
                    if(good || engine.Unchanged)Advance();
                }
            }catch(Exception ex){
                if(!disposed){
                    AppLog.Fault("长截图 · 采集或拼接处理",ex);
                    if(started && engine!=null && ex is OutOfMemoryException){
                        LimitReached("可用内存不足，可完成已截部分",engine.Size);
                        readyAt=clock.ElapsedMilliseconds+800;
                    }else{timer.Stop();Close();Program.Error("无法继续长截图。\n"+ex.Message);}
                }
            }finally{
                if(image!=null)image.Dispose();
                if(ready!=null)ready.Dispose();
                if(!disposed && pendingWarning)AppLog.Stage("长截图预览","后台任务已返回",clock.ElapsedMilliseconds-tickStart,total.Width,total.Height);
                working=false;
                if(disposed)ReleaseCapture();
            }
        }
        void BeginSweep(){
            var b=engine.Bounds;
            Point p=engine.Position;
            bool goLeft=p.X-b.Left>=b.Right-rect.Width-p.X;
            bool goUp=p.Y-b.Top>=b.Bottom-rect.Height-p.Y;
            Point goal=new Point(goLeft?b.Left:b.Right-rect.Width,goUp?b.Top:b.Bottom-rect.Height);
            SheetView end=new SheetView();
            if(sheet!=null){end.Column=goLeft?minCol:maxCol;end.Row=goUp?minRow:maxRow;}
            sweep=new Sweep(rect.Size,p,goal,accepted,end);
        }
        int FillDirection(){
            Point? gap=engine.Gap;if(!gap.HasValue)return -1;
            int x=gap.Value.X-engine.Position.X,y=gap.Value.Y-engine.Position.Y;
            // Move one axis at a time so there is always a recognizable overlap.
            if(x>=0 && x<rect.Width){
                if(y<0)return 2;if(y>=rect.Height)return 0;
            }
            if(y>=0 && y<rect.Height){
                if(x<0)return 3;if(x>=rect.Width)return 1;
            }
            if(lastDir==0 && y>=rect.Height)return 0;
            if(lastDir==2 && y<0)return 2;
            if(x<0)return 3;if(x>=rect.Width)return 1;
            return -1;
        }

        int NextDirection(){
            if(repairing){
                if(repairTarget.Row!=accepted.Row)return repairTarget.Row>accepted.Row?0:2;
                if(repairTarget.Column!=accepted.Column)return repairTarget.Column>accepted.Column?1:3;
                repairing=false;repairCount=0;Say(IdleMessage());Invalidate();
            }
            if(bridge.Pending>0){
                if(automation!=0){
                    automation=attempts=ticks=0;sweep=null;Say("已改为手动滚动");Invalidate();
                }
                return bridge.Dequeue();
            }
            if(automation==0)return -1;
            if(automation==1)return direction;
            if(!holes){Stop("区域已完整，可完成截图");return -1;}
            if(sweep==null)BeginSweep();
            int d=sweep.Next(engine.Position,accepted);
            if(d<0)d=FillDirection();
            if(d<0)Stop("请检查预览，可手动继续滚动");
            return d;
        }
        bool MoveGrid(int d){
            var to=accepted;
            bool side=d%2==1;
            int step=automation!=0 || repairing?(side?across:down):(side?1:Math.Min(down,3));
            if(repairing)step=Math.Min(step,Math.Abs(side?repairTarget.Column-to.Column:repairTarget.Row-to.Row));
            else if(automation==2 && sweep!=null)step=sweep.Limit(to,d,step);
            int amount=d<2?step:-step;
            if(side)to.Column=Math.Max(sheet.MinColumn,Math.Min(16384,to.Column+amount));
            else to.Row=Math.Max(sheet.MinRow,Math.Min(1048576,to.Row+amount));
            if(automation==2){
                to.Column=Math.Min(maxCol,Math.Max(minCol,to.Column));
                to.Row=Math.Min(maxRow,Math.Max(minRow,to.Row));
            }
            return !to.SameCell(accepted) && sheet.Go(to);
        }
        void Advance(){
            long now=clock.ElapsedMilliseconds;
            if(now<nextStep || finishing || Control.MouseButtons==MouseButtons.Left || drag || !bridge.TargetVisible())return;
            int d=NextDirection();
            if(d<0){
                if(automation==0 && !repairing && attempts>0 && now>=nextStep && missSince==0){
                    attempts=0;Say(IdleMessage());
                }
                return;
            }
            if(lastDir!=d)attempts=0;
            if(attempts>=2 && (automation!=0 || repairing)){
                if(automation==2 && sheet==null && sweep!=null && attempts==2){
                    sweep.Boundary(d,engine.Position);attempts++;
                    return;
                }
                if(sheet==null && lastMoved==0){
                    Stop(popupTarget!=null?"未检测到移动，请在列表内滚动":"未检测到移动，可框入行号再试");
                    return;
                }
                Stop(d%2==1?"已到边界或未继续横移":"已到边界或页面未继续滚动");return;
            }
            if((automation!=0 && ++ticks>600) || (repairing && ++repairCount>600)){
                Stop("已暂停，检查预览后可继续");return;
            }
            bool moved=sheet!=null?MoveGrid(d):bridge.Step(d%2==1,d<2?1:-1);
            if(!moved){Stop(sheet!=null?"已到边界或表格被遮挡":"窗口被遮挡或不支持滚动");return;}
            lastDir=d;attempts++;nextStep=now+(automation==0 && !repairing?215:355);
            if(repairing)Say("正在补接跳过的表格…");
            else if(automation!=0)Say((automation==2?"正在补齐  ":"自动滚动  ")+arrows[d]+"  ·  再点停止");
            else if(bridge.Pending>0)Say("分步滚动中  ·  剩余 "+bridge.Pending+" 步");
        }
    }
}
