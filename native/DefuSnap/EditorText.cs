using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Text;
using System.Windows.Forms;

namespace DefuSnap
{
    internal sealed partial class EditorForm
    {
        // Captions stay editable until export. Value types keep previous looks in undo snapshots.
        struct TextLook
        {
            public string Family;
            public int Pixels;
            public FontStyle Style;
            public Color Color,Fill,Outline;
        }
        sealed class CaptionBox : TextBox
        {
            public bool Composing { get; private set; }
            protected override void WndProc(ref Message m)
            {
                if (m.Msg==0x010D) Composing=true;       // WM_IME_STARTCOMPOSITION
                base.WndProc(ref m);
                if (m.Msg==0x010E) Composing=false;
            }
        }
        const int MinTextPx=6,MaxTextPx=512;
        TextLook textLook;
        PointF inputAnchor;
        int editing=-1;
        bool TextSelected { get { return active>=0 && decals[active].IsText; } }
        bool CanSelectObject { get { return mode==Mode.Select || mode==Mode.Sticker || mode==Mode.Text || mode==Mode.Number || (active>=0 && decals[active].IsMark); } }

        static Font CaptionFont(TextLook look,float px)
        {
            try { return new Font(look.Family,px,look.Style,GraphicsUnit.Pixel); }
            catch (ArgumentException) { return new Font("Microsoft YaHei UI",px,look.Style,GraphicsUnit.Pixel); }
        }
        static StringFormat CaptionFormat()
        {
            StringFormat fmt=new StringFormat(StringFormat.GenericTypographic);
            fmt.FormatFlags|=StringFormatFlags.NoWrap|StringFormatFlags.MeasureTrailingSpaces;
            return fmt;
        }
        static int Inset(TextLook look) { return Math.Max(3,(int)Math.Round(look.Pixels*.20)); }
        void MeasureCaption(ref Decal d)
        {
            using (Font f=CaptionFont(d.Look,d.Look.Pixels))
            using (StringFormat fmt=CaptionFormat())
            using (Graphics g=Graphics.FromImage(source))
            {
                g.TextRenderingHint=TextRenderingHint.AntiAlias;
                SizeF size=g.MeasureString(d.Caption,f,PointF.Empty,fmt);
                int margin=2*Inset(d.Look);
                d.Extent=new SizeF((float)Math.Ceiling(size.Width)+margin,(float)Math.Ceiling(size.Height)+margin);
                d.Size=Math.Max(d.Width,d.Height);
            }
        }
        static void DrawCaption(Graphics g,Decal d)
        {
            float x=-d.Width/2, y=-d.Height/2, padding=Inset(d.Look);
            if (d.Look.Fill.A!=0)
                FillRound(g,new RectangleF(x,y,d.Width,d.Height),padding,d.Look.Fill);
            using (Font font=CaptionFont(d.Look,d.Look.Pixels))
            using (Brush brush=new SolidBrush(d.Look.Color))
            using (StringFormat fmt=CaptionFormat())
            {
                g.TextRenderingHint=TextRenderingHint.AntiAlias;
                PointF location=new PointF(x+padding,y+padding);
                if(d.Look.Outline.A!=0){
                    using(var outline=new GraphicsPath())
                    using(var pen=new Pen(d.Look.Outline,Math.Max(1,d.Look.Pixels*.125f)){LineJoin=LineJoin.Round}){
                        outline.AddString(d.Caption,font.FontFamily,(int)font.Style,d.Look.Pixels,location,fmt);
                        g.DrawPath(pen,outline);g.FillPath(brush,outline);
                    }
                }else g.DrawString(d.Caption,font,brush,location,fmt);
            }
        }
        void ScaleCaption(ref Decal d,float ratio)
        {
            d.Look.Pixels=Bound((int)Math.Round(d.Look.Pixels*ratio),MinTextPx,MaxTextPx);
            textLook=d.Look;
            MeasureCaption(ref d);
        }
        void SetLook(TextLook next)
        {
            next.Pixels=Bound(next.Pixels,MinTextPx,MaxTextPx);
            if (TextSelected && !decals[active].Look.Equals(next)) {
                Decal d=decals[active]; d.Look=next;
                MeasureCaption(ref d);
                Remember(new Change { Overlay=Snapshot() });
                decals[active]=d;
            }
            textLook=next;
            LayoutTools(); RefreshHover(); Invalidate();
        }
        void StartText()
        {
            active=-1;
            inputAnchor=start;
            OpenInput("");
        }
        void EditCaption()
        {
            if (!TextSelected || input!=null) return;
            editing=active;
            Decal d=decals[active];
            textLook=d.Look;
            inputAnchor=new PointF(d.X-d.Width/2,d.Y-d.Height/2);
            OpenInput(d.Caption);
        }
        void OpenInput(string value)
        {
            int px=Bound((int)Math.Round(textLook.Pixels*scale),Math.Max(13,U(13)),Math.Max(48,U(54)));
            Color fill=textLook.Fill;
            if (fill.A==0 || Math.Abs(fill.GetBrightness()-textLook.Color.GetBrightness())<.30f)
                fill=textLook.Color.GetBrightness()>.57f?dark:Color.White;
            input=new CaptionBox { BackColor=fill, ForeColor=textLook.Color, BorderStyle=BorderStyle.FixedSingle,
                Font=CaptionFont(textLook,px), Multiline=true, WordWrap=false, AcceptsReturn=true, Text=value,
                MaxLength=8192, AccessibleName="编辑文字" };
            input.TextChanged+=delegate { SizeInput(); };
            if(!panoramic)input.MouseMove+=delegate(object sender,MouseEventArgs e){
                mouse=PointToClient(((Control)sender).PointToScreen(e.Location));
                RefreshPointer();
            };
            input.MouseWheel+=delegate(object sender,MouseEventArgs e){
                if(WheelLayer(e) && e is HandledMouseEventArgs)((HandledMouseEventArgs)e).Handled=true;
            };
            input.KeyDown+=delegate(object sender,KeyEventArgs e) {
                if (e.KeyCode==Keys.Enter && !e.Shift && !input.Composing) {
                    e.Handled=true; e.SuppressKeyPress=true;
                    EndText(true);
                }
            };
            Controls.Add(input);
            SizeInput(); input.Focus(); input.Select(input.TextLength,0);
            tipTimer.Stop(); tip=null;
            Invalidate();
        }
        void SizeInput()
        {
            if (input==null) return;
            Size s=TextRenderer.MeasureText(input.Text+"　",input.Font,Size.Empty,TextFormatFlags.NoPadding|TextFormatFlags.NoPrefix);
            int x=(int)Math.Round(origin.X+inputAnchor.X*scale);
            int y=(int)Math.Round(origin.Y+inputAnchor.Y*scale);
            int width=Bound(s.Width+U(18),U(164),monitor.Width-U(18));
            int height=Bound(s.Height+U(12),input.Font.Height+10,monitor.Height-U(62));
            input.Bounds=new Rectangle(Bound(x,monitor.Left+4,monitor.Right-width-4),
                                       Bound(y,monitor.Top+4,monitor.Bottom-height-4),width,height);
            Invalidate();
        }
        void EndText(bool apply)
        {
            CaptionBox done=input; input=null;
            string value=done.Text;
            int index=editing; editing=-1;
            Controls.Remove(done); done.Font.Dispose(); done.Dispose();
            Focus();
            if (apply && !String.IsNullOrWhiteSpace(value) && (index<0 || decals[index].Caption!=value || !decals[index].Look.Equals(textLook)))
            {
                Decal d=index<0?new Decal():decals[index];
                d.Caption=value; d.Look=textLook;
                MeasureCaption(ref d);
                List<Decal> prev=Snapshot();
                if (index<0) {
                    d.X=Math.Min(inputAnchor.X,Math.Max(selection.Left,selection.Right-d.Width))+d.Width/2;
                    d.Y=Math.Min(inputAnchor.Y,Math.Max(selection.Top,selection.Bottom-d.Height))+d.Height/2;
                    active=decals.Count;
                    decals.Add(d);
                } else decals[index]=d;
                Remember(new Change { Overlay=prev });
            }
            LayoutTools(); RefreshHover(); Invalidate();
        }
    }
}
