using System.Collections.Generic;

namespace SkylineDailyMod.Runtime
{
    // Order versions are a cheap idle gate. Periodic reconciliation also covers
    // query membership changes from excluded Deleted/Temp components and wraparound.
    public sealed class ChirpDiscovery
    {
        private readonly HashSet<long> seen = new HashSet<long>();
        private bool initialized;
        private int order;
        private double reconciled;
        public static long Identity(int index, int version) { return ((long)(uint)index << 32) | (uint)version; }
        public bool ShouldScan(int currentOrder, double seconds, out bool full)
        {
            full = !initialized || seconds - reconciled >= 60;
            return full || currentOrder != order;
        }
        public bool Seen(long identity) { return seen.Contains(identity); }
        public void Accepted(long identity) { seen.Add(identity); }
        public void Complete(int currentOrder, double seconds, bool full)
        {
            initialized = true; order = currentOrder; if (full) reconciled = seconds;
        }
    }
}
