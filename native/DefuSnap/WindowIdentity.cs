using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

namespace DefuSnap
{
    // 仅核实 Electron 已枚举的顶层句柄。路径、其他进程名和标题不离开此进程。
    internal static class WindowIdentity
    {
        [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out int pid);
        [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hwnd, uint kind);
        [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
        [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hwnd);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern bool QueryFullProcessImageName(IntPtr handle, int flags, StringBuilder path, ref int size);
        [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
        [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
        [DllImport("kernel32.dll")] static extern bool GetProcessTimes(IntPtr handle, out long created, out long ended, out long kernel, out long user);

        static string Inspect(long value,string expected)
        {
            var hwnd = new IntPtr(value);
            int pid;
            if (value <= 0 || GetAncestor(hwnd, 2) != hwnd || !IsWindowVisible(hwnd) || IsIconic(hwnd)
                || GetWindowThreadProcessId(hwnd, out pid) == 0 || pid <= 0) return null;
            IntPtr handle = OpenProcess(0x1000, false, pid); // PROCESS_QUERY_LIMITED_INFORMATION
            if (handle == IntPtr.Zero) return null;
            try {
                var path = new StringBuilder(32768);
                int length = path.Capacity;
                long created, ended, kernel, user;
                if (!QueryFullProcessImageName(handle, 0, path, ref length)
                    || !Path.GetFileName(path.ToString()).Equals("UV4.exe",StringComparison.OrdinalIgnoreCase)
                    || !Path.GetFullPath(path.ToString()).Equals(expected,StringComparison.OrdinalIgnoreCase)
                    || !GetProcessTimes(handle, out created, out ended, out kernel, out user) || ended != 0) return null;
                int after;
                if (GetWindowThreadProcessId(hwnd, out after) == 0 || pid != after) return null;
                return value + " " + pid + " " + created;
            } finally { CloseHandle(handle); }
        }

        internal static int Run()
        {
            using (var input = new StreamReader(Console.OpenStandardInput(),Encoding.ASCII))
            using (var output = new StreamWriter(Console.OpenStandardOutput(),Encoding.ASCII)) {
                string expected=Path.GetFullPath(Encoding.UTF8.GetString(Convert.FromBase64String(input.ReadLine())));
                // 显式结束行，避免依赖 Windows 管道 EOF 时序。
                for (int i=0;i<=2048;i++) {
                    string line=input.ReadLine();
                    if (line==".") return 0;
                    long value;
                    if (!long.TryParse(line,out value)) return 1;
                    string result=Inspect(value,expected);
                    if (result!=null) output.WriteLine(result);
                }
                return 1;
            }
        }
    }
}
