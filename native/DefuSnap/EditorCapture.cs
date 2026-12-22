using System;
using System.Collections.Generic;
using System.Drawing;
using System.Windows.Forms;

namespace DefuSnap {
    internal sealed partial class EditorForm {
        WindowTargets targets;
        ScrollPopup popupSnapshot;
        PopupMouseRelay relay;
        List<Rectangle> candidates=new List<Rectangle>();
        Point lastSample=new Point(int.MinValue/2,int.MinValue/2);
        int currentTarget;
        Rectangle candidate,downTarget;
        bool protecting,ratios;
        int ratio;
        static readonly string[] ratioLabels={"自由","1:1","4:3","3:4","16:9","9:16"};
        static readonly int[] rx={1,1,4,3,16,9},ry={1,1,3,4,9,16};
        List<Keys> captureKeys=new List<Keys>();
        static readonly Keys[] defaultCaptureKeys={
            Keys.Escape,Keys.Enter,Keys.Tab,Keys.Shift|Keys.Tab,Keys.Control|Keys.A,
            Keys.Control|Keys.Z,Keys.Control|Keys.Y,Keys.R,Keys.E,Keys.A,Keys.L,Keys.D,Keys.T,Keys.P,Keys.M,
            Keys.C,Keys.G,Keys.J,Keys.B,Keys.X,Keys.Control|Keys.Delete,Keys.Control|Keys.D,Keys.F2
        };
        const int FirstShortcut=13200;
        internal void PrepareCapture(ScrollPopup popup){
            popupSnapshot=popup;protecting=true;
            targets=new WindowTargets(area,source);
            UpdateTarget(true);
        }
        protected override bool ShowWithoutActivation {get{return protecting;}}
        // WinForms TopMost activates early during CreateHandle, closing native menus.
        // Apply the native style directly until the user starts editing.
        protected override CreateParams CreateParams{
            get{var cp=base.CreateParams;if(protecting)cp.ExStyle|=0x08000008;return cp;}
        }
        void StartCaptureKeys(){
            if(!protecting)return;
            relay=new PopupMouseRelay(this,popupSnapshot,OnMouseDown,delegate(MouseEventArgs e){
                if(e.Location!=mouse)OnMouseMove(e);
            },OnMouseUp,OnMouseWheel,true);
            // Only the tool shortcuts are bound, and only until selection ends.
            captureKeys=new List<Keys>(defaultCaptureKeys);
            for(int i=0;i<captureKeys.Count;i++){
                Keys k=captureKeys[i];
                ScrollBridge.RegisterHotKey(Handle,FirstShortcut+i,Program.Modifiers(k),(uint)(k&Keys.KeyCode));
            }
        }
        void StopCaptureKeys(){
            if(!protecting)return;
            protecting=false;
            if(relay!=null){relay.Dispose();relay=null;}
            if(IsHandleCreated)for(int i=0;i<captureKeys.Count;i++)ScrollBridge.UnregisterHotKey(Handle,FirstShortcut+i);
        }
        void EnableEditing(){
            if(!protecting)return;
            StopCaptureKeys();UpdateStyles();TopMost=true;Activate();Focus();
        }
        void PrepareAction(string key){
            if(key!="Long" && key!="ratio" && key!="grip" && key!="cancel" && key!="confirm" && key!="pin" && !key.StartsWith("axis"))
                EnableEditing();
            AppLog.Write("工具 "+key);
        }
        protected override void WndProc(ref Message m){
            if(protecting && m.Msg==0x21){m.Result=(IntPtr)3;return;}
            if(protecting && m.Msg==0x312){
                int i=m.WParam.ToInt32()-FirstShortcut;
                if(i>=0&&i<captureKeys.Count&&Visible&&Enabled){
                    var key=captureKeys[i];
                    if((key&Keys.KeyCode)!=Keys.Tab && key!=Keys.Escape && key!=Keys.Enter &&
                        key!=(Keys.Control|Keys.A) && !selection.IsEmpty)EnableEditing();
                    ProcessCmdKey(ref m,key);return;
                }
            }
            base.WndProc(ref m);
        }
        void UpdateTarget(bool force){
            if(targets==null||panoramic||drag!=Drag.None||!selection.IsEmpty||NeedsTrace||OverProfiles(mouse))return;
            if(!force && Math.Abs(mouse.X-lastSample.X)<4 && Math.Abs(mouse.Y-lastSample.Y)<4 && candidate.Contains(mouse))return;
            lastSample=mouse;
            // Tab selects a candidate at the current point. Moving to another
            // control must resume hit testing, even inside a full-monitor choice.
            candidates=targets.At(mouse,monitor);
            if(popupSnapshot!=null){
                var rect=popupSnapshot.At(new Point(area.X+mouse.X,area.Y+mouse.Y));
                rect=Rectangle.Intersect(rect,area);
                if(rect.Width>0 && rect.Height>0){
                    rect.Offset(-area.X,-area.Y);
                    candidates.Remove(rect);candidates.Insert(0,rect);
                    currentTarget=0;candidate=rect;return;
                }
            }
            if(candidates.Count==0)return;
            var first=candidates[0];
            var panel=targets.PanelAt(mouse,first);
            if(!panel.IsEmpty && !candidates.Contains(panel)){
                int inner=(panel.Left>first.Left+2?1:0)+(panel.Top>first.Top+2?1:0)+(panel.Right<first.Right-2?1:0)+(panel.Bottom<first.Bottom-2?1:0);
                candidates.Insert(inner>=3 && panel.Width>=110 && panel.Height>=65?0:1,panel);
            }
            currentTarget=0;candidate=candidates[0];
        }
        bool CycleTarget(Keys key){
            if((key&Keys.KeyCode)!=Keys.Tab||!selection.IsEmpty||drag!=Drag.None||candidates.Count<1)return false;
            lastSample=mouse;
            currentTarget=(currentTarget+((key&Keys.Shift)!=0?-1:1)+candidates.Count)%candidates.Count;
            candidate=candidates[currentTarget];Invalidate();return true;
        }
        void PaintCandidate(Graphics g){
            if(panoramic)return;
            if(!NeedsTrace && candidate.Width>0 && candidate.Height>0 && !OverProfiles(mouse)){
                var c=InsideRatio(candidate,ratio);
                if(c.Width>0 && c.Height>0)using(var path=OutlineAt(c)){
                    var previous=g.Save();
                    g.SetClip(path,System.Drawing.Drawing2D.CombineMode.Intersect);
                    g.DrawImage(source,c,c,GraphicsUnit.Pixel);g.Restore(previous);
                    using(var p=new Pen(accent,Math.Max(2,U(2))))g.DrawPath(p,path);
                }
                var visible=Rectangle.Intersect(c,monitor);
                Badge(g,c.Width+" × "+c.Height+(candidates.Count>1?"   ·   "+(currentTarget+1)+"/"+candidates.Count:""),
                    new Point(visible.Left+U(8),visible.Top+U(8)));
            }
            PaintRatios(g);
        }
        Rectangle RatioBox(){
            int w=U(618),h=U(42);
            int x=monitor.Left+(monitor.Width-w)/2,y=monitor.Bottom-h-U(50);
            if(!selection.IsEmpty){
                x=bar.Left+(bar.Width-w)/2;
                foreach(var b in buttons)if(b.Key=="ratio"){x=b.R.Left+b.R.Width/2-w/2;break;}
                y=bar.Bottom+U(8);if(y+h*2+U(9)>monitor.Bottom-U(6))y=bar.Top-h-U(8);
            }
            return new Rectangle(Bound(x,monitor.Left+U(6),monitor.Right-w-U(6)),Bound(y,monitor.Top+U(4),monitor.Bottom-h-U(4)),w,h);
        }
        Rectangle RatioButton(Rectangle panel,int i){return new Rectangle(panel.Left+U(75+55*i),panel.Top+U(5),U(52),panel.Height-U(10));}
        void PaintRatios(Graphics g){
            Rectangle panel=RatioBox();PanelFace(g,panel);
            Label(g,"比例",new Rectangle(panel.Left+U(10),panel.Top,U(58),panel.Height),dim,14,true);
            for(int i=0;i<ratioLabels.Length;i++){
                Rectangle r=RatioButton(panel,i);
                Color text=ChoiceFace(g,r,i==ratio,r.Contains(mouse)?1:0);
                Label(g,ratioLabels[i],r,text,14,i==ratio);
            }
            DrawProfileOptions(g,panel);
        }
        void ShowRatios(){
            bool open=!ratios;profileMenu=false;Choose(Mode.Select);ratios=open;
            tip=hovered=null;tipTimer.Stop();Invalidate();
        }
        bool RatioPointer(MouseEventArgs e){
            if(panoramic||drag!=Drag.None||input!=null||PickingColor)return false;
            if(trace.Count>0)return false;
            if(e.Button==MouseButtons.Right && !OverTool(mouse) && !(ratios&&OverProfiles(mouse))){
                int corner=CoordinateCorner(mouse);
                if(corner!=0){EditCoordinates(corner);return true;}
            }
            if(e.Button==MouseButtons.Right&&(ratios||profileMenu)){ratios=profileMenu=false;Invalidate();return true;}
            if(e.Button!=MouseButtons.Left)return false;
            var rect=RatioBox();
            if((selection.IsEmpty||ratios)&&OverProfiles(mouse)){
                if(CoordinateButton(rect).Contains(mouse)){EditCoordinates(0);return true;}
                if(ProfilePress(rect))return true;
                for(int i=0;i<ratioLabels.Length;i++)if(RatioButton(rect,i).Contains(mouse)){
                    if(!selection.IsEmpty){
                        Rectangle next=InsideRatio(selection,i);
                        if(i>0&&(next.Width<rx[i]||next.Height<ry[i])){BadgeNote("选区太小，请先拉大选区");return true;}
                        if(next!=selection || ratio!=i || IsShaped){RememberSelection();selection=next;}
                    }
                    outline=Outline.Rect;contour=null;pendingShape=null;ratio=i;ratios=profileMenu=false;AppLog.Write("固定比例 "+ratioLabels[i]);LayoutTools();RefreshHover();Invalidate();break;
                }
                return true;
            }
            if(profileMenu){profileMenu=false;Invalidate();}
            if(ratios){ratios=false;Invalidate();if(!bar.Contains(mouse))return true;}
            if(selection.IsEmpty){UpdateTarget(false);downTarget=candidate;}
            return false;
        }
        internal static Rectangle InsideRatio(Rectangle box,int index){
            if(index==0)return box;
            int x=rx[index],y=ry[index],n=Math.Min(box.Width/x,box.Height/y);
            return new Rectangle(box.X+(box.Width-n*x)/2,box.Y+(box.Height-n*y)/2,n*x,n*y);
        }
        internal static Rectangle ResizeFixed(Rectangle bounds,Rectangle old,int edgeId,Point anchor,Point pointer,int index){
            int x=rx[index],y=ry[index];
            bool hx=(edgeId&3)!=0,hy=(edgeId&12)!=0;
            if(edgeId==0){hx=hy=true;}
            else anchor=new Point((edgeId&1)!=0?old.Right:old.Left,(edgeId&4)!=0?old.Bottom:old.Top);
            int maxX=hx?(pointer.X>=anchor.X?bounds.Right-anchor.X:anchor.X-bounds.Left):bounds.Width;
            int maxY=hy?(pointer.Y>=anchor.Y?bounds.Bottom-anchor.Y:anchor.Y-bounds.Top):bounds.Height;
            double dx=hx?Math.Abs(pointer.X-anchor.X)/(double)x:0,dy=hy?Math.Abs(pointer.Y-anchor.Y)/(double)y:0;
            int count=Math.Min(Math.Min(maxX/x,maxY/y),Math.Max(1,(int)Math.Round(Math.Max(dx,dy))));
            int w=count*x,h=count*y;
            int l=hx?anchor.X-(pointer.X>=anchor.X?0:w):Bound(old.Left+(old.Width-w)/2,bounds.Left,bounds.Right-w);
            int t=hy?anchor.Y-(pointer.Y>=anchor.Y?0:h):Bound(old.Top+(old.Height-h)/2,bounds.Top,bounds.Bottom-h);
            return new Rectangle(l,t,w,h);
        }
        void EnforceRatio(){
            if(ratio==0 || (drag!=Drag.New&&drag!=Drag.Resize))return;
            selection=ResizeFixed(whole,before,drag==Drag.New?0:handle,start,end,ratio);
            if(drag==Drag.New || (handle&3)!=0)end.X=end.X<=(drag==Drag.New?start.X:((handle&1)!=0?before.Right:before.Left))?selection.Left:selection.Right;
            if(drag==Drag.New || (handle&12)!=0)end.Y=end.Y<=(drag==Drag.New?start.Y:((handle&4)!=0?before.Bottom:before.Top))?selection.Top:selection.Bottom;
        }
        string status;
        readonly Timer statusTimer=new Timer{Interval=2200};
        void BadgeNote(string message){
            status=message;statusTimer.Stop();statusTimer.Start();Invalidate();
        }
        void PaintEditorExtras(Graphics g){
            if(ratios&&!selection.IsEmpty&&drag==Drag.None)PaintRatios(g);
            if(!string.IsNullOrEmpty(status)){
                var r=new Rectangle(monitor.Left+(monitor.Width-U(308))/2,monitor.Top+U(64),U(308),U(40));
                pointerObstacles.Add(r);
                FillRound(g,r,U(9),badgeInk);
                Label(g,status,r,Color.White,14,true);
            }
        }
    }
}
