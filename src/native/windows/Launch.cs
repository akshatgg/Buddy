// What the computer agent does with the PC itself: the apps that are installed, opening one, the volume, the music keys,
// and what Buddy can do at this moment (permissions). The Mac does these from JavaScript (src/main/apps.js and
// quick.js, with osascript); here they are the helper's.
//
//   apps       {}                           ->  {"apps": [{"name": "Calculator", "id": "Microsoft.WindowsCalculator_8wekyb3d8bbwe!App"}, ...]}
//   openApp    {"id": "<an id of apps>"}    ->  {"ok": true}            errors: no_app, open_failed
//   volume     {"change": "up" | "down" | "mute" | "unmute" | "set", "level"?: 0 to 100}  ->  {"ok": true}
//   media      {"change": "play" | "pause" | "next" | "previous" | "stop"}               ->  {"ok": true}
//   permissions {}  ->  {"accessibility": true, "screenRecording": true, "secureDesktop": false, "elevated": false}
//
// The apps are the ones of the Start menu: the shell's "Applications" folder, which lists the classic programs and the
// Store's apps alike, each by its name and its id (an app user model id, or the program's place for the classic ones).
// Opening is asked of the shell with that id, as a click in the Start menu would, and only ids that the list holds are opened.
// The volume and the music are the keyboard's media keys: a step of the volume is 2 percent, "set" goes to 0 first and
// then up, so it is exact to 2 percent; "mute" is the mute key, which is a switch (muting what is muted unmutes it), and
// "unmute" raises the volume by a step and lowers it again, which unmutes and is otherwise no change. play and pause are
// one key on Windows.

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Reflection;
using System.Threading;

namespace BuddyHelper
{
    static class Launch
    {
        const ushort VK_VOLUME_MUTE = 0xAD, VK_VOLUME_DOWN = 0xAE, VK_VOLUME_UP = 0xAF;
        const ushort VK_MEDIA_NEXT_TRACK = 0xB0, VK_MEDIA_PREV_TRACK = 0xB1, VK_MEDIA_STOP = 0xB2, VK_MEDIA_PLAY_PAUSE = 0xB3;

        sealed class App
        {
            public string Name;
            public string Id;
        }

        static readonly object Gate = new object();
        static List<App> known;
        static DateTime knownAt;

        // ---- apps

        public static Dictionary<string, object> Apps(Dictionary<string, object> args)
        {
            var list = new List<Dictionary<string, object>>();
            foreach (App app in ReadApps(true)) list.Add(Program.Obj("name", app.Name, "id", app.Id));
            return Program.Obj("apps", list);
        }

        /// The apps, from the shell. Kept for 5 minutes (it takes a second or so), and used from there when `useKept`.
        static List<App> ReadApps(bool useKept)
        {
            lock (Gate)
            {
                if (useKept && known != null && (DateTime.UtcNow - knownAt).TotalMinutes < 5) return known;
            }
            List<App> found = null;
            Exception failure = null;
            // The shell's objects want a thread of their own that is a single-threaded apartment.
            var thread = new Thread(delegate()
            {
                try
                {
                    found = Enumerate();
                }
                catch (Exception e)
                {
                    failure = e;
                }
            });
            thread.SetApartmentState(ApartmentState.STA);
            thread.IsBackground = true;
            thread.Start();
            if (!thread.Join(12000)) throw new HelperError("app_busy", "Windows is slow to list the apps. Try again.");
            if (failure != null || found == null)
            {
                Program.Log("could not list the apps: " + Program.Describe(failure));
                throw new HelperError("failed", "Something went wrong. Try again.");
            }
            lock (Gate)
            {
                known = found;
                knownAt = DateTime.UtcNow;
            }
            return found;
        }

        static List<App> Enumerate()
        {
            Type shellType = Type.GetTypeFromProgID("Shell.Application");
            if (shellType == null) throw new InvalidOperationException("no Shell.Application");
            object shell = Activator.CreateInstance(shellType);
            // The "Applications" folder of the shell, by its class id.
            object folder = shellType.InvokeMember("NameSpace", BindingFlags.InvokeMethod, null, shell,
                new object[] { "shell:::{4234d49b-0245-4df3-b780-3893943456e1}" });
            if (folder == null) throw new InvalidOperationException("no apps folder");
            object items = Call(folder, "Items");
            int count = (int)Get(items, "Count");
            var found = new List<App>();
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            for (int i = 0; i < count; i++)
            {
                object item = items.GetType().InvokeMember("Item", BindingFlags.InvokeMethod, null, items, new object[] { i });
                string name = (Get(item, "Name") as string ?? "").Trim();
                string id = (Get(item, "Path") as string ?? "").Trim();
                if (name.Length == 0 || id.Length == 0 || id.IndexOf('"') >= 0 || !seen.Add(id)) continue;
                var app = new App();
                app.Name = name;
                app.Id = id;
                found.Add(app);
            }
            found.Sort(delegate(App a, App b) { return string.Compare(a.Name, b.Name, StringComparison.CurrentCultureIgnoreCase); });
            return found;
        }

        static object Call(object target, string method)
        {
            return target.GetType().InvokeMember(method, BindingFlags.InvokeMethod, null, target, null);
        }

        static object Get(object target, string property)
        {
            return target.GetType().InvokeMember(property, BindingFlags.GetProperty, null, target, null);
        }

        public static Dictionary<string, object> OpenApp(Dictionary<string, object> args)
        {
            string id = Program.Get(args, "id") as string;
            if (string.IsNullOrWhiteSpace(id) || id.Length > 600 || id.IndexOf('"') >= 0) throw new HelperError("bad_request", "id is required");
            // Only an app that the shell lists: asked again once, in case it was installed since.
            if (!Listed(ReadApps(true), id) && !Listed(ReadApps(false), id)) throw new HelperError("no_app", "I couldn't find that app.");
            try
            {
                var start = new ProcessStartInfo("explorer.exe", "\"shell:AppsFolder\\" + id + "\"");
                start.UseShellExecute = false;
                start.CreateNoWindow = true;
                using (Process.Start(start))
                {
                    // explorer.exe hands it to the shell and goes.
                }
            }
            catch (Exception e)
            {
                Program.Log("could not open an app: " + Program.Describe(e));
                throw new HelperError("open_failed", "I couldn't open that app.");
            }
            return Program.Obj("ok", true);
        }

        static bool Listed(List<App> apps, string id)
        {
            foreach (App app in apps) if (string.Equals(app.Id, id, StringComparison.OrdinalIgnoreCase)) return true;
            return false;
        }

        // ---- volume and music

        public static Dictionary<string, object> Volume(Dictionary<string, object> args)
        {
            string change = Program.Get(args, "change") as string ?? "";
            var keys = new List<ushort>();
            switch (change)
            {
                case "up":
                    for (int i = 0; i < 6; i++) keys.Add(VK_VOLUME_UP); // 12 percent, as the Mac's
                    break;
                case "down":
                    for (int i = 0; i < 6; i++) keys.Add(VK_VOLUME_DOWN);
                    break;
                case "mute":
                    keys.Add(VK_VOLUME_MUTE);
                    break;
                case "unmute":
                    keys.Add(VK_VOLUME_UP);
                    keys.Add(VK_VOLUME_DOWN);
                    break;
                case "set":
                    double level;
                    if (!Args.Number(Program.Get(args, "level"), out level)) throw new HelperError("bad_request", "level is required");
                    int steps = (int)Math.Round(Math.Max(0, Math.Min(100, level)) / 2);
                    for (int i = 0; i < 50; i++) keys.Add(VK_VOLUME_DOWN);
                    for (int i = 0; i < steps; i++) keys.Add(VK_VOLUME_UP);
                    break;
                default:
                    throw new HelperError("bad_request", "change must be up, down, mute, unmute or set");
            }
            Tap(keys);
            return Program.Obj("ok", true);
        }

        public static Dictionary<string, object> Media(Dictionary<string, object> args)
        {
            string change = Program.Get(args, "change") as string ?? "";
            ushort key;
            switch (change)
            {
                case "play":
                case "pause":
                case "playpause":
                    key = VK_MEDIA_PLAY_PAUSE;
                    break;
                case "next":
                    key = VK_MEDIA_NEXT_TRACK;
                    break;
                case "previous":
                    key = VK_MEDIA_PREV_TRACK;
                    break;
                case "stop":
                    key = VK_MEDIA_STOP;
                    break;
                default:
                    throw new HelperError("bad_request", "change must be play, pause, next, previous or stop");
            }
            Tap(new List<ushort> { key });
            return Program.Obj("ok", true);
        }

        /// Each key pressed and let go, in order, in one go.
        static void Tap(List<ushort> keys)
        {
            var inputs = new List<Native.INPUT>();
            foreach (ushort key in keys)
            {
                inputs.Add(Inject.Key(key, false, IntPtr.Zero));
                inputs.Add(Inject.Key(key, true, IntPtr.Zero));
            }
            Inject.Send(inputs);
        }

        // ---- permissions

        /// Windows asks for no permission to read another app or to send keys, so what can be told is whether it can be
        /// done now: not while the screen is locked or a prompt that only the system may see is up (the secure desktop),
        /// and not into an app that runs as administrator unless Buddy does too.
        public static Dictionary<string, object> Permissions()
        {
            bool reachable = false;
            IntPtr desktop = Api.OpenInputDesktop(0, false, Api.DESKTOP_SWITCHDESKTOP);
            if (desktop != IntPtr.Zero)
            {
                reachable = true;
                Api.CloseDesktop(desktop);
            }
            return Program.Obj("accessibility", reachable, "screenRecording", reachable, "secureDesktop", !reachable,
                "elevated", IsElevated());
        }

        static bool IsElevated()
        {
            try
            {
                using (var identity = System.Security.Principal.WindowsIdentity.GetCurrent())
                {
                    return new System.Security.Principal.WindowsPrincipal(identity).IsInRole(System.Security.Principal.WindowsBuiltInRole.Administrator);
                }
            }
            catch (Exception)
            {
                return false;
            }
        }
    }
}
