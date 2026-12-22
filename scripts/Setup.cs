using System;
using System.Diagnostics;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Reflection;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Windows.Forms;

internal static class Setup {
    static string root = AppDomain.CurrentDomain.BaseDirectory;
    static string State { get { return Path.Combine(root, "active.txt"); } }
    static string Started { get { return Path.Combine(root, "started.txt"); } }
    static void RecordStarted(string id) {
        var pending = Started + "." + Guid.NewGuid().ToString("N");
        File.WriteAllText(pending, id);
        if (File.Exists(Started)) File.Replace(pending, Started, null);
        else File.Move(pending, Started);
    }
    static string RollbackTarget(string[] state, string next, bool explicitRollback) {
        if (explicitRollback || state[1] == "") return state[1];
        // 旧安装没有启动标识，首次升级以原活动版本作为兼容基线。
        if (!File.Exists(Started)) RecordStarted(state[1]);
        var started = File.ReadAllText(Started);
        if (started == state[2] && started != "" && started != next && File.Exists(Desktop(started)))
            return started;
        return state[1];
    }
    static string Folder(string id) {
        if (!Regex.IsMatch(id, @"\A[0-9a-f]{64}\z")) throw new InvalidDataException("安装标识无效");
        return Path.Combine(root, "versions", id.Substring(0, 16));
    }
    static string[] ReadState() {
        string[] lines = File.ReadAllLines(State);
        if (lines.Length != 3 || lines[0] != "AmbAI-1") throw new InvalidDataException("安装记录不兼容");
        Folder(lines[1]);
        if (lines[2] != "") Folder(lines[2]);
        return lines;
    }
    static string Desktop(string id) { return Path.Combine(Folder(id), "AmbAI.Desktop.exe"); }
    static string Gate { get { return Path.Combine(root, "running.lock"); } }
    [STAThread]
    static int Main(string[] args) {
        Application.EnableVisualStyles();
        try {
#if LAUNCHER
            // 保持共享读锁直至主窗口退出。更新器切换版本时需要独占锁。
            using (File.Open(Gate, FileMode.Open, FileAccess.Read, FileShare.Read)) {
                var state = ReadState();
                var exe = Desktop(state[1]);
                var info = new ProcessStartInfo(exe) { UseShellExecute = false, WorkingDirectory = Path.GetDirectoryName(exe) };
                if (args.Length == 1 && args[0] == "--ide") info.Arguments = "--ide";
                using (var app = Process.Start(info)) {
                    // 仅在桌面窗口已出现且仍存活时回收。启动失败不影响旧版本。
                    while (!app.WaitForExit(500)) {
                        app.Refresh();
                        if (app.MainWindowHandle == IntPtr.Zero) continue;
                        if (!app.WaitForExit(2000)) Prune(state);
                        break;
                    }
                    app.WaitForExit();
                    return app.ExitCode;
                }
            }
#else
            root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "AmbAI");
            if (args.Length == 3 && args[1] == "--root" && Path.IsPathRooted(args[2])) {
                root = Path.GetFullPath(args[2]);
                Run(args[0]);
                return 0;
            }
            if (args.Length != 0) throw new ArgumentException("参数无效");
            ShowSetup();
            return 0;
#endif
        } catch (Exception e) {
#if !LAUNCHER
            if (args.Length != 0) { Console.Error.WriteLine(e.Message); return 1; }
#endif
            MessageBox.Show(e.Message, "AmbAI", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }
    static string Hash(string path) {
        using (var s = File.OpenRead(path))
        using (var sha = SHA256.Create())
            return BitConverter.ToString(sha.ComputeHash(s)).Replace("-", "").ToLowerInvariant();
    }
    static bool Linked(string path) {
        return (File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0;
    }
#if LAUNCHER
    static bool KnownTree(string dir, HashSet<string> files) {
        foreach (var path in Directory.EnumerateFileSystemEntries(dir)) {
            if (Linked(path)) return false;
            if (Directory.Exists(path)) {
                if (!files.Any(f => f.StartsWith(path + @"\", StringComparison.OrdinalIgnoreCase))
                    || !KnownTree(path, files)) return false;
            } else {
                if (!files.Remove(path)) return false;
                using (File.Open(path, FileMode.Open, FileAccess.Read, FileShare.None)) { }
            }
        }
        return true;
    }
    static void Prune(string[] state) {
        try {
            RecordStarted(state[1]);
            var versions = Path.Combine(root, "versions");
            if (Linked(root) || Linked(versions)) return;
            var keep = state.Skip(1).Where(id => id != "").Select(id => Path.GetFileName(Folder(id))).ToArray();
            var running = new List<string>();
            foreach (var process in Process.GetProcesses()) {
                using (process) {
                    try { running.Add(process.MainModule.FileName); }
                    catch (InvalidOperationException) { }
                    catch (System.ComponentModel.Win32Exception) { }
                }
            }
            foreach (var dir in Directory.GetDirectories(versions)) {
                var key = Path.GetFileName(dir);
                if (!Regex.IsMatch(key, @"\A[0-9a-f]{16}\z") || keep.Contains(key)) continue;
                if (running.Any(path => path.StartsWith(dir + @"\", StringComparison.OrdinalIgnoreCase))) continue;
                try {
                    var manifest = Path.Combine(dir, "files.sha256");
                    if (Linked(dir) || !File.Exists(manifest) || Linked(manifest) || !Hash(manifest).StartsWith(key, StringComparison.Ordinal)) continue;
                    var files = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { manifest };
                    var rows = File.ReadAllLines(manifest);
                    foreach (var row in rows) {
                        if (row.Length < 66 || !files.Add(Path.Combine(dir, row.Substring(65).Replace('/', '\\'))))
                            throw new InvalidDataException("无效版本清单");
                    }
                    if (!files.Contains(Path.Combine(dir, "AmbAI.Desktop.exe")) ||
                        !KnownTree(dir, files) || files.Count != 0) continue;
                    Verify(dir, Hash(manifest));
                    // 不递归删除运行期间新出现的用户文件。
                    foreach (var row in rows) File.Delete(Path.Combine(dir, row.Substring(65)));
                    File.Delete(manifest);
                    foreach (var sub in Directory.GetDirectories(dir, "*", SearchOption.AllDirectories).OrderByDescending(p => p.Length))
                        Directory.Delete(sub);
                    Directory.Delete(dir);
                } catch (Exception e) { Trace.WriteLine(e.Message); }
            }
        } catch (Exception e) { Trace.WriteLine(e.Message); }
    }
#else
    static Stream Resource(string name) {
        return Assembly.GetExecutingAssembly().GetManifestResourceStream(name);
    }
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    static extern bool CreateHardLink(string link, string existing, IntPtr reserved);

    // 只复用安装期间不改写的工具。链接不可用时保留解压出的独立副本。
    static void ReuseTools(string stage, string previous) {
        foreach (var name in new [] { "codex/bin/codex.exe" }) {
            var relative = "resources/app/runtime/tools/" + name;
            var dest = Path.Combine(stage, relative);
            var source = Path.Combine(previous, relative);
            if (!File.Exists(source) || !File.Exists(dest)) continue;
            try {
                var cursor = source;
                var parent = Path.GetDirectoryName(previous);
                while (cursor != parent) {
                    if (Linked(cursor)) break;
                    cursor = Path.GetDirectoryName(cursor);
                }
                if (cursor != parent || Linked(parent) || Hash(source) != Hash(dest)) continue;
                var temp = dest + ".link";
                if (CreateHardLink(temp, source, IntPtr.Zero)) {
                    try { File.Replace(temp, dest, null); }
                    finally { if (File.Exists(temp)) File.Delete(temp); }
                }
            } catch (IOException e) { Trace.WriteLine(e.Message); }
              catch (UnauthorizedAccessException e) { Trace.WriteLine(e.Message); }
        }
    }
#endif
    static void Verify(string folder, string id) {
        var manifest = Path.Combine(folder, "files.sha256");
        if (Hash(manifest) != id) throw new InvalidDataException("程序清单校验失败");
        foreach (var row in File.ReadLines(manifest)) {
            string name = row.Substring(65);
            string file = Path.GetFullPath(Path.Combine(folder, name));
            if (!file.StartsWith(folder + @"\", StringComparison.OrdinalIgnoreCase) || Hash(file) != row.Substring(0,64))
                throw new InvalidDataException("程序文件校验失败　" + name);
        }
    }
#if !LAUNCHER
    static void Run(string action) {
        if (action != "--install" && action != "--rollback" && action != "--check")
            throw new ArgumentException("未知操作");
        if (root.StartsWith(@"\\") || Path.GetPathRoot(root) == root) throw new IOException("请选择独立的本机目录");
        bool fresh = !File.Exists(State);
        if (fresh && action != "--install") throw new IOException("尚未安装 AmbAI");
        if (fresh && Directory.Exists(root) && Directory.EnumerateFileSystemEntries(root).Any())
            throw new IOException("该目录已有其他内容，已停止安装");
        if (fresh && !Directory.Exists(root)) {
            // 全新安装在同卷暂存。中断后仍可直接重试，原目录不受影响。
            var destination = root;
            root += ".pending-" + Guid.NewGuid().ToString("N").Substring(0,8);
            Directory.CreateDirectory(root);
            try {
                Run(action);
                Directory.Move(root, destination);
            } finally { root = destination; }
            return;
        }
        if ((File.GetAttributes(root) & FileAttributes.ReparsePoint) != 0) throw new IOException("安装目录不能是链接");
        using (File.Open(Gate, fresh ? FileMode.CreateNew : FileMode.Open, FileAccess.ReadWrite, FileShare.None)) {
            string[] state = fresh ? new [] { "AmbAI-1", "", "" } : ReadState();
            string next = state[1];
            if (action == "--check") { Verify(Folder(next), next); return; }
            // 也检查直接启动的桌面进程，避免它在切换时使用同一份用户数据。
            foreach (var p in Process.GetProcessesByName("AmbAI.Desktop")) {
                using (p) {
                    try {
                        if (p.MainModule.FileName.StartsWith(root + @"\", StringComparison.OrdinalIgnoreCase))
                            throw new IOException("请先退出 AmbAI，再切换版本。");
                    } catch (InvalidOperationException) { }
                }
            }
            if (action == "--rollback") {
                next = state[2];
                if (next == "") throw new IOException("没有可回退的版本");
                Verify(Folder(next), next);
            } else {
                using (var reader = new StreamReader(Resource("identity"))) next = reader.ReadToEnd();
                string dest = Folder(next);
                if (!Directory.Exists(dest)) {
                    var stage = Path.Combine(root, "stage-" + Guid.NewGuid().ToString("N").Substring(0,12));
                    using (var zip = new ZipArchive(Resource("payload"), ZipArchiveMode.Read))
                        zip.ExtractToDirectory(stage);
                    if (!fresh) ReuseTools(stage, Folder(state[1]));
                    Verify(stage, next);
                    Directory.CreateDirectory(Path.GetDirectoryName(dest));
                    Directory.Move(stage, dest);
                } else Verify(dest, next);
            }
            string launcher = Path.Combine(root, "AmbAI.exe");
            // 更新固定入口的品牌图标，保留登录启动项和已有快捷方式的路径。
            if (action == "--install") {
                var replacement = launcher + "." + Guid.NewGuid().ToString("N");
                using (var s = Resource("launcher"))
                using (var file = File.Open(replacement, FileMode.CreateNew, FileAccess.Write)) s.CopyTo(file);
                if (fresh) File.Move(replacement, launcher);
                else File.Replace(replacement, launcher, null);
            }
            if (!File.Exists(launcher)) throw new IOException("启动器缺失，请检查安装目录");
            if (next == state[1]) return;
            // 仅切换程序指针。数据目录、工程和个人设置不参与解包或回退。
            var pending = State + "." + Guid.NewGuid().ToString("N");
            var rollback = RollbackTarget(state, next, action == "--rollback");
            File.WriteAllLines(pending, new [] { state[0], next, rollback });
            if (fresh) File.Move(pending, State);
            else File.Replace(pending, State, null);
        }
    }

    static void Shortcut() {
        string file = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "AmbAI（安装版）.lnk");
        if (File.Exists(file)) return;
        dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
        dynamic link = shell.CreateShortcut(file);
        link.TargetPath = Path.Combine(root, "AmbAI.exe");
        link.WorkingDirectory = root;
        link.Save();
    }
    static void ShowSetup() {
        bool installed = File.Exists(State);
        var state = installed ? ReadState() : null;
        var form = new Form { Text = "AmbAI 安装程序", StartPosition = FormStartPosition.CenterScreen,
            FormBorderStyle = FormBorderStyle.FixedDialog, MaximizeBox = false, MinimizeBox = false,
            ClientSize = new Size(520,242), Font = new Font("Microsoft YaHei UI",10), BackColor = Color.White,
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath), AutoScaleMode = AutoScaleMode.Dpi };
        var title = new Label { Left = 24, Top = 20, Width = 470, Height = 38,
            Font = new Font(form.Font.FontFamily,16,FontStyle.Bold), Text = installed ? "管理 AmbAI" : "安装 AmbAI" };
        var status = new Label { Left = 26, Top = 70, Width = 470, Height = 76, Text =
            (installed ? "升级和回退保留现有项目、任务和个人设置。" : "仅为当前用户安装。首次启动后可在设置中检查工具。")
            + "\r\n" + root };
        var bar = new ProgressBar { Left = 26, Top = 150, Width = 468, Height = 5, Visible = false, Style = ProgressBarStyle.Marquee };
        var install = new Button { Text = installed ? "安装此版本" : "开始安装", Left = 362, Top = 180, Width = 132, Height = 38 };
        var rollback = new Button { Text = "回退上一版", Left = 212, Top = 180, Width = 136, Height = 38, Visible = installed && state[2] != "" };
        bool done = false;
        EventHandler click = async (sender, ev) => {
            if (done) { Process.Start(Path.Combine(root, "AmbAI.exe")); form.Close(); return; }
            bool back = sender == rollback;
            install.Enabled = rollback.Enabled = false;
            bar.Visible = true;
            status.Text = back ? "正在核验上一版程序…" : "正在展开并核验程序文件…";
            try {
                await Task.Run(() => Run(back ? "--rollback" : "--install"));
                done = true;
                title.Text = back ? "已回退上一版" : "安装完成";
                status.Text = "启动入口\r\n" + Path.Combine(root, "AmbAI.exe");
                rollback.Visible = false;
                install.Text = "启动 AmbAI";
                try { Shortcut(); } catch (Exception) { status.Text += "\r\n未建立桌面快捷方式，请使用上面的启动入口。"; }
            } catch (Exception e) {
                status.Text = "未切换版本。请退出 AmbAI，检查磁盘空间和目录权限。\r\n" + e.Message;
            } finally { bar.Visible = false; install.Enabled = rollback.Enabled = true; }
        };
        install.Click += click;
        rollback.Click += click;
        form.FormClosing += (sender, ev) => { if (bar.Visible) ev.Cancel = true; };
        form.Controls.AddRange(new Control[] { title, status, bar, install, rollback });
        Application.Run(form);
    }
#endif
}
