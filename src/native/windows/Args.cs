// What the computer agent's commands read from a request (src/main/agent, the same shapes as the Mac helper's).

using System;
using System.Collections.Generic;

namespace BuddyHelper
{
    static class Args
    {
        /// A JSON number, whatever type the serializer made of it (int, long, double or decimal). Not a string or a bool.
        public static bool Number(object value, out double number)
        {
            number = 0;
            if (value is int || value is long || value is double || value is decimal || value is float || value is short
                || value is uint || value is ulong || value is byte)
            {
                number = Convert.ToDouble(value);
                return !double.IsNaN(number) && !double.IsInfinity(number);
            }
            return false;
        }

        public static int Int(Dictionary<string, object> args, string key, int fallback)
        {
            double number;
            if (!Number(Program.Get(args, key), out number)) return fallback;
            return (int)Math.Max(int.MinValue, Math.Min(int.MaxValue, Math.Round(number)));
        }

        public static bool Long(object value, out long number)
        {
            double d;
            number = 0;
            if (value is long)
            {
                number = (long)value;
                return true;
            }
            if (!Number(value, out d)) return false;
            number = (long)Math.Round(d);
            return true;
        }

        public static bool Flag(Dictionary<string, object> args, string key)
        {
            object value = Program.Get(args, key);
            return value is bool && (bool)value;
        }

        public static int Clamp(int value, int low, int high)
        {
            return Math.Min(Math.Max(value, low), high);
        }

        /// The app the command is for. Required.
        public static int Pid(Dictionary<string, object> args)
        {
            int pid = Int(args, "pid", 0);
            if (pid > 0) return pid;
            throw new HelperError("bad_request", "pid is required");
        }

        /// The app the command is for when it is given, else 0.
        public static int OptionalPid(Dictionary<string, object> args)
        {
            int pid = Int(args, "pid", 0);
            return pid > 0 ? pid : 0;
        }

        /// {"x": 10, "y": 20} as a point of the screen, in pixels.
        public static void Point(object value, out int x, out int y)
        {
            var map = value as Dictionary<string, object>;
            double dx = 0, dy = 0;
            if (map == null || !Number(Program.Get(map, "x"), out dx) || !Number(Program.Get(map, "y"), out dy))
            {
                throw new HelperError("bad_request", "a point needs x and y");
            }
            x = (int)Math.Round(Math.Max(-100000, Math.Min(100000, dx)));
            y = (int)Math.Round(Math.Max(-100000, Math.Min(100000, dy)));
        }

        /// The point of a command that has its x and y at the top of its arguments.
        public static void TopPoint(Dictionary<string, object> args, out int x, out int y)
        {
            Point(args, out x, out y);
        }
    }
}
