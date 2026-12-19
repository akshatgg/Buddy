// What the computer agent's commands share about UI Automation: the roles the Mac's words are made of, looks (one per
// axTree call) with a snapshot of each element, the check that an id still names what was read, and a way to ask an app
// something within a time. UI Automation is the Windows way to read and use the controls of another app; the roles are
// named as the Mac helper names them (AXButton, AXTextField, ...), so that the same JavaScript reads both.

using System;
using System.Collections.Generic;
using System.Runtime.ExceptionServices;
using System.Threading;
using System.Windows.Automation;

namespace BuddyHelper
{
    /// What an element was when it was read: enough to tell, right before acting, that the id still names the same
    /// thing (as AXSnap on the Mac). `Name` is the name the app gives it, never the text of a text field.
    sealed class Snap
    {
        public int Type;
        public string Name;
        public System.Windows.Rect Frame;
        public int Owner;
        public string Extra;
    }

    /// One look (one axTree call): the elements by id, and what each one was.
    sealed class Look
    {
        public long Gen;
        public int Pid;
        public readonly Dictionary<string, AutomationElement> Refs = new Dictionary<string, AutomationElement>();
        public readonly Dictionary<string, Snap> Snaps = new Dictionary<string, Snap>();
    }

    static class Uia
    {
        const int LooksKept = 8;
        static readonly object LookLock = new object();
        static readonly List<Look> Looks = new List<Look>();
        // Looks are numbered from the time, so that after the helper restarts an id of the old helper is never a new look's.
        static long lastGen = (long)(DateTime.UtcNow - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds;

        /// The Mac's role for each of UI Automation's control types.
        static readonly Dictionary<int, string> Roles = new Dictionary<int, string>
        {
            { ControlType.Button.Id, "AXButton" }, { ControlType.Calendar.Id, "AXGroup" }, { ControlType.CheckBox.Id, "AXCheckBox" },
            { ControlType.ComboBox.Id, "AXComboBox" }, { ControlType.Custom.Id, "AXUnknown" }, { ControlType.DataGrid.Id, "AXTable" },
            { ControlType.DataItem.Id, "AXRow" }, { ControlType.Document.Id, "AXWebArea" }, { ControlType.Edit.Id, "AXTextField" },
            { ControlType.Group.Id, "AXGroup" }, { ControlType.Header.Id, "AXGroup" }, { ControlType.HeaderItem.Id, "AXColumn" },
            { ControlType.Hyperlink.Id, "AXLink" }, { ControlType.Image.Id, "AXImage" }, { ControlType.List.Id, "AXList" },
            { ControlType.ListItem.Id, "AXRow" }, { ControlType.Menu.Id, "AXMenu" }, { ControlType.MenuBar.Id, "AXMenuBar" },
            { ControlType.MenuItem.Id, "AXMenuItem" }, { ControlType.Pane.Id, "AXGroup" }, { ControlType.ProgressBar.Id, "AXProgressIndicator" },
            { ControlType.RadioButton.Id, "AXRadioButton" }, { ControlType.ScrollBar.Id, "AXScrollBar" }, { ControlType.Separator.Id, "AXSplitter" },
            { ControlType.Slider.Id, "AXSlider" }, { ControlType.Spinner.Id, "AXIncrementor" }, { ControlType.SplitButton.Id, "AXMenuButton" },
            { ControlType.StatusBar.Id, "AXGroup" }, { ControlType.Tab.Id, "AXTabGroup" }, { ControlType.TabItem.Id, "AXTab" },
            { ControlType.Table.Id, "AXTable" }, { ControlType.Text.Id, "AXStaticText" }, { ControlType.Thumb.Id, "AXValueIndicator" },
            { ControlType.TitleBar.Id, "AXGroup" }, { ControlType.ToolBar.Id, "AXToolbar" }, { ControlType.ToolTip.Id, "AXHelpTag" },
            { ControlType.Tree.Id, "AXOutline" }, { ControlType.TreeItem.Id, "AXRow" }, { ControlType.Window.Id, "AXWindow" },
        };

        public static string RoleOf(ControlType type)
        {
            string role;
            return type != null && Roles.TryGetValue(type.Id, out role) ? role : "AXUnknown";
        }

        /// The kinds of element a click through UI Automation may press (the Mac's axPressRoles).
        public static bool IsPressType(ControlType type)
        {
            return type == ControlType.Button || type == ControlType.CheckBox || type == ControlType.RadioButton
                || type == ControlType.MenuItem || type == ControlType.SplitButton || type == ControlType.Hyperlink
                || type == ControlType.TabItem;
        }

        /// Kinds of element that take text: a real click puts the cursor where it was clicked, so these are never pressed.
        public static bool IsTextType(ControlType type)
        {
            return type == ControlType.Edit || type == ControlType.ComboBox || type == ControlType.Document;
        }

        // ---- Asking an app within a time

        /// Runs `work` on a thread of its own and waits `milliseconds` for it. An app that hangs must not hang the helper
        /// for longer than Buddy waits for it (the helper is restarted then, and the person loses what was in hand): so
        /// this gives up with app_busy, and the thread is left to finish by itself. What `work` throws comes out here.
        public static T Within<T>(int milliseconds, Func<T> work)
        {
            T result = default(T);
            Exception failure = null;
            var thread = new Thread(delegate()
            {
                try
                {
                    result = work();
                }
                catch (Exception e)
                {
                    failure = e;
                }
            });
            thread.IsBackground = true;
            thread.Start();
            if (!thread.Join(milliseconds)) throw new HelperError("app_busy", "That app is not answering right now.");
            if (failure != null) ExceptionDispatchInfo.Capture(failure).Throw();
            return result;
        }

        public static void Within(int milliseconds, Action work)
        {
            Within<bool>(milliseconds, delegate()
            {
                work();
                return true;
            });
        }

        /// The time a command has left, which is always less than what Buddy waits for the helper (DEFAULT_TIMEOUTS in
        /// src/main/helper.js: past it Buddy stops the helper). Every wait inside a command is asked of this, so that the
        /// parts add up to less than the whole.
        public sealed class Budget
        {
            readonly DateTime end;

            public Budget(int milliseconds)
            {
                end = DateTime.UtcNow.AddMilliseconds(milliseconds);
            }

            /// `cap` or what is left, the least of the two. app_busy once next to nothing is left.
            public int Left(int cap)
            {
                int left = (int)(end - DateTime.UtcNow).TotalMilliseconds;
                if (left < 150) throw new HelperError("app_busy", "That app is not answering right now.");
                return Math.Min(cap, left);
            }
        }

        // ---- Looks

        public static long NextGen()
        {
            lock (LookLock) return ++lastGen;
        }

        /// Remembers a look and forgets the ones before the last 8.
        public static void Keep(Look look)
        {
            lock (LookLock)
            {
                Looks.Add(look);
                if (Looks.Count > LooksKept) Looks.RemoveRange(0, Looks.Count - LooksKept);
            }
        }

        static HelperError Stale(string reason)
        {
            return new HelperError("stale_id", "That is not on the screen any more (" + reason + "). Look again.");
        }

        /// The element of {gen, id} when it is still the one that was read: the look is one of the last 8, the element is
        /// still there, in the same process, with the same kind and name (and value, for what is not a text field), and
        /// has not moved more than 2 pixels. Otherwise stale_id.
        public static AutomationElement Ref(Dictionary<string, object> args, int pid)
        {
            long gen;
            string id = Program.Get(args, "id") as string;
            if (id == null || !Args.Long(Program.Get(args, "gen"), out gen)) throw new HelperError("bad_request", "gen and id are required");
            Look look = null;
            lock (LookLock)
            {
                foreach (Look kept in Looks) if (kept.Gen == gen) look = kept;
            }
            AutomationElement element = null;
            Snap snap = null;
            if (look != null)
            {
                look.Refs.TryGetValue(id, out element);
                look.Snaps.TryGetValue(id, out snap);
            }
            if (look == null || element == null || snap == null) throw Stale("an old look");
            if (look.Pid != pid) throw Stale("another app");
            Snap now = Read(element, snap.Extra != null);
            if (now == null) throw Stale("gone");
            if (now.Owner != snap.Owner) throw Stale("another app");
            if (now.Type != snap.Type) throw Stale("its kind changed");
            if (now.Name != snap.Name) throw Stale("its name changed");
            if (snap.Frame.IsEmpty != now.Frame.IsEmpty) throw Stale("it moved");
            if (!snap.Frame.IsEmpty)
            {
                // The corner: a field may grow as text goes in.
                double moved = Math.Max(Math.Abs(now.Frame.X - snap.Frame.X), Math.Abs(now.Frame.Y - snap.Frame.Y));
                if (moved > 2) throw Stale("it moved");
            }
            if (snap.Extra != null && snap.Extra != now.Extra) throw Stale("it changed");
            return element;
        }

        /// The element now, as a snapshot, or null when it is gone.
        public static Snap Read(AutomationElement e, bool wantExtra)
        {
            try
            {
                AutomationElement.AutomationElementInformation info = e.Current;
                var snap = new Snap();
                snap.Type = info.ControlType.Id;
                snap.Name = (info.Name ?? "").Trim();
                snap.Frame = info.BoundingRectangle;
                snap.Owner = info.ProcessId;
                snap.Extra = wantExtra ? ExtraNow(e) : null;
                return snap;
            }
            catch (Exception)
            {
                return null;
            }
        }

        /// The state of an element that is not a text field, as a short text: a switch's, else its value, else "". The
        /// walk (AxTree) writes the same text from what it read.
        static string ExtraNow(AutomationElement e)
        {
            object pattern;
            if (e.TryGetCurrentPattern(TogglePattern.Pattern, out pattern)) return ToggleText(((TogglePattern)pattern).Current.ToggleState);
            if (e.TryGetCurrentPattern(ValuePattern.Pattern, out pattern)) return Short(((ValuePattern)pattern).Current.Value);
            return "";
        }

        public static string ToggleText(ToggleState state)
        {
            return state == ToggleState.On ? "1" : state == ToggleState.Off ? "0" : "2";
        }

        public static string Short(string text)
        {
            text = text ?? "";
            return text.Length > 200 ? text.Substring(0, 200) : text;
        }

        // ---- What is read from many elements at once

        /// What a walk asks of every element it reaches, in one call to the app.
        public static CacheRequest NewCache()
        {
            var cache = new CacheRequest();
            cache.TreeFilter = Automation.ControlViewCondition;
            cache.Add(AutomationElement.ControlTypeProperty);
            cache.Add(AutomationElement.NameProperty);
            cache.Add(AutomationElement.HelpTextProperty);
            cache.Add(AutomationElement.BoundingRectangleProperty);
            cache.Add(AutomationElement.IsEnabledProperty);
            cache.Add(AutomationElement.IsPasswordProperty);
            cache.Add(AutomationElement.IsOffscreenProperty);
            cache.Add(AutomationElement.HasKeyboardFocusProperty);
            cache.Add(AutomationElement.ProcessIdProperty);
            cache.Add(AutomationElement.ClassNameProperty);
            cache.Add(AutomationElement.NativeWindowHandleProperty);
            cache.Add(AutomationElement.IsTextPatternAvailableProperty);
            cache.Add(AutomationElement.IsValuePatternAvailableProperty);
            cache.Add(ValuePattern.ValueProperty);
            cache.Add(ValuePattern.IsReadOnlyProperty);
            cache.Add(TogglePattern.ToggleStateProperty);
            cache.Add(SelectionItemPattern.IsSelectedProperty);
            return cache;
        }

        public static bool CachedFlag(AutomationElement e, AutomationProperty property)
        {
            object value = e.GetCachedPropertyValue(property, true);
            return value is bool && (bool)value;
        }

        // ---- Windows of an app

        /// The window to look at for `pid`: the one in front when it is the app's (a dialog that has the focus, say),
        /// else the last of its windows that was in front, else its first ordinary one. Zero when it has none.
        public static IntPtr TopWindow(int pid)
        {
            IntPtr front = Native.GetForegroundWindow();
            if (front != IntPtr.Zero && Front.AppPidOf(front) == pid && !Front.IsShellWindow(front)) return front;
            return Front.WindowFor(pid);
        }

        /// The other windows of `pid` that are on the screen: the menus and popups that hang off its main window. Not the
        /// main window itself, and no more than `limit`.
        public static List<IntPtr> PopupWindows(int pid, IntPtr main, int limit)
        {
            var found = new List<IntPtr>();
            Native.EnumWindows(delegate(IntPtr window, IntPtr unused)
            {
                if (window == main || !Native.IsWindowVisible(window) || Front.AppPidOf(window) != pid || Native.IsIconic(window)) return true;
                if (Front.IsShellWindow(window)) return true;
                string className = Front.ClassName(window);
                bool menu = className == "#32768";
                bool owned = Native.GetWindow(window, Native.GW_OWNER) == main;
                bool tool = (Native.GetWindowLong(window, Native.GWL_EXSTYLE) & Native.WS_EX_TOOLWINDOW) != 0;
                if ((menu || owned || tool) && !IsHidden(window))
                {
                    found.Add(window);
                    if (found.Count >= limit) return false;
                }
                return true;
            }, IntPtr.Zero);
            return found;
        }

        static bool IsHidden(IntPtr window)
        {
            int cloaked;
            if (Native.DwmGetWindowAttribute(window, Native.DWMWA_CLOAKED, out cloaked, 4) == 0 && cloaked != 0) return true;
            System.Drawing.Rectangle rect = Screens.WindowRect(window);
            return rect.Width < 4 || rect.Height < 4;
        }

        public static bool IsPassword(AutomationElement e)
        {
            object value = e.GetCurrentPropertyValue(AutomationElement.IsPasswordProperty);
            return value is bool && (bool)value;
        }

        /// The element of this window, or null.
        public static AutomationElement OfWindow(IntPtr window)
        {
            try
            {
                return AutomationElement.FromHandle(window);
            }
            catch (Exception)
            {
                return null;
            }
        }

        /// Is `e` what is at the point of the screen: the element there is it, inside it, or (an app that answers a hit test
        /// with something coarser) around it? False when something else is there, such as another window's control.
        public static bool IsAt(AutomationElement e, int x, int y)
        {
            try
            {
                AutomationElement hit = AutomationElement.FromPoint(new System.Windows.Point(x, y));
                if (hit == null) return true; // the app does not answer hit tests: nothing says it is covered
                TreeWalker walker = TreeWalker.ControlViewWalker;
                AutomationElement up = hit;
                for (int i = 0; i < 12 && up != null; i++)
                {
                    if (Automation.Compare(up, e)) return true;
                    up = walker.GetParent(up);
                }
                up = e;
                for (int i = 0; i < 12 && up != null; i++)
                {
                    if (Automation.Compare(up, hit)) return true;
                    up = walker.GetParent(up);
                }
                return false;
            }
            catch (ElementNotAvailableException)
            {
                return false;
            }
            catch (Exception)
            {
                return true;
            }
        }

        /// Do the focus of the app and `e` agree?
        public static bool HasFocus(AutomationElement e)
        {
            try
            {
                AutomationElement focused = AutomationElement.FocusedElement;
                return focused != null && Automation.Compare(focused, e);
            }
            catch (Exception)
            {
                return false;
            }
        }
    }
}
