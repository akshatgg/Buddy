// settle: wait for the screen, not the clock, as the Mac helper's settle does (src/native/BuddyHelper.swift).
//
//   request  {"pid": 123, "timeoutMs": 1500, "quietMs": 150}
//   reply    {"changed": true, "ms": 420, "signals": ["ax", "pixels"]}
//
// It waits until the app has changed and then stayed quiet for quietMs (changed: true), or until timeoutMs passes with
// nothing changed (changed: false). What counts as a change: anything that differs from the state recorded right before
// the act (RecordBefore: the windows, the one in front, the focused element, the title, a small grey picture of the
// window), and then anything seen while waiting: UI Automation's events for the app (focus, windows, menus, structure,
// values and names changing) and a 64 x 40 grey picture of its window every 80 ms. "signals" says which of the two were
// really watching ("ax", "pixels"): with none, changed:false means nothing.
//
// It runs on a thread of its own (Program.cs), so no other command waits for it. The pictures stay in memory only for
// the next settle; nothing is saved or sent.

using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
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
                if (Front.PidOf(window) == pid && Native.IsWindowVisible(window) && !Native.IsIconic(window)) found.Add(window.ToInt64());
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

        /// A grey picture of a window, 64 x 40 with a byte a pixel; null when it cannot be taken.
        static byte[] GreyPicture(IntPtr window)
        {
            try
            {
                Rectangle area = Rectangle.Intersect(Screens.WindowRect(window), Screens.Virtual());
                if (area.Width < 8 || area.Height < 8 || !Native.IsWindowVisible(window) || Native.IsIconic(window)) return null;
                using (Bitmap whole = Screens.Capture(area))
                using (var small = new Bitmap(64, 40, PixelFormat.Format32bppRgb))
                {
                    using (Graphics canvas = Graphics.FromImage(small))
                    {
                        canvas.InterpolationMode = InterpolationMode.HighQualityBilinear;
                        canvas.DrawImage(whole, new Rectangle(0, 0, 64, 40), 0, 0, whole.Width, whole.Height, GraphicsUnit.Pixel);
                    }
                    BitmapData data = small.LockBits(new Rectangle(0, 0, 64, 40), ImageLockMode.ReadOnly, PixelFormat.Format32bppRgb);
                    var raw = new byte[data.Stride * 40];
                    Marshal.Copy(data.Scan0, raw, 0, raw.Length);
                    small.UnlockBits(data);
                    var grey = new byte[64 * 40];
                    for (int y = 0; y < 40; y++)
                    {
                        for (int x = 0; x < 64; x++)
                        {
                            int i = y * data.Stride + x * 4;
                            grey[y * 64 + x] = (byte)((raw[i + 2] * 30 + raw[i + 1] * 59 + raw[i] * 11) / 100);
                        }
                    }
                    return grey;
                }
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

            // UI Automation's events, started on a thread of their own with a short wait: an app that is slow to
            // register them is heard later, and one that does not answer at all is busy, which is a change.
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

        /// UI Automation's events for one app, while settle waits.
        sealed class Events
        {
            readonly int pid;
            readonly IntPtr window;
            readonly SettleBox box;
            readonly object gate = new object();
            readonly List<Action> undo = new List<Action>();
            bool stopped;
            bool listening;

            public Events(int pid, IntPtr window, SettleBox box)
            {
                this.pid = pid;
                this.window = window;
                this.box = box;
            }

            /// True once UI Automation's events for the app are being listened to.
            public bool Listening
            {
                get { lock (gate) return listening; }
            }

            /// Registers the handlers on a thread of its own, and waits `milliseconds` for it. False when the app took longer.
            public bool Start(int milliseconds)
            {
                var thread = new Thread(delegate()
                {
                    try
                    {
                        Register();
                    }
                    catch (Exception e)
                    {
                        Program.Log("could not listen to the app for settle: " + Program.Describe(e));
                    }
                });
                thread.IsBackground = true;
                thread.Start();
                return thread.Join(milliseconds);
            }

            bool FromApp(object sender)
            {
                try
                {
                    var element = sender as AutomationElement;
                    return element == null || element.Current.ProcessId == pid;
                }
                catch (Exception)
                {
                    return true; // gone already, or too busy to ask: either is a change
                }
            }

            /// Adds one handler, and remembers how to remove it. When settle is over already (the app was slow), it is removed at once.
            void Hold(Action add, Action remove)
            {
                lock (gate)
                {
                    if (stopped) return;
                }
                add();
                bool late;
                lock (gate)
                {
                    undo.Add(remove);
                    late = stopped;
                }
                if (late) Quietly(remove);
            }

            static void Quietly(Action action)
            {
                try
                {
                    action();
                }
                catch (Exception)
                {
                    // Gone with the element.
                }
            }

            void Register()
            {
                SettleBox changes = box;
                AutomationFocusChangedEventHandler onFocus = delegate(object sender, AutomationFocusChangedEventArgs e)
                {
                    if (FromApp(sender)) changes.Touch();
                };
                AutomationEventHandler onWindow = delegate(object sender, AutomationEventArgs e)
                {
                    if (FromApp(sender)) changes.Touch();
                };
                StructureChangedEventHandler onStructure = delegate(object sender, StructureChangedEventArgs e)
                {
                    changes.Touch();
                };
                AutomationPropertyChangedEventHandler onProperty = delegate(object sender, AutomationPropertyChangedEventArgs e)
                {
                    changes.Touch();
                };

                Hold(delegate() { Automation.AddAutomationFocusChangedEventHandler(onFocus); },
                    delegate() { Automation.RemoveAutomationFocusChangedEventHandler(onFocus); });
                lock (gate) listening = true;

                // Windows and menus open and close anywhere on the desktop: the ones of this app are the ones that count.
                AutomationElement desktop = AutomationElement.RootElement;
                AutomationEvent[] global = new AutomationEvent[]
                {
                    WindowPattern.WindowOpenedEvent, WindowPattern.WindowClosedEvent,
                    AutomationElement.MenuOpenedEvent, AutomationElement.MenuClosedEvent,
                };
                foreach (AutomationEvent kind in global)
                {
                    AutomationEvent which = kind;
                    Hold(delegate() { Automation.AddAutomationEventHandler(which, desktop, TreeScope.Subtree, onWindow); },
                        delegate() { Automation.RemoveAutomationEventHandler(which, desktop, onWindow); });
                }

                // What changes inside the app's window.
                AutomationElement root = window == IntPtr.Zero ? null : Uia.OfWindow(window);
                if (root != null)
                {
                    Hold(delegate() { Automation.AddStructureChangedEventHandler(root, TreeScope.Subtree, onStructure); },
                        delegate() { Automation.RemoveStructureChangedEventHandler(root, onStructure); });
                    Hold(delegate()
                    {
                        Automation.AddAutomationPropertyChangedEventHandler(root, TreeScope.Subtree, onProperty,
                            AutomationElement.NameProperty, ValuePattern.ValueProperty, TogglePattern.ToggleStateProperty,
                            ExpandCollapsePattern.ExpandCollapseStateProperty, SelectionItemPattern.IsSelectedProperty,
                            AutomationElement.IsEnabledProperty);
                    }, delegate() { Automation.RemoveAutomationPropertyChangedEventHandler(root, onProperty); });
                }
            }

            /// Takes the handlers away, on a thread of its own: removing them can take a while, and settle is done.
            public void StopLater()
            {
                List<Action> remove;
                lock (gate)
                {
                    stopped = true;
                    remove = new List<Action>(undo);
                    undo.Clear();
                }
                if (remove.Count == 0) return;
                var thread = new Thread(delegate()
                {
                    foreach (Action action in remove) Quietly(action);
                });
                thread.IsBackground = true;
                thread.Start();
            }
        }
    }
}
