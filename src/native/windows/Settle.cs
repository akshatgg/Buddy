// settle: wait for the screen, not the clock, as the Mac helper's settle does (src/native/BuddyHelper.swift).
//
//   request  {"pid": 123, "timeoutMs": 1500, "quietMs": 150}
//   reply    {"changed": true, "ms": 420, "signals": ["ax", "pixels"]}
//
// It waits until the app has changed and then stayed quiet for quietMs (changed: true), or until timeoutMs passes with
// nothing changed (changed: false). What counts as a change: anything that differs from the state recorded right before
// the act (RecordBefore: the windows, the one in front, the focused element, the title, a small grey picture of the
// window), and then anything seen while waiting: Windows' own events for the app's process (focus, windows, menus,
// selection, names and values changing) and a 64 x 40 grey picture of its window every 80 ms. "signals" says which of the two were
// really watching ("ax", "pixels"): with none, changed:false means nothing.
//
// It runs on a thread of its own (Program.cs), so no other command waits for it. The pictures stay in memory only for
// the next settle; nothing is saved or sent.

using System;
using System.Collections.Generic;
using System.Drawing;
using System.Threading;
using System.Windows.Automation;

namespace BuddyHelper
{
    /// What can be told about an app cheaply: its windows, the one in front, which element has the focus and the title.
    sealed class AppState
    {
        public HashSet<long> Windows = new HashSet<long>();
        public long Front;
        public string Focus = "";
        public string Title = "";
        public byte[] Grey;
        public bool Busy; // the app did not answer in time: it is changing, or hung
    }

    /// What settle has seen so far, written by UI Automation's threads and the picture watcher, read by the waiting command.
    sealed class SettleBox
    {
        readonly object gate = new object();
        DateTime? lastChange;
        bool stopped;
        int frames;

        public void Touch()
        {
            lock (gate) lastChange = DateTime.UtcNow;
        }

        public void SawFrame()
        {
            lock (gate) frames++;
        }

        public void Stop()
        {
            lock (gate) stopped = true;
        }

        public bool Stopped
        {
            get { lock (gate) return stopped; }
        }

        public int Frames
        {
            get { lock (gate) return frames; }
        }

        public DateTime? ChangedAt
        {
            get { lock (gate) return lastChange; }
        }
    }

    static class Settle
    {
        sealed class Entry<T>
        {
            public T Value;
            public DateTime At;
        }

        static readonly object Gate = new object();
        static readonly Dictionary<int, Entry<AppState>> Before = new Dictionary<int, Entry<AppState>>();
        static readonly Dictionary<long, Entry<byte[]>> Pictures = new Dictionary<long, Entry<byte[]>>();

        // ---- The state of an app

        static List<long> WindowsOf(int pid)
        {
            var found = new List<long>();
            Native.EnumWindows(delegate(IntPtr window, IntPtr unused)
            {
                if (Native.IsWindowVisible(window) && Front.AppPidOf(window) == pid && !Native.IsIconic(window)) found.Add(window.ToInt64());
                return true;
            }, IntPtr.Zero);
            return found;
        }

        /// The state of the app now. The slow parts (an app that does not answer) are given `milliseconds` and left out when late.
        static AppState StateOf(int pid, int milliseconds, bool withPicture)
        {
            var state = new AppState();
            foreach (long window in WindowsOf(pid)) state.Windows.Add(window);
            IntPtr top = Uia.TopWindow(pid);
            state.Front = top.ToInt64();
            if (top != IntPtr.Zero) state.Title = Front.TitleOf(top);
            try
            {
                state.Focus = Uia.Within(milliseconds, delegate()
                {
                    AutomationElement focused = AutomationElement.FocusedElement;
                    if (focused == null) return "";
                    int[] id = focused.GetRuntimeId();
                    return string.Join(",", Array.ConvertAll(id, delegate(int part) { return part.ToString(); }));
                });
            }
            catch (HelperError e)
            {
                // An app that is too busy to be asked: no focus to compare.
                state.Busy = e.Code == "app_busy";
            }
            catch (Exception)
            {
                // No focus to compare.
            }
            if (withPicture && top != IntPtr.Zero) state.Grey = FreshPicture(top.ToInt64()) ?? GreyPicture(top);
            return state;
        }

        /// Called right before an act that settle will follow (a click, a key, a press, a toggle, a pick): the state of
        /// the app and a small picture of its window. Without it settle could only see what changes after it starts, and
        /// an instant change (a switch, a dialog opening) would look like no change. Costs a few ms.
        public static void RecordBefore(int pid)
        {
            if (pid <= 0) return;
            try
            {
                AppState state = StateOf(pid, 250, true);
                lock (Gate)
                {
                    if (Before.Count > 8)
                    {
                        var old = new List<int>();
                        foreach (KeyValuePair<int, Entry<AppState>> pair in Before) if ((DateTime.UtcNow - pair.Value.At).TotalSeconds > 10) old.Add(pair.Key);
                        foreach (int key in old) Before.Remove(key);
                    }
                    var entry = new Entry<AppState>();
                    entry.Value = state;
                    entry.At = DateTime.UtcNow;
                    Before[pid] = entry;
                }
            }
            catch (Exception e)
            {
                Program.Log("could not record the screen before an act: " + Program.Describe(e));
            }
        }

        /// The state recorded before the act that this settle follows: used once, and only when it is recent.
        static AppState TakeBefore(int pid)
        {
            lock (Gate)
            {
                Entry<AppState> entry;
                if (!Before.TryGetValue(pid, out entry)) return null;
                Before.Remove(pid);
                return (DateTime.UtcNow - entry.At).TotalSeconds < 10 ? entry.Value : null;
            }
        }

        // ---- Pictures

        /// A grey picture of a window, 64 x 40 with a byte a pixel, shrunk by Windows as it is copied; null when it cannot be
        /// taken. The windows of a password manager are black in it, as they are in every picture, and Buddy's own grey.
        static byte[] GreyPicture(IntPtr window)
        {
            try
            {
                Rectangle area = Rectangle.Intersect(Screens.WindowRect(window), Screens.Virtual());
                if (area.Width < 8 || area.Height < 8 || !Native.IsWindowVisible(window) || Native.IsIconic(window)) return null;
                byte[] raw = Gdi.Shrink(area, 64, 40);
                if (raw == null) return null;
                var grey = new byte[64 * 40];
                for (int i = 0; i < grey.Length; i++) grey[i] = (byte)((raw[i * 4 + 2] * 30 + raw[i * 4 + 1] * 59 + raw[i * 4] * 11) / 100);
                foreach (KeyValuePair<Rectangle, bool> mask in Screens.Masks(area, null))
                {
                    Rectangle r = Rectangle.Intersect(mask.Key, area);
                    int x0 = Math.Max(0, (r.Left - area.Left) * 64 / area.Width);
                    int x1 = Math.Min(64, ((r.Right - area.Left) * 64 + area.Width - 1) / area.Width);
                    int y0 = Math.Max(0, (r.Top - area.Top) * 40 / area.Height);
                    int y1 = Math.Min(40, ((r.Bottom - area.Top) * 40 + area.Height - 1) / area.Height);
                    for (int y = y0; y < y1; y++) for (int x = x0; x < x1; x++) grey[y * 64 + x] = mask.Value ? (byte)0 : (byte)128;
                }
                return grey;
            }
            catch (Exception)
            {
                return null;
            }
        }

        /// Did the picture change? One cell far off, or three a little: a blinking text cursor (one or two cells,
        /// slightly) does not count.
        static bool Changed(byte[] a, byte[] b)
        {
            if (a.Length != b.Length) return true;
            int mild = 0;
            for (int i = 0; i < a.Length; i++)
            {
                int d = Math.Abs(a[i] - b[i]);
                if (d > 40) return true;
                if (d > 10) mild++;
            }
            return mild >= 3;
        }

        /// The picture settle saw last in that window, when it is fresh enough to be what the screen was before the act.
        static byte[] FreshPicture(long window)
        {
            lock (Gate)
            {
                Entry<byte[]> entry;
                return Pictures.TryGetValue(window, out entry) && (DateTime.UtcNow - entry.At).TotalSeconds < 1.5 ? entry.Value : null;
            }
        }

        static void Remember(long window, byte[] grey)
        {
            lock (Gate)
            {
                if (Pictures.Count > 12)
                {
                    var old = new List<long>();
                    foreach (KeyValuePair<long, Entry<byte[]>> pair in Pictures) if ((DateTime.UtcNow - pair.Value.At).TotalSeconds > 10) old.Add(pair.Key);
                    foreach (long key in old) Pictures.Remove(key);
                }
                var entry = new Entry<byte[]>();
                entry.Value = grey;
                entry.At = DateTime.UtcNow;
                Pictures[window] = entry;
            }
        }

        /// Looks at the window every 80 ms until stopped, and says when it changed. `start` is the picture the first one
        /// is compared to (the one from before the act), when there is one.
        static void WatchPictures(IntPtr window, byte[] start, SettleBox box)
        {
            byte[] basis = start ?? FreshPicture(window.ToInt64());
            while (!box.Stopped)
            {
                byte[] grey = GreyPicture(window);
                if (grey != null)
                {
                    box.SawFrame();
                    if (basis != null)
                    {
                        // The picture they are compared to stays the old one until a change is seen, so slow changes add up.
                        if (Changed(basis, grey))
                        {
                            box.Touch();
                            basis = grey;
                        }
                    }
                    else
                    {
                        basis = grey;
                    }
                    Remember(window.ToInt64(), grey);
                }
                Thread.Sleep(80);
            }
        }

        // ---- The command

        public static Dictionary<string, object> Run(Dictionary<string, object> args)
        {
            int pid = Args.Pid(args);
            double timeout = Args.Clamp(Args.Int(args, "timeoutMs", 1500), 50, 10000) / 1000.0;
            double quiet = Args.Clamp(Args.Int(args, "quietMs", 150), 10, 3000) / 1000.0;
            DateTime started = DateTime.UtcNow;
            DateTime deadline = started.AddSeconds(timeout);
            var box = new SettleBox();
            AppState before = TakeBefore(pid);

            // The pictures first: they do not wait for the app to answer.
            IntPtr window = Uia.TopWindow(pid);
            if (window != IntPtr.Zero)
            {
                byte[] basis = before != null && before.Front == window.ToInt64() ? before.Grey : null;
                var watcher = new Thread(delegate() { WatchPictures(window, basis, box); });
                watcher.IsBackground = true;
                watcher.Start();
            }

            // The app's events, started on a thread of their own with a short wait: an app that is slow to give them is
            // heard later, and one that does not answer at all is busy, which is a change.
            var events = new Events(pid, window, box);
            events.Start(150);
            // What differs from before the act already happened.
            if (before != null)
            {
                AppState now = StateOf(pid, 250, false);
                bool differs = now.Busy || !before.Windows.SetEquals(now.Windows) || before.Front != now.Front || before.Title != now.Title
                    || (before.Focus.Length > 0 && now.Focus.Length > 0 && before.Focus != now.Focus);
                if (differs) box.Touch();
            }

            bool changed = false;
            while (true)
            {
                DateTime now = DateTime.UtcNow;
                DateTime? at = box.ChangedAt;
                if (at.HasValue)
                {
                    changed = true;
                    if ((now - at.Value).TotalSeconds >= quiet) break;
                }
                if (now >= deadline) break;
                Thread.Sleep(10);
            }
            box.Stop();

            var signals = new List<string>();
            if (events.Listening) signals.Add("ax");
            if (box.Frames > 0) signals.Add("pixels");
            events.StopLater();
            return Program.Obj("changed", changed, "ms", (int)(DateTime.UtcNow - started).TotalMilliseconds, "signals", signals);
        }

        /// What Windows says an app does, while settle waits: its windows and menus opening and closing, the focus and the
        /// selection moving, names and values changing. One hook for the app's process (SetWinEventHook with its pid),
        /// not a handler for every window on the desktop, which a call of settle for each act would make slow for every
        /// app that runs. The hook is on a thread of its own, whose message loop delivers the events.
        sealed class Events
        {
            const uint SystemFirst = 0x0003; // foreground, menus, dialogs, capture
            const uint SystemLast = 0x0011;
            const uint ObjectFirst = 0x8000; // created, destroyed, shown, hidden, focus, selection, state, name, value
            const uint ObjectLast = 0x800E;
            const int ObjectCursor = -9; // the mouse pointer moving is not the app changing

            readonly int pid;
            readonly SettleBox box;
            readonly ManualResetEvent ready = new ManualResetEvent(false);
            readonly object gate = new object();
            Native.WinEventProc onEvent; // kept here, so that the garbage collector leaves the hook's callback alone
            uint threadId;
            bool listening;

            public Events(int pid, IntPtr window, SettleBox box)
            {
                this.pid = pid;
                this.box = box;
            }

            /// True once the app's events are being listened to.
            public bool Listening
            {
                get { lock (gate) return listening; }
            }

            /// Starts the hook on its thread, and waits `milliseconds` for it to be on. False when it was not yet.
            public bool Start(int milliseconds)
            {
                onEvent = delegate(IntPtr hook, uint kind, IntPtr window, int idObject, int idChild, uint eventThread, uint time)
                {
                    if (idObject != ObjectCursor) box.Touch();
                };
                var thread = new Thread(Loop);
                thread.IsBackground = true;
                thread.Start();
                return ready.WaitOne(milliseconds);
            }

            void Loop()
            {
                IntPtr system = IntPtr.Zero;
                IntPtr objects = IntPtr.Zero;
                try
                {
                    lock (gate) threadId = Native.GetCurrentThreadId();
                    system = Native.SetWinEventHook(SystemFirst, SystemLast, IntPtr.Zero, onEvent, (uint)pid, 0, Native.WINEVENT_OUTOFCONTEXT);
                    objects = Native.SetWinEventHook(ObjectFirst, ObjectLast, IntPtr.Zero, onEvent, (uint)pid, 0, Native.WINEVENT_OUTOFCONTEXT);
                    lock (gate) listening = system != IntPtr.Zero || objects != IntPtr.Zero;
                    ready.Set();
                    // The events are delivered inside GetMessage; nothing else comes to this thread but the WM_QUIT of StopLater.
                    Native.MSG message;
                    while (Native.GetMessage(out message, IntPtr.Zero, 0, 0) > 0)
                    {
                    }
                }
                catch (Exception e)
                {
                    Program.Log("could not listen to the app for settle: " + Program.Describe(e));
                }
                finally
                {
                    if (objects != IntPtr.Zero) Native.UnhookWinEvent(objects);
                    if (system != IntPtr.Zero) Native.UnhookWinEvent(system);
                    ready.Set();
                }
            }

            /// Ends the hook's thread, which takes its hooks away.
            public void StopLater()
            {
                uint id;
                lock (gate) id = threadId;
                if (id != 0) Native.PostThreadMessage(id, Native.WM_QUIT, UIntPtr.Zero, IntPtr.Zero);
            }
        }
    }
}
