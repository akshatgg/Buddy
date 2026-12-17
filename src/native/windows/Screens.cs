// Where things are on the screens. Every number in the agent's commands is in pixels of the whole desktop, as this
// helper (which is aware of the screens' scale) sees it: (0, 0) is the top left of the main screen, and a screen to
// the left of it or above it has negative numbers. That is what UI Automation's rectangles, a click and a picture's
// origin all use, so they fit together on every screen at any scale.

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;

namespace BuddyHelper
{
    sealed class Display
    {
        public Rectangle Bounds;
        public bool Primary;
    }

    static class Screens
    {
        static readonly int OwnPid = Process.GetCurrentProcess().Id;

        public static List<Display> Displays()
        {
            var found = new List<Display>();
            Api.EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, delegate(IntPtr monitor, IntPtr dc, IntPtr rect, IntPtr data)
            {
                var info = new Api.MONITORINFO();
                info.cbSize = Marshal.SizeOf(typeof(Api.MONITORINFO));
                if (Api.GetMonitorInfo(monitor, ref info))
                {
                    var one = new Display();
                    one.Bounds = Rectangle.FromLTRB(info.rcMonitor.Left, info.rcMonitor.Top, info.rcMonitor.Right, info.rcMonitor.Bottom);
                    one.Primary = (info.dwFlags & Api.MONITORINFOF_PRIMARY) != 0;
                    found.Add(one);
                }
                return true;
            }, IntPtr.Zero);
            if (found.Count == 0)
            {
                var only = new Display();
                only.Bounds = Virtual();
                only.Primary = true;
                found.Add(only);
            }
            return found;
        }

        /// All the screens together.
        public static Rectangle Virtual()
        {
            return new Rectangle(Api.GetSystemMetrics(Api.SM_XVIRTUALSCREEN), Api.GetSystemMetrics(Api.SM_YVIRTUALSCREEN),
                Math.Max(1, Api.GetSystemMetrics(Api.SM_CXVIRTUALSCREEN)), Math.Max(1, Api.GetSystemMetrics(Api.SM_CYVIRTUALSCREEN)));
        }

        /// The screen that holds the most of `area`, else the main one.
        public static Display DisplayFor(Rectangle area)
        {
            List<Display> all = Displays();
            Display best = null;
            long bestArea = 0;
            foreach (Display monitor in all)
            {
                Rectangle common = Rectangle.Intersect(monitor.Bounds, area);
                long size = common.IsEmpty ? 0 : (long)common.Width * common.Height;
                if (size > bestArea)
                {
                    best = monitor;
                    bestArea = size;
                }
            }
            if (best != null) return best;
            foreach (Display monitor in all) if (monitor.Primary) return monitor;
            return all[0];
        }

        /// What shows of a window, as Windows draws it: without the invisible borders Windows 10 and 11 put around it.
        public static Rectangle WindowRect(IntPtr window)
        {
            Native.RECT frame;
            if (Native.DwmGetWindowAttribute(window, Native.DWMWA_EXTENDED_FRAME_BOUNDS, out frame, Marshal.SizeOf(typeof(Native.RECT))) == 0
                && frame.Right > frame.Left && frame.Bottom > frame.Top)
            {
                return Rectangle.FromLTRB(frame.Left, frame.Top, frame.Right, frame.Bottom);
            }
            Native.RECT outer;
            if (!Native.GetWindowRect(window, out outer)) return Rectangle.Empty;
            return Rectangle.FromLTRB(outer.Left, outer.Top, outer.Right, outer.Bottom);
        }

        static bool Cloaked(IntPtr window)
        {
            int cloaked;
            return Native.DwmGetWindowAttribute(window, Native.DWMWA_CLOAKED, out cloaked, 4) == 0 && cloaked != 0;
        }

        public static bool IsBuddy(int pid)
        {
            return pid == Program.OwnerPid || pid == OwnPid;
        }

        /// The process that owns the topmost window at the point, not counting Buddy's own windows and windows that a
        /// click goes through (an overlay, a window that is not drawn at all): whoever a real click there would reach. 0
        /// when no window is there.
        public static int TopOwnerAt(int x, int y)
        {
            int owner = 0;
            Native.EnumWindows(delegate(IntPtr window, IntPtr unused)
            {
                if (!Native.IsWindowVisible(window) || Native.IsIconic(window) || Cloaked(window)) return true;
                int style = Native.GetWindowLong(window, Native.GWL_EXSTYLE);
                if ((style & Api.WS_EX_TRANSPARENT) != 0) return true;
                if ((style & Api.WS_EX_LAYERED) != 0)
                {
                    uint key;
                    byte alpha;
                    uint flags;
                    if (Api.GetLayeredWindowAttributes(window, out key, out alpha, out flags) && (flags & Api.LWA_ALPHA) != 0 && alpha == 0) return true;
                }
                if (!WindowRect(window).Contains(x, y)) return true;
                int pid = Front.PidOf(window);
                if (IsBuddy(pid)) return true;
                owner = pid;
                return false;
            }, IntPtr.Zero);
            return owner;
        }

        /// Is the window at the point (the one a real click there would reach, whoever's) one of Buddy's own?
        public static bool BuddyAt(int x, int y)
        {
            var point = new Native.POINT();
            point.X = x;
            point.Y = y;
            IntPtr window = Api.WindowFromPoint(point);
            if (window == IntPtr.Zero) return false;
            IntPtr root = Api.GetAncestor(window, Api.GA_ROOT);
            return IsBuddy(Front.PidOf(root == IntPtr.Zero ? window : root));
        }

        /// Windows that keep the keys and the mouse to themselves and would drop what Buddy sends: the window at the
        /// point is an app that runs as administrator.
        public static void NeedReachable(int x, int y)
        {
            int pid = TopOwnerAt(x, y);
            if (pid > 0 && !IsBuddy(pid) && Front.SurelyRunsAboveUs(pid))
            {
                throw new HelperError("elevated", "That app runs as administrator, so I can't use it.");
            }
        }

        /// Buddy's own windows on the screen, within `area`, that a picture of the screen would show. A window that
        /// excludes itself from pictures (Electron's content protection) is left out, as are the ones the mouse goes
        /// through. The rest is painted over by Mask: Buddy's own panel is not part of what the person is doing.
        public static List<Rectangle> BuddyWindows(Rectangle area)
        {
            var found = new List<Rectangle>();
            Native.EnumWindows(delegate(IntPtr window, IntPtr unused)
            {
                if (!IsBuddy(Front.PidOf(window)) || !Native.IsWindowVisible(window) || Native.IsIconic(window) || Cloaked(window)) return true;
                int style = Native.GetWindowLong(window, Native.GWL_EXSTYLE);
                if ((style & Api.WS_EX_TRANSPARENT) != 0) return true;
                uint affinity;
                if (Api.GetWindowDisplayAffinity(window, out affinity) && affinity == Api.WDA_EXCLUDEFROMCAPTURE) return true;
                Rectangle rect = WindowRect(window);
                if (!rect.IsEmpty && rect.IntersectsWith(area)) found.Add(rect);
                return true;
            }, IntPtr.Zero);
            return found;
        }

        /// Paints the windows of Buddy that BuddyWindows found grey, in a picture whose top left is `origin` on the screen.
        public static void Mask(Bitmap picture, Point origin, Rectangle area)
        {
            List<Rectangle> own = BuddyWindows(area);
            if (own.Count == 0) return;
            using (Graphics canvas = Graphics.FromImage(picture))
            using (var grey = new SolidBrush(Color.FromArgb(128, 128, 128)))
            {
                foreach (Rectangle rect in own) canvas.FillRectangle(grey, rect.X - origin.X, rect.Y - origin.Y, rect.Width, rect.Height);
            }
        }

        /// A copy of `area` of the screen, without the mouse pointer. Throws when Windows will not give it (the screen is
        /// locked, or a prompt that only the system may see is up).
        public static Bitmap Capture(Rectangle area)
        {
            var picture = new Bitmap(area.Width, area.Height, PixelFormat.Format32bppRgb);
            try
            {
                using (Graphics canvas = Graphics.FromImage(picture))
                {
                    canvas.CopyFromScreen(area.X, area.Y, 0, 0, area.Size, CopyPixelOperation.SourceCopy | CopyPixelOperation.CaptureBlt);
                }
                Mask(picture, area.Location, area);
                return picture;
            }
            catch (Exception)
            {
                picture.Dispose();
                throw;
            }
        }
    }
}
