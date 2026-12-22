using System;
using System.Drawing;
using System.Runtime.InteropServices;

namespace DefuSnap
{
    internal static class PictureIO
    {
        // Rotate a freshly decoded camera image in memory. Never write its file.
        internal static void Orient(Image photo)
        {
            const int Orientation=0x0112;
            int value;
            try {
                if(Array.IndexOf(photo.PropertyIdList,Orientation)<0)return;
                var raw=photo.GetPropertyItem(Orientation).Value;
                if(raw==null || raw.Length<2)return;
                value=raw[0]==0?raw[1]:raw[0];
            }catch(ArgumentException){return;}catch(ExternalException){return;}
            RotateFlipType flip;
            switch(value) {
                case 2:flip=RotateFlipType.RotateNoneFlipX;break;
                case 3:flip=RotateFlipType.Rotate180FlipNone;break;
                case 4:flip=RotateFlipType.Rotate180FlipX;break;
                case 5:flip=RotateFlipType.Rotate90FlipX;break;
                case 6:flip=RotateFlipType.Rotate90FlipNone;break;
                case 7:flip=RotateFlipType.Rotate270FlipX;break;
                case 8:flip=RotateFlipType.Rotate270FlipNone;break;
                default:return;
            }
            photo.RotateFlip(flip);
            try{photo.RemovePropertyItem(Orientation);}catch(ArgumentException){}catch(ExternalException){}
        }
    }
}
