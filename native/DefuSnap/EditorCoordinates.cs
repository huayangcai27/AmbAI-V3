using System;
using System.Drawing;
using System.Collections.Generic;
using System.Windows.Forms;

namespace DefuSnap
{
    // Like Rectangle and the magnifier, coordinates describe pixel boundaries.
    // They stay in virtual desktop space until applied to the frozen bitmap.
    internal static class CaptureCoordinates
    {
        internal static Point Corner(Rectangle box,int corner)
        {
            return new Point((corner&1)!=0?box.Left:box.Right,(corner&4)!=0?box.Top:box.Bottom);
        }
        internal static bool TryBounds(Rectangle desktop,Point a,Point b,out Rectangle result,out string error)
        {
            result=Rectangle.Empty;
            // Validate endpoints before subtracting so even extreme pasted values are safe.
            if(a.X>=b.X || a.Y>=b.Y)error="右下角的 X、Y 都要大于左上角。";
            else if(a.X<desktop.Left || a.Y<desktop.Top || b.X>desktop.Right || b.Y>desktop.Bottom)
                error="超出桌面范围，请检查坐标。";
            else{
                result=Rectangle.FromLTRB(a.X,a.Y,b.X,b.Y);
                error=null;return true;
            }
            return false;
        }
        internal static bool TryMove(Rectangle desktop,Rectangle initial,int corner,Point point,out Rectangle result,out string error)
        {
            var a=initial.Location;
            var b=new Point(initial.Right,initial.Bottom);
            if((corner&1)!=0)a.X=point.X;else b.X=point.X;
            if((corner&4)!=0)a.Y=point.Y;else b.Y=point.Y;
            return TryBounds(desktop,a,b,out result,out error);
        }
    }

    internal sealed partial class EditorForm
    {
        internal Rectangle? DesktopOrigin {
            get {
                if(panoramic)return null;
                var r=selection;r.Offset(area.Location);return r;
            }
        }


        // Only overlay decoration. The frozen desktop and exported layers never
        // contain this readout. Obstacles are recorded while painting each frame.
        readonly List<Rectangle> pointerObstacles=new List<Rectangle>(8);
        Rectangle lastPointerBox;
        Point DesktopPointer {get{return new Point(mouse.X+area.Left,mouse.Y+area.Top);}}
        Rectangle PointerMonitor()
        {
            if(panoramic || monitor.Contains(mouse))return monitor;
            var bounds=Screen.FromPoint(DesktopPointer).Bounds;
            bounds.Offset(-area.Left,-area.Top);
            return bounds;
        }
        Rectangle PointerBox()
        {
            var screen=PointerMonitor();
            int gap=U(16),pad=Math.Max(2,U(4)),w=U(whole.Width>=10000 || whole.Height>=10000?134:112),h=U(24);
            var best=Rectangle.Empty;
            int nearest=int.MaxValue;
            // Try both sides, moving above or below any intervening tool panels.
            for(int side=0;side<4;side++){
                bool above=(side&1)==0;
                int x=side<2?mouse.X+gap:mouse.X-gap-w;
                if(x<screen.Left+pad || x+w>screen.Right-pad)continue;
                var box=new Rectangle(x,above?mouse.Y-gap-h:mouse.Y+gap,w,h);
                while(box.Top>=screen.Top+pad && box.Bottom<=screen.Bottom-pad){
                    int previous=box.Y;
                    foreach(var panel in pointerObstacles){
                        if(box.IntersectsWith(panel))box.Y=above?panel.Top-pad-h:panel.Bottom+pad;
                    }
                    if(box.Y!=previous)continue;
                    int distance=above?mouse.Y-box.Bottom:box.Top-mouse.Y;
                    if(distance==gap)return box;
                    if(distance<nearest){best=box;nearest=distance;}
                    break;
                }
            }
            if(!best.IsEmpty)return best;
            return new Rectangle(Bound(mouse.X+gap,screen.Left+pad,screen.Right-pad-w),
                Bound(mouse.Y-gap-h,screen.Top+pad,screen.Bottom-pad-h),w,h);
        }
        // Reserve the near slot for the small readout before placing a loupe.
        int PreviewTop(Rectangle bounds,int x,int y,int width,int height,int margin)
        {
            if(!panoramic){
                var label=PointerBox();
                if(label.IntersectsWith(new Rectangle(x,y,width,height)))
                    y=y>mouse.Y?label.Bottom+U(8):label.Top-height-U(8);
            }
            return Bound(y,bounds.Top+margin,bounds.Bottom-height-margin);
        }
        void PaintPointer(Graphics g)
        {
            var box=lastPointerBox=PointerBox();
            var p=DesktopPointer;
            FillRound(g,box,U(6),badgeInk);
            Label(g,"X "+p.X+"    Y "+p.Y,box,Color.White,12);
        }
        void RefreshPointer()
        {
            if(!lastPointerBox.IsEmpty)Invalidate(Expanded(lastPointerBox,2));
            Invalidate(Expanded(PointerBox(),2));
        }

        Rectangle CoordinateButton(Rectangle panel)
        {
            return new Rectangle(panel.Left+U(519),panel.Top+U(5),panel.Width-U(526),panel.Height-U(10));
        }
        int CoordinateCorner(Point p)
        {
            if(panoramic || selection.IsEmpty || drag!=Drag.None || input!=null || PickingColor || bends.Count>0)return 0;
            int edge=SelectionEdges(p);
            return (edge&3)!=0 && (edge&12)!=0?edge:0;
        }
        void EditCoordinates(int corner)
        {
            EnableEditing();
            tipTimer.Stop();tip=hovered=null;
            if(Capture)Capture=false;
            var initial=selection.IsEmpty?(pendingShape==null?monitor:pendingShape.Rect):selection;
            initial.Offset(area.Location);
            using(var dialog=new CoordinateDialog(area,initial,corner)){
                bool accepted=ShowEditorDialog(dialog,mouse);
                mouse=PointToClient(Cursor.Position);
                if(!accepted){RefreshHover();Invalidate();return;}
                ApplyCoordinates(dialog.Result);
            }
            
        }
        void ApplyCoordinates(Rectangle absolute)
        {
            var next=absolute;
            next.Offset(-area.X,-area.Y);
            if(pendingShape!=null)Remember(pendingShape);
            else if(!selection.IsEmpty && (selection!=next || IsShaped || ratio!=0))RememberSelection();
            selection=next;outline=Outline.Rect;ratio=0;
            contour=null;pendingShape=null;trace.Clear();
            ratios=profileMenu=false;active=-1;
            LocateSelection();
            Choose(Mode.Select);
        }
        void LocateSelection()
        {
            if(panoramic || selection.IsEmpty || monitor.IntersectsWith(selection))return;
            // Moving a selection to another display also moves its toolbar.
            var screen=Screen.FromRectangle(DesktopOrigin.Value).Bounds;
            manualBar=false;
            PickMonitor(new Point(screen.Left-area.Left,screen.Top-area.Top));
        }
    }
}
