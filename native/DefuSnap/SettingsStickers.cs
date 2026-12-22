using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Collections.Generic;
using System.Globalization;
using System.Text.RegularExpressions;
using System.Windows.Forms;

namespace DefuSnap
{
    internal sealed class StickerPicker : Form
    {
        const int Page = 12;
        readonly string folder;
        readonly bool manage;
        readonly SnapUi u = new SnapUi(836, 552);
        readonly SnapButton stock, mine, next, previous, remove, confirm;
        readonly SnapPreview preview;
        readonly List<string> files = new List<string>();
        readonly Bitmap[] thumbs = new Bitmap[Page];
        static readonly Regex Pattern = new Regex(@"^Sticker_[0-9]{21}_[a-f0-9]{32}_.+\.png\z",RegexOptions.CultureInvariant);
        static readonly byte[] Signature = {137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82};
        Bitmap original;
        Icon ownIcon;
        int page, index, hover = -1;
        bool custom, dropping;
        readonly Panel dropArea;
        readonly SnapHover dropHover;
        readonly SnapHover[] highlights = new SnapHover[Page];
        int Count { get { return custom ? files.Count : Decals.Names.Length; } }
        int Pages { get { return Math.Max(1, (Count+Page-1)/Page); } }
        int Selected { get { return page * Page + index; } }
        public StickerPicker(bool manage)
            : this(manage, Path.Combine(Program.DataFolder,"Stickers")) {}
        internal StickerPicker(bool manage, string folder)
        {
            this.folder = folder;
            this.manage = manage;
            Text = (manage ? "管理贴画" : "选择贴画") + " · AmbAI 截图";
            AutoScaleMode = AutoScaleMode.None;
            BackColor = SnapUi.Background;
            StartPosition = FormStartPosition.CenterScreen;
            FormBorderStyle = FormBorderStyle.FixedSingle;
            MaximizeBox = MinimizeBox = false;
            ClientSize = new Size(u.P(836), u.P(552)); DoubleBuffered = true;
            try { Icon = ownIcon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }
            stock = u.Button(this, "内置贴画", "", "record", u.R(152,21,108,38), delegate { ShowPage(false,0,0); });
            mine = u.Button(this, "我的贴画", "", "normal", u.R(270,21,128,38), delegate { ShowPage(true,0,0); });
            u.Button(this, "导入贴画", "plus", "primary", u.R(687,20,126,40), ImportDialog);
            previous = u.Button(this, "上一页", "", "normal", u.R(141,494,88,35), delegate { ShowPage(custom,page-1,0); });
            next = u.Button(this, "下一页", "", "normal", u.R(314,494,88,35), delegate { ShowPage(custom,page+1,0); });
            preview = new SnapPreview(u,true,"贴画预览") { Bounds = u.R(552,96,243,194), AccessibleName = "透明底预览" };
            Controls.Add(preview);
            for(int i=0;i<Page;i++){
                Rectangle tile = Tile(i);
                highlights[i]=new SnapHover(this,false,delegate{Invalidate(tile);});
            }
            dropArea=new Panel{ Bounds=u.R(548,375,251,83),Cursor=Cursors.Hand,BackColor=Color.White,AccessibleName="拖入图片或点击导入贴画" };
            dropHover=new SnapHover(dropArea);
            dropArea.Paint+=DrawDropArea;
            dropArea.Click+=delegate{ImportDialog();};
            Controls.Add(dropArea);
            AllowDrop=true;
            DragEnter+=delegate(object sender,DragEventArgs e) {
                dropping=e.Data.GetDataPresent(DataFormats.FileDrop);
                e.Effect=dropping?DragDropEffects.Copy:DragDropEffects.None;
                dropArea.Invalidate();
            };
            DragLeave+=delegate{dropping=false;dropArea.Invalidate();};
            DragDrop+=delegate(object sender,DragEventArgs e) {
                dropping=false;dropArea.Invalidate();
                var paths=e.Data.GetData(DataFormats.FileDrop) as string[];
                if(paths!=null && paths.Length!=0) BeginInvoke(new Action(delegate{ImportMany(paths);}));
            };
            remove = u.Button(this, "删除", "remove", "danger", u.R(547,490,94,41), Delete);
            confirm = u.Button(this, manage ? "完成" : "使用贴画", "", "primary", u.R(670,490,142,41), Choose);
            AcceptButton = confirm;
            Scan(); ShowPage(false,0,0);
        }
        void DrawDropArea(object sender,PaintEventArgs e)
        {
            var g=e.Graphics;g.SmoothingMode=SmoothingMode.AntiAlias;
            Rectangle bounds=Rectangle.Inflate(dropArea.ClientRectangle,-u.P(2),-u.P(2));
            float fade=dropping ? 1f : dropHover.Value;
            u.Box(g,bounds,8,SnapUi.Mix(SnapUi.Background,SnapUi.Mint,fade),Color.Empty);
            using(var line=new Pen(SnapUi.Mix(Color.FromArgb(148,186,228),SnapUi.Primary,fade),Math.Max(1,u.P(1)))){
                line.DashPattern=new float[]{4,3};
                g.DrawRectangle(line,bounds);
            }
            u.Glyph(g,"plus",SnapUi.Dark,u.P(28),u.P(28),17);
            u.Text(g,dropping?"松开即导入贴画":"拖入图片或点击这里",u.Strong,SnapUi.Dark,u.R(39,13,192,30),ContentAlignment.MiddleCenter);
            u.Text(g,"可多选 · 透明贴画建议使用 PNG",u.Small,SnapUi.Muted,u.R(3,44,245,25),ContentAlignment.MiddleCenter);
        }
        void Scan()
        {
            files.Clear();
            try
            {
                if (Directory.Exists(folder))
                {
                    foreach (var path in Directory.EnumerateFiles(folder,"Sticker_*.png",SearchOption.TopDirectoryOnly))
                        if (Pattern.IsMatch(Path.GetFileName(path)) && (File.GetAttributes(path) & FileAttributes.ReparsePoint)==0) files.Add(path);
                    files.Sort(StringComparer.Ordinal); files.Reverse();
                }
            }
            catch (Exception ex) { AppLog.Fault("贴画 · 读取",ex);MessageBox.Show(this,ex.Message,"贴画读取失败",MessageBoxButtons.OK,MessageBoxIcon.Warning); }
            mine.Text = files.Count == 0 ? "我的贴画" : "我的贴画  ·  " + files.Count;
        }
        static int ReadInt(byte[] bytes, int index)
        {
            return (bytes[index]<<24) | (bytes[index+1]<<16) | (bytes[index+2]<<8) | bytes[index+3];
        }
        static Bitmap ReadPng(Stream stream)
        {
            if (stream.Length > 32L*1024*1024) throw new InvalidDataException("单张文件上限 32 MB");
            var header = new byte[24];
            if (stream.Read(header,0,24) != 24) throw new InvalidDataException("不是有效的 PNG");
            for (int i=0;i<Signature.Length;i++) if (header[i]!=Signature[i]) throw new InvalidDataException("不是有效的 PNG");
            int width=ReadInt(header,16), height=ReadInt(header,20);
            if (width<1 || height<1 || width>8192 || height>8192 || width*(long)height>16000000)
                throw new InvalidDataException("尺寸超限，最长边 8192 像素，总计不超过 1600 万像素");
            stream.Position=0;
            using (var decoded = new Bitmap(stream))
            {
                if (decoded.RawFormat.Guid != ImageFormat.Png.Guid || decoded.Width != width || decoded.Height != height)
                    throw new InvalidDataException("图片格式或尺寸无效");
                return decoded.Clone(new Rectangle(0,0,width,height),PixelFormat.Format32bppArgb);
            }
        }
        internal void Import(string path)
        {
            string ext=Path.GetExtension(path).ToLowerInvariant();
            bool png=ext==".png";
            if(!png && ext!=".jpg" && ext!=".jpeg" && ext!=".bmp" && ext!=".tif" && ext!=".tiff" && ext!=".gif")
                throw new InvalidDataException("不支持此格式，请使用 PNG、JPG、BMP、GIF 或 TIFF");
            using (var source = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read))
            {
                if(source.Length>32L*1024*1024)throw new InvalidDataException("单张文件上限 32 MB");
                if(png)using(var valid=ReadPng(source)){}
                string name = Path.GetFileNameWithoutExtension(path);
                if (name.Length>42) name = name.Substring(0,42).TrimEnd();
                if (String.IsNullOrWhiteSpace(name)) name = "贴画";
                string id = DateTime.UtcNow.ToString("yyyyMMddHHmmssfffffff",CultureInfo.InvariantCulture);
                Directory.CreateDirectory(folder);
                string target = Path.Combine(folder,"Sticker_"+id+"_"+Guid.NewGuid().ToString("N")+"_"+name+".png");
                string part = target + ".part";
                try
                {
                    source.Position=0;
                    using (var output = new FileStream(part,FileMode.CreateNew,FileAccess.Write,FileShare.None)) {
                        if(png)source.CopyTo(output);
                        else using(var photo=new Bitmap(source)){
                            if(photo.Width>8192 || photo.Height>8192 || (long)photo.Width*photo.Height>16000000)
                                throw new InvalidDataException("贴画最长边 8192 像素，最多 1600 万像素");
                            PictureIO.Orient(photo);
                            photo.Save(output,ImageFormat.Png);
                            if(output.Length>32L*1024*1024)throw new InvalidDataException("转换后超出 32 MB，请选用较小的图片");
                        }
                    }
                    File.Move(part,target);
                }
                finally { if (File.Exists(part)) File.Delete(part); }
            }
        }
        void ImportDialog()
        {
            using (var dlg = new OpenFileDialog { Title = "选择一张或多张贴画", Filter = "图片文件|*.png;*.jpg;*.jpeg;*.bmp;*.gif;*.tif;*.tiff", Multiselect = true, RestoreDirectory = true })
            {
                if (dlg.ShowDialog(this) != DialogResult.OK) return;
                ImportMany(dlg.FileNames);
            }
        }
        void ImportMany(string[] paths)
        {
                var errors = new List<string>(); int added=0;
                UseWaitCursor = true;
                try
                {
                    foreach (var path in paths)
                    {
                        try { Import(path); added++; }
                        catch (Exception ex) { errors.Add(Path.GetFileName(path)+" · "+ex.Message); }
                    }
                    Scan(); ShowPage(true,0,0);
                }
                finally { UseWaitCursor = false; }
                if (errors.Count>0)
                    MessageBox.Show(this,"已导入 "+added+" 张，"+errors.Count+" 张导入失败。\n\n"+String.Join("\n",errors.GetRange(0,Math.Min(4,errors.Count)).ToArray()),
                        "导入贴画",MessageBoxButtons.OK,MessageBoxIcon.Warning);
        }
        void Delete()
        {
            if (!custom || Count==0) return;
            string path = files[Selected];
            if (MessageBox.Show(this,"要从贴画库删除「"+NameAt(Selected)+"」吗？原文件会保留。","删除贴画",
                MessageBoxButtons.OKCancel,MessageBoxIcon.Warning,MessageBoxDefaultButton.Button2)!=DialogResult.OK) return;
            try { File.Delete(path); }
            catch (Exception ex) { MessageBox.Show(this,ex.Message,"删除失败",MessageBoxButtons.OK,MessageBoxIcon.Warning); }
            Scan(); ShowPage(true,page,index);
        }
        Bitmap LoadOne(int pos)
        {
            if (!custom) return Decals.Create(pos);
            using (var stream = File.OpenRead(files[pos])) return ReadPng(stream);
        }
        string NameAt(int pos)
        {
            return custom ? Path.GetFileNameWithoutExtension(files[pos]).Substring(63) : Decals.Names[pos];
        }
        void FreeThumbs()
        {
            for (int i=0;i<thumbs.Length;i++) if (thumbs[i]!=null) { thumbs[i].Dispose(); thumbs[i]=null; }
        }
        void ShowPage(bool own, int number, int selected)
        {
            custom=own; page=Math.Max(0,Math.Min(Pages-1,number));
            if(hover>=0 && hover+page*Page>=Count) SetHover(-1);
            stock.Highlight(!custom); mine.Highlight(custom);
            previous.Enabled = page>0; next.Enabled = page+1<Pages;
            FreeThumbs();
            if (original!=null) { original.Dispose(); original=null; }
            bool failureReported=false;
            for (int i=0; i<Page && i+page*Page<Count; i++)
            {
                try
                {
                    using (var b=LoadOne(i+page*Page))
                    {
                        var thumb=new Bitmap(u.P(78),u.P(78),PixelFormat.Format32bppPArgb);
                        thumbs[i]=thumb;
                        using (var g=Graphics.FromImage(thumb))
                        {
                            float ratio=Math.Min((float)thumb.Width/b.Width,(float)thumb.Height/b.Height);
                            float w=Math.Max(1,b.Width*ratio),h=Math.Max(1,b.Height*ratio);
                            g.InterpolationMode=InterpolationMode.HighQualityBicubic;
                            g.DrawImage(b,(thumb.Width-w)/2,(thumb.Height-h)/2,w,h);
                        }
                    }
                }
                catch(Exception ex) {
                    if(!failureReported){AppLog.Fault("贴画缩略图 · 生成",ex);failureReported=true;}
                    if (thumbs[i]!=null) thumbs[i].Dispose(); thumbs[i]=null;
                }
            }
            SelectTile(selected);
        }
        void SelectTile(int i)
        {
            index=Math.Max(0,Math.Min(Math.Min(Page,Count-page*Page)-1,i));
            if (original!=null) { original.Dispose(); original=null; }
            if (Count>0) try {
                long start=PreviewTrace.Now;
                original=LoadOne(Selected);
                AppLog.Stage("贴画预览","加载成功",PreviewTrace.Now-start,original.Width,original.Height);
            }catch(Exception ex){AppLog.Fault("贴画预览 · 加载",ex);}
            preview.Set(original,Count==0 ? "导入 PNG 后即可预览" : "贴画无法打开");
            remove.Visible=custom; remove.Enabled=Count>0;
            confirm.Enabled=manage || original!=null;
            Invalidate();
        }
        void Choose()
        {
            if (!manage && original==null) return;
            DialogResult=DialogResult.OK;
        }
        public Bitmap TakeSticker()
        {
            if (manage || DialogResult!=DialogResult.OK) return null;
            Bitmap result=original; original=null; preview.Set(null,""); return result;
        }
        Rectangle Tile(int i) { return u.R(22+127*(i%4),82+134*(i/4),116,123); }
        int Hit(Point p)
        {
            for (int i=0; i<Page && i+page*Page<Count; i++) if (Tile(i).Contains(p)) return i;
            return -1;
        }
        protected override void OnMouseMove(MouseEventArgs e)
        {
            SetHover(Hit(e.Location));
        }
        void SetHover(int hit)
        {
            if(hit==hover)return;
            if(hover>=0)highlights[hover].Set(false);
            hover=hit;
            if(hover>=0)highlights[hover].Set(true);
            Cursor=hover>=0 ? Cursors.Hand : Cursors.Default;
        }
        protected override void OnMouseLeave(EventArgs e) { SetHover(-1); }
        protected override void OnMouseDown(MouseEventArgs e)
        {
            int i=Hit(e.Location); if (e.Button==MouseButtons.Left && i>=0) SelectTile(i);
        }
        protected override void OnMouseDoubleClick(MouseEventArgs e)
        {
            if (e.Button==MouseButtons.Left && Hit(e.Location)>=0 && !manage) Choose();
        }
        protected override void OnMouseWheel(MouseEventArgs e)
        {
            if (e.Delta>0 && previous.Enabled) ShowPage(custom,page-1,0);
            if (e.Delta<0 && next.Enabled) ShowPage(custom,page+1,0);
        }
        protected override bool ProcessCmdKey(ref Message msg, Keys keys)
        {
            if (keys==Keys.Escape) { DialogResult=DialogResult.Cancel; return true; }
            if (keys==Keys.Delete) { Delete(); return true; }
            if (keys==Keys.Left || keys==Keys.Right || keys==Keys.Down || keys==Keys.Up)
            {
                int wanted = Selected + (keys==Keys.Left ? -1 : keys==Keys.Right ? 1 : keys==Keys.Down ? 4 : -4);
                if (wanted>=0 && wanted<Count)
                {
                    if (wanted/Page==page) SelectTile(wanted%Page);
                    else ShowPage(custom,wanted/Page,wanted%Page);
                }
                return true;
            }
            return base.ProcessCmdKey(ref msg,keys);
        }
        protected override void OnPaint(PaintEventArgs e)
        {
            var g=e.Graphics; g.SmoothingMode=SmoothingMode.AntiAlias;
            u.Text(g,manage ? "管理贴画" : "选择贴画",u.Title,SnapUi.Ink,u.R(22,16,114,46));
            u.Box(g,u.R(534,82,279,392),12,Color.White,SnapUi.Line);
            u.Text(g,(page+1)+" / "+Pages,u.Mid,SnapUi.Muted,u.R(230,494,83,35),ContentAlignment.MiddleCenter);
            u.Text(g,"支持多选，保留透明背景",u.Mid,SnapUi.Muted,u.R(449,20,221,40),ContentAlignment.MiddleRight);
            if (Count==0)
            {
                u.Glyph(g,"sticker",SnapUi.Accent,u.P(270),u.P(225),52);
                u.Text(g,"还没有自定义贴画",u.Strong,SnapUi.Ink,u.R(22,273,497,30),ContentAlignment.MiddleCenter);
                u.Text(g,"将桌面上的图片拖到右侧虚线框，或点「导入贴画」。",u.Mid,SnapUi.Muted,u.R(22,310,497,30),ContentAlignment.MiddleCenter);
            }
            for (int i=0;i<Page && i+page*Page<Count;i++)
            {
                Rectangle r=Tile(i);
                if(!e.ClipRectangle.IntersectsWith(r))continue;
                float t=highlights[i].Value;
                u.Box(g,r,10,i==index?SnapUi.Mint:SnapUi.Mix(Color.White,SnapUi.Hover,t),
                    i==index?SnapUi.Accent:SnapUi.Mix(SnapUi.Line,SnapUi.Accent,t));
                if (thumbs[i]!=null) g.DrawImageUnscaled(thumbs[i],r.Left+(r.Width-thumbs[i].Width)/2,r.Top+u.P(8));
                else u.Glyph(g,"info",SnapUi.Danger,r.Left+r.Width/2,r.Top+u.P(47),32);
                u.Text(g,NameAt(i+page*Page),u.Mid,i==index ? SnapUi.Dark : SnapUi.Mix(SnapUi.Ink,SnapUi.Dark,t),
                    new Rectangle(r.Left+u.P(5),r.Top+u.P(88),r.Width-u.P(10),u.P(27)),ContentAlignment.MiddleCenter);
            }
            string current = Count>0 ? NameAt(Selected) : "图片规格";
            u.Text(g,current,u.Strong,SnapUi.Ink,u.R(552,297,243,29),ContentAlignment.MiddleCenter);
            if (original!=null)
                u.Text(g,(custom ? "已导入" : "内置贴画") + "  ·  " + original.Width + " × " + original.Height + " px",
                    u.Mid,SnapUi.Muted,u.R(552,329,243,25),ContentAlignment.MiddleCenter);
            else if (Count==0) u.Text(g,"单张 32 MB 内，最长边 8192 px",u.Small,SnapUi.Muted,u.R(552,329,243,25),ContentAlignment.MiddleCenter);

        }
        protected override void Dispose(bool disposing)
        {
            if (disposing) { FreeThumbs(); if (original!=null) original.Dispose(); original=null; }
            base.Dispose(disposing); if (disposing) { if (ownIcon!=null) ownIcon.Dispose(); ownIcon=null; u.Dispose(); }
        }
    }
}
