using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Text;
using System.Windows.Forms;
using System.Reflection;

[assembly:AssemblyTitle("AmbAI 截图")]
[assembly:AssemblyProduct("AmbAI")]
[assembly:AssemblyDescription("DefuSnap 单次截图与编辑组件")]

namespace DefuSnap
{
    // 保留上游计时点供调试使用，不记录画面、窗口或路径到本地日志。
    internal static class AppLog
    {
        [Conditional("DEBUG")] internal static void Write(string text) { Debug.WriteLine(text); }
        [Conditional("DEBUG")] internal static void Checkpoint(string text) { Debug.WriteLine(text); }
        [Conditional("DEBUG")] internal static void Runtime(string text) { Debug.WriteLine(text); }
        [Conditional("DEBUG")] internal static void Stage(string stage, string text, long ms, int w, int h) { Debug.WriteLine(stage + " " + text + " " + ms); }
        [Conditional("DEBUG")] internal static void Fault(string text, Exception ex) { Debug.WriteLine(text + " " + ex); }
    }

    internal static partial class Program
    {
        internal static string DataFolder { get; private set; }
        static int remainingCount, remainingBytes;
        const int Cancelled = 2;

        [STAThread] static int Main(string[] args)
        {
            if (args.Length==1 && args[0]=="--keil-windows") {
                try { return WindowIdentity.Run(); } catch { return 1; }
            }
            if (args.Length != 5 || (args[0] != "--region" && args[0] != "--image")) return 1;
            try {
                DataFolder = Path.GetFullPath(args[1]);
                remainingCount = int.Parse(args[2]);
                remainingBytes = int.Parse(args[3]);
                if (remainingCount < 1 || remainingCount > 12 || remainingBytes < 1 || remainingBytes > 40*1024*1024) return 1;
                using (var owner = Process.GetProcessById(int.Parse(args[4]))) {
                    owner.Exited += delegate { Environment.Exit(Cancelled); };
                    owner.EnableRaisingEvents = true;
                    Application.EnableVisualStyles();
                    Application.SetCompatibleTextRenderingDefault(false);
                    Application.SetUnhandledExceptionMode(UnhandledExceptionMode.ThrowException);
                    EditorForm.LoadToolbar();
                    return Run(args[0] == "--image");
                }
            } catch (Exception ex) {
                using (var error = new StreamWriter(Console.OpenStandardError(), new UTF8Encoding(false)))
                    error.WriteLine(ex.Message);
                return 1;
            }
        }

        internal static void Error(string text)
        {
            MessageBox.Show(Form.ActiveForm, text, "AmbAI 截图", MessageBoxButtons.OK, MessageBoxIcon.Warning);
        }

        static Bitmap ReadInput()
        {
            // Windows 的双向管道不一定在写端 end 时产生 EOF，按显式长度读取。
            using (var input = new BinaryReader(Console.OpenStandardInput())) {
                int length = input.ReadInt32();
                if (length < 45 || length > 128*1024*1024) throw new InvalidDataException("窗口画面大小无效。");
                byte[] bytes = input.ReadBytes(length);
                if (bytes.Length != length) throw new EndOfStreamException("窗口画面传输不完整。");
                using (var stream = new MemoryStream(bytes, false))
                using (var image = new Bitmap(stream)) return new Bitmap(image);
            }
        }

        static int Run(bool fromWindow)
        {
            var area = fromWindow ? Screen.FromPoint(Cursor.Position).WorkingArea : SystemInformation.VirtualScreen;
            if (!fromWindow) ScrollBridge.DwmFlush();
            Bitmap frame = fromWindow ? ReadInput() : Grab(area);
            ScrollPopup snapshot = fromWindow ? null : ScrollPopup.Snapshot();
            Rectangle requested = Rectangle.Empty;
            int axis = 0;
            bool confirmed = false;
            using (var editor = new EditorForm(frame, area, fromWindow)) {
                if (fromWindow) editor.EditLabel = "窗口截图";
                else editor.PrepareCapture(snapshot);
                editor.LongRequested += delegate(Rectangle r, int direction) { requested = r; axis = direction; };
                editor.Confirmed += delegate(Bitmap result) { result.Dispose(); confirmed = true; };
                Application.Run(editor);
            }
            // 转去滚动采集时，首次关窗并不代表取消。最后一次编辑确认才向主进程回传。
            if (requested.IsEmpty) return confirmed ? 0 : Cancelled;
            Bitmap stitched = null;
            using (var rolling = new LongForm(requested, axis, snapshot)) {
                rolling.Finished += delegate(Bitmap result) { stitched = result; };
                Application.Run(rolling);
            }
            if (stitched == null) return Cancelled;
            using (var editor = new EditorForm(stitched, Screen.FromRectangle(requested).WorkingArea, true)) {
                editor.Confirmed += delegate(Bitmap result) { result.Dispose(); confirmed = true; };
                Application.Run(editor);
            }
            return confirmed ? 0 : Cancelled;
        }

        // 按长边和像素上限分片，保留原始像素。实际 PNG 超限时继续二分。
        internal static void Encode(Bitmap image, Rectangle rect, List<byte[]> parts, int slots, ref int budget)
        {
            if (parts.Count >= slots)
                throw new InvalidOperationException("对话附件数量不足，请缩小选区或移除其他附件。");
            int w = rect.Width, h = rect.Height;
            if (w <= 16384 && h <= 16384 && (long)w * h <= 24000000) {
                using (var stream = new MemoryStream()) {
                    if (image.Size == rect.Size) image.Save(stream, ImageFormat.Png);
                    else using (var part = image.Clone(rect, image.PixelFormat)) part.Save(stream, ImageFormat.Png);
                    if (stream.Length <= 20 * 1024 * 1024) {
                        if (stream.Length > budget)
                            throw new InvalidOperationException("成图超过剩余附件容量，请缩小选区或移除其他附件。");
                        parts.Add(stream.ToArray());
                        budget -= (int)stream.Length;
                        return;
                    }
                }
            }
            var first = rect;
            var next = rect;
            if (w > h) { first.Width = w/2; next.X += first.Width; next.Width -= first.Width; }
            else { first.Height = h/2; next.Y += first.Height; next.Height -= first.Height; }
            Encode(image, first, parts, slots, ref budget);
            Encode(image, next, parts, slots, ref budget);
        }

        internal static bool PrepareResult(Form owner, Bitmap result)
        {
            int budget = remainingBytes;
            var parts = new List<byte[]>();
            Encode(result, new Rectangle(Point.Empty, result.Size), parts, remainingCount, ref budget);
            if (parts.Count > 1) {
                using (var preview = new SlicePreview(parts, Screen.FromPoint(Cursor.Position).WorkingArea))
                    if (preview.ShowDialog(owner)!=DialogResult.OK) return false;
            }
            // 匿名管道，按数量和各段长度传输最终 PNG，不经过剪贴板、历史图库或临时图层文件。
            using (var output = new BinaryWriter(Console.OpenStandardOutput())) {
                output.Write(parts.Count);
                foreach (var png in parts) { output.Write(png.Length); output.Write(png); }
            }
            return true;
        }
    }
}
