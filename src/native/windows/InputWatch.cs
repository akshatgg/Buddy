// Two things the helper listens for, with one keyboard hook and one mouse hook between them (as TypeWatch.cs does for
// typing), on a thread of their own that runs a message loop:
//
// watchStop {"on": true}: while the computer agent works, it says when the person wants it to stop:
//     {"event": "esc"}         the person pressed Esc
//     {"event": "took_over"}   the person pressed another key while another app than Buddy was in front, or clicked
//                              somewhere that is not one of Buddy's own windows
//   Keys and clicks that a program sent (SendInput, which is what the agent itself does) are not the person: Windows marks
//   them, and they are left alone. Answer: {"on": true}.
//
// watchKeys {"on": true}: a modifier key tapped on its own, or held to talk (src/main/key-watch.js, modifier-tap.js),
//   reported as the Mac helper reports it, so that the same detectors read it:
//     {"event": "keys", "kind": "flags", "keyCode": 61, "flags": 524352, "t": 123456}   a modifier key went down or up
//     {"event": "keys", "kind": "other"}                                               something else went down while one is held
//   keyCode and flags are the Mac's (modifier-tap.js has the table), by the key that is the same on both: Alt is Option,
//   the Windows key is Command, Ctrl is Control, Shift is Shift; Caps Lock is 57. `t` is the time in ms since the PC started.
//     {"event": "keys", "kind": "lost"}                                                the screen was locked or came back: any key
//                                                                                      that was held is not known to be
//   Answer: {"watching": true}. What the person types is never read or kept: only which modifier keys are down.
//
// A hook only puts what it saw on a queue, and a thread of its own works it out and sends it: Windows drops a hook that
// is slow, silently, and a hook that waited for anything (the lock that the writer of replies takes, a window that does
// not answer) would be slow.

using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;

namespace BuddyHelper
{
    static class InputWatch
    {
        static readonly object Gate = new object();
        static readonly object ThreadGate = new object();
        static readonly int OwnPid = Process.GetCurrentProcess().Id;

        static volatile bool keysOn;
        static volatile bool stopOn;
        static int held; // the Mac's bits of the modifier keys that are down now (modifier-tap.js: bit)

        static int escapes; // how many times the person pressed Esc while the stop watch was on
        static Thread thread;
        static uint threadId;
        static Timer watchdog;
        static bool reachable = true;
        static readonly BlockingCollection<Action> Outbox = new BlockingCollection<Action>();
        static bool outboxRunning;
        static Native.LowLevelProc onKey;
        static Native.LowLevelProc onMouse;

        /// How many times the person has pressed Esc since the helper started, while the stop watch was on. A command that
        /// takes a while (typing) looks at it between its steps.
        public static int EscapeCount
        {
            get { return Thread.VolatileRead(ref escapes); }
        }

        public static Dictionary<string, object> WatchKeys(Dictionary<string, object> args)
        {
            bool on = Args.Flag(args, "on");
            lock (Gate)
            {
                if (on && !keysOn) held = HeldNow();
                keysOn = on;
                if (on && watchdog == null)
                {
                    reachable = true;
                    watchdog = new Timer(Watch, null, 500, 500);
                }
                else if (!on && watchdog != null)
                {
                    watchdog.Dispose();
                    watchdog = null;
                }
            }
            Sync();
            return Program.Obj("watching", on);
        }

        /// While the keys are watched, twice a second: is the screen locked (or a prompt that only the system may see up)?
        /// A key let go meanwhile is never heard, so when that changes, what is held is read again and Buddy is told that
        /// it lost track.
        static void Watch(object unused)
        {
            try
            {
                IntPtr desktop = Api.OpenInputDesktop(0, false, Api.DESKTOP_SWITCHDESKTOP);
                bool now = desktop != IntPtr.Zero;
                if (now) Api.CloseDesktop(desktop);
                lock (Gate)
                {
                    if (now == reachable) return;
                    reachable = now;
                    held = now ? HeldNow() : 0;
                }
                Post(delegate() { Program.Send(Program.Obj("event", "keys", "kind", "lost")); });
            }
            catch (Exception e)
            {
                Program.Log("could not tell whether the screen is locked: " + Program.Describe(e));
            }
        }

        /// Puts work on the queue of the thread that sends it. Nothing here waits: it is called from the hooks.
        static void Post(Action work)
        {
            Outbox.Add(work);
        }

        /// The thread that sends what the hooks saw, started before the first hook.
        static void StartSender()
        {
            if (outboxRunning) return;
            outboxRunning = true;
            var sender = new Thread(delegate()
            {
                foreach (Action next in Outbox.GetConsumingEnumerable())
                {
                    try
                    {
                        next();
                    }
                    catch (Exception e)
                    {
                        Program.Log("could not report a key: " + Program.Describe(e));
                    }
                }
            });
            sender.IsBackground = true;
            sender.Start();
        }

        public static Dictionary<string, object> WatchStop(Dictionary<string, object> args)
        {
            bool on = Args.Flag(args, "on");
            stopOn = on;
            Sync();
            return Program.Obj("on", on);
        }

        /// The hooks are on while either watch is.
        static void Sync()
        {
            lock (ThreadGate)
            {
                StartSender();
                bool want = keysOn || stopOn;
                if (want && thread == null) Begin();
                else if (!want && thread != null) End();
            }
        }

        static void Begin()
        {
            var ready = new ManualResetEvent(false);
            bool started = false;
            onKey = OnKey;
            onMouse = OnMouse;
            var run = new Thread(delegate()
            {
                IntPtr keyHook = IntPtr.Zero;
                IntPtr mouseHook = IntPtr.Zero;
                try
                {
                    threadId = Native.GetCurrentThreadId();
                    IntPtr module = Native.GetModuleHandle(null);
                    keyHook = Native.SetWindowsHookEx(Native.WH_KEYBOARD_LL, onKey, module, 0);
                    if (keyHook == IntPtr.Zero)
                    {
                        Program.Log("could not watch the keys (error " + Marshal.GetLastWin32Error() + ")");
                        return;
                    }
                    mouseHook = Native.SetWindowsHookEx(Native.WH_MOUSE_LL, onMouse, module, 0);
                    if (mouseHook == IntPtr.Zero) Program.Log("could not watch the clicks (error " + Marshal.GetLastWin32Error() + ")");
                    started = true;
                    ready.Set();
                    // The hooks are called inside GetMessage; nothing else comes to this thread but the WM_QUIT of End.
                    Native.MSG message;
                    while (Native.GetMessage(out message, IntPtr.Zero, 0, 0) > 0)
                    {
                    }
                }
                finally
                {
                    if (mouseHook != IntPtr.Zero) Native.UnhookWindowsHookEx(mouseHook);
                    if (keyHook != IntPtr.Zero) Native.UnhookWindowsHookEx(keyHook);
                    ready.Set();
                }
            });
            run.IsBackground = true;
            // Windows gives a keyboard hook little time before it skips it, and then drops it.
            run.Priority = ThreadPriority.AboveNormal;
            run.Start();
            ready.WaitOne(2000);
            if (!started)
            {
                // A thread too slow to start must not go on watching once this has given up on it.
                if (threadId != 0) Native.PostThreadMessage(threadId, Native.WM_QUIT, UIntPtr.Zero, IntPtr.Zero);
                keysOn = false;
                stopOn = false;
                throw new HelperError("failed", "Something went wrong. Try again.");
            }
            thread = run;
        }

        static void End()
        {
            Native.PostThreadMessage(threadId, Native.WM_QUIT, UIntPtr.Zero, IntPtr.Zero);
            if (!thread.Join(1000)) Program.Log("the key watch did not stop within a second");
            thread = null;
        }

        // ---- The modifier keys, in the Mac's numbers

        const int LeftControl = 0x01, LeftShift = 0x02, RightShift = 0x04, LeftCommand = 0x08, RightCommand = 0x10,
            LeftOption = 0x20, RightOption = 0x40, RightControl = 0x2000;
        const int AnyShift = 0x20000, AnyControl = 0x40000, AnyOption = 0x80000, AnyCommand = 0x100000;
        const int CapsLockKey = 57;

        /// The Mac's key code and flag bit of a modifier key, by its virtual key; false for any other key.
        static bool Modifier(int vk, out int code, out int bit)
        {
            switch (vk)
            {
                case 0x5B: code = 55; bit = LeftCommand; return true;
                case 0x5C: code = 54; bit = RightCommand; return true;
                case 0xA0: code = 56; bit = LeftShift; return true;
                case 0xA1: code = 60; bit = RightShift; return true;
                case 0xA4: code = 58; bit = LeftOption; return true;
                case 0xA5: code = 61; bit = RightOption; return true;
                case 0xA2: code = 59; bit = LeftControl; return true;
                case 0xA3: code = 62; bit = RightControl; return true;
            }
            code = 0;
            bit = 0;
            return false;
        }

        static bool IsAnyModifier(int vk)
        {
            return vk == 0x10 || vk == 0x11 || vk == 0x12 || vk == 0x14 || (vk >= 0xA0 && vk <= 0xA5) || vk == 0x5B || vk == 0x5C;
        }

        static int HeldNow()
        {
            int bits = 0;
            foreach (int vk in new int[] { 0x5B, 0x5C, 0xA0, 0xA1, 0xA4, 0xA5, 0xA2, 0xA3 })
            {
                int code;
                int bit;
                if (Modifier(vk, out code, out bit) && (Native.GetAsyncKeyState(vk) & 0x8000) != 0) bits |= bit;
            }
            return bits;
        }

        /// The Mac's flags for the keys that are down: each key's own bit, and the one for either side of its kind.
        static int FlagsOf(int bits)
        {
            int flags = bits;
            if ((bits & (LeftShift | RightShift)) != 0) flags |= AnyShift;
            if ((bits & (LeftControl | RightControl)) != 0) flags |= AnyControl;
            if ((bits & (LeftOption | RightOption)) != 0) flags |= AnyOption;
            if ((bits & (LeftCommand | RightCommand)) != 0) flags |= AnyCommand;
            return flags;
        }

        // ---- The hooks

        static IntPtr OnKey(int code, IntPtr message, IntPtr data)
        {
            if (code >= 0)
            {
                try
                {
                    int kind = message.ToInt32();
                    bool down = kind == Native.WM_KEYDOWN || kind == Native.WM_SYSKEYDOWN;
                    bool up = kind == (int)Api.WM_KEYUP || kind == (int)Api.WM_SYSKEYUP;
                    var key = (Native.KBDLLHOOKSTRUCT)Marshal.PtrToStructure(data, typeof(Native.KBDLLHOOKSTRUCT));
                    // Keys a program sent are not the person: the agent's own, among them.
                    if ((down || up) && (key.flags & Native.LLKHF_INJECTED) == 0)
                    {
                        int vk = (int)key.vkCode;
                        if (keysOn) Keys(vk, down);
                        if (stopOn && down) Stopping(vk);
                    }
                }
                catch (Exception e)
                {
                    Program.Log("could not read a key: " + Program.Describe(e));
                }
            }
            return Native.CallNextHookEx(IntPtr.Zero, code, message, data);
        }

        static void Keys(int vk, bool down)
        {
            // What is down is read from the keyboard on every event, not remembered from the last one: a key let go while
            // the screen was locked is never heard, and would stay held for good. The key of this event is not in what
            // Windows says yet, so it is set by hand.
            int actual = HeldNow();
            int keyCode;
            int bit;
            if (Modifier(vk, out keyCode, out bit))
            {
                int flags;
                lock (Gate)
                {
                    int now = down ? actual | bit : actual & ~bit;
                    if (now == held) return; // the key repeating, or one released that was never seen going down
                    held = now;
                    flags = FlagsOf(now);
                }
                Report(keyCode, flags);
                return;
            }
            lock (Gate) held = actual;
            if (vk == 0x14)
            {
                // Caps Lock: one report for each press, as the Mac says it.
                if (down) Report(CapsLockKey, FlagsOf(actual));
                return;
            }
            // Anything else going down while a modifier is held spoils a tap (modifier-tap.js).
            if (down && !IsAnyModifier(vk) && actual != 0) Post(delegate() { Program.Send(Program.Obj("event", "keys", "kind", "other")); });
        }

        static void Report(int keyCode, int flags)
        {
            long at = (long)Api.GetTickCount64();
            Post(delegate() { Program.Send(Program.Obj("event", "keys", "kind", "flags", "keyCode", keyCode, "flags", flags, "t", at)); });
        }

        /// A key went down: Esc stops the agent, and any other key typed in an app that is not Buddy takes over from it.
        static void Stopping(int vk)
        {
            if (vk == 0x1B)
            {
                Interlocked.Increment(ref escapes);
                Post(delegate() { Program.Send(Program.Obj("event", "esc")); });
                return;
            }
            if (IsAnyModifier(vk)) return; // a modifier on its own is not typing
            int front = Front.PidOf(Native.GetForegroundWindow());
            if (front != Program.OwnerPid && front != OwnPid) Post(delegate() { Program.Send(Program.Obj("event", "took_over")); });
        }

        static IntPtr OnMouse(int code, IntPtr message, IntPtr data)
        {
            if (code >= 0)
            {
                try
                {
                    int kind = message.ToInt32();
                    bool left = kind == Native.WM_LBUTTONDOWN;
                    bool right = kind == Native.WM_RBUTTONDOWN;
                    bool other = kind == Native.WM_MBUTTONDOWN || kind == Native.WM_XBUTTONDOWN || kind == (int)Api.WM_MOUSEWHEEL
                        || kind == (int)Api.WM_MOUSEHWHEEL;
                    if (left || right || other)
                    {
                        var mouse = (Native.MSLLHOOKSTRUCT)Marshal.PtrToStructure(data, typeof(Native.MSLLHOOKSTRUCT));
                        // The agent's own clicks (and scrolls) were sent by a program: Windows says so.
                        if ((mouse.flags & Native.LLMHF_INJECTED) == 0)
                        {
                            if (keysOn && held != 0) Post(delegate() { Program.Send(Program.Obj("event", "keys", "kind", "other")); });
                            // Whose window is there is asked off the hook: asking a window can wait for it.
                            if (stopOn && (left || right))
                            {
                                int x = mouse.pt.X;
                                int y = mouse.pt.Y;
                                Post(delegate()
                                {
                                    if (!Screens.BuddyAt(x, y)) Program.Send(Program.Obj("event", "took_over"));
                                });
                            }
                        }
                    }
                }
                catch (Exception e)
                {
                    Program.Log("could not read a click: " + Program.Describe(e));
                }
            }
            return Native.CallNextHookEx(IntPtr.Zero, code, message, data);
        }
    }
}
