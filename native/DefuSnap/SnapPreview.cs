using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Windows.Forms;
using System.Threading.Tasks;

namespace DefuSnap
{
    internal sealed class SnapPreview : Control
    {
        readonly SnapUi u;
        readonly bool alpha;
        readonly PreviewTrace trace;
        public string Message = "正在打开…";
        Bitmap bitmap;
        float zoom, panX, panY;
        Point last;
        public event Action ZoomChanged;
        public SnapPreview(SnapUi ui, bool transparent, string module="历史预览")
        {
            trace=new PreviewTrace(this,module);
            u = ui; alpha = transparent; DoubleBuffered = true; ResizeRedraw = true;
            BackColor = SnapUi.Background;
            TabStop = false;
        }
        public void Set(Bitmap b, string message)
        {
            if(bitmap!=b)trace.Cancel();
            bitmap = b; Message = message; Fit();
            if(b!=null)trace.Expect();
        }
        float Ratio { get { return bitmap == null ? 1f : Math.Min((Width - 12f) / bitmap.Width, (Height - 12f) / bitmap.Height); } }
        public void Fit()
        {
            panX = panY = 0; zoom = Math.Min(1f, Ratio); UpdateView();
        }
        public string Percentage { get { return String.Format("{0:0.#}%", zoom * 100f); } }
        public void Zoom(float factor) { Zoom(factor,new Point(Width/2,Height/2)); }
        public void Zoom(float factor, Point center)
        {
            if (bitmap == null || alpha) return;
            float next = factor == 0 ? 1f : Math.Max(Math.Min(.04f, Ratio), Math.Min(8f, zoom * factor));
            float fx = center.X - Width / 2f, fy = center.Y - Height / 2f;
            panX = fx + (panX - fx) * next / zoom;
            panY = fy + (panY - fy) * next / zoom;
            zoom = next; UpdateView();
        }
        void UpdateView()
        {
            if (bitmap != null)
            {
                float mx = Math.Max(0f, (bitmap.Width * zoom - Width) / 2f);
                float my = Math.Max(0f, (bitmap.Height * zoom - Height) / 2f);
                panX = Math.Max(-mx, Math.Min(mx, panX)); panY = Math.Max(-my, Math.Min(my, panY));
                Cursor = mx > 0 || my > 0 ? Cursors.Hand : Cursors.Default;
            }
            Invalidate(); if (ZoomChanged != null) ZoomChanged();
        }
        protected override void OnMouseDown(MouseEventArgs e)
        {
            base.OnMouseDown(e);
            if (e.Button == MouseButtons.Left && !alpha) { Focus(); Capture = true; last = e.Location; }
        }
        protected override void OnMouseMove(MouseEventArgs e)
        {
            base.OnMouseMove(e);
            if (Capture && e.Button == MouseButtons.Left && !alpha)
            {
                panX += e.X - last.X; panY += e.Y - last.Y; last = e.Location; UpdateView();
            }
        }
        protected override void OnMouseUp(MouseEventArgs e) { Capture = false; base.OnMouseUp(e); }
        protected override void OnMouseWheel(MouseEventArgs e) { Zoom(e.Delta > 0 ? 1.25f : .8f, e.Location); }
        protected override void OnDoubleClick(EventArgs e)
        {
            if (zoom == 1) Fit(); else Zoom(0, PointToClient(Cursor.Position));
        }
        protected override void OnPaint(PaintEventArgs e)
        {
            long start=PreviewTrace.Now;
            try {
                PaintContent(e.Graphics);
                if(bitmap!=null)trace.Painted(start,Width,Height);
            }catch{trace.Failed(start);throw;}
        }
        void PaintContent(Graphics g)
        {
            if (alpha)
            {
                int size = u.P(10);
                g.Clear(Color.White);
                using (var b = new SolidBrush(SnapUi.Line))
                    for (int y = 0; y < Height; y += size) for (int x = (y / size % 2) * size; x < Width; x += 2 * size)
                        g.FillRectangle(b,x,y,size,size);
            }
            if (bitmap == null) { u.Text(g, Message, u.Normal, SnapUi.Muted, ClientRectangle, ContentAlignment.MiddleCenter); return; }
            float w = bitmap.Width * zoom, h = bitmap.Height * zoom, x0 = (Width - w) / 2f + panX, y0 = (Height - h) / 2f + panY;
            if (zoom >= 1f)
            {
                g.InterpolationMode = InterpolationMode.NearestNeighbor;
                g.PixelOffsetMode = PixelOffsetMode.Half;
                x0 = (float)Math.Round(x0); y0 = (float)Math.Round(y0);
            }
            else g.InterpolationMode = alpha ? InterpolationMode.HighQualityBicubic : InterpolationMode.Bilinear;
            float sx = Math.Max(0, (float)Math.Floor(-x0 / zoom)), sy = Math.Max(0, (float)Math.Floor(-y0 / zoom));
            float sw = Math.Min(bitmap.Width, (float)Math.Ceiling((Width - x0) / zoom)) - sx;
            float sh = Math.Min(bitmap.Height, (float)Math.Ceiling((Height - y0) / zoom)) - sy;
            g.DrawImage(bitmap, new RectangleF(x0 + sx * zoom, y0 + sy * zoom, sw * zoom, sh * zoom),
                new RectangleF(sx,sy,sw,sh), GraphicsUnit.Pixel);
        }
    }

}
