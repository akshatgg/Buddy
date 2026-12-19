// screenshotScreen and screenshotRegion: a picture of the screen, as the Mac helper's (src/native/BuddyHelper.swift).
//
//   screenshotScreen  {"pid"?, "maxEdge"?: 1280, "excludeExes"?: ["keepass.exe"]}
//   screenshotRegion  {"x", "y", "w", "h", "maxEdge"?: 1024, "pid"?, "excludeExes"?}
//   reply             {"image": "<JPEG, base64>", "width": 1280, "height": 720, "origin": {"x", "y"}, "pointsPerPixel": 1.5}
//   errors            bad_request (a region that is not on the screen), no_window, capture_failed
//
// "Points" on Windows are pixels of the whole desktop as this helper sees it (Screens.cs): the same numbers that click,
// hitTest and every element's frame use. A pixel (px, py) of the picture is the point
//   origin.x + px * pointsPerPixel, origin.y + py * pointsPerPixel.
// screenshotScreen is one screen, as on the Mac: the one that holds the window of `pid` (else the main one), with its
// long edge at most maxEdge. screenshotRegion is just that part, blown up to at most 4 times, again with its long edge
// at most maxEdge. The mouse pointer is not in the picture, and neither are Buddy's own windows: one that leaves
// pictures of itself out (Electron's content protection) is not captured, and any other is painted over in grey.
// Every visible window of a password manager is painted over in black, wherever it is on the screen: the built-in list
// (Screens.cs) and the program file names of `excludeExes` (the Mac's `excludeBundles`, which is not used here).

using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;

namespace BuddyHelper
{
    static class Shots
    {
        const long JpegQuality = 70;

        public static Dictionary<string, object> Screen(Dictionary<string, object> args)
        {
            int maxEdge = Args.Clamp(Args.Int(args, "maxEdge", 1280), 320, 1568);
            return Take(Args.OptionalPid(args), maxEdge, null, Screens.ExcludedFrom(args));
        }

        public static Dictionary<string, object> Region(Dictionary<string, object> args)
        {
            double x, y, w, h;
            if (!Args.Number(Program.Get(args, "x"), out x) || !Args.Number(Program.Get(args, "y"), out y)
                || !Args.Number(Program.Get(args, "w"), out w) || !Args.Number(Program.Get(args, "h"), out h) || w < 1 || h < 1)
            {
                throw new HelperError("bad_request", "a region needs x, y, w and h");
            }
            int maxEdge = Args.Clamp(Args.Int(args, "maxEdge", 1024), 64, 1568);
            // Whole pixels, outwards: the part that was asked for is all in the picture.
            int left = (int)Math.Floor(Math.Max(-1000000, Math.Min(1000000, x)));
            int top = (int)Math.Floor(Math.Max(-1000000, Math.Min(1000000, y)));
            int right = (int)Math.Ceiling(Math.Max(-1000000, Math.Min(1000000, x + w)));
            int bottom = (int)Math.Ceiling(Math.Max(-1000000, Math.Min(1000000, y + h)));
            return Take(Args.OptionalPid(args), maxEdge, Rectangle.FromLTRB(left, top, right, bottom), Screens.ExcludedFrom(args));
        }

        static Dictionary<string, object> Take(int pid, int maxEdge, Rectangle? region, HashSet<string> excluded)
        {
            Display display;
            Rectangle shown;
            if (region.HasValue)
            {
                Rectangle asked = region.Value;
                display = Screens.DisplayFor(asked);
                shown = Rectangle.Intersect(asked, display.Bounds);
                if (shown.IsEmpty || shown.Width < 1 || shown.Height < 1) throw new HelperError("bad_request", "That part is not on the screen.");
            }
            else
            {
                Rectangle around = Rectangle.Empty;
                if (pid > 0)
                {
                    IntPtr window = Uia.TopWindow(pid);
                    if (window != IntPtr.Zero) around = Screens.WindowRect(window);
                }
                display = Screens.DisplayFor(around);
                shown = display.Bounds;
            }

            int width;
            int height;
            if (region.HasValue)
            {
                double blowUp = Math.Min(4.0, (double)maxEdge / Math.Max(shown.Width, shown.Height));
                width = Math.Max(1, (int)Math.Round(shown.Width * blowUp));
                height = Math.Max(1, (int)Math.Round(shown.Height * blowUp));
            }
            else
            {
                double scale = Math.Min(1.0, (double)maxEdge / Math.Max(shown.Width, shown.Height));
                width = Math.Max(1, (int)Math.Round(shown.Width * scale));
                height = Math.Max(1, (int)Math.Round(shown.Height * scale));
            }

            try
            {
                using (Bitmap whole = Screens.Capture(shown, excluded))
                using (var picture = new Bitmap(width, height, PixelFormat.Format24bppRgb))
                {
                    using (Graphics canvas = Graphics.FromImage(picture))
                    {
                        canvas.InterpolationMode = InterpolationMode.HighQualityBicubic;
                        canvas.PixelOffsetMode = PixelOffsetMode.HighQuality;
                        canvas.DrawImage(whole, new Rectangle(0, 0, width, height), 0, 0, whole.Width, whole.Height, GraphicsUnit.Pixel);
                    }
                    return Program.Obj("image", Encode(picture), "width", width, "height", height,
                        "origin", Program.Obj("x", shown.X, "y", shown.Y), "pointsPerPixel", (double)shown.Width / width);
                }
            }
            catch (HelperError)
            {
                throw;
            }
            catch (Exception e)
            {
                // Windows' own wording is for the log; the person gets plain words.
                Program.Log("the screen capture failed: " + Program.Describe(e));
                throw new HelperError("capture_failed", "Could not take the screenshot. Try again.");
            }
        }

        static string Encode(Bitmap picture)
        {
            ImageCodecInfo jpeg = ImageCodecInfo.GetImageEncoders().First(codec => codec.FormatID == ImageFormat.Jpeg.Guid);
            using (var parameters = new EncoderParameters(1))
            using (var stream = new MemoryStream())
            {
                parameters.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, JpegQuality);
                picture.Save(stream, jpeg, parameters);
                return Convert.ToBase64String(stream.ToArray());
            }
        }
    }
}
