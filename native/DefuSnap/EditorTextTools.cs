using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Windows.Forms;

namespace DefuSnap
{
    internal sealed partial class EditorForm
    {
        ContextMenuStrip textPopup;
        static string FriendlyFont(string name)
        {
            switch(name) {
                case "Microsoft YaHei UI": case "Microsoft YaHei": return "微软雅黑";
                case "SimHei":return "黑体";
                case "SimSun":return "宋体";
                case "KaiTi":return "楷体";
                case "FangSong":return "仿宋";
                case "DengXian":return "等线";
                default:return name;
            }
        }
        void TextTools()
        {
            secondary.Add(Tool("txtFamily",123,FriendlyFont(textLook.Family),"选择字体"));
            secondary.Add(Tool("txtMinus",29,"","减小字号"));
            secondary.Add(Tool("txtSize",60,textLook.Pixels.ToString(),"设置字号  6–512 像素"));
            secondary.Add(Tool("txtPlus",29,"","增大字号"));
            secondary.Add(Tool("txtBold",32,"B","加粗",(textLook.Style&FontStyle.Bold)!=0));
            secondary.Add(Divider());
            secondary.Add(Tool("txtInk",84,"字色","文字颜色"));
            secondary.Add(Tool("txtFill",84,"填充","文字框背景，可选透明"));
            secondary.Add(Tool("txtOutline",84,"描边","选择描边颜色或关闭描边"));
            secondary.Add(Divider());
            if (TextSelected) {
                secondary.Add(Tool("txtEdit",53,"编辑","修改文字  F2"));
                secondary.Add(Tool("rotateL",34,"","左旋 15°"));
                secondary.Add(Tool("rotateR",34,"","右旋 15°"));
                secondary.Add(Tool("duplicate",64,"复制","复制文字  Ctrl+D"));
                secondary.Add(Tool("remove",64,"删除","删除文字  Delete"));
                secondary.Add(Tool("place",59,"放好","双击文字可再次编辑",true));
            }
            else secondary.Add(Tool("txtHint",216,"单击选区输入，双击文字修改","",false,true));
        }
        void PaintTextTool(Graphics g,ButtonItem b,Color c)
        {
            Rectangle r=b.R;
            float cx=r.Left+r.Width*.5f,cy=r.Top+r.Height*.5f;
            if (b.Key=="txtHint" || b.Key=="txtEdit") {
                Label(g,b.Label,r,b.Off?dim:c,13); return;
            }
            if (b.Key=="txtBold") { Label(g,"B",r,c,17,true); return; }
            using (Pen p=new Pen(c,Math.Max(1,1.65f*dpi))) {
                p.StartCap=p.EndCap=LineCap.Round;
                if (b.Key=="txtMinus" || b.Key=="txtPlus") {
                    g.DrawLine(p,cx-U(5),cy,cx+U(5),cy);
                    if (b.Key=="txtPlus") g.DrawLine(p,cx,cy-U(5),cx,cy+U(5));
                    return;
                }
                float x=r.Right-U(11);
                g.DrawLines(p,new PointF[] { new PointF(x-U(3),cy-U(1)),new PointF(x,cy+U(2)),new PointF(x+U(3),cy-U(1)) });
                if (b.Key=="txtFill" || b.Key=="txtInk" || b.Key=="txtOutline") {
                    Color col=b.Key=="txtFill"?textLook.Fill:b.Key=="txtOutline"?textLook.Outline:textLook.Color;
                    RectangleF box=new RectangleF(r.X+U(7),cy-U(8),U(16),U(16));
                    using (GraphicsPath outline=Rounded(box,U(3))) {
                        using (var br=new SolidBrush(col.A==0?Color.White:col)) g.FillPath(br,outline);
                        using (var edgePen=new Pen(Color.FromArgb(60,dark),dpi))g.DrawPath(edgePen,outline);
                    }
                    if (col.A==0) using (Pen slash=new Pen(palette[0],1.5f*dpi)) {
                        g.DrawLine(slash,box.Left+U(2),box.Bottom-U(2),box.Right-U(2),box.Top+U(2));
                    }
                    r.X+=U(26); r.Width-=U(26);
                }
                r.Width-=U(16);
                Label(g,b.Label,r,c,13,b.Key=="txtSize");
            }
        }

        void TextCommand(string key)
        {
            TextLook next=textLook;
            switch(key) {
                case "txtEdit": EditCaption(); return;
                case "txtPlus": next.Pixels+=2; break;
                case "txtMinus": next.Pixels-=2; break;
                case "txtBold": next.Style^=FontStyle.Bold; break;
                case "txtFamily": case "txtSize": case "txtInk": case "txtFill": case "txtOutline": OpenTextPopup(key); return;
                default: return;
            }
            SetLook(next);
        }
        void OpenTextPopup(string key)
        {
            ButtonItem item=buttons.Find(delegate(ButtonItem b){return b.Key==key;});
            if (item==null) return;
            tipTimer.Stop(); tip=null; Invalidate();
            if (textPopup!=null) textPopup.Dispose();
            ContextMenuStrip menu=textPopup=BuildTextPopup(key);
            ShowToolPopup(menu,item.R,6);
        }
        ContextMenuStrip BuildTextPopup(string key)
        {
            ContextMenuStrip m=new ContextMenuStrip { ShowImageMargin=false, ShowCheckMargin=true };
            LightMenu.Style(m);
            if (key=="txtFamily") {
                string[] families={"Microsoft YaHei UI","SimSun","KaiTi","SimHei","FangSong","DengXian",
                    "Arial","Segoe UI","Times New Roman","Consolas"};
                foreach (string family in families)
                {
                    try { using (var font=new FontFamily(family)) if (!font.IsStyleAvailable(FontStyle.Regular)) continue; }
                    catch (ArgumentException) { continue; }
                    var row=new ToolStripMenuItem(FriendlyFont(family)){ Checked=family==textLook.Family };
                    row.Click+=delegate {
                        TextLook next=textLook; next.Family=family;
                        SetLook(next);
                    };
                    m.Items.Add(row);
                }
                m.Items.Add(new ToolStripSeparator());
                m.Items.Add("更多字体…",null,delegate{
                    m.Close();
                    using (var f=new FontDialog { ShowEffects=false, AllowVerticalFonts=false, FontMustExist=true,
                        MinSize=MinTextPx, MaxSize=MaxTextPx })
                    using (var initial=new Font(textLook.Family,textLook.Pixels,textLook.Style,GraphicsUnit.Point)) {
                        f.Font=initial;
                        if (f.ShowDialog(this)!=DialogResult.OK) return;
                        TextLook next=textLook;
                        next.Family=f.Font.Name; next.Style=f.Font.Style; next.Pixels=(int)Math.Round(f.Font.SizeInPoints);
                        SetLook(next);
                    }
                });
            }
            else if (key=="txtSize") {
                var entry=new ToolStripTextBox { AutoSize=false, Width=U(98), Text=textLook.Pixels.ToString(), MaxLength=3,
                    AccessibleName="字号（像素）", ToolTipText="输入 6–512，回车应用" };
                m.Items.Add(entry);
                Action apply=delegate {
                    int n;
                    if (!int.TryParse(entry.Text,out n) || n<MinTextPx || n>MaxTextPx) {
                        entry.ForeColor=SnapUi.Danger; entry.Focus(); entry.SelectAll(); return;
                    }
                    m.Close();
                    TextLook next=textLook; next.Pixels=n; SetLook(next);
                };
                entry.KeyDown+=delegate(object sender, KeyEventArgs e) {
                    if (e.KeyCode==Keys.Enter) { e.SuppressKeyPress=true; apply(); }
                };
                m.Items.Add("应用字号",null,delegate { apply(); });
                m.Items.Add(new ToolStripSeparator());
                foreach (int n in new int[]{12,16,20,24,28,32,36,42,48,56,64,80,96}) {
                    var row=new ToolStripMenuItem(n+" px"){Checked=textLook.Pixels==n};
                    row.Click+=delegate { TextLook next=textLook; next.Pixels=n; SetLook(next); };
                    m.Items.Add(row);
                }
                m.Opened+=delegate { entry.Focus(); entry.SelectAll(); };
            }
            else {
                bool fill=key=="txtFill",outline=key=="txtOutline";
                Color current=fill?textLook.Fill:outline?textLook.Outline:textLook.Color;
                Action<Color> pick=delegate(Color color) { m.Close(); ApplySample(key,color); };
                m.ShowCheckMargin=false;
                var grid=new CaptionPalette(dpi,current,pick);
                m.Items.Add(new ToolStripControlHost(grid){ AutoSize=false, Size=grid.Size, Margin=Padding.Empty });
                m.Items.Add(new ToolStripSeparator());
                m.Items.Add("取色器 · 从画面取色",null,delegate{m.Close(); BeginSample(key);});
                if(outline)m.Items.Add("关闭描边",null,delegate{pick(Color.Transparent);});
                if (fill) m.Items.Add("透明填充",null,delegate { pick(Color.Transparent); });
                m.Items.Add("自选颜色…",null,delegate {
                    m.Close();
                    using (var d=new ColorDialog { FullOpen=true, Color=current.A==0?Color.White:current }) {
                        if (d.ShowDialog(this)==DialogResult.OK) pick(d.Color);
                    }
                });
            }
            return m;
        }
        sealed class CaptionPalette : Control
        {
            static readonly Color[] swatches={
                Color.White,Color.FromArgb(244,246,250),Color.FromArgb(254,224,222),Color.FromArgb(255,232,198),
                Color.FromArgb(255,236,129),Color.FromArgb(201,247,224),Color.FromArgb(204,234,255),Color.FromArgb(234,221,255),
                Color.Black,Color.FromArgb(87,101,118),palette[0],palette[1],palette[2],palette[3],palette[4],palette[5],
                Color.FromArgb(23,47,67),Color.FromArgb(52,65,91),Color.FromArgb(172,30,52),Color.FromArgb(153,62,15),
                Color.FromArgb(140,91,4),Color.FromArgb(0,108,88),Color.FromArgb(25,76,172),Color.FromArgb(90,42,149)
            };
            readonly int cell;
            readonly Color current;
            readonly Action<Color> pick;
            int over=-1;
            public CaptionPalette(float dpi,Color current,Action<Color> pick)
            {
                this.current=current; this.pick=pick;
                cell=Math.Max(16,(int)Math.Round(28*dpi));
                Size=new Size(cell*8+12,cell*3+12);
                BackColor=Color.White; Cursor=Cursors.Hand; DoubleBuffered=true;
            }
            int At(Point p)
            {
                if (p.X<6 || p.Y<6 || p.X>=6+8*cell || p.Y>=6+3*cell) return -1;
                return (p.Y-6)/cell*8+(p.X-6)/cell;
            }
            protected override void OnMouseMove(MouseEventArgs e) {
                int next=At(e.Location);
                if(next!=over){over=next;Invalidate();}
            }
            protected override void OnMouseLeave(EventArgs e) { over=-1; Invalidate(); }
            protected override void OnMouseDown(MouseEventArgs e) {
                int i=At(e.Location);
                if (i!=-1 && e.Button==MouseButtons.Left) pick(swatches[i]);
            }
            protected override void OnPaint(PaintEventArgs e)
            {
                Graphics g=e.Graphics; g.SmoothingMode=SmoothingMode.AntiAlias;
                for(int i=0;i<swatches.Length;i++) {
                    float r=cell*(i==over?.365f:.325f), x=6+(i%8+.5f)*cell,y=6+(i/8+.5f)*cell;
                    using(var b=new SolidBrush(swatches[i])) g.FillEllipse(b,x-r,y-r,2*r,2*r);
                    using(var line=new Pen(edge))g.DrawEllipse(line,x-r,y-r,2*r,2*r);
                    if (over==i || current.ToArgb()==swatches[i].ToArgb()) {
                        r=cell*.435f;
                        using(var p=new Pen(over==i?accent:sea,cell*.07f))g.DrawEllipse(p,x-r,y-r,2*r,2*r);
                    }
                }
            }
        }
    }
}
