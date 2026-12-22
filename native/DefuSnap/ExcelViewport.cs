using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Text;

namespace DefuSnap
{
    // The origin is the on-screen pixel position of sheet coordinate (0,0).
    // Its displacement includes zoom, column widths, hidden rows and scaling.
    internal struct SheetView
    {
        public int Column, Row, X, Y;
        public bool Valid { get { return Column>0 && Row>0; } }
        public Point Since(SheetView last) { return new Point(last.X-X,last.Y-Y); }
        public bool Same(SheetView b) {return Column==b.Column && Row==b.Row && X==b.X && Y==b.Y;}
        public bool SameCell(SheetView b){return Column==b.Column && Row==b.Row;}
    }

    internal sealed class ExcelViewport : IDisposable
    {
        [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point pt);
        [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hwnd,int flags);
        [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hwnd,out NativeRect rect);
        [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
        [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr hwnd);
        [DllImport("user32.dll")] static extern bool IsHungAppWindow(IntPtr hwnd);
        [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd,StringBuilder name,int length);
        [DllImport("oleacc.dll")] static extern int AccessibleObjectFromWindow(IntPtr hwnd,uint id,ref Guid guid,
            [MarshalAs(UnmanagedType.IDispatch)] out object result);
        [StructLayout(LayoutKind.Sequential)] struct NativeRect{public int L,T,R,B;}
        dynamic window;
        object sheet;
        readonly IntPtr grid;
        readonly Point anchor;
        IntPtr toolbar;
        Rectangle selection;
        readonly NativeRect original;
        double zoom;
        bool closing;
        public int Across {get;private set;}
        public int Down {get;private set;}
        public int MinColumn {get;private set;}
        public int MinRow {get;private set;}
        ExcelViewport(IntPtr hwnd,Point pt,NativeRect bounds){grid=hwnd;anchor=pt;original=bounds;}

        // Never bind to the global "active Excel" instance. Only the Excel
        // grid physically under this region may be scrolled. No cell values,
        // formulas, names, paths, sheet contents or clipboard data are read.
        public static ExcelViewport TryAttach(Rectangle area,IntPtr bar,ScrollBridge owner)
        {
            ExcelViewport result=null;
            try{
                var cls=new StringBuilder(64);
                for(int i=0;i<9;i++){
                    int k=(i+4)%9;
                    Point pt=new Point(area.Left+area.Width*(k%3+1)/4,area.Top+area.Height*(k/3+1)/4);
                    IntPtr hwnd=WindowFromPoint(pt);
                    if(hwnd==IntPtr.Zero || !owner.SameWindow(hwnd))continue;
                    GetClassName(hwnd,cls,64);
                    if(!String.Equals(cls.ToString(),"EXCEL7",StringComparison.OrdinalIgnoreCase))continue;
                    NativeRect bounds;
                    if(!GetWindowRect(hwnd,out bounds) || IsHungAppWindow(hwnd))return null;
                    Guid dispatch=new Guid("00020400-0000-0000-C000-000000000046");
                    object native;
                    if(AccessibleObjectFromWindow(hwnd,0xfffffff0,ref dispatch,out native)!=0 || native==null)return null;
                    result=new ExcelViewport(hwnd,pt,bounds){toolbar=bar,selection=area};
                    result.window=native;
                    result.sheet=result.window.ActiveSheet;
                    result.zoom=Convert.ToDouble(result.window.Zoom);
                    if(result.zoom<=0 || !result.Measure(area)){result.Dispose();return null;}
                    return result;
                }
            }catch{if(result!=null)result.Dispose();}
            return null;
        }

        static void Release(object obj){
            if(obj!=null && Marshal.IsComObject(obj))try{Marshal.ReleaseComObject(obj);}catch{}
        }
        bool Measure(Rectangle area){
            bool frozen=(bool)window.FreezePanes;
            MinColumn=frozen?1+(int)window.SplitColumn:1;
            MinRow=frozen?1+(int)window.SplitRow:1;
            dynamic panes=null, pane=null, visible=null,cols=null,rows=null;
            try {
                panes=window.Panes;
                int count=panes.Count;
                if(count>1 && !frozen)return false;
                pane=panes[count];visible=pane.VisibleRange;
                cols=visible.Columns;rows=visible.Rows;
                Across=Math.Max(1,(int)((int)cols.Count*.33*Math.Min(1.0,area.Width/(double)(original.R-original.L))));
                Down=Math.Max(1,(int)((int)rows.Count*.33*Math.Min(1.0,area.Height/(double)(original.B-original.T))));
                return true;
            }finally{
                Release((object)rows);Release((object)cols);Release((object)visible);Release((object)pane);Release((object)panes);
            }
        }
        bool Uncovered(){
            IntPtr hit=WindowFromPoint(anchor);
            if(hit==grid)return true;
            // The expanded preview can obscure our original sample point.
            // Only tolerate our own overlay and require another exposed cell.
            if(toolbar==IntPtr.Zero || hit!=toolbar)return false;
            for(int i=0;i<9;i++){
                var p=new Point(selection.Left+selection.Width*(i%3+1)/4,
                                selection.Top+selection.Height*(i/3+1)/4);
                if(WindowFromPoint(p)==grid)return true;
            }
            return false;
        }
        public bool Visible(){
            NativeRect r;
            return !closing && grid!=IntPtr.Zero && IsWindowVisible(grid) && IsWindowEnabled(grid) &&
                !IsHungAppWindow(grid) && IsWindowEnabled(GetAncestor(grid,2)) &&
                Uncovered() && GetWindowRect(grid,out r) &&
                r.L==original.L && r.T==original.T && r.R==original.R && r.B==original.B;
        }
        bool SameSheet(){
            object current=window.ActiveSheet;
            try{
                if (!Object.ReferenceEquals(sheet,current) || Math.Abs(Convert.ToDouble(window.Zoom)-zoom)>=.01)return false;
                // 同一工作表也可能在采集中改变冻结窗格，旧原点和移动步长此时不再适用。
                bool frozen=(bool)window.FreezePanes;
                int column=(int)window.SplitColumn, row=(int)window.SplitRow;
                if(!frozen && (column!=0 || row!=0))return false;
                return column+1==MinColumn && row+1==MinRow;
            }
            finally{Release(current);}
        }
        public bool Read(out SheetView view){
            view=new SheetView();
            if(!Visible())return false;
            try{
                if(!SameSheet())return false;
                view.Column=(int)window.ScrollColumn;view.Row=(int)window.ScrollRow;
                view.X=(int)window.PointsToScreenPixelsX(0);view.Y=(int)window.PointsToScreenPixelsY(0);
                return view.Valid;
            }catch{return false;}
        }
        // With frozen panes some Excel builds keep reporting a fixed screen
        // origin. Derive displacement from row and column geometry instead.
        // No values, labels or formulas are read.
        int AxisDistance(bool side,int oldIndex,int index){
            dynamic rows=null, a=null,b=null;
            try{
                dynamic ws=sheet;
                rows=side?ws.Columns:ws.Rows;
                a=rows[oldIndex]; b=rows[index];
                double start=Convert.ToDouble(side?a.Left:a.Top);
                double end=Convert.ToDouble(side?b.Left:b.Top);
                double scale=side
                    ?((double)window.PointsToScreenPixelsX(720)-(double)window.PointsToScreenPixelsX(0))/720.0
                    :((double)window.PointsToScreenPixelsY(720)-(double)window.PointsToScreenPixelsY(0))/720.0;
                if(scale<=0 || scale>32)return 0;
                return checked((int)Math.Round((end-start)*scale));
            }catch{return 0;}
            finally{Release((object)b);Release((object)a);Release((object)rows);}
        }
        public Point Displacement(SheetView from,SheetView to){
            Point delta=to.Since(from);
            if(to.Column!=from.Column && delta.X==0)delta.X=AxisDistance(true,from.Column,to.Column);
            if(to.Row!=from.Row && delta.Y==0)delta.Y=AxisDistance(false,from.Row,to.Row);
            return delta;
        }
        public bool Go(SheetView at){
            if(!Visible() || !at.Valid)return false;
            try{
                if(!SameSheet())return false;
                int col=Math.Max(MinColumn,Math.Min(16384,at.Column));
                int row=Math.Max(MinRow,Math.Min(1048576,at.Row));
                if((int)window.ScrollColumn!=col)window.ScrollColumn=col;
                if((int)window.ScrollRow!=row)window.ScrollRow=row;
                return true;
            }catch{return false;}
        }
        public void Dispose(){
            if(closing)return;
            closing=true;Release(sheet);Release((object)window);sheet=null;window=null;
        }
    }
}
