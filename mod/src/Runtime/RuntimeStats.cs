using System;
using System.Collections.Generic;
using System.Diagnostics;

namespace SkylineDailyMod.Runtime
{
    // Fixed histograms keep recording O(1), including an arbitrarily long outage.
    // Quantiles have 0.1ms resolution up to 1000ms; the overflow bin reports its max.
    public sealed class RuntimeStats
    {
        private sealed class Distribution
        {
            public readonly long[] Bins = new long[10002];
            public long Count;
            public double Sum, Max;
            public void Add(double value)
            {
                if (double.IsNaN(value) || double.IsInfinity(value) || value < 0) return;
                Bins[(int)Math.Min(10001, Math.Round(value * 10))]++; Count++; Sum += value; Max = Math.Max(Max, value);
            }
            public double Quantile(double fraction)
            {
                if (Count == 0) return 0;
                long target = (long)Math.Floor((Count - 1) * fraction), accumulated = 0;
                for (int i = 0; i < Bins.Length; i++) { accumulated += Bins[i]; if (accumulated > target) return i == 10001 ? Max : Math.Min(Max, i / 10.0); }
                return Max;
            }
        }
        private sealed class Domain { public long Slices, Entities; public double Ms; }
        private sealed class Window
        {
            public readonly Distribution Frame = new Distribution(), Read = new Distribution();
            public readonly Dictionary<string, Domain> Domains = new Dictionary<string, Domain>();
            public readonly Dictionary<string, long> Counters = new Dictionary<string, long>();
            public long EnabledFrames, DisabledFrames, SimulationFrames, Dropped, Rejected, ReadFailures;
            public bool Enabled = true;
            public object LastRejection;
            public double Start;
        }
        public sealed class Snapshot
        {
            internal Snapshot(Dictionary<string, object> metrics) { Metrics = metrics; }
            public Dictionary<string, object> Metrics { get; private set; }
        }
        private readonly object sync = new object();
        private readonly Func<double> clock;
        private Window active;
        private Snapshot pending;
        private long? previousFrame;
        private long dropped, rejected;
        public RuntimeStats(Func<double> clock = null)
        {
            this.clock = clock ?? (() => (double)Stopwatch.GetTimestamp() / Stopwatch.Frequency);
            active = new Window { Start = this.clock() };
        }
        public long Dropped { get { lock (sync) return dropped; } }
        public long Rejected { get { lock (sync) return rejected; } }
        public void RecordFrame(double frameMs, double readMs, long simulationFrame, bool enabled)
        {
            lock (sync)
            {
                active.Frame.Add(frameMs); active.Read.Add(readMs); active.Enabled = enabled;
                if (enabled) active.EnabledFrames++; else active.DisabledFrames++;
                if (previousFrame.HasValue && simulationFrame >= previousFrame.Value) active.SimulationFrames += simulationFrame - previousFrame.Value;
                previousFrame = simulationFrame;
            }
        }
        public void RecordDomain(string domain, long entities, double milliseconds)
        {
            lock (sync)
            {
                Domain value;
                if (!active.Domains.TryGetValue(domain, out value)) active.Domains[domain] = value = new Domain();
                value.Slices++; value.Entities += entities; value.Ms += milliseconds;
            }
        }
        public void Count(string key, long amount = 1) { lock (sync) { long value; active.Counters.TryGetValue(key, out value); active.Counters[key] = value + amount; } }
        public void Drop(long count = 1) { lock (sync) { dropped += count; active.Dropped += count; } }
        public void ReadFailed() { lock (sync) active.ReadFailures++; }
        public void Reject(int status, string code, string message)
        {
            lock (sync)
            {
                rejected++; active.Rejected++;
                active.LastRejection = new Dictionary<string, object> { { "status", status }, { "code", code }, { "message", message == null ? null : message.Substring(0, Math.Min(300, message.Length)) } };
            }
        }
        // A pending snapshot is immutable to recording. Retries reuse it; newer samples
        // stay in active, so an in-flight success cannot clear frames recorded meanwhile.
        public Snapshot TakeSnapshot()
        {
            lock (sync)
            {
                if (pending != null) return pending;
                double end = clock(), seconds = Math.Max(0, end - active.Start);
                var w = active;
                active = new Window { Start = end, Enabled = w.Enabled };
                var metrics = new Dictionary<string, object> {
                    { "frames", w.Frame.Count }, { "enabled", w.Enabled }, { "enabledFrames", w.EnabledFrames }, { "disabledFrames", w.DisabledFrames },
                    { "windowSeconds", seconds }, { "simulationFrames", w.SimulationFrames }, { "simFramesPerSecond", seconds > 0 ? w.SimulationFrames / seconds : 0 },
                    { "dropped", w.Dropped }, { "droppedCount", w.Dropped }, { "rejected", w.Rejected }, { "readFailures", w.ReadFailures }, { "lastRejection", w.LastRejection },
                    { "quantileResolutionMs", .1 }, { "quantileOverflowMs", 1000.05 }, { "counters", new Dictionary<string, long>(w.Counters) }
                };
                AddDistribution(metrics, "frameMs", w.Frame); AddDistribution(metrics, "readMs", w.Read);
                var domains = new Dictionary<string, object>();
                foreach (var pair in w.Domains) domains[pair.Key] = new Dictionary<string, object> { { "slices", pair.Value.Slices }, { "entities", pair.Value.Entities }, { "ms", pair.Value.Ms } };
                metrics["domains"] = domains;
                return pending = new Snapshot(metrics);
            }
        }
        private static void AddDistribution(Dictionary<string, object> values, string key, Distribution d)
        {
            values[key + "P50"] = d.Quantile(.5); values[key + "P95"] = d.Quantile(.95); values[key + "P99"] = d.Quantile(.99);
            values[key + "Max"] = d.Max; values[key + "Mean"] = d.Count > 0 ? d.Sum / d.Count : 0;
        }
        public bool Confirm(Snapshot snapshot)
        {
            lock (sync) { if (snapshot == null || !ReferenceEquals(pending, snapshot)) return false; pending = null; return true; }
        }
    }
}
