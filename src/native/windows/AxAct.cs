// axAct: acts on an element of the last looks (axTree) by its id, through UI Automation, as the Mac helper's axAct does
// through Accessibility.
//
//   request  {"pid": 123, "gen": 1700000000001, "id": "e7", "op": "press" | "setValue" | "toggle" | "pick" | "focus", "value": ...}
//   reply    {"ok": true}   and for setValue also "verified": true | false | null
//   errors   stale_id (the id no longer names what was read), not_frontmost, elevated, secure_field, not_settable, not_set,
//            focus_failed, press_failed, no_option, no_frame, app_busy, bad_request, secure_desktop (the screen is
//            locked or a prompt that only the system may see is up), password_app
//
// "menu" (the menu bar, by titles) is here too.

using System;
using System.Collections.Generic;
using System.Threading;
using System.Windows.Automation;

namespace BuddyHelper
{
    static class AxAct
    {
        public static Dictionary<string, object> Run(Dictionary<string, object> args)
        {
            int pid = Args.Pid(args);
            string op = Program.Get(args, "op") as string ?? "";
            if (op != "press" && op != "setValue" && op != "focus" && op != "toggle" && op != "pick")
            {
                throw new HelperError("bad_request", "op must be press, setValue, focus, toggle or pick");
            }
            Screens.NeedDesktop();
            if (Front.SurelyRunsAboveUs(pid)) throw new HelperError("elevated", "That app runs as administrator, so I can't use it.");
            // Less than the 6 seconds Buddy waits (DEFAULT_TIMEOUTS in src/main/helper.js), all of it: the front, the look, the act.
            var budget = new Uia.Budget(5200);
            AutomationElement e = Uia.Within(budget.Left(3000), delegate() { return Uia.Ref(args, pid); });
            if (Front.EnsureFront(pid) == null) throw new HelperError("not_frontmost", "Could not switch to that app.");
            if (op == "press" || op == "toggle" || op == "pick") Settle.RecordBefore(pid); // what settle compares the screen to

            var result = Program.Obj("ok", true);
            switch (op)
            {
                case "press":
                    Uia.Within(budget.Left(4500), delegate() { Press(e, pid); });
                    break;
                case "setValue":
                    string text = Program.Get(args, "value") as string;
                    if (text == null) throw new HelperError("bad_request", "value is required");
                    result["verified"] = Uia.Within(budget.Left(4500), delegate() { return SetValue(e, text); });
                    break;
                case "focus":
                    Uia.Within(budget.Left(3000), delegate() { Focus(e); });
                    break;
                case "toggle":
                    object want = Program.Get(args, "value");
                    bool on = !(want is bool) || (bool)want;
                    Uia.Within(budget.Left(4500), delegate() { Toggle(e, on, pid); });
                    break;
                default:
                    string option = Program.Get(args, "value") as string;
                    if (option == null) throw new HelperError("bad_request", "value is required");
                    Uia.Within(budget.Left(4500), delegate() { Pick(e, option, pid); });
                    break;
            }
            return result;
        }

        // ---- press

        /// Uses a control the way a click does: Invoke, else Toggle, else Select, else Expand or Collapse. A real click on its
        /// middle only when it has none of them. Once one of them has been started it is never done again as a click, whatever
        /// came of it: a control that acted and then said it failed would be pressed twice.
        public static void Press(AutomationElement e, int appPid)
        {
            object pattern;
            bool started = false;
            try
            {
                if (e.TryGetCurrentPattern(InvokePattern.Pattern, out pattern))
                {
                    started = true;
                    Invoke((InvokePattern)pattern);
                    return;
                }
                if (e.TryGetCurrentPattern(TogglePattern.Pattern, out pattern))
                {
                    started = true;
                    ((TogglePattern)pattern).Toggle();
                    return;
                }
                if (e.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pattern))
                {
                    started = true;
                    ((SelectionItemPattern)pattern).Select();
                    return;
                }
                if (e.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out pattern))
                {
                    started = true;
                    var expand = (ExpandCollapsePattern)pattern;
                    if (expand.Current.ExpandCollapseState == ExpandCollapseState.Collapsed) expand.Expand();
                    else expand.Collapse();
                    return;
                }
            }
            catch (ElementNotAvailableException)
            {
                throw new HelperError("stale_id", "That is not on the screen any more (gone). Look again.");
            }
            catch (Exception)
            {
                // It does not take it (disabled, or it changed): said, not clicked, once it was tried.
                if (started) throw new HelperError("press_failed", "I couldn't use that control.");
            }
            ClickCentre(e, appPid);
        }

        /// A control that opens a dialog of its own (a message box, Save as) does not answer Invoke until that dialog is
        /// closed: the call is left to finish by itself after a moment, and counts as done.
        public static void Invoke(InvokePattern invoke)
        {
            Exception failure = null;
            var thread = new Thread(delegate()
            {
                try
                {
                    invoke.Invoke();
                }
                catch (Exception e)
                {
                    failure = e;
                }
            });
            thread.IsBackground = true;
            thread.Start();
            if (!thread.Join(1500)) return;
            if (failure != null) throw new InvalidOperationException("Invoke failed", failure);
        }

        /// A real click on the middle of a control that has no pattern to use. Only when it is what shows there: the window
        /// at that point is the app's (or the control's own process), and the control is the element that is there.
        /// Otherwise something is in front of it, and the click would land on that: stale_id, covered.
        static void ClickCentre(AutomationElement e, int appPid)
        {
            System.Windows.Rect frame;
            int owner;
            try
            {
                frame = e.Current.BoundingRectangle;
                owner = e.Current.ProcessId;
            }
            catch (Exception)
            {
                throw new HelperError("no_frame", "I couldn't find where that is.");
            }
            if (frame.IsEmpty || frame.Width <= 0 || frame.Height <= 0) throw new HelperError("no_frame", "I couldn't find where that is.");
            int x = (int)Math.Round(frame.X + frame.Width / 2);
            int y = (int)Math.Round(frame.Y + frame.Height / 2);
            Screens.NeedReachable(x, y, null);
            int top = Screens.TopOwnerAt(x, y);
            if ((top != appPid && top != owner) || !Uia.IsAt(e, x, y))
            {
                throw new HelperError("stale_id", "That is not on the screen any more (covered). Look again.");
            }
            Inject.Click(x, y, false, 1);
        }

        // ---- setValue

        /// The text of an element that has a value, or null.
        public static string ReadValue(AutomationElement e)
        {
            try
            {
                object pattern;
                if (e.TryGetCurrentPattern(ValuePattern.Pattern, out pattern)) return ((ValuePattern)pattern).Current.Value;
                if (e.TryGetCurrentPattern(TextPattern.Pattern, out pattern)) return ((TextPattern)pattern).DocumentRange.GetText(200000);
            }
            catch (Exception)
            {
                // Not readable now.
            }
            return null;
        }

        /// Replaces what is in a field, then reads it back for up to 500 ms. Only a value that can be read and is what it
        /// was before means nothing was replaced (not_set); one that changed into something else is let through, as
        /// verified:false; one that cannot be read is verified:null.
        static object SetValue(AutomationElement e, string text)
        {
            if (Uia.IsPassword(e)) throw new HelperError("secure_field", "I don't type into password fields.");
            object pattern;
            if (!e.TryGetCurrentPattern(ValuePattern.Pattern, out pattern)) throw new HelperError("not_settable", "I couldn't type there.");
            var value = (ValuePattern)pattern;
            string before = ReadValue(e);
            try
            {
                if (value.Current.IsReadOnly) throw new HelperError("not_settable", "I couldn't type there.");
                value.SetValue(text);
            }
            catch (HelperError)
            {
                throw;
            }
            catch (Exception)
            {
                throw new HelperError("not_settable", "I couldn't type there.");
            }
            string wanted = Normalize(text);
            DateTime end = DateTime.UtcNow.AddMilliseconds(500);
            string now = ReadValue(e);
            while (now != null && Normalize(now) != wanted && !(wanted.Length == 0 && Normalize(now) == "\n") && DateTime.UtcNow < end)
            {
                Thread.Sleep(10);
                now = ReadValue(e);
            }
            if (now == null) return null;
            if (Normalize(now) == wanted || (wanted.Length == 0 && Normalize(now) == "\n")) return true;
            if (before != null && Normalize(before) == Normalize(now)) throw new HelperError("not_set", "I couldn't replace that text.");
            return false;
        }

        /// Text as an app may report it: line ends as \n, no-break spaces as spaces.
        public static string Normalize(string text)
        {
            return (text ?? "").Replace("\r\n", "\n").Replace("\r", "\n").Replace('\u00A0', ' ');
        }

        // ---- focus, toggle, pick

        static void Focus(AutomationElement e)
        {
            try
            {
                e.SetFocus();
            }
            catch (Exception)
            {
                throw new HelperError("focus_failed", "I couldn't put the cursor there.");
            }
        }

        static void Toggle(AutomationElement e, bool want, int appPid)
        {
            bool isOn = false;
            object pattern;
            try
            {
                if (e.TryGetCurrentPattern(TogglePattern.Pattern, out pattern)) isOn = ((TogglePattern)pattern).Current.ToggleState == ToggleState.On;
                else if (e.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pattern)) isOn = ((SelectionItemPattern)pattern).Current.IsSelected;
            }
            catch (Exception)
            {
                // Not told: it is taken as off, as on the Mac.
            }
            if (isOn != want) Press(e, appPid);
        }

        static bool SameTitle(string a, string b)
        {
            Func<string, string> norm = delegate(string s)
            {
                return s.Replace("\u2026", "").Replace("...", "").Replace("&", "").Trim().ToLowerInvariant();
            };
            return a.Length > 0 && norm(a) == norm(b);
        }

        /// A choice in a pop-up, a combo box or a list: the control is opened, the choice found by its name and chosen. Other
        /// controls (a tab, a radio button, a row) are selected.
        static void Pick(AutomationElement e, string option, int appPid)
        {
            ControlType type = e.Current.ControlType;
            object pattern;
            if (type != ControlType.ComboBox && type != ControlType.SplitButton && !e.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out pattern))
            {
                if (e.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pattern))
                {
                    ((SelectionItemPattern)pattern).Select();
                    return;
                }
                Press(e, appPid);
                return;
            }
            ExpandCollapsePattern expand = null;
            if (e.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out pattern)) expand = (ExpandCollapsePattern)pattern;
            if (expand != null) expand.Expand();
            else Press(e, appPid);
            Thread.Sleep(300);

            AutomationElement item = FindOption(e, option);
            if (item == null)
            {
                try
                {
                    if (expand != null) expand.Collapse();
                    else Inject.Chord(0x1B, new List<ushort>()); // Esc closes the list that was opened
                }
                catch (Exception)
                {
                    // Closed already.
                }
                throw new HelperError("no_option", "There is no choice \"" + option + "\" there.");
            }
            try
            {
                if (item.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pattern)) ((SelectionItemPattern)pattern).Select();
                else if (item.TryGetCurrentPattern(InvokePattern.Pattern, out pattern)) Invoke((InvokePattern)pattern);
                else ClickCentre(item, appPid);
            }
            catch (HelperError)
            {
                throw;
            }
            catch (Exception)
            {
                throw new HelperError("press_failed", "I couldn't choose \"" + option + "\".");
            }
            // A list that stays open after the choice (a combo box that was a list all along) is closed.
            try
            {
                if (expand != null && expand.Current.ExpandCollapseState != ExpandCollapseState.Collapsed) expand.Collapse();
            }
            catch (Exception)
            {
                // Closed already.
            }
        }

        /// The choice called `option` in what a pop-up opened: below the control, else in the popups of its app.
        static AutomationElement FindOption(AutomationElement control, string option)
        {
            var kinds = new OrCondition(
                new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.ListItem),
                new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.MenuItem));
            AutomationElement found = Match(control, kinds, option);
            if (found != null) return found;
            int pid = control.Current.ProcessId;
            foreach (IntPtr popup in Uia.PopupWindows(pid, IntPtr.Zero, 4))
            {
                AutomationElement window = Uia.OfWindow(popup);
                found = window == null ? null : Match(window, kinds, option);
                if (found != null) return found;
            }
            return null;
        }

        static AutomationElement Match(AutomationElement within, Condition kinds, string option)
        {
            AutomationElementCollection all = within.FindAll(TreeScope.Descendants, kinds);
            foreach (AutomationElement item in all)
            {
                if (SameTitle(item.Current.Name ?? "", option)) return item;
            }
            return null;
        }

        // ---- menu

        /// {"pid", "path": ["File", "Save As..."]}: a menu item of the app's menu bar, by the titles on the way to it.
        public static Dictionary<string, object> Menu(Dictionary<string, object> args)
        {
            int pid = Args.Pid(args);
            var path = new List<string>();
            var given = Program.Get(args, "path") as System.Collections.IList;
            if (given != null)
            {
                foreach (object item in given)
                {
                    string title = item as string;
                    if (title == null) throw new HelperError("bad_request", "path must be 1 to 6 menu titles");
                    path.Add(title);
                }
            }
            if (path.Count < 1 || path.Count > 6) throw new HelperError("bad_request", "path must be 1 to 6 menu titles");
            Screens.NeedDesktop();
            if (Front.SurelyRunsAboveUs(pid)) throw new HelperError("elevated", "That app runs as administrator, so I can't use it.");
            var budget = new Uia.Budget(5200); // Buddy waits 6 seconds (DEFAULT_TIMEOUTS in src/main/helper.js)
            if (Front.EnsureFront(pid) == null) throw new HelperError("not_frontmost", "Could not switch to that app.");
            Settle.RecordBefore(pid);
            Uia.Within(budget.Left(4500), delegate() { WalkMenu(pid, path); });
            return Program.Obj("ok", true);
        }

        static void WalkMenu(int pid, List<string> path)
        {
            AutomationElement window = Uia.OfWindow(Uia.TopWindow(pid));
            AutomationElement bar = window == null ? null
                : window.FindFirst(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.MenuBar));
            if (bar == null) throw new HelperError("no_menu", "This app has no menu bar.");
            var items = new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.MenuItem);
            AutomationElement current = bar;
            for (int i = 0; i < path.Count; i++)
            {
                AutomationElement item = null;
                TreeScope scope = i == 0 ? TreeScope.Children : TreeScope.Descendants;
                foreach (AutomationElement candidate in current.FindAll(scope, items))
                {
                    if (SameTitle(candidate.Current.Name ?? "", path[i]))
                    {
                        item = candidate;
                        break;
                    }
                }
                if (item == null && i > 0)
                {
                    // A menu that opened as a window of its own.
                    foreach (IntPtr popup in Uia.PopupWindows(pid, IntPtr.Zero, 4))
                    {
                        AutomationElement menu = Uia.OfWindow(popup);
                        if (menu == null) continue;
                        foreach (AutomationElement candidate in menu.FindAll(TreeScope.Descendants, items))
                        {
                            if (SameTitle(candidate.Current.Name ?? "", path[i]))
                            {
                                item = candidate;
                                break;
                            }
                        }
                        if (item != null) break;
                    }
                }
                if (item == null) throw new HelperError("no_menu_item", "There is no menu item \"" + path[i] + "\".");
                object pattern;
                if (i == path.Count - 1)
                {
                    if (!item.Current.IsEnabled) throw new HelperError("disabled", "\"" + path[i] + "\" can't be used right now.");
                    try
                    {
                        if (item.TryGetCurrentPattern(InvokePattern.Pattern, out pattern)) Invoke((InvokePattern)pattern);
                        else if (item.TryGetCurrentPattern(TogglePattern.Pattern, out pattern)) ((TogglePattern)pattern).Toggle();
                        else throw new HelperError("press_failed", "I couldn't use \"" + path[i] + "\".");
                    }
                    catch (HelperError)
                    {
                        throw;
                    }
                    catch (Exception)
                    {
                        throw new HelperError("press_failed", "I couldn't use \"" + path[i] + "\".");
                    }
                }
                else
                {
                    try
                    {
                        if (item.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out pattern)) ((ExpandCollapsePattern)pattern).Expand();
                        else if (item.TryGetCurrentPattern(InvokePattern.Pattern, out pattern)) Invoke((InvokePattern)pattern);
                    }
                    catch (Exception)
                    {
                        throw new HelperError("press_failed", "I couldn't use \"" + path[i] + "\".");
                    }
                    Thread.Sleep(200);
                    current = item;
                }
            }
        }
    }
}
