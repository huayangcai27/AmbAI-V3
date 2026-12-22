using System;
using System.Collections.Generic;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;

namespace DefuSnap
{
    // Only retain window identity and geometry. No titles, menu strings or
    // document contents are fetched from other processes.
    internal sealed class ScrollPopup
    {
        [StructLayout(LayoutKind.Sequential)] struct R { public int L,T,Rt,B; }
        [StructLayout(LayoutKind.Sequential)] struct GUI {
            public int size,flags;
            public IntPtr active,focus,capture,menu,move,caret;
            public R rc;
        }
        delegate bool EnumProc(IntPtr window,IntPtr unused);
        [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr unused);
        [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr win);
        [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr win,out R rect);
        [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint thread,ref GUI info);
        [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr win,out uint process);
        [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr win,int key);
        [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr win,StringBuilder name,int count);
        [DllImport("kernel32.dll")] static extern uint GetCurrentProcessId();
        readonly List<Popup> items=new List<Popup>();
        uint pid,tid;
        public bool HasPopup {get{return items.Count>0;}}
        static string Class(IntPtr window){
            var name=new StringBuilder(128);
            GetClassName(window,name,name.Capacity);
            return name.ToString();
        }
        static Rectangle Frame(IntPtr window){
            R r;
            return GetWindowRect(window,out r)?Rectangle.FromLTRB(r.L,r.T,r.Rt,r.B):Rectangle.Empty;
        }
        bool HasCapture(){
            uint current;
            GUI info=new GUI {size=Marshal.SizeOf(typeof(GUI))};
            if(GetWindowThreadProcessId(GetForegroundWindow(),out current)!=tid || current!=pid ||
               !GetGUIThreadInfo(tid,ref info))return false;
            return info.capture!=IntPtr.Zero || (info.flags&0x1c)!=0;
        }
        internal bool CapturesMouse(){
            if(!HasCapture())return false;
            for(int i=0;i<items.Count;i++)if(items[i].Present())return true;
            return false;
        }
        public static ScrollPopup Snapshot(){
            var snapshot=new ScrollPopup();
            IntPtr active=GetForegroundWindow();
            snapshot.tid=GetWindowThreadProcessId(active,out snapshot.pid);
            if(snapshot.tid==0 || snapshot.pid==0 || snapshot.pid==GetCurrentProcessId())return snapshot;
            bool capturing=snapshot.HasCapture();
            Rectangle screen=SystemInformation.VirtualScreen;
            EnumWindows(delegate(IntPtr win,IntPtr unused){
                if(!IsWindowVisible(win))return true;
                uint id;
                uint thread=GetWindowThreadProcessId(win,out id);
                if(id!=snapshot.pid)return true;
                string cls=Class(win);
                bool menu=cls=="#32768" || cls=="ComboLBox" || cls=="SysShadowMenu" ||
                          cls=="MsoCommandBarPopup" || cls=="NetUIHWND" || cls=="Net UI Tool Window" ||
                          cls.IndexOf("DropDown",StringComparison.OrdinalIgnoreCase)>=0;
                if(!menu && win==active)return false; // Ignore the background of the foreground app.
                uint style=unchecked((uint)GetWindowLong(win,-16));
                if((style&0x80000000)==0 || (style&0x00c00000)==0x00c00000 ||
                   cls=="tooltips_class32" || cls=="SysShadow")return true;
                // Include Chromium's owned native select/list popup. An HTML
                // menu within the document retains the normal nonactivating flow.
                if(!menu && !capturing && !cls.StartsWith("Chrome_WidgetWin_",StringComparison.Ordinal))return true;
                Rectangle frame=Frame(win);
                if(frame.Width<20 || frame.Height<16 || !screen.IntersectsWith(frame))return true;
                snapshot.items.Add(new Popup {owner=snapshot,window=win,thread=thread,bounds=frame,kind=cls});
                return snapshot.items.Count<20;
            },IntPtr.Zero);
            return snapshot;
        }
        internal Rectangle At(Point screenPoint){
            foreach(var item in items)if(item.bounds.Contains(screenPoint))return item.bounds;
            return Rectangle.Empty;
        }
        internal Popup Match(Rectangle rect){
            foreach(var item in items){
                var r=Rectangle.Intersect(item.bounds,rect);
                if((long)r.Width*r.Height*2>=(long)rect.Width*rect.Height)return item;
            }
            return null;
        }
        internal sealed class Popup
        {
            internal ScrollPopup owner;
            internal IntPtr window;
            internal uint thread;
            internal Rectangle bounds;
            internal string kind;
            internal bool Present(){
                uint process;
                return IsWindowVisible(window) && GetWindowThreadProcessId(window,out process)==thread &&
                       process==owner.pid && Frame(window)==bounds;
            }
            internal bool TryRestore(){
                var view=Snapshot();
                if(view.pid!=owner.pid)return false;
                foreach(var item in view.items){
                    if(item.kind!=kind || item.bounds!=bounds || item.thread!=thread)continue;
                    window=item.window;
                    return true;
                }
                return false;
            }
        }
    }

    // Native combo/menu loops can own capture even above a WS_EX_NOACTIVATE
    // overlay. Forward only the overlay's own input, only while that specific
    // native popup owns capture. Do not hook ordinary desktop screenshots.
    internal sealed class PopupMouseRelay : IDisposable
    {
        [StructLayout(LayoutKind.Sequential)] struct MouseData {
            public Point point;
            public uint data,flags,time;
            public IntPtr extra;
        }
        delegate IntPtr MouseProc(int code,IntPtr message,IntPtr data);
        [DllImport("user32.dll")] static extern IntPtr SetWindowsHookEx(int id,MouseProc proc,IntPtr module,uint thread);
        [DllImport("user32.dll")] static extern bool UnhookWindowsHookEx(IntPtr hook);
        [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr hook,int code,IntPtr message,IntPtr data);
        [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point point);
        [DllImport("kernel32.dll")] static extern IntPtr GetModuleHandle(string name);

        readonly ScrollPopup popup;
        readonly Form owner;
        readonly MouseProc proc;
        readonly Action<MouseEventArgs> down,move,up,wheel;
        readonly Timer pointer;
        Point last;
        MouseButtons held;
        IntPtr handle;
        public bool Enabled {get;set;}
        public bool Routing {get;private set;}
        public PopupMouseRelay(Form form,ScrollPopup popup,Action<MouseEventArgs> down,
            Action<MouseEventArgs> move,Action<MouseEventArgs> up,Action<MouseEventArgs> wheel,bool trackSelection=false)
        {
            owner=form;this.popup=popup;
            this.down=down;this.move=move;this.up=up;this.wheel=wheel;
            bool captured=popup!=null && popup.HasPopup && popup.CapturesMouse();
            if(!trackSelection && !captured)return;
            Enabled=true;
            form.Disposed+=OnDispose;
            // A native menu with capture can keep WM_MOUSEMOVE for itself.
            // Follow the committed cursor position, never suppress or replay
            // physical movement in the low-level hook.
            last=Cursor.Position;
            pointer=new Timer{Interval=15};
            pointer.Tick+=FollowPointer;
            pointer.Start();
            if(!captured)return;
            proc=Observe;
            handle=SetWindowsHookEx(14,proc,GetModuleHandle(null),0);
        }
        void OnDispose(object s,EventArgs e){Dispose();}
        bool Alive {get{return Enabled && !owner.IsDisposed && owner.IsHandleCreated && owner.Visible && owner.Enabled;}}
        void FollowPointer(object sender,EventArgs e){
            if(!Alive)return;
            Point screen=Cursor.Position;
            if(last==screen)return;
            last=screen;
            if(held==MouseButtons.None && WindowFromPoint(screen)!=owner.Handle)return;
            Point p=owner.PointToClient(screen);
            move(new MouseEventArgs(held,0,p.X,p.Y,0));
        }
        IntPtr Observe(int code,IntPtr w,IntPtr l){
            int msg=w.ToInt32();
            // In particular WM_MOUSEMOVE must ALWAYS reach CallNextHookEx.
            if(code==0 && (msg==0x201 || msg==0x202 || msg==0x204 || msg==0x205 || msg==0x20a) && Alive){
                try{
                    var data=(MouseData)Marshal.PtrToStructure(l,typeof(MouseData));
                    bool release=msg==0x202 || msg==0x205;
                    MouseButtons key=msg==0x204 || msg==0x205?MouseButtons.Right:MouseButtons.Left;
                    // A press intercepted for the overlay always gets its release,
                    // even if the pop-up has since gone away or the pointer left it.
                    bool route=release ? (held & key)!=0 :
                        (held!=MouseButtons.None || WindowFromPoint(data.point)==owner.Handle) && popup.CapturesMouse();
                    if(route && Route(msg,data))return new IntPtr(1);
                }catch(InvalidOperationException){}
            }
            return CallNextHookEx(handle,code,w,l);
        }
        bool Route(int msg,MouseData data){
            Action<MouseEventArgs> send;
            var pt=owner.PointToClient(data.point);
            var key=(msg==0x204 || msg==0x205)?MouseButtons.Right:MouseButtons.Left;
            if(msg==0x20a){send=wheel;key=MouseButtons.None;}
            else if(msg==0x201 || msg==0x204){held|=key;send=down;}
            else {if((held&key)==0)return false;held&=~key;send=up;}
            var args=new MouseEventArgs(key,msg==0x20a?0:1,pt.X,pt.Y,unchecked((short)(data.data>>16)));
            owner.BeginInvoke(new Action(delegate{
                if(!Enabled || handle==IntPtr.Zero || !owner.Visible || !owner.Enabled)return;
                Routing=true;
                try{send(args);}finally{Routing=false;}
            }));
            return true;
        }
        public void Dispose(){
            owner.Disposed-=OnDispose;
            Enabled=false;held=MouseButtons.None;
            if(pointer!=null){pointer.Stop();pointer.Tick-=FollowPointer;pointer.Dispose();}
            if(handle!=IntPtr.Zero){UnhookWindowsHookEx(handle);handle=IntPtr.Zero;}
        }
    }
}
