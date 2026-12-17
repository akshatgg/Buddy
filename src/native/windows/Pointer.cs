// hitTest, click, drag and scroll: the mouse, at a point of the desktop in pixels (Screens.cs), as the Mac helper's.
//
//   hitTest  {"x", "y"}  ->  {"pid", "role", "subrole", "name", "secure", "ancestors": [{"role", "name"}, ...]}   (read only)
//   click    {"x", "y", "pid"?, "right"?, "count"?}  ->  {"ok": true, "via": "ax", "role": "AXButton"} | {"ok": true, "via": "mouse"}
//            | {"ok": true, "via": "ax", "role": "AXButton", "verified": null}   (pressed, and the app did not answer in time)
//   drag     {"from": {"x", "y"}, "to": {"x", "y"}}  ->  {"ok": true}
//   scroll   {"x"?, "y"?, "pid"?, "dir": "up"|"down"|"left"|"right", "amount"?}  ->  {"ok": true}
//
// None of them reaches a password manager (password_app) or a locked screen (secure_desktop).
//
// A click is the real mouse (SendInput) except for a single left click in a known app (pid given) where the control at
// the point is a plain button-like one, which UI Automation then presses itself (via "ax"). The rules are the Mac's:
// only when the app's own window is the one on top at the point (else the click would land on something in front: a
// prompt, another app), never on a text field (a real click puts the cursor where it was clicked) and never on a big
// container or something that cannot be told as a button.

using System;
using System.Collections.Generic;
using System.Windows.Automation;

namespace BuddyHelper
{
    static class Pointer
    {
        static System.Windows.Point At(int x, int y)
        {
            return new System.Windows.Point(x, y);
        }

        static AutomationElement Under(int x, int y)
        {
            try
            {
                return AutomationElement.FromPoint(At(x, y));
            }
            catch (Exception)
            {
                return null; // nothing there, or an app that does not answer
            }
        }

        static string NameOf(AutomationElement e)
        {
            try
            {
                string name = (e.Current.Name ?? "").Trim();
                if (name.Length == 0) name = (e.Current.HelpText ?? "").Trim();
                return name.Length > 120 ? name.Substring(0, 120) : name;
            }
            catch (Exception)
            {
                return "";
            }
        }

        // ---- hitTest

        public static Dictionary<string, object> HitTest(Dictionary<string, object> args)
        {
            int x;
            int y;
            Args.TopPoint(args, out x, out y);
            return Uia.Within(2500, delegate()
            {
                AutomationElement hit = Under(x, y);
                if (hit == null) throw new HelperError("no_element", "There is nothing I can see there.");
                var ancestors = new List<Dictionary<string, object>>();
                TreeWalker walker = TreeWalker.ControlViewWalker;
                AutomationElement node = Parent(walker, hit);
                while (node != null && ancestors.Count < 4)
                {
                    ancestors.Add(Program.Obj("role", RoleOf(node), "name", NameOf(node)));
                    node = Parent(walker, node);
                }
                bool secure = false;
                int pid = 0;
                string subrole = "";
                try
                {
                    secure = Uia.IsPassword(hit);
                    pid = hit.Current.ProcessId;
                }
                catch (Exception)
                {
                    // Gone while asked.
                }
                if (secure) subrole = "AXSecureTextField";
                return Program.Obj("pid", pid, "role", RoleOf(hit), "subrole", subrole, "name", NameOf(hit), "secure", secure,
                    "ancestors", ancestors);
            });
        }

        static AutomationElement Parent(TreeWalker walker, AutomationElement e)
        {
            try
            {
                return walker.GetParent(e);
            }
            catch (Exception)
            {
                return null;
            }
        }

        static string RoleOf(AutomationElement e)
        {
            try
            {
                return Uia.RoleOf(e.Current.ControlType);
            }
            catch (Exception)
            {
                return "";
            }
        }

        // ---- click

        public static Dictionary<string, object> Click(Dictionary<string, object> args)
        {
            int x;
            int y;
            Args.TopPoint(args, out x, out y);
            bool right = Args.Flag(args, "right");
            int count = Math.Max(1, Args.Int(args, "count", 1));
            int pid = Args.OptionalPid(args);

            Screens.NeedDesktop();
            Screens.NeedReachable(x, y, Screens.ExcludedFrom(args));
            // The waits below add up to less than the 5 seconds Buddy waits for a click (DEFAULT_TIMEOUTS in src/main/helper.js).
            bool secure = false;
            try
            {
                secure = Uia.Within(800, delegate()
                {
                    AutomationElement hit = Under(x, y);
                    return hit != null && Uia.IsPassword(hit);
                });
            }
            catch (HelperError)
            {
                // An app that does not answer is not a reason to refuse: nothing says it is a password field.
            }
            if (secure) throw new HelperError("secure_field", "I don't click into password fields.");
            if (pid > 0) Settle.RecordBefore(pid); // what settle compares the screen to

            // A single left click in a known app goes through UI Automation first; a right or double click is always real.
            if (pid > 0 && !right && count <= 1)
            {
                // Two steps: finding the control only reads, and can run out of time (the real mouse then clicks). Pressing
                // it is an act: once it has started it is never done again as a click, whatever comes of it.
                PressTarget target = null;
                try
                {
                    target = Uia.Within(1200, delegate() { return FindPress(x, y, pid); });
                }
                catch (HelperError e)
                {
                    if (e.Code != "app_busy") throw;
                }
                if (target != null)
                {
                    try
                    {
                        Uia.Within(1800, delegate() { AxAct.Press(target.Element, pid); });
                    }
                    catch (HelperError e)
                    {
                        // Pressed, and not answered in time: it may well have landed (a control that opens a dialog does
                        // not answer until it is closed). Said so, not clicked again.
                        if (e.Code == "app_busy") return Program.Obj("ok", true, "via", "ax", "role", target.Role, "verified", null);
                        throw;
                    }
                    return Program.Obj("ok", true, "via", "ax", "role", target.Role);
                }
            }
            Inject.Click(x, y, right, count);
            return Program.Obj("ok", true, "via", "mouse");
        }

        sealed class PressTarget
        {
            public AutomationElement Element;
            public string Role;
        }

        /// What a click by point inside the app presses through UI Automation: what is at the point (a hit test the app
        /// answers itself), then up to 4 parents. Only a button-like element (not too big) of the app's own process. Null
        /// when the real mouse must click instead:
        ///   - another window is on top at that point (the app's own element under it is hidden, and a click there would
        ///     land on that window: a permission prompt, a notification, another app);
        ///   - an element of another process (Buddy's own window, a window of another app);
        ///   - a text field (a real click puts the cursor where it was clicked);
        ///   - something else that can be used (a row, a group, the page: no point to press, and a calendar grid, a map or
        ///     a seek bar needs the point), or nothing there that can.
        static PressTarget FindPress(int x, int y, int pid)
        {
            if (Screens.TopOwnerAt(x, y) != pid) return null;
            AutomationElement node = Under(x, y);
            TreeWalker walker = TreeWalker.ControlViewWalker;
            for (int step = 0; step <= 4 && node != null; step++)
            {
                ControlType type;
                bool password;
                int owner;
                System.Windows.Rect frame;
                bool invoke;
                bool toggle;
                bool select;
                bool expand;
                try
                {
                    AutomationElement.AutomationElementInformation info = node.Current;
                    type = info.ControlType;
                    password = info.IsPassword;
                    owner = info.ProcessId;
                    frame = info.BoundingRectangle;
                    invoke = Has(node, AutomationElement.IsInvokePatternAvailableProperty);
                    toggle = Has(node, AutomationElement.IsTogglePatternAvailableProperty);
                    select = Has(node, AutomationElement.IsSelectionItemPatternAvailableProperty);
                    expand = Has(node, AutomationElement.IsExpandCollapsePatternAvailableProperty);
                }
                catch (Exception)
                {
                    return null;
                }
                // The window itself, or an app that answers with itself: not a control. Nor one of another process: it
                // would be pressed whoever's it is, and a click there is the real mouse's.
                if (type == ControlType.Window || owner != pid) return null;
                // The point must be inside what was found.
                if (!frame.IsEmpty)
                {
                    var inside = new System.Windows.Rect(frame.X - 1, frame.Y - 1, frame.Width + 2, frame.Height + 2);
                    if (!inside.Contains(x, y)) return null;
                }
                if (password || Uia.IsTextType(type)) return null;
                if (invoke || toggle || select || expand)
                {
                    if (!Uia.IsPressType(type)) return null;
                    if (!frame.IsEmpty && (frame.Width > 600 || frame.Height > 400)) return null;
                    var found = new PressTarget();
                    found.Element = node;
                    found.Role = Uia.RoleOf(type);
                    return found;
                }
                node = Parent(walker, node);
            }
            return null;
        }

        static bool Has(AutomationElement e, AutomationProperty available)
        {
            object value = e.GetCurrentPropertyValue(available);
            return value is bool && (bool)value;
        }

        // ---- drag and scroll

        public static Dictionary<string, object> Drag(Dictionary<string, object> args)
        {
            int fromX;
            int fromY;
            int toX;
            int toY;
            Args.Point(Program.Get(args, "from"), out fromX, out fromY);
            Args.Point(Program.Get(args, "to"), out toX, out toY);
            Screens.NeedDesktop();
            HashSet<string> excluded = Screens.ExcludedFrom(args);
            Screens.NeedReachable(fromX, fromY, excluded);
            Screens.NeedReachable(toX, toY, excluded);
            Inject.MoveTo(fromX, fromY);
            Inject.ButtonDown(false);
            try
            {
                System.Threading.Thread.Sleep(60);
                for (int n = 1; n <= 10; n++)
                {
                    double t = n / 10.0;
                    Inject.MoveTo((int)Math.Round(fromX + (toX - fromX) * t), (int)Math.Round(fromY + (toY - fromY) * t));
                    System.Threading.Thread.Sleep(20);
                }
            }
            finally
            {
                Inject.ButtonUp(false); // never left held down, whatever happened on the way
            }
            return Program.Obj("ok", true);
        }

        /// The wheel at a point: the given one, else the middle of the app's window (pid), else where the pointer is.
        public static Dictionary<string, object> Scroll(Dictionary<string, object> args)
        {
            double number;
            int x;
            int y;
            if (Args.Number(Program.Get(args, "x"), out number) && Args.Number(Program.Get(args, "y"), out number))
            {
                Args.TopPoint(args, out x, out y);
            }
            else
            {
                IntPtr window = Args.OptionalPid(args) > 0 ? Uia.TopWindow(Args.OptionalPid(args)) : IntPtr.Zero;
                if (window != IntPtr.Zero)
                {
                    System.Drawing.Rectangle rect = Screens.WindowRect(window);
                    x = rect.X + rect.Width / 2;
                    y = rect.Y + rect.Height / 2;
                }
                else
                {
                    Native.POINT now;
                    Api.GetCursorPos(out now);
                    x = now.X;
                    y = now.Y;
                }
            }
            string dir = Program.Get(args, "dir") as string ?? "down";
            if (dir != "up" && dir != "down" && dir != "left" && dir != "right") throw new HelperError("bad_request", "dir must be up, down, left or right");
            int notches = Args.Clamp(Args.Int(args, "amount", 3), 1, 20);
            Screens.NeedDesktop();
            Screens.NeedReachable(x, y, Screens.ExcludedFrom(args));
            Inject.MoveTo(x, y); // the wheel goes to the window under the pointer
            // Up and to the right are positive for the wheel; a sideways wheel is positive to the right.
            if (dir == "up") Inject.Wheel(false, notches);
            else if (dir == "down") Inject.Wheel(false, -notches);
            else if (dir == "right") Inject.Wheel(true, notches);
            else Inject.Wheel(true, -notches);
            return Program.Obj("ok", true);
        }
    }
}
