using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Windows.Forms;

namespace DefuSnap
{
    internal sealed partial class EditorForm
    {
        int stroke=4,lensZoom=1,lensShape=1;
        int numberNext=1,numberSize=42,numberFormat;
        static readonly string[] numberStyles={"实心圆","圆圈","(1)","a b c","A B C","1 2 3"};
        static readonly float[] lensLevels={1.5f,2,3,4,6,8};
        readonly List<Point> bends=new List<Point>();
        Color preferredInk=palette[0],preferredText,preferredFill,preferredOutline;
        int preferredStroke=4;
        string drawingPath;
        readonly Dictionary<string,int> toolDefaults=new Dictionary<string,int>();
        string sampleTool;
        bool PickingColor { get{return sampleTool!=null;} }
        bool ExtraHover { get{return PickingColor || mode==Mode.Eraser || (mode==Mode.Number && MarkSelected) || bends.Count>0;} }
        bool MarkSelected { get{return active>=0 && decals[active].IsMark;} }

        static string DrawingFile(){
            return Path.Combine(Program.DataFolder,"drawing.ini");
        }
        void LoadDrawingStyle(string path=null)
        {
            drawingPath=path??DrawingFile();
            toolDefaults.Clear();
            preferredInk=ink;preferredText=textLook.Color;preferredStroke=stroke;
            preferredFill=textLook.Fill;preferredOutline=textLook.Outline;
            numberSize=Math.Max(32,U(42));
            arrowStyle=preferredArrow=0;
            try{
                if(!File.Exists(drawingPath))return;
                string[] values=File.ReadAllLines(drawingPath);
                if(values.Length<5)return;
                int n;
                if(int.TryParse(values[0],out n))stroke=preferredStroke=Bound(n,1,32);
                if(int.TryParse(values[1],out n))ink=preferredInk=Color.FromArgb(n);
                if(int.TryParse(values[2],out n))textLook.Color=preferredText=Color.FromArgb(n);
                if(int.TryParse(values[3],out n))textLook.Fill=preferredFill=Color.FromArgb(n);
                if(int.TryParse(values[4],out n))textLook.Outline=preferredOutline=Color.FromArgb(n);
                if(values.Length>5 && int.TryParse(values[5],out n) && n>=0 && n<arrowNames.Length)
                    arrowStyle=preferredArrow=n;
                for(int i=6;i<values.Length;i++){
                    int split=values[i].IndexOf('='),value;
                    if(split>0 && int.TryParse(values[i].Substring(split+1),out value))
                        toolDefaults[values[i].Substring(0,split)]=value;
                }
            }catch(IOException){}catch(UnauthorizedAccessException){}
        }
        // Lines 1–6 retain the legacy pen, text and arrow settings. Patch only
        // the edited field: another editor opened from history may have saved
        // a different tool while this one was open.
        void StoreDrawingStyle(string path=null,int header=-1,string key=null)
        {
            string name=path??drawingPath;
            if(name==null)return;
            try{
                Directory.CreateDirectory(Path.GetDirectoryName(name));
                var defaults=new[]{
                    preferredStroke.ToString(),preferredInk.ToArgb().ToString(),preferredText.ToArgb().ToString(),
                    preferredFill.ToArgb().ToString(),preferredOutline.ToArgb().ToString(),preferredArrow.ToString()};
                var lines=File.Exists(name)?new List<string>(File.ReadAllLines(name)):new List<string>();
                while(lines.Count<defaults.Length)lines.Add(defaults[lines.Count]);
                for(int i=0;i<defaults.Length;i++){
                    int n;
                    if(i==header || !int.TryParse(lines[i],out n))lines[i]=defaults[i];
                }
                if(key!=null){
                    string prefix=key+"=";
                    lines.RemoveAll(line=>line.StartsWith(prefix,StringComparison.Ordinal));
                    lines.Add(prefix+toolDefaults[key]);
                }
                File.WriteAllLines(name+".new",lines);
                if(File.Exists(name))File.Replace(name+".new",name,null);
                else File.Move(name+".new",name);
            }catch(IOException){AppLog.Write("保存标注偏好失败");}catch(UnauthorizedAccessException){AppLog.Write("无法写入标注偏好");}
        }
        void SaveToolValue(string field,int value)
        {
            string key=mode+"."+field;
            toolDefaults[key]=value;
            StoreDrawingStyle(key:key);
        }
        void SaveToolSize(){SaveToolValue("Size",mode==Mode.Mask?brushes[diameter]:SliderValue);}
        void RestoreToolStyle(Mode tool)
        {
            if(tool==Mode.Text){
                textLook.Color=preferredText;textLook.Fill=preferredFill;textLook.Outline=preferredOutline;
                return;
            }
            int color,size;
            ink=toolDefaults.TryGetValue(tool+".Ink",out color)?Color.FromArgb(color):preferredInk;
            toolDefaults.TryGetValue(tool+".Size",out size);
            if(tool==Mode.Number)numberSize=size>=14 && size<=240?size:Math.Max(32,U(42));
            else if(tool==Mode.Eraser)eraseSize=size>=4 && size<=180?size:32;
            else if(tool==Mode.Mask){int index=Array.IndexOf(brushes,size);diameter=index<0?1:index;}
            else stroke=size>=1 && size<=32?size:preferredStroke;
            if(tool==Mode.Arrow)arrowStyle=preferredArrow;
        }
        void BeginSample(string kind)
        {
            sampleTool=kind;tipTimer.Stop();tip=null;Invalidate();RefreshHover();
        }
        Color SampleColor(Point p)
        {
            Point a=Local(p);
            if(!whole.Contains(a) || !canvas.Contains(p))return Color.Empty;
            var original=source.GetPixel(a.X,a.Y);
            if(decals.Count==0 || !selection.Contains(a))return Color.FromArgb(255,original);
            using(var pixel=new Bitmap(1,1)){
                using(var g=Graphics.FromImage(pixel)){
                    g.Clear(original);g.TranslateTransform(-a.X,-a.Y);
                    foreach(var item in decals)if(PlacedBounds(item).Contains(a))RenderLayer(g,item);
                }
                return Color.FromArgb(255,pixel.GetPixel(0,0));
            }
        }
        void PreviewSample(Graphics g)
        {
            Color c=SampleColor(mouse);
            string hex=c.IsEmpty?"图像以外":String.Format("#{0:X2}{1:X2}{2:X2}",c.R,c.G,c.B);
            int w=U(196),h=U(66),x=mouse.X+U(24),y=mouse.Y+U(24);
            var bounds=PointerMonitor();
            if(x+w>bounds.Right)x=mouse.X-w-U(18);
            if(y+h>bounds.Bottom)y=mouse.Y-h-U(18);
            x=Bound(x,bounds.X,bounds.Right-w);y=PreviewTop(bounds,x,y,w,h,0);
            var preview=new Rectangle(x,y,w,h);
            pointerObstacles.Add(preview);
            FillRound(g,preview,U(9),dark);
            FillRound(g,new Rectangle(x+U(10),y+U(10),U(46),U(46)),U(6),Color.White);
            FillRound(g,new Rectangle(x+U(12),y+U(12),U(42),U(42)),U(5),c);
            Label(g,hex,new Rectangle(x+U(62),y+U(6),U(126),U(27)),Color.White,16,true);
            Label(g,"点击取色 · Esc 取消",new Rectangle(x+U(60),y+U(32),U(130),U(26)),Color.White,12);
        }
        void ApplySample(string key,Color color)
        {
            if(key.StartsWith("txt")){
                TextLook next=textLook;
                if(key=="txtInk")next.Color=preferredText=color;
                if(key=="txtFill")next.Fill=preferredFill=color;
                if(key=="txtOutline")next.Outline=preferredOutline=color;
                SetLook(next);
                StoreDrawingStyle(header:key=="txtInk"?2:key=="txtFill"?3:4);
            }else{
                ink=color;
                SaveToolValue("Ink",color.ToArgb());
                if(MarkSelected) {
                    Decal d=decals[active];d.Tint=ink;ModifyMark(d);
                }
            }
            LayoutTools();RefreshHover();Invalidate();
        }
        void LoadMarkStyle(Decal d)
        {
            ink=d.Tint;
            if(d.Kind==Mode.Mask){style=d.Style;shape=d.Shape;diameter=Math.Max(0,Array.IndexOf(brushes,d.Line));}
            else if(d.Kind==Mode.Number){numberSize=Bound((int)Math.Round(d.Size),14,240);numberFormat=d.Style;}
            else if(d.Kind==Mode.Lens){lensShape=d.Shape;lensZoom=d.Value;stroke=d.Line;}
            else if(d.Kind==Mode.Arrow){arrowStyle=ArrowStyle(d);stroke=d.Line;}
            else stroke=d.Line;
        }
        void ModifyMark(Decal d)
        {
            if(!MarkSelected || decals[active].Equals(d))return;
            List<Decal> previous=Snapshot();
            decals[active]=d;
            Remember(new Change{Overlay=previous});
        }
        bool ExtraPointerDown(MouseEventArgs e)
        {
            if(drag!=Drag.None || input!=null)return false;
            if(PickingColor){
                string tool=sampleTool;
                if(e.Button==MouseButtons.Right){sampleTool=null;Invalidate();RefreshHover();return true;}
                Color col=SampleColor(mouse);
                if(!col.IsEmpty && e.Button==MouseButtons.Left){sampleTool=null;ApplySample(tool,col);}
                return true;
            }
            if(e.Button==MouseButtons.Right && bends.Count>0){CommitPolyline();LayoutTools();Invalidate();return true;}
            if(e.Button==MouseButtons.Left && mode==Mode.Number && MarkSelected && canvas.Contains(mouse) && !OverTool(mouse)){
                for(int i=0;i<2;i++)if(StepBox(decals[active],i).Contains(mouse)){
                    StepNumber(i==0?1:-1);return true;
                }
            }
            return false;
        }
        bool ExtraMarkDown(MouseEventArgs e)
        {
            // Inspecting an existing mark changes its controls, not the next mark.
            RestoreToolStyle(mode);
            if(mode==Mode.Number){
                Decal d=NewVector(new[]{start});
                d=ClampDecal(d);
                var prev=Snapshot();decals.Add(d);active=decals.Count-1;
                Remember(new Change{Overlay=prev});
                numberNext=Bound(numberNext+1,1,9999);
                AppLog.Write("添加序号");LayoutTools();Invalidate();return true;
            }
            if(mode==Mode.Polyline){
                active=-1;
                if(bends.Count==0 || bends[bends.Count-1]!=start)bends.Add(start);
                if(e.Clicks>=2)CommitPolyline();
                LayoutTools();Invalidate();return true;
            }
            return false;
        }
        bool ExtraShortcut(Keys key)
        {
            if(PickingColor){
                if(key==Keys.Escape){sampleTool=null;RefreshHover();Invalidate();}
                return true;
            }
            if(selection.IsEmpty)return false;
            if(key==(Keys.Control|Keys.Delete)){ClearAllMarks();return true;}
            if(bends.Count>0){
                if(key==Keys.Escape)bends.Clear();
                else if(key==Keys.Enter)CommitPolyline();
                else if(key==Keys.Back || key==(Keys.Control|Keys.Z))bends.RemoveAt(bends.Count-1);
                else return false;
                LayoutTools();Invalidate();return true;
            }
            if(key==Keys.J)Choose(Mode.Number);
            else if(key==Keys.X)Choose(Mode.Eraser);
            else if(key==Keys.B)Choose(Mode.Polyline);
            else if(key==Keys.G)Choose(Mode.Lens);
            else return false;
            return true;
        }
        void CommitPolyline()
        {
            if(bends.Count>=2 && mode==Mode.Polyline)CommitVector(bends.ToArray());
            bends.Clear();
        }
        void PaintBends(Graphics g)
        {
            var pts=new List<Point>(bends);
            if(!OverTool(mouse))pts.Add(Clamp(Local(mouse),selection));
            if(pts.Count>1)RenderLayer(g,NewVector(pts.ToArray()));
            float radius=Math.Max(3,U(4))/scale;
            foreach(var pt in bends){
                g.FillEllipse(Brushes.White,pt.X-radius,pt.Y-radius,2*radius,2*radius);
                using(var p=new Pen(ink,Math.Max(1,U(2))/scale))g.DrawEllipse(p,pt.X-radius,pt.Y-radius,2*radius,2*radius);
            }
        }
        static string SequenceText(int n,int format)
        {
            if(format==2)return "("+n+")";
            if(format==3 || format==4){
                string label="";
                for(int value=n;value>0;value/=26){value--;label=(char)((format==3?'a':'A')+value%26)+label;}
                return label;
            }
            return n.ToString();
        }
        static void PaintNumber(Graphics g,Decal d)
        {
            float r=d.Size*.5f;
            Color color=d.Tint;
            string value=SequenceText(d.Value,d.Style);
            if(d.Style==0) {
                using(var b=new SolidBrush(color))g.FillEllipse(b,-r,-r,d.Size,d.Size);
                color=(color.R*299+color.G*587+color.B*114)>163000 ? annotationInk:Color.White;
            }else if(d.Style==1){
                float w=Math.Max(1,d.Size*.055f);
                using(var p=new Pen(color,w))g.DrawEllipse(p,-r+w/2,-r+w/2,d.Size-w,d.Size-w);
            }
            using(var b=new SolidBrush(color))
            using(var font=new Font("Segoe UI",d.Size*(value.Length>2?1.22f/value.Length:.66f),FontStyle.Bold,GraphicsUnit.Pixel))
            using(var fmt=new StringFormat(StringFormat.GenericTypographic){Alignment=StringAlignment.Center,LineAlignment=StringAlignment.Center}){
                g.TextRenderingHint=System.Drawing.Text.TextRenderingHint.AntiAlias;
                g.DrawString(value,font,b,new PointF(0,-d.Size*.025f),fmt);
            }
        }
        Rectangle StepBox(Decal d,int i)
        {
            var c=DecalCenter(d);
            int side=U(22), x=(int)Math.Round(c.X-d.Width*scale*.5f)-U(34);
            if(x<0)x=(int)(c.X+d.Width*scale*.5f)+U(11);
            return new Rectangle(x,(int)c.Y+(i==0?-side-U(2):U(2)),side,side);
        }
        void PaintNumberSteps(Graphics g,Decal d)
        {
            for(int i=0;i<2;i++){
                var bounds=StepBox(d,i);
                FillRound(g,bounds,U(6),bounds.Contains(mouse)?sea:SnapUi.Primary);
                Label(g,i==0?"+":"−",bounds,Color.White,16,true);
            }
        }
        void StepNumber(int delta)
        {
            if(MarkSelected){
                var d=decals[active];d.Value=Bound(d.Value+delta,1,9999);
                ModifyMark(d);numberNext=Bound(d.Value+1,1,9999);
            }else numberNext=Bound(numberNext+delta,1,9999);
            LayoutTools();Invalidate();
        }
    }
}
