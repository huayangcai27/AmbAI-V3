using System;
using System.Diagnostics;
using System.Management;
using System.Text;
using System.Runtime.InteropServices;
using System.Threading;

// 只向本次隔离的 Electron 测试实例派生的截图窗发送消息，不使用全局输入。
class DefuWindowTest
{
    [DllImport("user32.dll", SetLastError=true)]
    static extern bool PostMessage(IntPtr hwnd, int msg, IntPtr key, IntPtr data);
    delegate bool EnumWindow(IntPtr hwnd, IntPtr data);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindow callback, IntPtr data);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out int pid);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int len);
    [StructLayout(LayoutKind.Sequential)]
    struct Bounds { public int Left, Top, Right, Bottom; }
    [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr hwnd,out Bounds rect);
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();

    static bool Drag(IntPtr hwnd,int key,int x1,int y1,int x2,int y2)
    {
        return PostMessage(hwnd,0x100,(IntPtr)key,IntPtr.Zero) &&
            PostMessage(hwnd,0x201,(IntPtr)1,(IntPtr)((y1<<16)|x1)) &&
            PostMessage(hwnd,0x200,(IntPtr)1,(IntPtr)((y2<<16)|x2)) &&
            PostMessage(hwnd,0x202,IntPtr.Zero,(IntPtr)((y2<<16)|x2));
    }

    static IntPtr FindEditor(int id)
    {
        IntPtr result = IntPtr.Zero;
        EnumWindows(delegate(IntPtr hwnd, IntPtr data) {
            int pid;
            GetWindowThreadProcessId(hwnd,out pid);
            if (pid != id || !IsWindowVisible(hwnd)) return true;
            var title = new StringBuilder(128);
            GetWindowText(hwnd,title,title.Capacity);
            if (!title.ToString().StartsWith("AmbAI 截图")) return true;
            result = hwnd;
            return false;
        },IntPtr.Zero);
        return result;
    }

    static int Main(string[] args)
    {
        SetProcessDPIAware();
        int pid = int.Parse(args[0]);
        using (var query = new ManagementObjectSearcher(
            "SELECT ProcessId FROM Win32_Process WHERE Name='AmbAI.Capture.exe' AND ParentProcessId=" + pid)) {
            var timer = Stopwatch.StartNew();
            bool seen = false;
            while (timer.ElapsedMilliseconds < 9500) {
                foreach (ManagementObject item in query.Get()) {
                    using (var child = Process.GetProcessById(Convert.ToInt32(item["ProcessId"]))) {
                        seen = true;
                        var hwnd = FindEditor(child.Id);
                        if (hwnd == IntPtr.Zero) continue;
                        if (args[1] == "ready") return 0;
                        Thread.Sleep(250);
                        if(args[1] == "mark") {
                            Bounds rect;
                            if(!GetClientRect(hwnd,out rect)) return 6;
                            int x=rect.Right/2,y=rect.Bottom/2-30;
                            if(!Drag(hwnd,'A',x-80,y-65,x+80,y-65) ||
                               !Drag(hwnd,'M',x-50,y-25,x+50,y+25)) return 7;
                        }
                        int key = args[1] == "cancel" ? 27 : 13;
                        if (child.Handle == IntPtr.Zero || !PostMessage(hwnd, 0x100, (IntPtr)key, IntPtr.Zero)) return 2;
                        if (!child.WaitForExit(6000)) return 3;
                        return child.ExitCode == (key == 27 ? 2 : 0) ? 0 : 4;
                    }
                }
                Thread.Sleep(150);
            }
            if (!seen) return 5;
        }
        return 1;
    }
}
