using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Windows.Forms;

namespace DefuSnap
{
    // 只解码当前分片。放大时按原始像素滚动查看，确认后仍按无损原件顺序回传。
    internal sealed class SlicePreview : Form
    {
        readonly List<byte[]> parts;
        readonly Panel view = new Panel { Dock=DockStyle.Fill, AutoScroll=true, BackColor=Color.FromArgb(35,39,45) };
        readonly PictureBox picture = new PictureBox();
        readonly Button prev = new Button { Text="上一张", AutoSize=true };
        readonly Button next = new Button { Text="下一张", AutoSize=true };
        readonly Button zoom = new Button { Text="原始像素", AutoSize=true };
        readonly Label count = new Label { AutoSize=true, Padding=new Padding(3,7,3,0) };
        MemoryStream source;
        int index;
        bool actual;

        internal SlicePreview(List<byte[]> images, Rectangle screen)
        {
            parts=images;
            Text="AmbAI 长截图 · 按发送顺序预览";
            Icon=SystemIcons.Application;
            ShowInTaskbar=false;
            StartPosition=FormStartPosition.Manual;
            AutoScaleMode=AutoScaleMode.Dpi;
            Bounds=new Rectangle(screen.X+screen.Width/10,screen.Y+screen.Height/10,screen.Width*8/10,screen.Height*8/10);
            Font=new Font("Microsoft YaHei UI", 9);
            var bar = new FlowLayoutPanel { AutoSize=true, Dock=DockStyle.Bottom, Padding=new Padding(8) };
            var back = new Button {Text="返回编辑", AutoSize=true, DialogResult=DialogResult.Cancel};
            var confirm = new Button {Text="按顺序添加全部", AutoSize=true, DialogResult=DialogResult.OK};
            bar.Controls.AddRange(new Control[] {prev,next,count,zoom,back,confirm});
            CancelButton=back;
            prev.Click+=delegate {ShowPage(index-1);};
            next.Click+=delegate {ShowPage(index+1);};
            zoom.Click+=delegate {actual=!actual;Fit();};
            view.Controls.Add(picture);
            Controls.Add(view);
            Controls.Add(bar);
            ShowPage(0);
        }
        void Fit()
        {
            view.AutoScrollPosition=Point.Empty;
            picture.Dock=actual ? DockStyle.None : DockStyle.Fill;
            picture.SizeMode=actual ? PictureBoxSizeMode.Normal : PictureBoxSizeMode.Zoom;
            if (actual) picture.Size=picture.Image.Size;
            zoom.Text=actual ? "适应窗口" : "原始像素";
        }
        void ResetImage()
        {
            if (picture.Image!=null) {picture.Image.Dispose();picture.Image=null;}
            if (source!=null) {source.Dispose();source=null;}
        }
        void ShowPage(int page)
        {
            if (page<0 || page>=parts.Count) return;
            index=page;
            ResetImage();
            source=new MemoryStream(parts[page],false);
            picture.Image=Image.FromStream(source);
            prev.Enabled=page>0;
            next.Enabled=page+1<parts.Count;
            count.Text=String.Format("{0} / {1}   ·   {2} × {3} px",page+1,parts.Count,picture.Image.Width,picture.Image.Height);
            Fit();
        }
        protected override void Dispose(bool managed)
        {
            if (managed) ResetImage();
            base.Dispose(managed);
        }
    }
}
