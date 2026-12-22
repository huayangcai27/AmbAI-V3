using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;

namespace DefuSnap
{
    // Original vector artwork. Coordinates in a 128-unit square.
    internal static class Decals
    {
        public static readonly string[] Names = { "心动", "小星星", "棉花糖", "墨镜酷仔", "闪电", "神秘特工", "橘子猫", "糯米兔", "小棕熊", "小柴犬", "团子熊猫", "青蛙王子" };
        public static Bitmap Create(int index)
        {
            var b = new Bitmap(512,512,PixelFormat.Format32bppArgb);
            using(var g=Graphics.FromImage(b)){
                g.SmoothingMode=SmoothingMode.AntiAlias;g.PixelOffsetMode=PixelOffsetMode.HighQuality;
                g.ScaleTransform(4,4);
                new Artist(g).Draw(index);
            }
            return b;
        }
        class Artist
        {
            Graphics g;
            public Artist(Graphics canvas){g=canvas;}
            const int W=0xffffff,K=0x28243c,R=0xff7185,P=0xffadba,Y=0xffd855,T=0xfff6e6;
            static Color C(int n){return Color.FromArgb(n>>16,(n>>8)&255,n&255);}
            Pen Pen(int color,float width){
                return new Pen(C(color),width){StartCap=LineCap.Round,EndCap=LineCap.Round,LineJoin=LineJoin.Round};
            }
            void Shape(GraphicsPath path,int a,int b,float width=3.8f,bool rim=true)
            {
                if(rim)using(var p=Pen(W,width+6.5f))g.DrawPath(p,path);
                var r=path.GetBounds();
                using(var br=new LinearGradientBrush(r,C(a),C(b),82))g.FillPath(br,path);
                if(width>0)using(var p=Pen(K,width))g.DrawPath(p,path);
                path.Dispose();
            }
            void Oval(float x,float y,float rx,float ry,int c,int bottom=-1,float stroke=0,bool rim=false){
                var p=new GraphicsPath();p.AddEllipse(x-rx,y-ry,rx*2,ry*2);Shape(p,c,bottom<0?c:bottom,stroke,rim);
            }
            PointF[] Pts(float[] v){
                PointF[] p=new PointF[v.Length/2];for(int i=0;i<p.Length;i++)p[i]=new PointF(v[2*i],v[2*i+1]);return p;
            }
            GraphicsPath Poly(params float[] v){var p=new GraphicsPath();p.AddPolygon(Pts(v));return p;}
            GraphicsPath Curves(params float[] v){var p=new GraphicsPath();p.AddBeziers(Pts(v));p.CloseFigure();return p;}
            void Line(float w,int c,params float[] v){using(var p=Pen(c,w))g.DrawLines(p,Pts(v));}
            void Curl(float w,int c,params float[] v){using(var p=Pen(c,w))g.DrawBeziers(p,Pts(v));}
            void Face(int y,int wide,bool wink)
            {
                for(int i=-1;i<=1;i+=2){
                    int x=64+i*wide;
                    Oval(x+i*7,y+10,8,4,P);
                    if(wink && i>0)Line(4,K,x+4,y-4,x-4,y+1,x+4,y+3);
                    else{Oval(x,y,4.6f,6.4f,K);Oval(x-1.4f,y-2.4f,1.75f,1.75f,W);}
                }
                Curl(3.5f,K,56,y+7,59,y+14,69,y+14,72,y+7);
            }
            void Spark(float x,float y,float r,int color){
                Shape(Poly(x,y-r,x+r*.28f,y-r*.26f,x+r,y,x+r*.28f,y+r*.26f,x,y+r,x-r*.28f,y+r*.26f,x-r,y,x-r*.28f,y-r*.26f),color,color,0,false);
            }
            void DrawShades()
            {
                for(int i=0;i<2;i++){
                    float x=22+45*i;
                    Shape(Curves(x,49,x+10,47,x+30,47,x+39,49,x+40,64,x+35,73,x+21,73,x+5,73,x+1,65,x,49),0x453f60,0x181625,3,false);
                    Line(3.5f,0x82dcff,x+7,60,x+14,53);Line(2,W,x+11,64,x+21,54);
                }
                Line(5,K,18,50,110,50);
            }
            void DrawAnimal(int i)
            {
                int a=W,b=0xffeddf;
                if(i==6||i==9){
                    a=0xffda7b;b=i==6?0xffac4d:0xef9340;
                    Shape(Curves(13,70,12,57,9,20,19,16,25,13,44,22,51,29,58,26,70,26,78,29,85,22,103,13,109,16,119,22,113,56,115,70,120,105,90,112,64,112,38,112,8,105,13,70),a,b);
                    Shape(Poly(21,26,38,35,20,47),R,P,0,false);
                    Shape(Poly(107,26,90,35,108,47),R,P,0,false);
                    if(i==6) {
                        Line(5,0xdc762b,52,32,55,39);Line(5,0xdc762b,64,31,64,42);Line(5,0xdc762b,76,32,73,39);
                        for(int j=-1;j<=1;j+=2){Line(3,K,64+j*33,77,64+j*46,75);Line(3,K,64+j*33,83,64+j*46,86);}
                    }else{
                        for(int j=-1;j<=1;j+=2)Oval(64+j*22,52,6,3.5f,T);
                        Shape(Curves(15,77,29,88,36,72,64,73,89,72,97,88,113,77,108,101,91,109,64,109,37,109,18,102,15,77),T,W,0,false);
                    }
                }
                if(i==7){
                    Shape(Curves(30,48,20,28,23,8,36,8,46,8,52,29,53,40,61,38,67,38,75,40,76,26,81,8,92,8,105,8,108,30,98,48,112,57,116,69,114,84,111,108,89,116,64,116,39,116,17,108,14,84,12,69,16,57,30,48),W,0xffede9);
                    Curl(8,P,36,20,36,25,38,32,41,39);Curl(8,P,92,20,92,25,90,32,87,39);
                }
                if(i==8||i==10){
                    bool bear=i==8;
                    a=bear?0xf2b573:W;b=bear?0xce814a:0xeaf4fa;
                    for(int j=-1;j<=1;j+=2){
                        Oval(64+j*33,36,21,20,bear?a:K,bear?b:K,4,true);
                        if(bear)Oval(64+j*33,36,11,11,0x99583e);
                    }
                    Oval(64,68,51,44,a,b,4,false);
                    using(var p=Pen(W,3))g.DrawArc(p,10,21,108,94,-6,192);
                    if(!bear)for(int j=-1;j<=1;j+=2){
                        var state=g.Save();g.TranslateTransform(64+j*23,67);g.RotateTransform(-j*30);Oval(0,0,12,16,K);g.Restore(state);
                    }
                }
                if(i==11){
                    Shape(Curves(14,61,14,32,24,21,39,21,50,21,55,29,57,33,62,32,66,32,71,33,73,29,78,21,89,21,104,21,114,32,114,61,129,90,101,111,64,111,27,111,-1,90,14,61),0xc7f987,0x53d28d);
                    for(int j=-1;j<=1;j+=2){
                        Oval(64+j*25,46,17,17,W);Oval(64+j*23,47,8.5f,10,K);Oval(62+j*23,44,3,3,W);Oval(64+j*31,76,8,4,R);
                    }
                    Curl(4,K,42,77,47,91,81,91,86,77);
                    Shape(Poly(53,29,48,15,58,19,64,8,70,19,80,15,75,29),Y,0xffaa20,2.6f,false);return;
                }
                int y=i==7?75:65;
                if(i==8 || i==9)Oval(64,y+15,20,15,T);
                for(int j=-1;j<=1;j+=2) {
                    int x=64+j*21;
                    if(i!=9)Oval(64+j*29,y+14,7,4,i==8?R:P);
                    if(i!=10)Oval(x,y,4.8f,6.6f,K);
                    Oval(x-1,y-2,2,2,W);
                }
                Oval(64,y+7,5,3.6f,i==7?R:K);
                Curl(3.2f,K,53,y+14,54,y+20,63,y+19,64,y+11,65,y+19,74,y+20,75,y+14);
            }
            public void Draw(int i)
            {
                switch(i){
                    case 0:
                        Shape(Curves(64,111,54,109,9,78,9,48,9,15,45,8,64,31,83,8,119,15,119,48,119,78,74,109,64,111),0xff9fb3,0xfb4878);
                        Face(57,20,false);Curl(5,W,21,44,22,36,29,30,35,30);Spark(99,42,8,W);break;
                    case 1:
                        Shape(Curves(57,14,61,6,67,6,71,14,90,50,74,36,111,44,121,46,122,52,115,59,88,85,95,68,101,106,102,115,98,117,90,113,58,96,70,96,38,113,30,117,26,115,27,106,33,68,40,85,13,59,6,52,7,46,17,44,54,36,38,50,57,14),0xfff383,0xffb52e);
                        Face(62,17,true);Spark(61,30,7,W);break;
                    case 2:
                        Shape(Curves(16,66,16,34,34,13,64,13,94,13,111,36,111,66,111,89,125,94,112,106,97,121,91,91,76,107,70,114,58,114,52,107,37,91,31,121,16,106,3,94,16,89,16,66),W,0xb7caff);
                        Face(55,22,false);Oval(64,69,7,8,K);Oval(64,73,5,3,R);Spark(89,30,7,0xbaa9ff);break;
                    case 3:
                        Oval(64,64,53,53,0xffeb76,0xffb641,4,true);DrawShades();
                        Curl(4,K,50,86,62,96,79,91,83,82);Spark(96,53,8,W);break;
                    case 4:
                        Oval(64,64,50,50,0x5e60a8,K,4,true);
                        Shape(Poly(60,9,94,9,75,46,106,46,40,119,52,75,22,75),0xfcff97,0xff981f,4,false);
                        Line(4,W,42,59,64,20);Spark(90,88,8,W);Spark(37,32,5,W);break;
                    case 5:
                        Oval(64,65,52,51,0x46455b,K,4,true);
                        Shape(Curves(19,60,23,38,105,38,109,60,116,92,12,92,19,60),0xffdbb4,0xebae81,3,false);
                        for(int k=-1;k<=1;k+=2){
                            Oval(64+k*19,64,4,6,K);Line(4,K,64+k*11,58,64+k*26,52);
                        }
                        Curl(7,0xff525b,26,32,43,25,85,25,102,32);Spark(63,27,10,Y);break;
                    default:DrawAnimal(i);break;
                }
            }
        }
    }
}
