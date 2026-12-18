// axTree: the controls of an app's window, read through UI Automation, as the Mac helper's axTree reads them through
// Accessibility (src/native/BuddyHelper.swift). The reply has the same shape:
//
//   {"gen": 1700000000001, "title": "...", "focused": "e7" | null, "secureFocused": false, "truncated": false,
//    "nodes": [{"id": "e1", "role": "AXButton", "subrole": "", "name": "Save", "depth": 1, "value": "...",
//               "secure": true, "disabled": true, "selected": true, "frame": {"x", "y", "width", "height"}}, ...]}
//
// The roles are the Mac's (AXButton, AXTextField, AXCheckBox, AXLink, AXMenuItem ...), which shared/agent and the
// agent's JavaScript turn into words. A check box, a radio button and a switch say "1" or "0" as their value. A password
// field is secure and has no value. The frame is in pixels of the whole desktop (Screens.cs), where a click goes.

using System;
using System.Collections.Generic;
using System.Threading;
using System.Windows.Automation;

namespace BuddyHelper
{
    sealed class TreeRun
    {
        public readonly object Gate = new object();
        public readonly List<Dictionary<string, object>> Nodes = new List<Dictionary<string, object>>();
        public readonly Look Look = new Look();
        public readonly HashSet<int> Windows = new HashSet<int>(); // native handles of the windows reached
        public string Title = "";
        public string FocusedId;
        public bool SecureFocused;
        public bool Truncated;
        public volatile bool Cancel;
        public int MaxNodes;
        public int Cap; // the nodes allowed so far: the popups are read first and get a part of it, the window the rest
        public int MaxDepth;
        public DateTime Deadline;
        public System.Windows.Rect Screen;
        public int TextReads = 12; // edit boxes that give no value, read through their text, so that a long list stays cheap
        public Exception Failure;
    }

    static class AxTree
    {
        // Groups with no name are left out of the list, and what is in them stays at the depth of the group.
        static readonly HashSet<string> Flatten = new HashSet<string> { "AXGroup", "AXUnknown" };

        public static Dictionary<string, object> Run(Dictionary<string, object> args)
        {
            int pid = Args.Pid(args);
            int maxNodes = Args.Clamp(Args.Int(args, "maxNodes", 600), 1, 2000);
            int maxDepth = Args.Clamp(Args.Int(args, "maxDepth", 25), 1, 40);
            if (Front.SurelyRunsAboveUs(pid)) throw new HelperError("elevated", "That app runs as administrator, so I can't look at it.");
            if (Screens.IsPasswordApp(pid, null)) throw new HelperError("password_app", "I don't look at password apps.");

            var run = new TreeRun();
            run.Look.Gen = Uia.NextGen();
            run.Look.Pid = pid;
            run.MaxNodes = maxNodes;
            run.Cap = maxNodes;
            run.MaxDepth = maxDepth;
            run.Deadline = DateTime.UtcNow.AddSeconds(5);
            System.Drawing.Rectangle screen = Screens.Virtual();
            run.Screen = new System.Windows.Rect(screen.X, screen.Y, screen.Width, screen.Height);

            IntPtr window = Uia.TopWindow(pid);
            if (window != IntPtr.Zero)
            {
                var worker = new Thread(delegate()
                {
                    try
                    {
                        Collect(run, pid, window);
                    }
                    catch (Exception e)
                    {
                        run.Failure = e;
                    }
                });
                worker.IsBackground = true;
                worker.Start();
                // An app that hangs is not waited for: what was read so far is what there is.
                if (!worker.Join(6000))
                {
                    run.Cancel = true;
                    lock (run.Gate) run.Truncated = true;
                }
            }

            List<Dictionary<string, object>> nodes;
            string title;
            string focused;
            bool truncated;
            bool secure;
            lock (run.Gate)
            {
                nodes = new List<Dictionary<string, object>>(run.Nodes);
                title = run.Title;
                focused = run.FocusedId;
                truncated = run.Truncated;
                secure = run.SecureFocused;
            }
            if (run.Failure != null && nodes.Count == 0)
            {
                Program.Log("axTree failed: " + Program.Describe(run.Failure));
                if (!(run.Failure is ElementNotAvailableException)) throw new HelperError("failed", "Something went wrong. Try again.");
            }
            Uia.Keep(run.Look);
            return Program.Obj("gen", run.Look.Gen, "title", title, "nodes", nodes, "focused", focused,
                "secureFocused", secure, "truncated", truncated);
        }

        static void Collect(TreeRun run, int pid, IntPtr window)
        {
            CacheRequest cache = Uia.NewCache();
            AutomationElement root;
            using (cache.Activate())
            {
                root = AutomationElement.FromHandle(window);
            }
            string title = "";
            try
            {
                title = (root.Cached.Name ?? "").Trim();
            }
            catch (Exception)
            {
                // A window without a title.
            }
            lock (run.Gate) run.Title = title.Length > 200 ? title.Substring(0, 200) : title;

            // The menus and popups that hang off the window are windows of their own to Windows. They are read first, with a
            // third of the nodes at most, so that a window of 600 controls cannot push an open menu out of the list.
            run.Cap = Math.Max(1, run.MaxNodes / 3);
            foreach (IntPtr popup in Uia.PopupWindows(pid, window, 3))
            {
                if (run.Cancel || run.Nodes.Count >= run.Cap) break;
                AutomationElement element;
                using (cache.Activate())
                {
                    element = Uia.OfWindow(popup);
                }
                if (element != null) Walk(run, cache, element, 0);
            }
            run.Cap = run.MaxNodes;
            // What the popups hold is skipped when the window has it as well.
            Walk(run, cache, root, 0);

            // The element with the focus, for a password field that the walk did not reach.
            try
            {
                AutomationElement focus = AutomationElement.FocusedElement;
                // Its process is the app's, or the app is in front (a Store app's frame belongs to another process).
                if (focus != null && Uia.IsPassword(focus)
                    && (focus.Current.ProcessId == pid || Front.AppPidOf(Native.GetForegroundWindow()) == pid))
                {
                    lock (run.Gate) run.SecureFocused = true;
                }
            }
            catch (Exception)
            {
                // Nothing to say about the focus.
            }
        }

        static void Walk(TreeRun run, CacheRequest cache, AutomationElement e, int depth)
        {
            if (run.Cancel || depth > run.MaxDepth) return;
            if (run.Nodes.Count >= run.Cap)
            {
                if (run.Cap == run.MaxNodes)
                {
                    lock (run.Gate) run.Truncated = true;
                }
                return;
            }
            if (DateTime.UtcNow > run.Deadline)
            {
                lock (run.Gate) run.Truncated = true;
                return;
            }
            int childDepth = depth;
            try
            {
                ControlType type = e.Cached.ControlType;
                if (type == ControlType.ScrollBar || type == ControlType.Thumb || type == ControlType.Separator) return;
                if (depth > 0 && Uia.CachedFlag(e, AutomationElement.IsOffscreenProperty)) return;
                System.Windows.Rect frame = e.Cached.BoundingRectangle;
                bool hasFrame = !frame.IsEmpty && !double.IsInfinity(frame.Width) && !double.IsInfinity(frame.Height);
                if (hasFrame && (frame.Width <= 0 || frame.Height <= 0 || !frame.IntersectsWith(run.Screen))) return;

                // A window that was read already (a popup that is also a child of the window in the tree) is not read twice.
                int handle = e.Cached.NativeWindowHandle;
                if (handle != 0)
                {
                    if (depth > 0 && run.Windows.Contains(handle)) return;
                    run.Windows.Add(handle);
                }

                string role = Uia.RoleOf(type);
                string name = (e.Cached.Name ?? "").Trim();
                string shown = name.Length > 0 ? name : (e.Cached.HelpText ?? "").Trim();
                string className = e.Cached.ClassName ?? "";
                bool toggles = e.GetCachedPropertyValue(TogglePattern.ToggleStateProperty, true) is ToggleState;
                role = Refine(role, type, className, toggles, e);

                if (role.Length > 0 && !(shown.Length == 0 && Flatten.Contains(role)))
                {
                    AddNode(run, e, depth, type, role, name, shown, className, toggles, hasFrame, frame);
                    childDepth = depth + 1;
                }
            }
            catch (ElementNotAvailableException)
            {
                return;
            }
            catch (InvalidOperationException)
            {
                return;
            }
            catch (System.Runtime.InteropServices.COMException)
            {
                return;
            }

            AutomationElementCollection kids;
            try
            {
                using (cache.Activate())
                {
                    kids = e.FindAll(TreeScope.Children, Automation.ControlViewCondition);
                }
            }
            catch (Exception)
            {
                return; // gone meanwhile, or an app that does not answer
            }
            foreach (AutomationElement kid in kids) Walk(run, cache, kid, childDepth);
        }

        /// A role that UI Automation's control type alone does not give: a text area, a toggle button, a switch.
        static string Refine(string role, ControlType type, string className, bool toggles, AutomationElement e)
        {
            if (type == ControlType.Document)
            {
                // A document that takes text (a note, a mail being written) is a text area; a page being read is not.
                bool value = Uia.CachedFlag(e, AutomationElement.IsValuePatternAvailableProperty);
                object readOnly = e.GetCachedPropertyValue(ValuePattern.IsReadOnlyProperty, true);
                return value && readOnly is bool && !(bool)readOnly ? "AXTextArea" : "AXWebArea";
            }
            if (type == ControlType.Edit && className.StartsWith("RichEdit", StringComparison.OrdinalIgnoreCase)) return "AXTextArea";
            // A button that switches on and off (Bold in a toolbar, a switch in Settings) is a check box to the agent.
            if (type == ControlType.Button && toggles) return "AXCheckBox";
            return role;
        }

        static void AddNode(TreeRun run, AutomationElement e, int depth, ControlType type, string role, string name, string shown,
            string className, bool toggles, bool hasFrame, System.Windows.Rect frame)
        {
            bool secure = type == ControlType.Edit && Uia.CachedFlag(e, AutomationElement.IsPasswordProperty);
            string subrole = "";
            if (secure) subrole = "AXSecureTextField";
            else if (className.IndexOf("ToggleSwitch", StringComparison.OrdinalIgnoreCase) >= 0 && toggles) subrole = "AXSwitch";
            else if (type == ControlType.Edit && shown.IndexOf("search", StringComparison.OrdinalIgnoreCase) >= 0) subrole = "AXSearchField";
            else if ((type == ControlType.Window && depth > 0) || className == "#32770" || className.IndexOf("ContentDialog", StringComparison.Ordinal) >= 0)
            {
                subrole = "AXDialog";
            }

            // The state, as the Mac says it: "1" or "0" for what switches on and off.
            string value = null;
            string extra = null;
            object toggle = e.GetCachedPropertyValue(TogglePattern.ToggleStateProperty, true);
            object selection = e.GetCachedPropertyValue(SelectionItemPattern.IsSelectedProperty, true);
            bool selected = selection is bool && (bool)selection;
            bool textual = Uia.IsTextType(type);
            if (!secure)
            {
                object raw = e.GetCachedPropertyValue(ValuePattern.ValueProperty, true);
                string text = raw as string;
                if (toggle is ToggleState) value = Uia.ToggleText((ToggleState)toggle);
                else if (type == ControlType.RadioButton && selection is bool) value = selected ? "1" : "0";
                else if (!string.IsNullOrEmpty(text)) value = text.Length > 300 ? text.Substring(0, 300) : text;
                else if (type == ControlType.Edit && run.TextReads > 0 && Uia.CachedFlag(e, AutomationElement.IsTextPatternAvailableProperty))
                {
                    run.TextReads--;
                    value = TextOf(e);
                }
                if (!textual)
                {
                    if (toggle is ToggleState) extra = Uia.ToggleText((ToggleState)toggle);
                    else extra = Uia.Short(text);
                }
            }

            var node = Program.Obj("id", "e" + (run.Nodes.Count + 1), "role", role, "subrole", subrole,
                "name", shown.Length > 200 ? shown.Substring(0, 200) : shown, "depth", depth);
            if (secure) node["secure"] = true;
            else if (!string.IsNullOrEmpty(value)) node["value"] = value;
            if (!e.Cached.IsEnabled) node["disabled"] = true;
            if (selected) node["selected"] = true;
            if (hasFrame) node["frame"] = Program.Obj("x", frame.X, "y", frame.Y, "width", frame.Width, "height", frame.Height);

            string id = (string)node["id"];
            var snap = new Snap();
            snap.Type = type.Id;
            snap.Name = name;
            snap.Frame = hasFrame ? frame : System.Windows.Rect.Empty;
            snap.Owner = e.Cached.ProcessId;
            snap.Extra = secure ? null : extra;
            lock (run.Gate)
            {
                run.Nodes.Add(node);
                run.Look.Refs[id] = e;
                run.Look.Snaps[id] = snap;
                if (Uia.CachedFlag(e, AutomationElement.HasKeyboardFocusProperty))
                {
                    run.FocusedId = id; // the deepest one with it, which is read last
                    if (secure) run.SecureFocused = true;
                }
            }
        }

        /// The first part of the text of an edit box that has no value (a rich one), or null.
        static string TextOf(AutomationElement e)
        {
            try
            {
                object pattern;
                if (!e.TryGetCurrentPattern(TextPattern.Pattern, out pattern)) return null;
                string text = ((TextPattern)pattern).DocumentRange.GetText(300);
                return string.IsNullOrEmpty(text) ? null : text;
            }
            catch (Exception)
            {
                return null;
            }
        }
    }
}
