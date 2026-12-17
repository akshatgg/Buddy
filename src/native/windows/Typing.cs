// keys, typeText and insertText: the agent's keyboard, as the Mac helper's (src/native/BuddyHelper.swift).
//
//   keys        {"pid", "combo": "cmd+t"}  ->  {"ok": true}
//   typeText    {"pid", "text"}            ->  {"ok": true}
//   insertText  {"pid", "text", "gen"?, "id"?}  ->  {"via": "uia" | "keys", "verified": true | false | null}
//   errors      bad_request, not_frontmost, elevated, secure_field, focus_unknown, focus_failed, not_inserted, keys_held,
//               input_blocked, stale_id, app_busy, secure_desktop, stopped (the person pressed Esc while it typed)
//
// The combo is the Mac's: modifiers and one key joined by "+". Cmd and Command are Ctrl here (a Windows app's shortcuts
// are the Mac's with Ctrl for Cmd: cmd+t opens a tab, cmd+c copies), Option and Alt are Alt, and "win" is the Windows key.
// Keys go to the app brought to the front, never into a password field (except Enter, Tab and Esc), and every one is
// sent with SendInput as the person's own. Text is typed as Unicode, whatever the keyboard layout is, a line at a time
// with Shift+Enter between the lines (a chat app does not take that for Send), and the password check is made before
// every line and every few characters. insertText reads what it put in back, and never types twice.

using System;
using System.Collections.Generic;
using System.Text;
using System.Threading;
using System.Windows.Automation;
using System.Windows.Automation.Text;

namespace BuddyHelper
{
    static class Typing
    {
        const ushort VK_BACK = 0x08, VK_TAB = 0x09, VK_RETURN = 0x0D, VK_SHIFT = 0xA0, VK_CONTROL = 0xA2, VK_MENU = 0xA4,
            VK_ESCAPE = 0x1B, VK_SPACE = 0x20, VK_LWIN = 0x5B;

        static readonly Dictionary<string, ushort> Modifiers = new Dictionary<string, ushort>
        {
            { "cmd", VK_CONTROL }, { "command", VK_CONTROL }, { "ctrl", VK_CONTROL }, { "control", VK_CONTROL },
            { "alt", VK_MENU }, { "option", VK_MENU }, { "opt", VK_MENU }, { "shift", VK_SHIFT },
            { "win", VK_LWIN }, { "windows", VK_LWIN }, { "super", VK_LWIN },
        };

        static readonly Dictionary<string, ushort> Named = new Dictionary<string, ushort>
        {
            { "enter", VK_RETURN }, { "return", VK_RETURN }, { "kp_enter", VK_RETURN }, { "tab", VK_TAB }, { "space", VK_SPACE },
            { "delete", VK_BACK }, { "backspace", VK_BACK }, { "forwarddelete", 0x2E }, { "esc", VK_ESCAPE }, { "escape", VK_ESCAPE },
            { "home", 0x24 }, { "end", 0x23 }, { "pageup", 0x21 }, { "page up", 0x21 }, { "pagedown", 0x22 }, { "page down", 0x22 },
            { "left", 0x25 }, { "up", 0x26 }, { "right", 0x27 }, { "down", 0x28 }, { "insert", 0x2D },
        };

        // Where an American keyboard has each punctuation mark: only used when the person's own layout has no key for it.
        static readonly Dictionary<char, ushort> UsKeys = new Dictionary<char, ushort>
        {
            { '-', 0xBD }, { '=', 0xBB }, { '[', 0xDB }, { ']', 0xDD }, { '\\', 0xDC }, { ';', 0xBA }, { '\'', 0xDE },
            { ',', 0xBC }, { '.', 0xBE }, { '/', 0xBF }, { '`', 0xC0 },
        };

        /// The key that types `ch` in the layout, else the American keyboard's.
        static ushort KeyFor(char ch, IntPtr layout)
        {
            short found = Api.VkKeyScanEx(ch, layout);
            if (found != -1 && (found & 0xFF) != 0xFF) return (ushort)(found & 0xFF);
            if (ch >= 'a' && ch <= 'z') return (ushort)(0x41 + (ch - 'a'));
            if (ch >= '0' && ch <= '9') return (ushort)(0x30 + (ch - '0'));
            ushort us;
            if (UsKeys.TryGetValue(ch, out us)) return us;
            throw new HelperError("bad_request", "Unknown key: " + ch);
        }

        // ---- The password check

        /// Is what has the keyboard a password field? When that cannot be told at all it refuses (focus_unknown): unlike
        /// the lenient check for Fix and paste, an agent that types must be sure.
        static bool FocusSecure()
        {
            try
            {
                return Uia.Within(1000, delegate()
                {
                    AutomationElement focused = AutomationElement.FocusedElement;
                    return focused != null && Uia.IsPassword(focused);
                });
            }
            catch (Exception)
            {
                throw new HelperError("focus_unknown", "I can't tell where the cursor is, so I didn't type.");
            }
        }

        static HelperError Secure()
        {
            return new HelperError("secure_field", "I don't type into password fields.");
        }

        /// What a key command needs of the app before anything is sent: it is in front, runs as the person (Windows drops
        /// the keys sent to an app that runs as administrator, without a word), and the person has let go of their keys.
        static void Ready(int pid)
        {
            if (Front.SurelyRunsAboveUs(pid)) throw new HelperError("elevated", "That app runs as administrator, so I can't type into it.");
            if (Front.EnsureFront(pid) == null) throw new HelperError("not_frontmost", "Could not switch to that app.");
            // Keys the person still holds would turn what is typed into shortcuts.
            if (!KeyInput.WaitForKeysUp(1500)) throw new HelperError("keys_held", "Let go of the keys, then try again.");
        }

        // ---- keys

        public static Dictionary<string, object> Keys(Dictionary<string, object> args)
        {
            int pid = Args.Pid(args);
            string combo = Program.Get(args, "combo") as string;
            if (string.IsNullOrEmpty(combo) || combo.Length > 40) throw new HelperError("bad_request", "combo is required");
            Screens.NeedDesktop();

            var modifiers = new List<ushort>();
            string keyName = null;
            foreach (string raw in combo.ToLowerInvariant().Split('+'))
            {
                string part = raw.Trim();
                ushort modifier;
                if (Modifiers.TryGetValue(part, out modifier))
                {
                    if (!modifiers.Contains(modifier)) modifiers.Add(modifier);
                    continue;
                }
                if (part == "fn") continue; // a Windows keyboard has none of its own: it changes nothing
                if (keyName != null) throw new HelperError("bad_request", "One key at a time.");
                keyName = part;
            }
            if (keyName == null) throw new HelperError("bad_request", "No key in the combo.");

            ushort key;
            if (!Named.TryGetValue(keyName, out key))
            {
                if (keyName.Length >= 2 && keyName[0] == 'f' && keyName.Length <= 3)
                {
                    int number;
                    if (!int.TryParse(keyName.Substring(1), out number) || number < 1 || number > 24) throw new HelperError("bad_request", "Unknown key: " + keyName);
                    key = (ushort)(0x70 + number - 1);
                }
                else if (keyName.Length == 1)
                {
                    key = KeyFor(keyName[0], Inject.Layout());
                }
                else
                {
                    throw new HelperError("bad_request", "Unknown key: " + keyName);
                }
            }

            Ready(pid);
            // Only Enter, Tab and Esc go to a password field: they do not type anything in it.
            bool harmless = modifiers.Count == 0 && (key == VK_RETURN || key == VK_TAB || key == VK_ESCAPE);
            if (!harmless && FocusSecure()) throw Secure();
            Settle.RecordBefore(pid); // what settle compares the screen to
            Inject.Chord(key, modifiers);
            return Program.Obj("ok", true);
        }

        // ---- typeText

        public static Dictionary<string, object> TypeText(Dictionary<string, object> args)
        {
            int pid = Args.Pid(args);
            string text = Program.Get(args, "text") as string;
            if (string.IsNullOrEmpty(text) || text.Length > 4000) throw new HelperError("bad_request", "text is required");
            Screens.NeedDesktop();
            DateTime started = DateTime.UtcNow;
            Ready(pid);
            TypeKeys(text, started.AddSeconds(27));
            return Program.Obj("ok", true);
        }

        /// Types `text` with key events into what has the keyboard, which is now the app: the password check is made
        /// before every line and every chunk. The person's Esc (InputWatch, while the agent has it on) stops it between
        /// two chunks, and so does 25 seconds, or `latest`: less than the 30 Buddy waits (DEFAULT_TIMEOUTS in src/main/helper.js).
        static void TypeKeys(string text, DateTime latest)
        {
            int escapes = InputWatch.EscapeCount;
            DateTime until = DateTime.UtcNow.AddSeconds(25) < latest ? DateTime.UtcNow.AddSeconds(25) : latest;
            string clean = text.Replace("\r\n", "\n").Replace("\r", "\n").Replace('\t', ' ');
            string[] lines = clean.Split('\n');
            for (int n = 0; n < lines.Length; n++)
            {
                StopIfAsked(escapes, until);
                if (FocusSecure()) throw Secure();
                // Shift+Enter: a new line, which a chat app does not take as Send.
                if (n > 0) Inject.Chord(VK_RETURN, new List<ushort> { VK_SHIFT });
                string line = lines[n];
                int at = 0;
                while (at < line.Length)
                {
                    StopIfAsked(escapes, until);
                    // Chunks of at most 20 UTF-16 units, never splitting a character.
                    int size = Math.Min(20, line.Length - at);
                    if (size < line.Length - at && char.IsHighSurrogate(line[at + size - 1])) size--;
                    if (size <= 0) size = 1;
                    if (FocusSecure()) throw Secure();
                    var inputs = new List<Native.INPUT>();
                    for (int i = at; i < at + size; i++)
                    {
                        inputs.Add(Inject.Unicode(line[i], false));
                        inputs.Add(Inject.Unicode(line[i], true));
                    }
                    Inject.Send(inputs);
                    at += size;
                    Thread.Sleep(12);
                }
            }
        }

        static void StopIfAsked(int escapes, DateTime until)
        {
            if (InputWatch.EscapeCount != escapes) throw new HelperError("stopped", "I stopped typing, as you pressed Esc.");
            if (DateTime.UtcNow > until) throw new HelperError("app_busy", "That app is too slow for me to type there.");
        }

        // ---- insertText

        /// Text into a field, checked. The target is element {gen, id} (it must still be the same element, as for axAct,
        /// and gets the focus) or else the element that has the focus, read once. A plain text box of Windows itself that
        /// is empty, or all selected, takes it as its value (UI Automation) without a key pressed; any other field gets
        /// the keys typed, as typeText does. Then the value is read back for up to 500 ms:
        ///   {via, verified: true}    the text is in the field
        ///   {via, verified: null}    no answer: the field cannot be read, is an empty block, or did not show the text yet
        ///   {via, verified: false}   the field changed but does not hold the text as sent (the app rewrote it)
        ///   error not_inserted       after typing the keys, the field can be read and nothing went in
        /// Nothing here ever retries what may have gone in: the text must never be typed twice.
        public static Dictionary<string, object> InsertText(Dictionary<string, object> args)
        {
            int pid = Args.Pid(args);
            string raw = Program.Get(args, "text") as string;
            if (string.IsNullOrEmpty(raw) || raw.Length > 4000) throw new HelperError("bad_request", "text is required");
            string text = raw.Replace("\r\n", "\n").Replace("\r", "\n");
            DateTime started = DateTime.UtcNow; // the typing ends before the 30 seconds Buddy waits (DEFAULT_TIMEOUTS in src/main/helper.js)
            Screens.NeedDesktop();
            if (Front.SurelyRunsAboveUs(pid)) throw new HelperError("elevated", "That app runs as administrator, so I can't type into it.");
            bool hasId = Program.Get(args, "id") is string;

            AutomationElement target = null;
            if (hasId)
            {
                AutomationElement e = Uia.Within(4000, delegate() { return Uia.Ref(args, pid); });
                if (IsSecureStrict(e)) throw Secure();
                if (Front.EnsureFront(pid) == null) throw new HelperError("not_frontmost", "Could not switch to that app.");
                bool landed = false;
                try
                {
                    Uia.Within(2500, delegate() { e.SetFocus(); });
                    landed = true;
                }
                catch (Exception)
                {
                    // It may still be what the app says has the focus.
                }
                if (!landed && !Uia.HasFocus(e)) throw new HelperError("focus_failed", "I couldn't put the cursor there.");
                target = e;
            }
            else
            {
                if (Front.EnsureFront(pid) == null) throw new HelperError("not_frontmost", "Could not switch to that app.");
                try
                {
                    target = Uia.Within(1500, delegate() { return AutomationElement.FocusedElement; });
                }
                catch (Exception)
                {
                    throw new HelperError("focus_unknown", "I can't tell where the cursor is, so I didn't type.");
                }
                if (target != null && IsSecureStrict(target)) throw Secure();
            }

            string before = target == null ? null : AxAct.ReadValue(target);
            string replaced = target == null ? null : SelectedText(target);

            // As a value, for a plain text box that is empty or all selected: nothing to merge with, and no key pressed.
            if (target != null && CanTakeValue(target, before, replaced))
            {
                if (IsSecureStrict(target)) throw Secure();
                bool set = false;
                bool immediate = false; // SetValue came back with an error, at once, rather than not at all in time
                try
                {
                    set = Uia.Within(3000, delegate()
                    {
                        object pattern;
                        if (!target.TryGetCurrentPattern(ValuePattern.Pattern, out pattern)) return false;
                        ((ValuePattern)pattern).SetValue(text);
                        return true;
                    });
                }
                catch (HelperError)
                {
                    // No answer in time: the app may still apply it.
                }
                catch (Exception)
                {
                    immediate = true;
                }
                if (set) return Result("uia", Verify(target, text, before, replaced));
                // It did not come back clean, and a value that went in must never be typed in again: the keys follow only
                // when it said no at once AND the field, read again, is what it was. Anything else is no answer.
                Verdict seen = Verify(target, text, before, replaced);
                if (!immediate || seen != Verdict.Unchanged) return Result("uia", seen);
            }

            // The keys, with the app in front, as before. They go where the focus is, so that is where it is read back.
            Ready(pid);
            AutomationElement field = Focused();
            string fieldBefore = field == null || IsSecureStrict(field) ? null : AxAct.ReadValue(field);
            string fieldSelected = field == null || IsSecureStrict(field) ? null : SelectedText(field);
            TypeKeys(text, started.AddSeconds(27));
            if (field == null || IsSecureStrict(field) || !Uia.HasFocus(field)) return Result("keys", Verdict.Unknown);
            switch (Verify(field, text.Replace("\t", " "), fieldBefore, fieldSelected))
            {
                case Verdict.Landed:
                    return Result("keys", Verdict.Landed);
                case Verdict.Differs:
                    return Result("keys", Verdict.Differs);
                case Verdict.Unchanged:
                    throw new HelperError("not_inserted", "The text didn't go in.");
                default:
                    return Result("keys", Verdict.Unknown);
            }
        }

        enum Verdict { Landed, Unknown, Unchanged, Differs }

        static Dictionary<string, object> Result(string via, Verdict verdict)
        {
            // Unchanged after a value was set is not an answer either: the app may apply it a moment later.
            object verified = verdict == Verdict.Landed ? (object)true : verdict == Verdict.Differs ? (object)false : null;
            return Program.Obj("via", via, "verified", verified);
        }

        static AutomationElement Focused()
        {
            try
            {
                return Uia.Within(1500, delegate() { return AutomationElement.FocusedElement; });
            }
            catch (Exception)
            {
                return null;
            }
        }

        /// A password field, and when that cannot be read, one as well: this fails closed.
        static bool IsSecureStrict(AutomationElement e)
        {
            try
            {
                return Uia.IsPassword(e);
            }
            catch (Exception)
            {
                return true;
            }
        }

        /// The text the person has selected in the field, or null when that cannot be told.
        static string SelectedText(AutomationElement e)
        {
            try
            {
                object pattern;
                if (!e.TryGetCurrentPattern(TextPattern.Pattern, out pattern)) return null;
                TextPatternRange[] ranges = ((TextPattern)pattern).GetSelection();
                if (ranges.Length == 0) return null;
                var all = new StringBuilder();
                foreach (TextPatternRange range in ranges) all.Append(range.GetText(200000));
                return all.ToString();
            }
            catch (Exception)
            {
                return null;
            }
        }

        // Boxes that are Windows' own (and WPF's): they take a value as typing does. A web page's field or an Electron
        // app's is not, however it answers: its page may not hear a value that was set from outside.
        static bool CanTakeValue(AutomationElement e, string before, string selected)
        {
            try
            {
                string className = e.Current.ClassName ?? "";
                bool plain = className.Equals("Edit", StringComparison.OrdinalIgnoreCase) || className.Equals("TextBox", StringComparison.OrdinalIgnoreCase)
                    || className.StartsWith("RichEdit", StringComparison.OrdinalIgnoreCase)
                    || className.StartsWith("WindowsForms10.EDIT", StringComparison.OrdinalIgnoreCase)
                    || className.StartsWith("WindowsForms10.RichEdit", StringComparison.OrdinalIgnoreCase);
                if (!plain || before == null) return false;
                object pattern;
                if (!e.TryGetCurrentPattern(ValuePattern.Pattern, out pattern) || ((ValuePattern)pattern).Current.IsReadOnly) return false;
                if (before.Length == 0) return true;
                return selected != null && AxAct.Normalize(selected) == AxAct.Normalize(before);
            }
            catch (Exception)
            {
                return false;
            }
        }

        /// Did `text` go into a field that read `before` and now reads `after`? An empty text block that apps report as
        /// "\n" is not text; a text that was already there must have come one more time.
        static bool DidInsert(string text, string before, string after, string replaced)
        {
            string wanted = AxAct.Normalize(text);
            string now = AxAct.Normalize(after);
            if (wanted.Length == 0 || !now.Contains(wanted)) return false;
            if (before == null) return true;
            string was = AxAct.Normalize(before);
            string swapped = replaced == null ? null : AxAct.Normalize(replaced);
            if (now == was) return swapped == wanted; // the same text put over itself
            return !was.Contains(wanted) || Occurrences(now, wanted) > Occurrences(was, wanted) || swapped == wanted;
        }

        static int Occurrences(string haystack, string needle)
        {
            if (needle.Length == 0) return 0;
            int count = 0;
            int from = 0;
            while (true)
            {
                int at = haystack.IndexOf(needle, from, StringComparison.Ordinal);
                if (at < 0) return count;
                count++;
                from = at + needle.Length;
            }
        }

        /// Reads the value of `e` every 10 ms, for up to 500 ms, until `text` is in it.
        ///   Landed     the text is there
        ///   Unknown    the value cannot be read, or it reads as an empty block before and after: no answer
        ///   Unchanged  the value is readable and is what it was: nothing went in
        ///   Differs    the value changed but does not hold the text as it was (an app that rewrites what is typed)
        static Verdict Verify(AutomationElement e, string text, string before, string replaced)
        {
            DateTime end = DateTime.UtcNow.AddMilliseconds(500);
            string last = null;
            do
            {
                string after = AxAct.ReadValue(e);
                if (after != null)
                {
                    last = after;
                    if (DidInsert(text, before, after, replaced)) return Verdict.Landed;
                }
                Thread.Sleep(10);
            } while (DateTime.UtcNow < end);
            if (last == null) return Verdict.Unknown;
            bool afterEmpty = AxAct.Normalize(last).Trim().Length == 0;
            bool beforeEmpty = before == null || AxAct.Normalize(before).Trim().Length == 0;
            if (afterEmpty && beforeEmpty) return Verdict.Unknown;
            if (before != null && AxAct.Normalize(before) == AxAct.Normalize(last)) return Verdict.Unchanged;
            return Verdict.Differs;
        }
    }
}
