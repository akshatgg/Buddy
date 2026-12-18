// A small picture of a part of the screen taken in one step: Windows shrinks it as it copies it (StretchBlt), so that
// looking at a window every 80 ms (settle) never costs a copy of every pixel of it.

using System;
using System.Drawing;
using System.Runtime.InteropServices;

namespace BuddyHelper
{
    static class Gdi
    {
        [DllImport("user32.dll")]
        static extern IntPtr GetDC(IntPtr window);

        [DllImport("user32.dll")]
        static extern int ReleaseDC(IntPtr window, IntPtr dc);

        [DllImport("gdi32.dll")]
        static extern IntPtr CreateCompatibleDC(IntPtr dc);

        [DllImport("gdi32.dll")]
        static extern IntPtr CreateCompatibleBitmap(IntPtr dc, int width, int height);

        [DllImport("gdi32.dll")]
        static extern IntPtr SelectObject(IntPtr dc, IntPtr obj);

        [DllImport("gdi32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        static extern bool DeleteObject(IntPtr obj);

        [DllImport("gdi32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        static extern bool DeleteDC(IntPtr dc);

        [DllImport("gdi32.dll")]
        static extern int SetStretchBltMode(IntPtr dc, int mode);

        [DllImport("gdi32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        static extern bool SetBrushOrgEx(IntPtr dc, int x, int y, IntPtr previous);

        [DllImport("gdi32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        static extern bool StretchBlt(IntPtr destination, int x, int y, int width, int height, IntPtr source,
            int sourceX, int sourceY, int sourceWidth, int sourceHeight, uint operation);

        [StructLayout(LayoutKind.Sequential)]
        struct BITMAPINFOHEADER
        {
            public uint biSize;
            public int biWidth;
            public int biHeight;
            public ushort biPlanes;
            public ushort biBitCount;
            public uint biCompression;
            public uint biSizeImage;
            public int biXPelsPerMeter;
            public int biYPelsPerMeter;
            public uint biClrUsed;
            public uint biClrImportant;
        }

        [DllImport("gdi32.dll")]
        static extern int GetDIBits(IntPtr dc, IntPtr bitmap, uint start, uint lines, byte[] bits, ref BITMAPINFOHEADER info, uint usage);

        const int HALFTONE = 4; // averages the pixels it shrinks, instead of skipping some
        const uint SRCCOPY = 0x00CC0020;
        const uint CAPTUREBLT = 0x40000000;

        /// `area` of the screen shrunk to width x height pixels, as 4 bytes a pixel (blue, green, red, unused), from the
        /// top row. Null when Windows would not do it (the screen is locked).
        public static byte[] Shrink(Rectangle area, int width, int height)
        {
            IntPtr screen = GetDC(IntPtr.Zero);
            if (screen == IntPtr.Zero) return null;
            IntPtr memory = IntPtr.Zero;
            IntPtr bitmap = IntPtr.Zero;
            IntPtr old = IntPtr.Zero;
            try
            {
                memory = CreateCompatibleDC(screen);
                bitmap = CreateCompatibleBitmap(screen, width, height);
                if (memory == IntPtr.Zero || bitmap == IntPtr.Zero) return null;
                old = SelectObject(memory, bitmap);
                SetStretchBltMode(memory, HALFTONE);
                SetBrushOrgEx(memory, 0, 0, IntPtr.Zero);
                if (!StretchBlt(memory, 0, 0, width, height, screen, area.X, area.Y, area.Width, area.Height, SRCCOPY | CAPTUREBLT)) return null;
                var info = new BITMAPINFOHEADER();
                info.biSize = (uint)Marshal.SizeOf(typeof(BITMAPINFOHEADER));
                info.biWidth = width;
                info.biHeight = -height; // top row first
                info.biPlanes = 1;
                info.biBitCount = 32;
                var pixels = new byte[width * height * 4];
                // A bitmap must not be selected into a device context while its bits are read.
                SelectObject(memory, old);
                old = IntPtr.Zero;
                int lines = GetDIBits(memory, bitmap, 0, (uint)height, pixels, ref info, 0);
                return lines == height ? pixels : null;
            }
            finally
            {
                if (old != IntPtr.Zero && memory != IntPtr.Zero) SelectObject(memory, old);
                if (bitmap != IntPtr.Zero) DeleteObject(bitmap);
                if (memory != IntPtr.Zero) DeleteDC(memory);
                ReleaseDC(IntPtr.Zero, screen);
            }
        }
    }
}
