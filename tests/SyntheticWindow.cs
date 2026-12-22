using System;
using System.IO;
using System.Windows.Forms;

// 零设备依赖的顶层窗口。仅在本次隔离测试目录临时编译成与被测进程同名的程序。
internal sealed class SyntheticWindow : Form
{
    protected override bool ShowWithoutActivation { get { return true; } }
    [STAThread] static void Main()
    {
        using(var frame=new SyntheticWindow { Text="UV4.exe - QA49", Width=240, Height=120, ShowInTaskbar=false })
        using(var stop=new Timer {Interval=60000}) {
            frame.Shown+=delegate {
                using(var output=new StreamWriter(Console.OpenStandardOutput()))output.WriteLine(frame.Handle.ToInt64());
            };
            stop.Tick+=delegate {frame.Close();};
            stop.Start();
            Application.Run(frame);
        }
    }
}
