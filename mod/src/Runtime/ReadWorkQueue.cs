using System;
using System.Collections.Generic;
using System.Diagnostics;

namespace SkylineDailyMod.Runtime
{
    public enum SliceResult { Done, Progress, Blocked }
    public sealed class ReadWorkQueue
    {
        private readonly SortedDictionary<int, Queue<Func<double, SliceResult>>> queues = new SortedDictionary<int, Queue<Func<double, SliceResult>>>();
        private readonly Func<double> clock;
        private Func<double, SliceResult> household;
        private int cursor;
        public int Count { get; private set; }
        public ReadWorkQueue(Func<double> clock = null) { this.clock = clock ?? (() => (double)Stopwatch.GetTimestamp() * 1000 / Stopwatch.Frequency); }
        // Compatibility for the inactive legacy coordinator: false means blocked,
        // never permission to spin a non-budget-aware callback in this frame.
        public bool Add(Func<bool> slice, int priority) { return Add(remaining => slice() ? SliceResult.Done : SliceResult.Blocked, priority); }
        public bool Add(Func<double, SliceResult> slice, int priority)
        {
            // One of the 64 slots is reserved for household planning/detail reading.
            if (Count - (household == null ? 0 : 1) >= 63 || Count >= 64) return false;
            Queue<Func<double, SliceResult>> queue;
            if (!queues.TryGetValue(priority, out queue)) queues[priority] = queue = new Queue<Func<double, SliceResult>>();
            queue.Enqueue(slice); Count++; return true;
        }
        public bool AddHousehold(Func<double, bool> slice) { return AddHousehold(remaining => slice(remaining) ? SliceResult.Done : SliceResult.Blocked); }
        public bool AddHousehold(Func<double, SliceResult> slice)
        {
            if (household != null || Count >= 64) return false;
            household = slice; Count++; return true;
        }
        public double Tick(double milliseconds)
        {
            double start = clock();
            double householdEnd = start + Math.Min(.5, milliseconds * .25);
            while (household != null && clock() < householdEnd)
            {
                SliceResult result;
                try { result = household(householdEnd - clock()); }
                catch { household = null; Count--; throw; }
                if (result == SliceResult.Done) { household = null; Count--; }
                if (result == SliceResult.Blocked) break;
            }
            var priorities = new List<int>(queues.Keys);
            if (priorities.Count == 0) return clock() - start;
            var blocked = new HashSet<Func<double, SliceResult>>();
            while (Count > (household == null ? 0 : 1) && clock() - start < milliseconds)
            {
                Queue<Func<double, SliceResult>> queue = null;
                for (int visited = 0; visited < priorities.Count; visited++)
                {
                    var candidate = queues[priorities[cursor % priorities.Count]];
                    // Resume at the next priority if a tick ends midway through a round.
                    cursor = (cursor + 1) % priorities.Count;
                    int candidates = candidate.Count;
                    while (candidates-- > 0 && candidate.Count > 0 && blocked.Contains(candidate.Peek())) candidate.Enqueue(candidate.Dequeue());
                    if (candidate.Count > 0 && !blocked.Contains(candidate.Peek())) { queue = candidate; break; }
                }
                if (queue == null) break; // a whole round has no runnable slice
                var slice = queue.Dequeue();
                SliceResult result;
                try { result = slice(Math.Max(0, milliseconds - (clock() - start))); }
                catch { Count--; throw; }
                if (result == SliceResult.Done) Count--;
                else { queue.Enqueue(slice); if (result == SliceResult.Blocked) blocked.Add(slice); }
            }
            return clock() - start;
        }
        public void Clear() { queues.Clear(); household = null; Count = 0; cursor = 0; }
    }
}
