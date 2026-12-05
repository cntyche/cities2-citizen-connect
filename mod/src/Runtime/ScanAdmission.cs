using System;
using System.Collections.Generic;

namespace SkylineDailyMod.Runtime
{
    public sealed class ScanAdmission
    {
        private readonly HashSet<string> scanning = new HashSet<string>(), retry = new HashSet<string>();
        public bool Active(string domain) { return scanning.Contains(domain); }
        public bool NeedsRetry(string domain) { return retry.Contains(domain); }
        public bool Schedule(string domain, Func<bool> add, Action dropped)
        {
            if (!scanning.Add(domain)) return true;
            if (add()) { retry.Remove(domain); return true; }
            scanning.Remove(domain); retry.Add(domain); dropped(); return false;
        }
        public void Complete(string domain) { scanning.Remove(domain); retry.Remove(domain); }
        public void Retry(Action<string> schedule)
        {
            var pending = new List<string>(retry);
            foreach (var domain in pending) schedule(domain);
        }
        public void Interrupt() { foreach (var domain in scanning) retry.Add(domain); scanning.Clear(); }
    }
}
