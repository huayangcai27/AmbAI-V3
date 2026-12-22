using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

namespace DefuSnap
{
    // A capture owns exactly one top-level destination. The hook records wheel
    // detents only. The capture timer chooses when to post each individual step.
    internal sealed class ScrollBridge : IDisposable
    {
        const int WM_MOUSEWHEEL=0x20A, WM_MOUSEHWHEEL=0x20E, WM_HSCROLL=0x114;
        const int WM_QUIT=0x12, WH_MOUSE_LL=14, GA_ROOT=2, GWL_STYLE=-16;
        const int WS_HSCROLL=0x00100000, MK_SHIFT=4, WHEEL_DELTA=120;
        [StructLayout(LayoutKind.Sequential)]
        struct MouseData { public Point pt; public uint mouseData, flags, time; public IntPtr extra; }
        [StructLayout(LayoutKind.Sequential)]
        struct NativeMessage
        {
            public IntPtr window;
            public uint message;
            public IntPtr wParam, lParam;
            public uint time;
            public Point pt;
            public uint reserved;
        }
        delegate IntPtr LowProc(int code,IntPtr w,IntPtr l);
        [DllImport("user32.dll")]static extern IntPtr SetWindowsHookEx(int id,LowProc proc,IntPtr module,uint tid);
        [DllImport("user32.dll")]static extern IntPtr CallNextHookEx(IntPtr h,int n,IntPtr w,IntPtr l);
        [DllImport("user32.dll")]static extern bool UnhookWindowsHookEx(IntPtr h);
        [DllImport("user32.dll")]static extern short GetAsyncKeyState(int key);
        [DllImport("kernel32.dll")]static extern IntPtr GetModuleHandle(string name);
        [DllImport("kernel32.dll")]static extern uint GetCurrentThreadId();
        [DllImport("user32.dll")]static extern bool PeekMessage(out NativeMessage msg,IntPtr hwnd,uint min,uint max,uint flags);
        [DllImport("user32.dll")]static extern int GetMessage(out NativeMessage msg,IntPtr hwnd,uint min,uint max);
        [DllImport("user32.dll")]static extern bool PostThreadMessage(uint thread,uint msg,IntPtr w,IntPtr l);
        [DllImport("user32.dll")]static extern IntPtr WindowFromPoint(Point pt);
        [DllImport("user32.dll")]static extern IntPtr GetAncestor(IntPtr win,int ancestor);
        [DllImport("user32.dll")]static extern IntPtr GetParent(IntPtr win);
        [DllImport("user32.dll")]static extern int GetWindowLong(IntPtr hwnd,int index);
        [DllImport("user32.dll",CharSet=CharSet.Unicode)]static extern int GetClassName(IntPtr hwnd,System.Text.StringBuilder text,int size);
        [DllImport("user32.dll")]static extern bool IsWindowVisible(IntPtr hwnd);
        [DllImport("user32.dll")]static extern bool IsWindowEnabled(IntPtr hwnd);
        [DllImport("user32.dll")]static extern bool IsIconic(IntPtr hwnd);
        [DllImport("user32.dll")]static extern bool IsHungAppWindow(IntPtr hwnd);
        [DllImport("user32.dll",SetLastError=true)]static extern bool PostMessage(IntPtr hwnd,int msg,IntPtr wparam,IntPtr lparam);
        [DllImport("user32.dll")]static extern uint GetWindowThreadProcessId(IntPtr hwnd,out uint pid);
        [DllImport("user32.dll")]internal static extern bool RegisterHotKey(IntPtr hwnd,int id,uint mod,uint key);
        [DllImport("user32.dll")]internal static extern bool UnregisterHotKey(IntPtr hwnd,int id);
        [DllImport("user32.dll")]internal static extern bool SetWindowDisplayAffinity(IntPtr hwnd,int flag);
        [DllImport("dwmapi.dll")]internal static extern int DwmFlush();

        // Single producer (hook) / single consumer (capture UI). Saturating a
        // burst cannot produce an unbounded series of future scroll operations.
        sealed class WheelBuffer
        {
            const int Slots=129;
            readonly int[] directions=new int[Slots];
            readonly Point[] points=new Point[Slots];
            volatile int head,tail;
            int fraction, previous=-1;
            uint lastTime;
            public int Count { get { return (tail-head+Slots)%Slots; } }
            public void Push(int direction,int units,Point point,uint time)
            {
                if(previous!=direction || unchecked(time-lastTime)>800)fraction=0;
                previous=direction; lastTime=time;
                fraction+=units;
                int steps=fraction/WHEEL_DELTA;
                fraction%=WHEEL_DELTA;
                while(steps-->0){
                    int index=tail,next=(index+1)%Slots;
                    if(next==head)break;
                    directions[index]=direction;
                    points[index]=point;
                    tail=next;
                }
            }
            public int Pop(ref Point point)
            {
                int index=head;
                if(index==tail)return -1;
                int d=directions[index];
                point=points[index];
                head=(index+1)%Slots;
                return d;
            }
        }

        readonly Rectangle area;
        readonly IntPtr host,root;
        readonly uint targetPid,targetThread;
        readonly int axis;
        readonly Point centre;
        readonly LowProc proc;
        volatile WheelBuffer queue=new WheelBuffer();
        volatile uint hookThread;
        volatile bool disposed,hooked,denied,pace=true;
        Point anchor;
        public volatile bool Horizontal;
        public int Method;
        public bool Hooked { get { return hooked && !disposed && !denied; } }
        public bool Pace
        {
            get { return pace; }
            set { if(value==pace)return; pace=false; ClearQueue(); pace=value; }
        }
        public int Pending { get { return queue.Count; } }
        public int Dequeue() { return queue.Pop(ref anchor); }
        [StructLayout(LayoutKind.Sequential)]
        struct ScrollInfo { public int size,mask,min,max,page,pos,track; }
        [DllImport("user32.dll")]static extern bool GetScrollInfo(IntPtr hwnd,int bar,ref ScrollInfo info);
        [DllImport("user32.dll")]static extern bool GetClientRect(IntPtr hwnd,out Rectangle bounds);
        internal struct Metric {
            internal IntPtr window;
            internal int page,unit,min,max,position;
            internal int Delta(Metric from){
                if(window==IntPtr.Zero || window!=from.window || page!=from.page || unit!=from.unit ||
                   min!=from.min || max!=from.max)return 0;
                long value=((long)position-from.position)*unit;
                return Math.Abs(value)>60000?0:(int)value;
            }
        }
        internal struct NativeView {
            internal Metric columns,rows;
            internal Point Since(NativeView from){return new Point(columns.Delta(from.columns),rows.Delta(from.rows));}
        }
        // Only use scroll positions with known units. For owner-drawn lists
        // and browsers, normal visual registration remains the default.
        Metric Measure(IntPtr window,bool horizontal,int span){
            var info=new ScrollInfo {size=Marshal.SizeOf(typeof(ScrollInfo)),mask=7};
            if(span<30 || !GetScrollInfo(window,horizontal?0:1,ref info) || info.page<=0 ||
               info.page>(long)info.max-info.min || info.page>span)return new Metric();
            int unit=info.page==span?1:0;
            if(!horizontal && unit==0 && info.page>=2 && span%info.page==0 && span/info.page>=8 &&
                WindowClass(window)=="ComboLBox")unit=span/info.page;
            if(unit<=0)return new Metric();
            return new Metric {window=window,page=info.page,unit=unit,min=info.min,max=info.max,position=info.pos};
        }
        internal NativeView ReadView(){
            var result=new NativeView();
            IntPtr hit=WindowFromPoint(centre);
            if(!SameWindow(hit))return result;
            for(int depth=0;depth<20 && hit!=IntPtr.Zero;depth++){
                int style=GetWindowLong(hit,GWL_STYLE);Rectangle r;
                if((style&0x00300000)!=0 && GetClientRect(hit,out r)){
                    if(axis!=0 && (style&WS_HSCROLL)!=0 && result.columns.window==IntPtr.Zero)
                        result.columns=Measure(hit,true,r.Width);
                    if(axis!=1 && (style&0x00200000)!=0 && result.rows.window==IntPtr.Zero)
                        result.rows=Measure(hit,false,r.Height);
                }
                if(hit==root || (style&0x40000000)==0)break;
                hit=GetParent(hit);
            }
            return result;
        }
        public void ClearQueue() { queue=new WheelBuffer(); anchor=centre; }
        readonly System.Collections.Generic.List<Point> watched = new System.Collections.Generic.List<Point>();
        internal bool TargetVisible()
        {
            bool seen=false;
            foreach(var p in watched){
                IntPtr hit=WindowFromPoint(p);
                if(GetAncestor(hit,GA_ROOT)==host)continue;
                if(!SameWindow(hit))return false;
                seen=true;
            }
            return seen;
        }

        public ScrollBridge(Rectangle rect,IntPtr bar,int axis,IntPtr popup=default(IntPtr))
        {
            this.axis=axis; area=rect; host=bar; Horizontal=axis==1;
            // Prefer the centre. Avoid the capture bar if a short viewport
            // forces it to overlap the selection.
            for(int i=0;i<9;i++){
                int k=(4+i)%9;
                Point point=new Point(rect.Left+rect.Width*(k%3+1)/4,rect.Top+rect.Height*(k/3+1)/4);
                IntPtr hit=WindowFromPoint(point);
                IntPtr top=GetAncestor(hit,GA_ROOT);
                if(popup!=IntPtr.Zero && top!=popup)continue;
                if(top==IntPtr.Zero || top==host || !IsWindowVisible(top) || !IsWindowEnabled(top))continue;
                uint pid;
                uint tid=GetWindowThreadProcessId(top,out pid);
                if(pid==0 || tid==0)continue;
                root=top; targetPid=pid; targetThread=tid; centre=anchor=point;
                break;
            }
            if(root==IntPtr.Zero)return;
            // 保留首次命中原进程的采样点。切换窗口或移动目标时，暂停采集和自动滚动。
            watched.Add(centre);
            for(int i=0;i<4;i++) {
                var p=new Point(rect.X+rect.Width*((i&1)==0?1:9)/10,rect.Y+rect.Height*((i&2)==0?1:9)/10);
                if(SameWindow(WindowFromPoint(p))) watched.Add(p);
            }
            proc=Wheel;
            // WH_MOUSE_LL is delivered on its installing thread. Keep the
            // message loop independent of capture, stitching and modal UI.
            var worker=new Thread(Listen) {IsBackground=true,Name="DefuSnap.Scroll"};
            worker.Start();
        }

        void Listen()
        {
            NativeMessage msg;
            PeekMessage(out msg,IntPtr.Zero,0,0,0);
            hookThread=GetCurrentThreadId();
            IntPtr hook=IntPtr.Zero;
            try{
                if(disposed)return;
                hook=SetWindowsHookEx(WH_MOUSE_LL,proc,GetModuleHandle(null),0);
                if(hook==IntPtr.Zero)return;
                hooked=true;
                while(!disposed && GetMessage(out msg,IntPtr.Zero,0,0)>0) { }
            }finally{
                hooked=false; hookThread=0;
                if(hook!=IntPtr.Zero)UnhookWindowsHookEx(hook);
            }
        }
        internal bool SameWindow(IntPtr win)
        {
            uint pid;
            return root!=IntPtr.Zero && root!=host && win!=IntPtr.Zero &&
                GetAncestor(win,GA_ROOT)==root && GetWindowThreadProcessId(root,out pid)==targetThread &&
                pid==targetPid && IsWindowEnabled(root) && IsWindowVisible(root) && !IsIconic(root);
        }
        IntPtr Wheel(int n,IntPtr w,IntPtr l)
        {
            if(n==0 && pace && !disposed && !denied){
                int msg=w.ToInt32();
                if(msg==WM_MOUSEWHEEL || msg==WM_MOUSEHWHEEL){
                    var data=(MouseData)Marshal.PtrToStructure(l,typeof(MouseData));
                    if((data.flags&3)==0 && area.Contains(data.pt) &&
                        GetAsyncKeyState(17)>=0 && GetAsyncKeyState(18)>=0 &&
                        GetAsyncKeyState(91)>=0 && GetAsyncKeyState(92)>=0 &&
                        BufferWheel(msg,data,GetAsyncKeyState(16)<0))return new IntPtr(1);
                }
            }
            return CallNextHookEx(IntPtr.Zero,n,w,l);
        }
        bool BufferWheel(int msg,MouseData data,bool shift)
        {
            var current=queue;
            int delta=unchecked((short)(data.mouseData>>16));
            bool side=msg==WM_MOUSEHWHEEL;
            if(delta==0 || (side && axis==0) || !SameWindow(WindowFromPoint(data.pt)))return false;
            bool horizontal=side || (axis==1 || (axis==2 && (Horizontal^shift)));
            // WM_MOUSEHWHEEL has the opposite sign convention to a regular
            // wheel mapped to horizontal scrolling.
            bool forward=side ? delta>0 : delta<0;
            int direction=(horizontal?1:0)+(forward?0:2);
            if(!pace || disposed || denied || current!=queue)return false;
            current.Push(direction,Math.Abs(delta),data.pt,data.time);
            return true;
        }

        static string WindowClass(IntPtr hwnd)
        {
            var text=new System.Text.StringBuilder(64);
            GetClassName(hwnd,text,text.Capacity);
            return text.ToString();
        }
        IntPtr ScrollOwner(IntPtr hit,out IntPtr control)
        {
            control=IntPtr.Zero;
            IntPtr candidate=hit;
            for(int depth=0;depth<32 && candidate!=IntPtr.Zero;depth++){
                int style=GetWindowLong(candidate,GWL_STYLE);
                if((style&WS_HSCROLL)!=0)return candidate;
                if(candidate==root)break;
                IntPtr parent=GetParent(candidate);
                if((style&1)==0 && String.Equals(WindowClass(candidate),"ScrollBar",StringComparison.OrdinalIgnoreCase)){
                    control=candidate;
                    return parent;
                }
                candidate=parent;
            }
            // Some custom controls implement WM_HSCROLL without WS_HSCROLL.
            return hit;
        }
        public bool Step(bool horizontal,int sign) { return Step(horizontal,sign,WHEEL_DELTA); }
        public bool Step(bool horizontal,int sign,int units)
        {
            if(disposed || denied || root==IntPtr.Zero || sign==0 || units<1 || units>short.MaxValue)return false;
            Point pt=anchor;
            IntPtr hit=WindowFromPoint(pt);
            if(hit==host && pt==centre){
                // An expanded preview may hide the centre. Do not redirect a
                // physical wheel point or target another top-level window.
                for(int i=0;i<9;i++){
                    var alt=new Point(area.Left+area.Width*(i%3+1)/4,area.Top+area.Height*(i/3+1)/4);
                    IntPtr other=WindowFromPoint(alt);
                    if(SameWindow(other)){pt=alt;hit=other;break;}
                }
            }
            // Refresh the child under the original wheel point (web views can
            // recreate it), but never follow an unrelated window or process.
            if(!SameWindow(hit) || !IsWindowEnabled(hit) || IsHungAppWindow(hit))return false;
            IntPtr destination=hit,w,l;
            int msg;
            if(horizontal && Method==2){
                msg=WM_HSCROLL;
                destination=ScrollOwner(hit,out l);
                w=new IntPtr(sign>0?1:0);
            }else{
                bool shifted=horizontal && Method==1;
                msg=horizontal && !shifted ? WM_MOUSEHWHEEL : WM_MOUSEWHEEL;
                int delta=(msg==WM_MOUSEHWHEEL?1:-1)*Math.Sign(sign)*units;
                w=new IntPtr(unchecked((delta<<16)|(shifted?MK_SHIFT:0)));
                l=new IntPtr(unchecked((pt.Y<<16)|(pt.X&65535)));
            }
            if(!SameWindow(destination) || !IsWindowEnabled(destination) || WindowFromPoint(pt)!=hit)return false;
            if(PostMessage(destination,msg,w,l))return true;
            // UIPI can reject messages to elevated apps. Let native wheel
            // events through after a rejection. Never replay global input.
            if(Marshal.GetLastWin32Error()==5){denied=true;ClearQueue();}
            return false;
        }
        public void Dispose()
        {
            if(disposed)return;
            disposed=true;
            uint tid=hookThread;
            if(tid!=0)PostThreadMessage(tid,WM_QUIT,IntPtr.Zero,IntPtr.Zero);
            ClearQueue();
        }
    }

    internal sealed class Outline:Form
    {
        public Outline(Rectangle area,int thickness)
        {
            ShowInTaskbar=false;StartPosition=FormStartPosition.Manual;
            FormBorderStyle=FormBorderStyle.None;AutoScaleMode=AutoScaleMode.None;
            BackColor=SnapUi.Accent;
            var b=area;b.Inflate(thickness,thickness);Bounds=b;
            Region=new Region(ClientRectangle);
            Region.Exclude(new Rectangle(thickness,thickness,area.Width,area.Height));
        }
        protected override bool ShowWithoutActivation {get{return true;}}
        protected override CreateParams CreateParams{
            get{var p=base.CreateParams;p.ExStyle|=0x08000008|0x80|0x20;return p;}
        }
        protected override void WndProc(ref Message m){
            if(m.Msg==0x84){m.Result=new IntPtr(-1);return;}base.WndProc(ref m);
        }
    }
}
