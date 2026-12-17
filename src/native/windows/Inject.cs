// The real mouse and keyboard, as the computer agent uses them: every event goes through SendInput, as if the person
// did it, and carries Buddy's mark in its extra information. (Windows itself says an event was sent by a program: the
// hooks in InputWatch.cs leave those alone, so that only the person's own keys and clicks count as taking over.)

using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Threading;

namespace BuddyHelper
{
    static class Inject
    {
        public static readonly IntPtr Mark = new IntPtr(0x42554459); // "BUDY"

        const uint MOUSEEVENTF_MOVE = 0x0001;
        const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
        const uint MOUSEEVENTF_LEFTUP = 0x0004;
        const uint MOUSEEVENTF_RIGHTDOWN = 0x0008;
        const uint MOUSEEVENTF_RIGHTUP = 0x0010;
        const uint MOUSEEVENTF_WHEEL = 0x0800;
        const uint MOUSEEVENTF_HWHEEL = 0x1000;
        const uint MOUSEEVENTF_VIRTUALDESK = 0x4000;
        const uint MOUSEEVENTF_ABSOLUTE = 0x8000;
        const uint KEYEVENTF_UNICODE = 0x0004;

        // Keys that need the "extended" flag, or Windows takes them for the number pad's: the right Ctrl and Alt, the
        // Windows keys, the arrows and the block above them, Num Lock and the number pad's divide.
        static readonly HashSet<ushort> Extended = new HashSet<ushort>
        {
            0xA3, 0xA5, 0x5B, 0x5C, 0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x2D, 0x2E, 0x90, 0x6F,
        };

        /// The keyboard layout of the app in front, which the keys are for.
        public static IntPtr Layout()
        {
            uint unused;
            uint thread = Native.GetWindowThreadProcessId(Native.GetForegroundWindow(), out unused);
            return Native.GetKeyboardLayout(thread);
        }

        public static void Send(List<Native.INPUT> inputs)
        {
            if (inputs.Count == 0) return;
            Native.INPUT[] all = inputs.ToArray();
            uint sent = Native.SendInput((uint)all.Length, all, Marshal.SizeOf(typeof(Native.INPUT)));
            if (sent != all.Length)
            {
                // Windows drops what it sends to an app that runs as administrator, and reports nothing but this.
                Program.Log("Windows took " + sent + " of " + all.Length + " input events (error " + Marshal.GetLastWin32Error() + ")");
                throw new HelperError("input_blocked", "Windows would not let me do that there.");
            }
        }

        public static Native.INPUT Key(ushort vk, bool up, IntPtr layout)
        {
            var input = new Native.INPUT();
            input.type = Native.INPUT_KEYBOARD;
            input.u.ki.wVk = vk;
            input.u.ki.wScan = layout == IntPtr.Zero ? (ushort)0 : (ushort)Native.MapVirtualKeyEx(vk, Native.MAPVK_VK_TO_VSC, layout);
            input.u.ki.dwFlags = (up ? Native.KEYEVENTF_KEYUP : 0) | (Extended.Contains(vk) ? Native.KEYEVENTF_EXTENDEDKEY : 0);
            input.u.ki.dwExtraInfo = Mark;
            return input;
        }

        /// One UTF-16 unit typed as itself, whatever the keyboard layout.
        public static Native.INPUT Unicode(char unit, bool up)
        {
            var input = new Native.INPUT();
            input.type = Native.INPUT_KEYBOARD;
            input.u.ki.wVk = 0;
            input.u.ki.wScan = unit;
            input.u.ki.dwFlags = KEYEVENTF_UNICODE | (up ? Native.KEYEVENTF_KEYUP : 0);
            input.u.ki.dwExtraInfo = Mark;
            return input;
        }

        /// `key` pressed with the modifier keys `modifiers` held: they go down in their order and come up the other way round.
        public static void Chord(ushort key, List<ushort> modifiers)
        {
            IntPtr layout = Layout();
            var inputs = new List<Native.INPUT>();
            foreach (ushort modifier in modifiers) inputs.Add(Key(modifier, false, layout));
            inputs.Add(Key(key, false, layout));
            inputs.Add(Key(key, true, layout));
            for (int i = modifiers.Count - 1; i >= 0; i--) inputs.Add(Key(modifiers[i], true, layout));
            Send(inputs);
        }

        // ---- The mouse

        static Native.INPUT Mouse(uint flags, int dx, int dy, uint data)
        {
            var input = new Native.INPUT();
            input.type = Native.INPUT_MOUSE;
            input.u.mi.dx = dx;
            input.u.mi.dy = dy;
            input.u.mi.mouseData = data;
            input.u.mi.dwFlags = flags;
            input.u.mi.dwExtraInfo = Mark;
            return input;
        }

        /// The pointer to a pixel of the desktop. SendInput takes the place as a number from 0 to 65535 across the whole
        /// desktop, which can be a pixel off, so it is put right after.
        public static void MoveTo(int x, int y)
        {
            int left = Api.GetSystemMetrics(Api.SM_XVIRTUALSCREEN);
            int top = Api.GetSystemMetrics(Api.SM_YVIRTUALSCREEN);
            int width = Math.Max(2, Api.GetSystemMetrics(Api.SM_CXVIRTUALSCREEN));
            int height = Math.Max(2, Api.GetSystemMetrics(Api.SM_CYVIRTUALSCREEN));
            x = Math.Max(left, Math.Min(left + width - 1, x));
            y = Math.Max(top, Math.Min(top + height - 1, y));
            int nx = (int)Math.Round((x - left) * 65535.0 / (width - 1));
            int ny = (int)Math.Round((y - top) * 65535.0 / (height - 1));
            Send(new List<Native.INPUT> { Mouse(MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK, nx, ny, 0) });
            Native.POINT now;
            if (Api.GetCursorPos(out now) && (Math.Abs(now.X - x) > 0 || Math.Abs(now.Y - y) > 0)) Api.SetCursorPos(x, y);
            Thread.Sleep(15);
        }

        public static void ButtonDown(bool right)
        {
            Send(new List<Native.INPUT> { Mouse(right ? MOUSEEVENTF_RIGHTDOWN : MOUSEEVENTF_LEFTDOWN, 0, 0, 0) });
        }

        public static void ButtonUp(bool right)
        {
            Send(new List<Native.INPUT> { Mouse(right ? MOUSEEVENTF_RIGHTUP : MOUSEEVENTF_LEFTUP, 0, 0, 0) });
        }

        /// `count` clicks (1 to 3) at a pixel, spaced as a person's: Windows takes them as a double click and a triple.
        public static void Click(int x, int y, bool right, int count)
        {
            MoveTo(x, y);
            for (int n = 0; n < Math.Max(1, Math.Min(count, 3)); n++)
            {
                ButtonDown(right);
                Thread.Sleep(30);
                ButtonUp(right);
                Thread.Sleep(60);
            }
        }

        /// The wheel by `notches` (each one a notch of a wheel: a few lines), up or left when positive.
        public static void Wheel(bool sideways, int notches)
        {
            int delta = notches * 120;
            Send(new List<Native.INPUT> { Mouse(sideways ? MOUSEEVENTF_HWHEEL : MOUSEEVENTF_WHEEL, 0, 0, unchecked((uint)delta)) });
        }
    }
}
