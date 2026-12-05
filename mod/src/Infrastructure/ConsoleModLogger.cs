using System;
using SkylineDailyMod.Abstractions;

namespace SkylineDailyMod.Infrastructure
{
    public sealed class ConsoleModLogger : ILog
    {
        public void Info(string message) { Console.WriteLine("[SkylineDaily][INFO] " + message); }
        public void Warn(string message) { Console.WriteLine("[SkylineDaily][WARN] " + message); }
        public void Error(string message, Exception exception = null)
        {
            Console.WriteLine("[SkylineDaily][ERROR] " + message + (exception == null ? "" : " " + exception));
        }
    }
}
