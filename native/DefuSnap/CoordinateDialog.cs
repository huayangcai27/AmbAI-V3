using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Windows.Forms;

namespace DefuSnap
{
    internal sealed class CoordinateDialog : Form
    {
        readonly SnapUi u;
        readonly Rectangle desktop,initial;
        readonly int corner,footer;
        readonly string hint;
        readonly TextBox x1,y1,x2,y2;
        readonly SnapHover[] hover=new SnapHover[4];
        readonly SnapButton apply;
        string error;
        internal Rectangle Result {get;private set;}

        internal CoordinateDialog(Rectangle desktop,Rectangle initial,int corner)
        {
            this.desktop=desktop;this.initial=initial;this.corner=corner;
            footer=corner==0?184:134;
            u=new SnapUi(436,footer+116);
            Text="坐标截图 · AmbAI 截图";
            StartPosition=FormStartPosition.Manual;
            FormBorderStyle=FormBorderStyle.FixedDialog;
            AutoScaleMode=AutoScaleMode.None;
            MinimizeBox=MaximizeBox=ShowInTaskbar=false;
            BackColor=Color.White;DoubleBuffered=true;
            ClientSize=u.R(0,0,436,footer+116).Size;

            int first=corner==0?5:corner;
            var a=CaptureCoordinates.Corner(initial,first);
            x1=Field("x1",first,a.X,0);
            y1=Field("y1",first,a.Y,1);
            if(corner==0){
                var b=CaptureCoordinates.Corner(initial,10);
                x2=Field("x2",10,b.X,2);
                y2=Field("y2",10,b.Y,3);
                hint="主屏左上角为 (0, 0)，X 向右增大，Y 向下增大。";
            }else{
                int opposite=corner^15;
                var fixedPoint=CaptureCoordinates.Corner(initial,opposite);
                hint=CornerName(opposite)+" ("+fixedPoint.X+", "+fixedPoint.Y+") 保持不动。";
            }
            apply=u.Button(this,"确定","","primary",u.R(312,footer+58,102,38),delegate{DialogResult=DialogResult.OK;});
            AcceptButton=apply;
            CancelButton=u.Button(this,"取消","","normal",u.R(214,footer+58,88,38),delegate{DialogResult=DialogResult.Cancel;});
            UpdateBoundsPreview();
        }
        static string CornerName(int id){return ((id&1)!=0?"左":"右")+((id&4)!=0?"上角":"下角");}
        Rectangle FieldBox(int index){return u.R(90+168*(index%2),84+50*(index/2),156,40);}
        TextBox Field(string name,int id,int value,int index)
        {
            var box=FieldBox(index);
            var field=new TextBox{
                Name=name,AccessibleName=CornerName(id)+(index%2==0?" X":" Y"),TabIndex=index,
                Font=u.Normal,ForeColor=SnapUi.Ink,BorderStyle=BorderStyle.None,
                ImeMode=ImeMode.Disable,Text=value.ToString(),Width=u.P(104),Left=box.Left+u.P(39)
            };
            field.Top=box.Top+(box.Height-field.Height)/2;
            hover[index]=new SnapHover(this,false,delegate{Invalidate(box);});
            field.MouseEnter+=delegate{hover[index].Set(true);};
            field.MouseLeave+=delegate{hover[index].Set(false);};
            field.GotFocus+=delegate{Invalidate(box);};
            field.LostFocus+=delegate{Invalidate(box);};
            field.TextChanged+=delegate{UpdateBoundsPreview();};
            field.KeyDown+=delegate(object sender,KeyEventArgs e){
                if(e.KeyData==(Keys.Control|Keys.A)){field.SelectAll();e.SuppressKeyPress=true;}
            };
            Controls.Add(field);
            return field;
        }
        bool TryRead(out Rectangle result)
        {
            int x,y;
            result=Rectangle.Empty;
            error="请在每个坐标框中输入整数。";
            if(!int.TryParse(x1.Text,out x) || !int.TryParse(y1.Text,out y))return false;
            var a=new Point(x,y);
            if(corner!=0)return CaptureCoordinates.TryMove(desktop,initial,corner,a,out result,out error);
            if(!int.TryParse(x2.Text,out x) || !int.TryParse(y2.Text,out y))return false;
            return CaptureCoordinates.TryBounds(desktop,a,new Point(x,y),out result,out error);
        }
        void UpdateBoundsPreview()
        {
            Rectangle rect;
            bool valid=TryRead(out rect);
            // The rectangular virtual desktop can include empty space between monitors.
            if(valid && SystemInformation.MonitorCount>1 && !Screen.FromRectangle(rect).Bounds.IntersectsWith(rect)){
                valid=false;error="选区没有覆盖任何显示器，请调整坐标。";
            }
            apply.Enabled=valid;
            Result=valid?rect:Rectangle.Empty;
            Invalidate();
        }
        protected override void OnShown(EventArgs e){base.OnShown(e);x1.Focus();x1.SelectAll();}
        void DrawField(Graphics g,TextBox field)
        {
            var box=FieldBox(field.TabIndex);
            float hot=field.Focused?1:hover[field.TabIndex].Value;
            u.Box(g,box,8,Color.White,SnapUi.Mix(SnapUi.Line,SnapUi.Accent,hot));
            var axis=new Rectangle(box.X,box.Y,u.P(36),box.Height);
            u.Text(g,field.TabIndex%2==0?"X":"Y",u.Strong,SnapUi.Mix(SnapUi.Muted,SnapUi.Dark,hot),axis,ContentAlignment.MiddleCenter);
        }
        protected override void OnPaint(PaintEventArgs e)
        {
            base.OnPaint(e);
            var g=e.Graphics;g.SmoothingMode=SmoothingMode.AntiAlias;
            u.Text(g,corner==0?"坐标截图":"调整"+CornerName(corner),u.Title,SnapUi.Ink,u.R(22,13,176,36));
            if(apply.Enabled){
                var size=u.R(226,17,188,30);
                u.Box(g,size,8,SnapUi.Mint,Color.Empty);
                u.Text(g,Result.Width+" × "+Result.Height+" 像素",u.Strong,SnapUi.Dark,size,ContentAlignment.MiddleCenter);
            }
            u.Text(g,hint,u.Mid,SnapUi.Muted,u.R(22,49,392,24));
            u.Text(g,CornerName(corner==0?5:corner),u.Strong,SnapUi.Ink,u.R(22,84,64,40));
            DrawField(g,x1);DrawField(g,y1);
            if(corner==0){
                u.Text(g,"右下角",u.Strong,SnapUi.Ink,u.R(22,134,64,40));
                DrawField(g,x2);DrawField(g,y2);
            }
            string limits="屏幕边界    X  "+desktop.Left+" ～ "+desktop.Right+"       Y  "+desktop.Top+" ～ "+desktop.Bottom;
            u.Text(g,limits,u.Mid,SnapUi.Muted,u.R(22,footer,392,23));
            u.Text(g,apply.Enabled?"右边界和下边界所在的像素不计入截图。":error,
                u.Mid,apply.Enabled?SnapUi.Muted:SnapUi.Danger,u.R(22,footer+22,392,23));
        }
        protected override void Dispose(bool disposing){base.Dispose(disposing);if(disposing)u.Dispose();}
    }
}
