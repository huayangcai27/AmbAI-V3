using System;
using System.Drawing;
namespace DefuSnap
{
    // Each pass covers a complete strip. Moving sideways by less than a viewport
    // keeps an overlapping column for the return pass. Excel can stop at a
    // specified scrollbar position, other programs use a pixel target.
    internal sealed class Sweep
    {
        readonly int stride;
        Point first,last;
        int stripe;
        bool outward=true,crossing,firstPass=true,noMore;
        readonly int dx,dy;
        readonly SheetView start,end;
        public bool Exact {get{return end.Valid;}}
        public Sweep(Size window,Point origin,Point goal,SheetView source,SheetView target){
            first=origin;last=goal;start=source;end=target;
            dx=Math.Sign(last.X-first.X);dy=Math.Sign(last.Y-first.Y);
            stripe=origin.X;stride=Math.Max(24,(int)(window.Width*.45));
        }
        public int Next(Point pos,SheetView sheet){
            int y=outward?last.Y:first.Y;
            bool atEnd=Exact?sheet.Column==end.Column:(dx==0 || dx*(pos.X-last.X)>=0);
            if(crossing){
                if(!atEnd && !noMore && dx*(pos.X-stripe)<stride)return dx>0?1:3;
                if(noMore && stripe==pos.X)return -1;
                crossing=false;outward=!outward;
                y=outward?last.Y:first.Y;
            }
            int sign=outward?dy:-dy;
            bool atRow=Exact?sheet.Row==(outward?end.Row:start.Row):sign*(pos.Y-y)>=0;
            if(!atRow && sign!=0)return sign>0?0:2;
            if(firstPass && !Exact)last.Y=pos.Y;
            firstPass=false;
            if(atEnd || noMore || dx==0)return -1;
            stripe=pos.X;crossing=true;return dx>0?1:3;
        }
        public int Limit(SheetView cell,int direction,int step){
            if(!Exact)return step;
            int distance=direction%2==0?Math.Abs(cell.Row-(outward?end.Row:start.Row)):Math.Abs(cell.Column-end.Column);
            return Math.Max(1,Math.Min(step,distance));
        }
        public void Boundary(int direction,Point pos){
            if(direction%2==1)noMore=true;
            else if(outward)last.Y=pos.Y;
            else first.Y=pos.Y;
        }
    }
}
