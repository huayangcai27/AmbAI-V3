using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Windows.Forms;

namespace DefuSnap
{
    // Keep the native ToolStrip layout, hosts, keyboard navigation and hit testing.
    // Only the tray and pin menus have our own glyph column. Other popups own
    // their checkmarks, arrow samples, font sizes and embedded colour grids.
    internal sealed class LightMenu : ToolStripProfessionalRenderer
    {
        readonly SnapUi ui;
        readonly SnapHover hover;
        readonly bool symbols;
        ToolStripItem hot;

        internal static void Style(ContextMenuStrip menu, bool symbols = false)
        {
            if (menu.Renderer is LightMenu || SystemInformation.HighContrast) return;
            menu.Renderer = new LightMenu(menu, symbols);
        }

        LightMenu(ContextMenuStrip menu, bool symbols)
        {
            this.symbols = symbols;
            RoundedEdges = false;
            ui = new SnapUi(340, 500);
            menu.ForeColor = SnapUi.Ink;
            menu.BackColor = Color.White;
            menu.Font = ui.Normal;
            menu.Padding = new Padding(ui.P(4), ui.P(6), ui.P(4), ui.P(6));
            if (symbols) {
                // DropDownMenu computes item widths independently of MinimumSize.
                // Reserve the same width for both or shortcuts get clipped at 150%+.
                menu.MinimumSize = new Size(ui.P(274),0);
                menu.ShowImageMargin = true;
                menu.ImageScalingSize = ui.R(0,0,21,19).Size;
            }
            hover = new SnapHover(menu, false, delegate {
                if (hot != null && hot.Owner == menu) menu.Invalidate(hot.Bounds);
            });
            menu.Closed += delegate { hot = null; hover.Reset(); };
            menu.Disposed += delegate { ui.Dispose(); };
            menu.ItemAdded += delegate(object sender, ToolStripItemEventArgs e) { Prepare(e.Item); };
            foreach (ToolStripItem item in menu.Items) Prepare(item);
            menu.SizeChanged += delegate {
                if (menu.Width < ui.P(24) || menu.Height < ui.P(24) || menu.Disposing) return;
                using (var outline = Round(new Rectangle(0,0,menu.Width,menu.Height), ui.P(11)))
                    menu.Region = new Region(outline);
            };
        }

        // Recompute when settings change, including when a long binding is removed.
        internal static void FitShortcuts(ContextMenuStrip menu)
        {
            var style = menu.Renderer as LightMenu;
            if (style == null || !style.symbols) return;
            int width = style.ui.P(274);
            foreach (ToolStripItem row in menu.Items) {
                var item = row as ToolStripMenuItem;
                if (item == null || String.IsNullOrEmpty(item.ShortcutKeyDisplayString)) continue;
                int labels = TextRenderer.MeasureText(item.Text, item.Font).Width +
                    TextRenderer.MeasureText(item.ShortcutKeyDisplayString, item.Font).Width;
                // Icon column, space between the labels, right inset.
                width = Math.Max(width, labels + style.ui.P(41+18+18));
            }
            menu.SuspendLayout();
            try {
                menu.MinimumSize = new Size(width,0);
                foreach (ToolStripItem row in menu.Items)
                    if (row is ToolStripMenuItem) row.Width = width;
            } finally { menu.ResumeLayout(true); }
        }

        void Prepare(ToolStripItem row)
        {
            var item = row as ToolStripMenuItem;
            if (item == null) return;
            int y = ui.P(item.Image != null ? 3 : symbols ? 7 : 5);
            item.Padding = new Padding(ui.P(7), y, ui.P(10), y);
            if (symbols) {
                item.AutoSize = false;
                item.Size = ui.R(0,0,274,37).Size;
            }
            item.MouseEnter += delegate {
                if (!item.Enabled) return;
                hot = item;
                hover.Reset();
                hover.Set(true);
            };
            item.MouseLeave += delegate {
                if (hot == item) { hot = null; hover.Reset(); }
            };
        }

        static GraphicsPath Round(Rectangle r, int radius)
        {
            int d = Math.Max(1, Math.Min(2*radius, Math.Min(r.Width,r.Height)));
            var path = new GraphicsPath();
            path.AddArc(r.Left, r.Top, d,d,180,90);
            path.AddArc(r.Right-d, r.Top,d,d,270,90);
            path.AddArc(r.Right-d,r.Bottom-d,d,d,0,90);
            path.AddArc(r.Left,r.Bottom-d,d,d,90,90);
            path.CloseFigure();
            return path;
        }
        protected override void OnRenderToolStripBackground(ToolStripRenderEventArgs e)
        {
            e.Graphics.FillRectangle(Brushes.White, e.AffectedBounds);
        }
        protected override void OnRenderImageMargin(ToolStripRenderEventArgs e) { }
        protected override void OnRenderToolStripBorder(ToolStripRenderEventArgs e)
        {
            var g = e.Graphics;
            var old = g.SmoothingMode;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            using (var path = Round(new Rectangle(0,0,e.ToolStrip.Width-1,e.ToolStrip.Height-1),ui.P(11)))
            using (var pen = new Pen(SnapUi.Line, Math.Max(1,ui.Scale))) g.DrawPath(pen,path);
            g.SmoothingMode = old;
        }
        protected override void OnRenderSeparator(ToolStripSeparatorRenderEventArgs e)
        {
            int x = ui.P(13), y = e.Item.Height/2;
            using (var p = new Pen(SnapUi.Line)) e.Graphics.DrawLine(p,x,y,Math.Min(e.Item.Width,e.ToolStrip.ClientSize.Width)-x,y);
        }
        static bool Chosen(ToolStripItem item)
        {
            var mi = item as ToolStripMenuItem;
            return mi != null && (mi.Checked || (mi.Image != null && mi.Text.EndsWith("✓",StringComparison.Ordinal)));
        }
        protected override void OnRenderMenuItemBackground(ToolStripItemRenderEventArgs e)
        {
            var item = e.Item;
            bool selected = item.Enabled && item.Selected;
            bool chosen = Chosen(item);
            float progress = hot == item ? hover.Value : 1f;
            var g = e.Graphics;
            var save = g.Save();
            g.SmoothingMode = SmoothingMode.AntiAlias;
            if (chosen || selected) {
                int width = Math.Min(item.Width, e.ToolStrip.ClientSize.Width);
                var box = new Rectangle(ui.P(5),1,width-2*ui.P(5),item.Height-2);
                var fill = chosen || item.Pressed ? SnapUi.Mint :
                    SnapUi.Mix(Color.White,SnapUi.Hover,.45f+.55f*progress);
                ui.Box(g,box,7,fill,Color.Empty);
                if (selected) {
                    int h = Math.Max(4,(int)(box.Height*(.28+.30*progress)));
                    ui.Box(g,new Rectangle(box.X,(item.Height-h)/2,Math.Max(3,ui.P(3)),h),1.5f,SnapUi.Accent,Color.Empty);
                }
            }
            if (symbols && !chosen) Glyph(g,item,selected);
            g.Restore(save);
        }
        protected override void OnRenderItemCheck(ToolStripItemImageRenderEventArgs e)
        {
            var box = e.ImageRectangle;
            var g = e.Graphics;
            var old = g.SmoothingMode;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            float x = symbols ? ui.P(20) : box.X+box.Width*.5f, y=e.Item.Height*.5f, s=ui.Scale;
            using (var p = new Pen(SnapUi.Primary,2*s) { StartCap=LineCap.Round,EndCap=LineCap.Round })
                g.DrawLines(p,new[]{new PointF(x-5*s,y),new PointF(x-1.5f*s,y+3.5f*s),new PointF(x+5*s,y-4*s)});
            g.SmoothingMode = old;
        }
        protected override void OnRenderItemText(ToolStripItemTextRenderEventArgs e)
        {
            var r = e.TextRectangle;
            r.Y = (e.Item.Height-r.Height)/2;
            // ToolStripMenuItem includes its own horizontal padding in Width.
            // Base both columns on the actual popup client area, also at high DPI.
            if (symbols && e.Item is ToolStripMenuItem) {
                r.X = ui.P(41);
                r.Width = Math.Max(1,Math.Min(e.Item.Width,e.ToolStrip.ClientSize.Width)-r.X-ui.P(18));
            }
            e.TextRectangle = r;
            e.TextColor = !e.Item.Enabled ? Color.FromArgb(143,155,172) :
                e.Item.Selected || Chosen(e.Item) ? SnapUi.Dark :
                (e.TextFormat & TextFormatFlags.Right) != 0 ? SnapUi.Muted : SnapUi.Ink;
            base.OnRenderItemText(e);
        }

        // Text can change while a countdown is in progress. Drawing directly
        // avoids allocating or retaining bitmaps as the pin menu is repopulated.
        void Glyph(Graphics g, ToolStripItem item, bool selected)
        {
            string key;
            switch (item.Text) {
                case "截图": key="snap";break;
                case "历史截图":key="history";break;
                case "使用说明":key="help";break;
                case "图片功能":case "编辑图片":key="picture";break;
                case "运行日志":key="info";break;
                case "复制原文":case "复制原图":key="copy";break;
                case "另存为…":key="save";break;
                case "恢复原始大小":key="fit";break;
                case "设置":key="settings";break;
                case "退出AmbAI 截图":key="power";break;
                case "直接加字":key="type";break;
                case "划选文字和标记":key="snap";break;
                case "关闭全部钉图":case "关闭这张钉图":key="close";break;
                case "上一页":key="prev";break;
                case "下一页":key="next";break;
                case "按住 Ctrl 拖出图片":case "把这里设为重叠位置":key="move";break;
                case "撤销钉图标记":key="undo";break;
                default:key=item.Text.Contains("延时截图")?"timer":"pin";break;
            }
            var color = !item.Enabled ? Color.FromArgb(153,164,182) : selected ? SnapUi.Primary : SnapUi.Muted;
            float cx=ui.P(20), cy=item.Height*.5f;
            var before = g.Save();
            g.TranslateTransform(cx,cy);
            g.ScaleTransform(ui.Scale,ui.Scale);
            using (var pen = new Pen(color,1.55f) { StartCap=LineCap.Round, EndCap=LineCap.Round,LineJoin=LineJoin.Round }) {
                switch(key) {
                    case "power": g.DrawArc(pen,-6,-6,12,12,-51,282);g.DrawLine(pen,0,-7,0,0);break;
                    case "settings":
                        g.DrawEllipse(pen,-5.5f,-5.5f,11,11);g.DrawEllipse(pen,-2,-2,4,4);
                        for(int n=0;n<8;n++){g.DrawLine(pen,0,-7,0,-5.6f);g.RotateTransform(45);}
                        break;
                    case "close":g.DrawLine(pen,-5,-5,5,5);g.DrawLine(pen,-5,5,5,-5);break;
                    case "type":g.DrawLine(pen,-6,-6,6,-6);g.DrawLine(pen,0,-6,0,6);g.DrawLine(pen,-3,6,3,6);break;
                    case "undo":g.DrawArc(pen,-7,-3,13,11,270,122);g.DrawLine(pen,-7,-3,0,-3);goto case "prev";
                    case "next":g.RotateTransform(180);goto case "prev";
                    case "prev":
                        int dx=key=="undo"?-4:0,dy=key=="undo"?-3:0;
                        g.DrawLines(pen,new[]{new Point(dx+2,dy-4),new Point(dx-2,dy),new Point(dx+2,dy+4)});break;
                    case "move":
                        for(int n=0;n<4;n++){
                            g.DrawLine(pen,0,0,0,-7);g.DrawLine(pen,0,-7,2,-5);g.DrawLine(pen,0,-7,-2,-5);g.RotateTransform(90);
                        }break;
                    default:
                        g.Restore(before);
                        ui.Glyph(g,key,color,cx,cy,17);break;
                }
            }
        }
    }
}
