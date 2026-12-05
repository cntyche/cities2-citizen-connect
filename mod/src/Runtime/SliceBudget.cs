using System;
using System.Diagnostics;

namespace SkylineDailyMod.Runtime
{
    // A slice checks before every atomic game read. Native job waits and one
    // indivisible entity read can overrun this soft deadline; never start another.
    public sealed class SliceBudget
    {
        private readonly Func<double> clock;
        private readonly double end;
        private readonly int maximum;
        private int steps;
        public SliceBudget(double remaining, int maximum, Func<double> clock = null)
        {
            this.clock = clock ?? (() => (double)Stopwatch.GetTimestamp() * 1000 / Stopwatch.Frequency);
            end = this.clock() + Math.Max(0, Math.Min(.5, remaining)); this.maximum = Math.Max(1, maximum);
        }
        public bool Next() { if (steps >= maximum || clock() >= end) return false; steps++; return true; }
        public int Steps { get { return steps; } }
    }
}
