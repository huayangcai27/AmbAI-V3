using System;
using System.Diagnostics;
using System.Windows.Forms;

namespace DefuSnap
{
    // Only called from the owning control's UI thread. Absence of a paint
    // callback is different from a failed image decode or a hung message loop.
    internal sealed class PreviewTrace
    {
        internal static long Now { get { return (long)(Stopwatch.GetTimestamp() * (1000d / Stopwatch.Frequency)); } }
        readonly Control owner;
        readonly string module;
        readonly Timer timer = new Timer { Interval = 3000 };
        bool pending, reported, closed;
        long requested, nextSample, nextSlow;
        public PreviewTrace(Control owner, string module)
        {
            this.owner=owner; this.module=module;
            timer.Tick+=Check;
            owner.VisibleChanged+=delegate { if(!owner.Visible) Cancel(); };
            owner.Disposed+=delegate { closed=true; timer.Dispose(); };
        }
        public void Cancel()
        {
            pending=reported=false;
            if(!closed) timer.Stop();
        }
        public void Expect()
        {
            if(closed || pending) return;
            requested=Now; pending=true;
            // Leave the timer armed during a stream of frames. Never create a
            // native timer per frame or retain any pixels, paths or captions.
            if(!timer.Enabled){timer.Interval=3000;timer.Start();}
        }
        void Check(object sender,EventArgs e)
        {
            if(closed || reported)return;
            if(!pending){timer.Stop();return;}
            Form window=owner.FindForm();
            if(!owner.Visible || !owner.IsHandleCreated || !owner.Enabled ||
               window==null || !window.Visible || window.WindowState==FormWindowState.Minimized ||
               owner.Width<=0 || owner.Height<=0){Cancel();return;}
            long remaining=3000-(Now-requested);
            if(remaining>0){timer.Interval=(int)Math.Max(100,remaining);return;}
            timer.Stop();
            reported=true;
            AppLog.Stage(module,"等待绘制超时",Now-requested,owner.Width,owner.Height);
            AppLog.Fault(module+" · 收到预览后超过 3 秒未绘制",null);
        }
        public void Painted(long start,int w,int h)
        {
            long now=Now,ms=now-start;
            bool slow=ms>=150 && now>=nextSlow;
            if(reported || slow || (pending && now>=nextSample)){
                AppLog.Stage(module,reported?"恢复绘制":slow?"绘制较慢":"绘制成功",ms,w,h);
                nextSample=now+1850;
                if(slow)nextSlow=now+5000;
            }
            pending=reported=false;
        }
        public void Failed(long start)
        {
            Cancel();
            // Rethrow in the caller: the global exception handler saves the stack.
            AppLog.Stage(module,"绘制失败",Now-start,owner.Width,owner.Height);
        }
    }
}
