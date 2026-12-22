using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace DefuSnap
{
    // A transition owns a timer only while its value is changing. All callbacks
    // run on the control's UI thread, including disposal and handle recreation.
    internal sealed class SnapHover
    {
        readonly Control owner;
        readonly Action repaint;
        Timer timer;
        float start, target;
        int started;
        internal float Value { get; private set; }
        [DllImport("user32.dll", EntryPoint="SystemParametersInfoW")]
        static extern bool ReadAnimation(uint action, uint param, out int enabled, uint flags);

        static bool MotionAllowed()
        {
            const uint SPI_GETCLIENTAREAANIMATION = 0x1042;
            int enabled;
            return !SystemInformation.HighContrast && SystemInformation.UIEffectsEnabled &&
                ReadAnimation(SPI_GETCLIENTAREAANIMATION, 0, out enabled, 0) && enabled != 0;
        }
        internal SnapHover(Control owner, bool automatic = true, Action repaint = null)
        {
            this.owner = owner;
            this.repaint = repaint ?? owner.Invalidate;
            if (automatic)
            {
                owner.MouseEnter += delegate { Set(true); };
                owner.MouseLeave += delegate { Set(false); };
            }
            owner.EnabledChanged += delegate { if (!owner.Enabled) Reset(); };
            owner.VisibleChanged += delegate { if (!owner.Visible) Reset(); };
            owner.HandleDestroyed += delegate { Reset(); };
            owner.Disposed += delegate { Reset(); };
        }
        internal void Set(bool active)
        {
            if (owner.IsDisposed || owner.Disposing || !owner.IsHandleCreated) return;
            float next = active && owner.Enabled && owner.Visible ? 1 : 0;
            if (next == target) return;
            target = next;
            start = Value;
            if (start == target || !MotionAllowed())
            {
                Stop();
                Value = target;
                repaint();
                return;
            }
            started = Environment.TickCount;
            if (timer == null)
            {
                timer = new Timer { Interval = 15 };
                timer.Tick += Tick;
                timer.Start();
            }
        }
        void Tick(object sender, EventArgs args)
        {
            if (sender != timer) return;
            if (owner.IsDisposed || owner.Disposing || !owner.IsHandleCreated || !owner.Visible)
            {
                Reset();
                return;
            }
            float t = Math.Min(1f, unchecked((uint)(Environment.TickCount - started)) / 145f);
            float remaining = 1 - t;
            Value = target + (start - target) * remaining * remaining * remaining;
            if (t >= 1) Stop();
            repaint();
        }
        internal void Reset() { Stop(); Value = target = 0; }
        void Stop()
        {
            if (timer == null) return;
            timer.Stop();
            timer.Tick -= Tick;
            timer.Dispose();
            timer = null;
        }
    }

    // Shared drawing primitives. All dimensions passed to the helpers are logical pixels.
    internal sealed class SnapUi : IDisposable
    {
        public static readonly Color Ink = Color.FromArgb(16, 23, 36), Muted = Color.FromArgb(91, 104, 123),
            Accent = Color.FromArgb(8, 124, 255), Dark = Color.FromArgb(0, 90, 186), Mint = Color.FromArgb(220, 236, 255),
            Hover = Color.FromArgb(238, 245, 255), Primary = Color.FromArgb(6, 106, 217),
            Background = Color.FromArgb(245, 248, 252), Line = Color.FromArgb(221, 228, 238), Danger = Color.FromArgb(186, 55, 55);
        public readonly float Scale;
        public readonly Font Title, Strong, Normal, Small, Mid;
        Font keysFont;
        internal Font KeysFont
        {
            get
            {
                if (keysFont == null)
                    keysFont = new Font("Segoe UI Semibold", Math.Max(9, 13 * Scale), FontStyle.Regular, GraphicsUnit.Pixel);
                return keysFont;
            }
        }
        internal static Color Mix(Color from, Color to, float amount)
        {
            if (amount <= 0) return from;
            if (amount >= 1) return to;
            return Color.FromArgb(
                (int)Math.Round(from.A + (to.A - from.A) * amount),
                (int)Math.Round(from.R + (to.R - from.R) * amount),
                (int)Math.Round(from.G + (to.G - from.G) * amount),
                (int)Math.Round(from.B + (to.B - from.B) * amount));
        }
#if TEST_LAYOUT
        internal static float TestScale;
        internal readonly Size TestClientSize;
#endif
        [System.Runtime.InteropServices.DllImport("user32.dll")] static extern IntPtr MonitorFromPoint(Point pt, uint flags);
        [System.Runtime.InteropServices.DllImport("Shcore.dll")] static extern int GetDpiForMonitor(IntPtr h, int t, out uint x, out uint y);
        internal static float MonitorScale(Point point)
        {
            try {
                uint x,y;
                if(GetDpiForMonitor(MonitorFromPoint(point,2),0,out x,out y)==0 && x>0) return x/96f;
            } catch(DllNotFoundException){} catch(EntryPointNotFoundException){}
            using (Graphics g=Graphics.FromHwnd(IntPtr.Zero)) return g.DpiX / 96f;
        }
        public SnapUi(int minW, int minH):this(minW,minH,Screen.FromPoint(Cursor.Position).WorkingArea) {}
        internal SnapUi(int minW, int minH, Rectangle area)
        {
            float scale=MonitorScale(new Point(area.Left+area.Width/2,area.Top+area.Height/2));
            Scale = Math.Max(.65f, Math.Min(scale, Math.Min((area.Width - 30f) / minW, (area.Height - 56f) / minH)));
#if TEST_LAYOUT
            if(TestScale>0)Scale=TestScale;
            TestClientSize=R(0,0,minW,minH).Size;
#endif
            Title = Make(21, true); Strong = Make(14, true); Normal = Make(14, false); Small = Make(12, false); Mid = Make(13, false);
        }
        Font Make(float em, bool bold)
        {
            return new Font("Microsoft YaHei UI", Math.Max(9, em * Scale), bold ? FontStyle.Bold : FontStyle.Regular, GraphicsUnit.Pixel);
        }
        public void Dispose() { Title.Dispose(); Strong.Dispose(); Normal.Dispose(); Small.Dispose(); Mid.Dispose(); if(keysFont!=null)keysFont.Dispose(); }
        public int P(float v) { return (int)Math.Round(v * Scale); }
        public Rectangle R(float x, float y, float w, float h) { return new Rectangle(P(x), P(y), P(w), P(h)); }
        // Keep the native single-line edit for caret, selection and keyboard input.
        internal void FrameInput(TextBox input, Rectangle box)
        {
            Control host = input.Parent;
            input.BorderStyle = BorderStyle.None;
            int pad = P(7);
            input.SetBounds(box.Left + pad, box.Top + (box.Height-input.Height)/2, box.Width - 2*pad, input.Height);
            var hover = new SnapHover(input, true, delegate { host.Invalidate(box); });
            input.GotFocus += delegate { host.Invalidate(box); };
            input.LostFocus += delegate { host.Invalidate(box); };
            host.Paint += delegate(object sender, PaintEventArgs e) {
                if (!e.ClipRectangle.IntersectsWith(box)) return;
                var before = e.Graphics.SmoothingMode;
                e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
                Box(e.Graphics,box,7,input.BackColor,input.Focused?Accent:Mix(Line,Accent,hover.Value));
                e.Graphics.SmoothingMode = before;
            };
        }
        public void Text(Graphics g, string text, Font font, Color ink, Rectangle box, ContentAlignment align = ContentAlignment.MiddleLeft)
        {
            var flags = TextFormatFlags.SingleLine | TextFormatFlags.NoPrefix | TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis | TextFormatFlags.NoPadding | TextFormatFlags.PreserveGraphicsClipping;
            if (align == ContentAlignment.MiddleCenter) flags |= TextFormatFlags.HorizontalCenter;
            if (align == ContentAlignment.MiddleRight) flags |= TextFormatFlags.Right;
            TextRenderer.DrawText(g, text, font, box, ink, flags);
        }
        public void Box(Graphics g, Rectangle bounds, float radius, Color fill, Color border)
        {
            float x = bounds.X + .5f, y = bounds.Y + .5f;
            float w = bounds.Width - 1f, h = bounds.Height - 1f, d = Math.Min(Math.Min(w,h), 2f * radius * Scale);
            if (d <= 0) return;
            using (var path = new GraphicsPath())
            {
                path.AddArc(x, y, d, d, 180, 90);
                path.AddArc(x + w - d, y, d, d, 270, 90);
                path.AddArc(x + w - d, y + h - d, d, d, 0, 90);
                path.AddArc(x, y + h - d, d, d, 90, 90);
                path.CloseFigure();
                using (var b = new SolidBrush(fill)) g.FillPath(b, path);
                if (!border.IsEmpty) using (var p = new Pen(border, Math.Max(1, .8f * Scale))) g.DrawPath(p, path);
            }
        }
        internal void DrawSlider(Graphics g, int width, int y, int x, int pad, float hover, bool focused)
        {
            g.SmoothingMode = SmoothingMode.AntiAlias;
            int radius = Math.Min(P(7),Math.Max(2,pad-1));
            using (var track = new Pen(Line,Math.Max(2,P(4))))
            {
                track.StartCap = track.EndCap = LineCap.Round;
                g.DrawLine(track,pad,y,width-pad,y);
                track.Color = Accent;
                if(x>pad)g.DrawLine(track,pad,y,x,y);
            }
            if(focused || hover>0)
            {
                int halo = radius + P(3);
                using (var brush = new SolidBrush(Color.FromArgb(focused?80:(int)(48*hover),Accent)))
                    g.FillEllipse(brush,x-halo,y-halo,halo*2,halo*2);
            }
            g.FillEllipse(Brushes.White,x-radius,y-radius,2*radius,2*radius);
            using(var pen=new Pen(focused ? Dark : Mix(Accent,Primary,hover),Math.Max(2,P(3))))
                g.DrawEllipse(pen,x-radius,y-radius,2*radius,2*radius);
        }
        public void Glyph(Graphics g, string glyph, Color color, float cx, float cy, float size = 20f)
        {
            var saved = g.Save();
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.TranslateTransform(cx, cy);
            g.ScaleTransform(size * Scale / 24f, size * Scale / 24f);
            using (var p = new Pen(color, 1.85f) { StartCap = LineCap.Round, EndCap = LineCap.Round, LineJoin = LineJoin.Round })
            {
                switch (glyph)
                {
                    case "edit":
                        g.DrawLines(p,new[]{new Point(-9,9),new Point(-8,4),new Point(5,-9),new Point(9,-5),new Point(-4,8),new Point(-9,9)});
                        g.DrawLine(p,2,-6,6,-2);g.DrawLine(p,2,9,9,9);break;
                    case "folder":
                        g.DrawLines(p,new[]{new Point(-10,-7),new Point(-3,-7),new Point(0,-4),new Point(10,-4),new Point(10,8),new Point(-10,8),new Point(-10,-7)});
                        g.DrawLine(p,-10,-1,10,-1);break;
                    case "check":
                        g.DrawLines(p,new[]{new Point(-8,0),new Point(-2,6),new Point(8,-6)});break;
                    case "sliders":
                        for(int row=0;row<3;row++){
                            int y=6*(row-1),x=row==1?4:-4;
                            g.DrawLine(p,-10,y,x-2,y);g.DrawLine(p,x+2,y,10,y);
                            g.DrawEllipse(p,x-2,y-2,4,4);
                        }
                        break;
                    case "mouse":
                        g.DrawArc(p,-7,-10,14,14,180,180);
                        g.DrawArc(p,-7,-4,14,14,0,180);
                        g.DrawLine(p,-7,-3,-7,3);g.DrawLine(p,7,-3,7,3);
                        g.DrawLine(p,0,-6,0,-2);break;
                    case "home":
                        g.DrawLines(p,new[]{new Point(-10,0),new Point(0,-9),new Point(10,0)});
                        g.DrawLines(p,new[]{new Point(-7,-2),new Point(-7,9),new Point(7,9),new Point(7,-2)});break;
                    case "keys":
                        g.DrawRectangle(p,-10,-7,20,14);g.DrawLine(p,-5,3,5,3);
                        for(int i=-6;i<=6;i+=4)g.DrawLine(p,i,-3,i,-2);break;
                    case "pin":
                        g.DrawPolygon(p,new[]{new Point(-5,-9),new Point(5,-9),new Point(5,-3),new Point(9,2),new Point(-9,2),new Point(-5,-3)});
                        g.DrawLine(p,0,2,0,10);break;
                    case "group":
                        g.DrawEllipse(p,-6,-9,7,7);g.DrawArc(p,-10,1,15,14,181,178);
                        g.DrawArc(p,2,-8,6,6,-90,180);g.DrawArc(p,2,1,9,13,273,86);break;
                    case "contact":g.DrawEllipse(p,-4,-9,8,8);g.DrawArc(p,-8,2,16,13,181,178);break;
                    case "snap":
                        g.DrawLines(p, new[] { new Point(-4,-9), new Point(-9,-9), new Point(-9,-4) });
                        g.DrawLines(p, new[] { new Point(4,-9), new Point(9,-9), new Point(9,-4) });
                        g.DrawLines(p, new[] { new Point(-4,9), new Point(-9,9), new Point(-9,4) });
                        g.DrawLines(p, new[] { new Point(4,9), new Point(9,9), new Point(9,4) });
                        g.DrawEllipse(p, -4,-4,8,8);
                        break;
                    case "timer":
                        g.DrawEllipse(p,-8,-7,16,16);
                        g.DrawLine(p,-3,-10,3,-10);g.DrawLine(p,0,-10,0,-7);
                        g.DrawLine(p,0,1,3,-3);g.DrawLine(p,6,-5,8,-7);
                        break;
                    case "history":
                        g.DrawArc(p, -9,-9,18,18,195,304);
                        g.DrawLines(p, new[] { new Point(-10,-7), new Point(-9,-2), new Point(-4,-3) });
                        g.DrawLines(p, new[] { new Point(0,-5), new Point(0,0), new Point(4,2) });
                        break;
                    case "picture":
                        g.DrawRectangle(p,-9,-8,18,16);g.DrawEllipse(p,-5,-5,3,3);
                        g.DrawLines(p,new[]{new Point(-9,6),new Point(-3,0),new Point(0,3),new Point(5,-2),new Point(9,2)});
                        break;
                    case "sticker":
                        g.DrawPolygon(p, new[] { new Point(-8,-8), new Point(8,-8), new Point(8,2), new Point(2,8), new Point(-8,8) });
                        g.DrawLines(p, new[] { new Point(2,8), new Point(2,2), new Point(8,2) });
                        g.DrawLine(p,-3,-3,-2.9f,-3); g.DrawLine(p,3,-3,3.1f,-3);
                        g.DrawArc(p,-3.5f,-4,7,6,65,97);
                        break;
                    case "help":
                        g.DrawEllipse(p, -9,-9,18,18);
                        g.DrawArc(p, -2.6f,-5,5.2f,5,195,255); g.DrawLine(p, 0,0,0,1.3f); g.DrawLine(p,0,5,.1f,5);
                        break;
                    case "minus": g.DrawLine(p, -6,0,6,0); break;
                    case "plus": g.DrawLine(p, -6,0,6,0); g.DrawLine(p, 0,-6,0,6); break;
                    case "copy":
                        g.DrawRectangle(p,-4,-4,12,13); g.DrawLines(p, new[] { new Point(-8,4), new Point(-9,4), new Point(-9,-9), new Point(3,-9), new Point(3,-8) });
                        break;
                    case "save":
                        g.DrawLines(p, new[] { new Point(-9,4), new Point(-9,9), new Point(9,9), new Point(9,4) });
                        g.DrawLine(p,0,-9,0,3); g.DrawLines(p, new[] { new Point(-4,-1), new Point(0,3), new Point(4,-1) });
                        break;
                    case "remove":
                        g.DrawLines(p, new[] { new Point(-7,-5), new Point(-6,9), new Point(6,9), new Point(7,-5) });
                        g.DrawLine(p,-9,-5,9,-5); g.DrawLine(p,-3,-8,3,-8); g.DrawLine(p,-2,-1,-2,5); g.DrawLine(p,2,-1,2,5);
                        break;
                    case "fit":
                        g.DrawRectangle(p,-9,-7,18,14); g.DrawLine(p,-5,0,5,0);
                        g.DrawLines(p, new[] { new Point(-3,-2), new Point(-5,0), new Point(-3,2) });
                        g.DrawLines(p, new[] { new Point(3,-2), new Point(5,0), new Point(3,2) });
                        break;
                    case "info": g.DrawEllipse(p,-9,-9,18,18); g.DrawLine(p,0,0,0,5); g.DrawLine(p,0,-4,.1f,-4); break;
                }
            }
            g.Restore(saved);
        }

        public SnapButton Button(Control host, string text, string symbol, string style, Rectangle bounds, Action clicked)
        {
            var b = new SnapButton(this, text, symbol, style) { Bounds = bounds };
            // Button factory arguments are fixed UI captions or icons. Never log live input values.
            b.Click += delegate {
                AppLog.Write("点击 "+(string.IsNullOrEmpty(text)?symbol:text));
                clicked();
            }; host.Controls.Add(b); return b;
        }
    }

    internal class SnapButton : Button
    {
        protected readonly SnapUi U;
        protected string StyleName;
        readonly string glyph, originalStyle;
        readonly SnapHover hover;
        bool down;
        public SnapButton(SnapUi u, string text, string icon, string style)
        {
            U = u; Text = text; StyleName = style; glyph = icon;
            originalStyle = style == "record" ? "normal" : style;
            hover = new SnapHover(this);
            Font = (style == "primary" || style == "secondary") ? u.Strong : u.Mid;
            Cursor = Cursors.Hand;
            SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
        }
        public void Highlight(bool active)
        {
            string next = active ? "record" : originalStyle;
            if (StyleName == next) return;
            StyleName = next;
            Invalidate();
        }
        protected override void OnMouseLeave(EventArgs e) { base.OnMouseLeave(e); down = false; Invalidate(); }
        protected override void OnMouseDown(MouseEventArgs e) { base.OnMouseDown(e); down = e.Button == MouseButtons.Left; Invalidate(); }
        protected override void OnMouseUp(MouseEventArgs e) { down = false; Invalidate(); base.OnMouseUp(e); }
        protected override void OnMouseCaptureChanged(EventArgs e)
        {
            base.OnMouseCaptureChanged(e);
            if (down && !Capture) { down = false; Invalidate(); }
        }
        protected override void OnGotFocus(EventArgs e) { base.OnGotFocus(e); Invalidate(); }
        protected override void OnLostFocus(EventArgs e) { base.OnLostFocus(e); Invalidate(); }
        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics;
            g.Clear(BackColor);
            g.SmoothingMode = SmoothingMode.AntiAlias;
            bool rail = originalStyle == "nav" || originalStyle == "link";
            bool selected = StyleName == "record";
            bool primary = StyleName == "primary";
            bool danger = StyleName == "danger";
            bool flat = rail || StyleName == "flat" || danger;
            float t = down ? 1 : hover.Value;
            Color fill = flat ? BackColor : Color.White;
            Color line = flat ? Color.Empty : SnapUi.Line;
            Color ink = originalStyle == "link" ? SnapUi.Muted : SnapUi.Ink;
            if (!Enabled)
            {
                fill = SnapUi.Background; line = Color.Empty; ink = Color.FromArgb(139,151,168);
            }
            else if (primary)
            {
                fill = SnapUi.Mix(SnapUi.Primary, down ? Color.FromArgb(0,74,157) : SnapUi.Dark, t);
                line = Color.Empty; ink = Color.White;
            }
            else if (selected)
            {
                fill = SnapUi.Mix(SnapUi.Mint, Color.FromArgb(202,227,255), t);
                line = rail ? Color.Empty : SnapUi.Mix(Color.FromArgb(161,204,255), SnapUi.Accent, t);
                ink = SnapUi.Dark;
            }
            else if (danger)
            {
                fill = SnapUi.Mix(fill, Color.FromArgb(255,237,237), t);
                ink = SnapUi.Danger;
            }
            else
            {
                if (originalStyle == "key") fill = SnapUi.Background;
                fill = SnapUi.Mix(fill, down ? SnapUi.Mint : SnapUi.Hover, t);
                ink = SnapUi.Mix(ink, SnapUi.Dark, t);
                if (!flat) line = SnapUi.Mix(line, SnapUi.Accent, t);
            }
            U.Box(g, ClientRectangle, 8, fill, line);
            if (rail && selected)
            {
                int bar = U.P(20);
                U.Box(g, new Rectangle(0,(Height-bar)/2,U.P(4),bar), 2, SnapUi.Accent, Color.Empty);
            }
            if (Focused && ShowFocusCues)
            {
                int inset = Math.Max(2,U.P(3));
                U.Box(g, Rectangle.Inflate(ClientRectangle,-inset,-inset), 5, Color.Transparent, primary ? Color.White : SnapUi.Dark);
            }
            DrawContent(g, ink, rail, selected);
        }
        protected virtual void DrawContent(Graphics g, Color ink, bool rail, bool selected)
        {
            int iw = String.IsNullOrEmpty(glyph) ? 0 : U.P(Height > U.P(45) ? 20 : 18);
            var caption = rail && selected ? U.Strong : Font;
            int tw = Text.Length == 0 ? 0 : TextRenderer.MeasureText(Text, caption, Size.Empty, TextFormatFlags.NoPadding | TextFormatFlags.NoPrefix).Width;
            int gap = tw > 0 && iw > 0 ? U.P(rail ? 12 : 7) : 0;
            int x = rail ? U.P(15) : Math.Max(0, (Width - iw - gap - tw) / 2);
            if (iw > 0)
            {
                Color icon = rail && !selected ? SnapUi.Mix(SnapUi.Muted, ink, hover.Value) : ink;
                U.Glyph(g, glyph, icon, x + iw * .5f, Height * .5f, iw / U.Scale);
            }
            if (tw > 0)
            {
                int start = iw > 0 ? x + iw + gap : U.P(4);
                U.Text(g, Text, caption, ink, new Rectangle(start,0,iw > 0 ? Width - start : Width - 2*start, Height),
                    iw > 0 ? ContentAlignment.MiddleLeft : ContentAlignment.MiddleCenter);
            }
        }
    }
}
