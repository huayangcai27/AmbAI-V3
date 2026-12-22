using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Threading.Tasks;

namespace DefuSnap {
    // No capture device or frame is kept alive between snapshots. On SDR systems
    // QueryDisplayConfig is enough and we never initialize Direct3D.
    internal static class HdrCapture {
        internal static int Mode = 0; // 0 auto, 1 force, 2 off
        const uint OnlyActive=2;
        const int FloatRGBA=10, Bgra=87;
        const int NotFound=unchecked((int)0x887A0002);
        [StructLayout(LayoutKind.Sequential)]
        struct AdapterId { public uint Low;public int High; }
        [StructLayout(LayoutKind.Sequential)]
        struct PathInfo {
            public AdapterId Source;public uint SourceId,SourceMode,SourceFlags;
            public AdapterId Target;public uint TargetId,TargetMode,Technology,Rotation,Scaling,RateN,RateD,Scanline,Available,TargetFlags,Flags;
        }
        [StructLayout(LayoutKind.Sequential,Size=64)]
        struct ModeInfo {public uint Type;}
        [StructLayout(LayoutKind.Sequential)]
        struct Header{public uint Type,Size;public AdapterId Adapter;public uint Id;}
        [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)]
        struct NameInfo {public Header H;[MarshalAs(UnmanagedType.ByValTStr,SizeConst=32)]public string Name;}
        [StructLayout(LayoutKind.Sequential)]
        struct ColorInfo{public Header H;public uint Flags,Encoding,Bits;}
        [StructLayout(LayoutKind.Sequential)]
        struct WhiteInfo{public Header H;public uint Level;}
        [DllImport("user32.dll")]static extern int GetDisplayConfigBufferSizes(uint flags,out uint paths,out uint modes);
        [DllImport("user32.dll")]static extern int QueryDisplayConfig(uint flags,ref uint paths,[Out]PathInfo[] path,ref uint modes,[Out]ModeInfo[] mode,IntPtr topology);
        [DllImport("user32.dll",EntryPoint="DisplayConfigGetDeviceInfo")]static extern int QueryName(ref NameInfo info);
        [DllImport("user32.dll",EntryPoint="DisplayConfigGetDeviceInfo")]static extern int QueryColor(ref ColorInfo info);
        [DllImport("user32.dll",EntryPoint="DisplayConfigGetDeviceInfo")]static extern int QueryWhite(ref WhiteInfo info);
        static Header Request<T>(uint type,AdapterId adapter,uint id){
            return new Header{Type=type,Adapter=adapter,Id=id,Size=(uint)Marshal.SizeOf(typeof(T))};
        }
        static Dictionary<string,float> Levels(){
            var names=new Dictionary<string,float>(StringComparer.OrdinalIgnoreCase);
            uint np,nm;
            for(int n=0;n<2;n++){
                if(GetDisplayConfigBufferSizes(OnlyActive,out np,out nm)!=0 || np==0 || np>256 || nm>4096)break;
                var paths=new PathInfo[np];var modes=new ModeInfo[nm];
                int status=QueryDisplayConfig(OnlyActive,ref np,paths,ref nm,modes,IntPtr.Zero);
                if(status==122)continue;
                if(status!=0)break;
                for(int i=0;i<np;i++){
                    var p=paths[i];
                    var info=new ColorInfo{H=Request<ColorInfo>(9,p.Target,p.TargetId)};
                    if(Mode!=1&&(QueryColor(ref info)!=0 || (info.Flags&2)==0))continue;
                    var name=new NameInfo{H=Request<NameInfo>(1,p.Source,p.SourceId)};
                    if(QueryName(ref name)!=0||string.IsNullOrEmpty(name.Name))continue;
                    var white=new WhiteInfo{H=Request<WhiteInfo>(11,p.Target,p.TargetId)};
                    float level=1;
                    if(QueryWhite(ref white)==0 && white.Level>=500 && white.Level<=10000)level=white.Level/1000f;
                    names[name.Name]=level;
                }
                break;
            }
            return names;
        }

        [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)]
        struct OutputInfo {
            [MarshalAs(UnmanagedType.ByValTStr,SizeConst=32)]public string Name;
            public int L,T,R,B,Attached,Rotation;
            public IntPtr Monitor;
            public uint ChannelBits,Space;
            public float Rx,Ry,Gx,Gy,Bx,By,Wx,Wy,Minimum,Maximum,FullFrame;
        }
        [StructLayout(LayoutKind.Sequential)]struct TextureInfo{
            public int Width,Height,Mips,Layers,Format,Samples,Quality,Usage,Bind,Cpu,Flags;
        }
        [StructLayout(LayoutKind.Sequential,Size=48)]struct Frame{public long Presented;}
        [StructLayout(LayoutKind.Sequential)]struct Mapped{public IntPtr Data;public uint Pitch,DepthPitch;}
        static readonly Guid Factory=new Guid("770aae78-f26f-4dba-a829-253c83d1b387");
        static readonly Guid Output6=new Guid("068346e8-aaec-4b84-add7-137f513f77a1");
        static readonly Guid Tex2D=new Guid("6f15aaf2-d208-4e89-9ab4-489535d34f9c");
        [DllImport("dxgi.dll",ExactSpelling=true)]static extern int CreateDXGIFactory1(ref Guid iid,out IntPtr obj);
        [DllImport("d3d11.dll",ExactSpelling=true)]static extern int D3D11CreateDevice(IntPtr adapter,int type,IntPtr sw,uint flags,IntPtr levels,uint count,uint sdk,out IntPtr device,out uint level,out IntPtr context);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)]delegate int EnumAt(IntPtr self,uint index,out IntPtr item);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)]delegate int Describe(IntPtr self,out OutputInfo info);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)]delegate int Duplicate(IntPtr self,IntPtr device,uint flags,uint count,[In] int[] formats,out IntPtr dup);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)]delegate int Acquire(IntPtr self,uint ms,out Frame frame,out IntPtr resource);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)]delegate int EndFrame(IntPtr self);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)]delegate void TextureDesc(IntPtr self,out TextureInfo desc);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)]delegate int CreateTexture(IntPtr self,ref TextureInfo desc,IntPtr data,out IntPtr texture);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)]delegate void CopyTexture(IntPtr self,IntPtr dest,IntPtr source);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)]delegate int MapRead(IntPtr self,IntPtr texture,uint subresource,uint kind,uint flags,out Mapped dest);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)]delegate void UnmapRead(IntPtr self,IntPtr texture,uint subresource);
        static T Api<T>(IntPtr p,int index) where T:class{
            if(p==IntPtr.Zero)throw new InvalidOperationException("图形设备未就绪");
            return (T)(object)Marshal.GetDelegateForFunctionPointer(Marshal.ReadIntPtr(Marshal.ReadIntPtr(p),index*IntPtr.Size),typeof(T));
        }
        static void Check(int hr){if(hr<0)throw new COMException("HDR 采集不可用",hr);}
        static void Drop(IntPtr p){if(p!=IntPtr.Zero)Marshal.Release(p);}
        static int lastError;static bool reported;
        static void Fallback(Exception ex){
            if(!reported || lastError!=ex.HResult){
                lastError=ex.HResult;reported=true;
                AppLog.Runtime("HDR · 沿用常规截图 0x"+ex.HResult.ToString("X8"));
            }
        }
        // 'image' already contains the ordinary desktop. Only replace complete
        // regions after mapping succeeds; do not lose other screens on failure.
        internal static void Correct(Bitmap image,Rectangle area){
            if(Mode==2)return;
            IntPtr factory=IntPtr.Zero;
            try{
                var levels=Levels();
                if(Mode==0 && levels.Count==0)return;
                Guid iid=Factory;Check(CreateDXGIFactory1(ref iid,out factory));
                for(uint i=0;i<64;i++){
                    IntPtr adapter=IntPtr.Zero;
                    try{
                        int hr=Api<EnumAt>(factory,12)(factory,i,out adapter);
                        if(hr==NotFound)break;
                        Check(hr);
                        for(uint n=0;n<64;n++){
                            IntPtr output=IntPtr.Zero,ext=IntPtr.Zero;
                            try{
                                hr=Api<EnumAt>(adapter,7)(adapter,n,out output);if(hr==NotFound)break;
                                Check(hr);iid=Output6;
                                if(Marshal.QueryInterface(output,ref iid,out ext)<0)continue;
                                OutputInfo d;Check(Api<Describe>(ext,27)(ext,out d));
                                if(d.Attached==0 || (Mode==0 && d.Space!=12))continue;
                                Rectangle bounds=Rectangle.FromLTRB(d.L,d.T,d.R,d.B);
                                var region=Rectangle.Intersect(bounds,area);
                                if(region.Width<=0 || region.Height<=0)continue;
                                float white;if(!levels.TryGetValue(d.Name,out white))white=1;
                                ReadScreen(adapter,ext,d,white,region,area,image);
                            }catch(Exception ex){Fallback(ex);}
                            finally{Drop(ext);Drop(output);}
                        }
                    }finally{Drop(adapter);}
                }
            }catch(Exception ex){Fallback(ex);}
            finally{Drop(factory);}
        }
        static void ReadScreen(IntPtr adapter,IntPtr output,OutputInfo screen,float white,Rectangle rect,Rectangle area,Bitmap image){
            IntPtr device=IntPtr.Zero,context=IntPtr.Zero,dup=IntPtr.Zero,resource=IntPtr.Zero,source=IntPtr.Zero,staging=IntPtr.Zero;
            bool frame=false,mapped=false;
            try{
                uint feature;Check(D3D11CreateDevice(adapter,0,IntPtr.Zero,0x20,IntPtr.Zero,0,7,out device,out feature,out context));
                Check(Api<Duplicate>(output,26)(output,device,0,2,new[]{FloatRGBA,Bgra},out dup));
                Frame info;Check(Api<Acquire>(dup,8)(dup,160,out info,out resource));frame=true;
                Guid iid=Tex2D;Check(Marshal.QueryInterface(resource,ref iid,out source));
                TextureInfo tex;Api<TextureDesc>(source,10)(source,out tex);
                if(tex.Format!=FloatRGBA){
                    AppLog.Runtime("HDR · 设备仅返回普通色深，保留原截图");return;
                }
                int w=screen.R-screen.L,h=screen.B-screen.T;
                bool rotated=screen.Rotation==2||screen.Rotation==4;
                if(tex.Width!=(rotated?h:w) || tex.Height!=(rotated?w:h) || tex.Samples!=1)throw new InvalidOperationException("显示方向已变化");
                tex.Usage=3;tex.Bind=tex.Flags=0;tex.Cpu=0x20000;
                Check(Api<CreateTexture>(device,5)(device,ref tex,IntPtr.Zero,out staging));
                Api<CopyTexture>(context,47)(context,staging,source);
                Mapped view;Check(Api<MapRead>(context,14)(context,staging,0,1,0,out view));mapped=true;
                if(view.Pitch<tex.Width*8 || view.Data==IntPtr.Zero)throw new InvalidOperationException("像素布局不匹配");
                var target=new Rectangle(rect.X-area.X,rect.Y-area.Y,rect.Width,rect.Height);
                var src=new Point(rect.Left-screen.L,rect.Top-screen.T);
                Blit(image,target,src,tex.Width,tex.Height,screen.Rotation,view.Data,(int)view.Pitch,white);
                AppLog.Runtime("HDR · 已转为普通色彩 "+rect.Width+"×"+rect.Height+" 白点 "+(int)(white*80));
            }finally{
                if(mapped)Api<UnmapRead>(context,15)(context,staging,0);
                Drop(staging);Drop(source);Drop(resource);
                if(frame)Api<EndFrame>(dup,14)(dup);
                Drop(dup);Drop(context);Drop(device);
            }
        }
        // scRGB half precision, normalized against the monitor's SDR white.
        // Leave normal midtones intact, compress highlights with a soft knee.
        static class Lookup {
            internal static readonly float[] Linear=new float[65536];
            internal static readonly byte[] Srgb=new byte[16385];
            static Lookup(){
                for(int i=0;i<31744;i++){
                    int e=i>>10,f=i&1023;
                    Linear[i]=(float)(e==0?f/16777216.0:(1.0+f/1024.0)*Math.Pow(2,e-15));
                }
                Linear[31744]=65504f;
                for(int i=0;i<Srgb.Length;i++){
                    double v=i/16384.0;
                    Srgb[i]=(byte)Math.Round(255*(v<=0.0031308?12.92*v:1.055*Math.Pow(v,1/2.4)-.055));
                }
            }
        }
        internal static byte Tone(float normalized){
            if(!(normalized>0))return 0;
            return Lookup.Srgb[Math.Min(16384,(int)(Math.Min(normalized,1)*16384+.5f))];
        }
        internal static float Gain(float peak){
            if(peak<=.86f)return 1;
            return (1-.0196f/(peak-.72f))/peak;
        }
        internal static unsafe void Blit(Bitmap image,Rectangle target,Point src,int width,int height,int rotation,IntPtr data,int pitch,float white){
            bool rotated=rotation==2||rotation==4;
            if(src.X<0 || src.Y<0 || src.X+target.Width>(rotated?height:width) || src.Y+target.Height>(rotated?width:height)
              ||pitch<width*8 || data==IntPtr.Zero || !(white>0))throw new ArgumentException("HDR 选区越界");
            var bits=image.LockBits(target,ImageLockMode.WriteOnly,PixelFormat.Format32bppRgb);
            try{
                var linear=Lookup.Linear;
                Parallel.For(0,target.Height,new ParallelOptions{MaxDegreeOfParallelism=4},delegate(int y){
                    byte* line=(byte*)bits.Scan0+y*bits.Stride;
                    int v=y+src.Y,offset=0;
                    for(int x=0;x<target.Width;x++,offset+=4){
                        int u=x+src.X,xx=u,yy=v;
                        switch(rotation){
                            case 2:xx=v;yy=height-1-u;break;
                            case 3:xx=width-1-u;yy=height-1-v;break;
                            case 4:xx=width-1-v;yy=u;break;
                        }
                        ushort* p=(ushort*)((byte*)data+yy*pitch+8*xx);
                        float r=linear[p[0]],g=linear[p[1]],b=linear[p[2]];
                        float gain=Gain(Math.Max(r,Math.Max(g,b))/white)/white;
                        line[offset]=Tone(b*gain);line[offset+1]=Tone(g*gain);line[offset+2]=Tone(r*gain);line[offset+3]=255;
                    }
                });
            }finally{image.UnlockBits(bits);}
        }
    }
}
