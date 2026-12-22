using System;
using System.Collections.Generic;
using System.IO;

namespace DefuSnap
{
    // Store identities, not positions in the current window. A rectangular
    // screenshot, a freeform capture and an image editor show different subsets.
    internal sealed class ToolbarLayout
    {
        static readonly string[] defaults={
            "Box","Oval","Arrow","Line","Dash","Polyline","Pen","Text","Number","Lens","Eraser",
            "Mask","Long","ratio","Crop","undo","redo","cancel","confirm"
        };
        readonly List<string> order=new List<string>();
        readonly HashSet<string> hidden=new HashSet<string>(StringComparer.Ordinal);

        internal ToolbarLayout(){Reset();}
        internal ToolbarLayout(ToolbarLayout other){
            order.AddRange(other.order);hidden.UnionWith(other.hidden);
        }
        internal int Count {get{return order.Count;}}
        internal string KeyAt(int index){return order[index];}
        internal bool IsVisible(int index){return !IsHidden(order[index]);}
        internal bool IsHidden(string key){return hidden.Contains(key);}
        internal void Toggle(int index){
            if(!hidden.Add(order[index]))hidden.Remove(order[index]);
        }
        internal void Move(int from,int to){
            if(from==to || from<0 || from>=Count || to<0 || to>=Count)return;
            var key=order[from];order.RemoveAt(from);order.Insert(to,key);
        }
        internal void Reset(){order.Clear();order.AddRange(defaults);hidden.Clear();}
        internal bool DefaultOrder {get{
            for(int i=0;i<Count;i++)if(order[i]!=defaults[i])return false;
            return true;
        }}

        internal static ToolbarLayout Load(string file){
            var result=new ToolbarLayout();
            try{
                if(!File.Exists(file) || new FileInfo(file).Length>4096)return result;
                var lines=File.ReadAllLines(file);
                result.order.Clear();
                foreach(var line in lines){
                    bool hide=line.StartsWith("-",StringComparison.Ordinal);
                    string key=hide?line.Substring(1):line;
                    if(Array.IndexOf(defaults,key)<0 || result.order.Contains(key))continue;
                    result.order.Add(key);
                    if(hide)result.hidden.Add(key);
                }
                foreach(string key in defaults)if(!result.order.Contains(key))result.order.Add(key);
                return result;
            }catch(IOException){}catch(UnauthorizedAccessException){}
            return new ToolbarLayout();
        }
        internal bool Save(string file){
            string temp=file+"."+Guid.NewGuid().ToString("N")+".tmp";
            try{
                var lines=new string[Count];
                for(int i=0;i<Count;i++)lines[i]=(IsVisible(i)?"":"-")+order[i];
                Directory.CreateDirectory(Path.GetDirectoryName(file));
                File.WriteAllLines(temp,lines);
                if(File.Exists(file))File.Replace(temp,file,null);
                else File.Move(temp,file);
                return true;
            }catch(IOException){}catch(UnauthorizedAccessException){}
            finally{try{File.Delete(temp);}catch(IOException){}catch(UnauthorizedAccessException){}}
            return false;
        }
    }
}
