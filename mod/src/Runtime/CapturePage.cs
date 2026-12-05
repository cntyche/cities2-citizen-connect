using System;
using System.Collections.Generic;
using SkylineDailyMod.Infrastructure;
using SkylineDailyMod.Models;

namespace SkylineDailyMod.Runtime
{
    // A root and its related identities/relations form an indivisible unit.
    // Pages are independent captures (0/1), sharing scanId, never an unknown
    // partCount. Only the terminal page carries scanComplete.
    public sealed class CapturePage
    {
        public readonly CaptureEnvelope Envelope;
        private readonly long target;
        private readonly Dictionary<string, Dictionary<string, object>> objects = new Dictionary<string, Dictionary<string, object>>();
        private readonly Dictionary<string, long> sizes = new Dictionary<string, long>();
        private readonly HashSet<string> relations = new HashSet<string>();
        private long objectBytes, relationBytes, tenancyBytes;
        public bool Empty { get { return Envelope.objects.Count == 0 && Envelope.tenancy.Count == 0 && Envelope.relations.Count == 0; } }
        public CapturePage(CaptureEnvelope envelope, double targetKiB) { Envelope = envelope; target = (long)Math.Max(1024, Math.Min(512, targetKiB) * 1024); }
        private static long ArrayBytes(long sum, int count) { return sum + Math.Max(0, count - 1); }
        private static string RelationKey(Dictionary<string, object> row) { return row["fromSubjectId"] + "|" + row["toSubjectId"] + "|" + row["relationType"]; }
        private static long Measure(CaptureEnvelope unit, object row) { long size; if (!unit.RecordSizes.TryGetValue(row, out size)) unit.RecordSizes[row] = size = JsonSize.Estimate(row); return size; }
        public bool TryAppend(CaptureEnvelope unit)
        {
            bool empty = Empty;
            if (!empty && (Envelope.gameDate != unit.gameDate || Envelope.gameTime != unit.gameTime || Envelope.paused != unit.paused || Envelope.selectedSpeed != unit.selectedSpeed)) return false;
            var added = new List<Dictionary<string, object>>(); var replaced = new List<Dictionary<string, object>>(); var measured = new Dictionary<string, long>();
            long ob = objectBytes, rb = relationBytes, tb = tenancyBytes;
            foreach (var row in unit.objects)
            {
                var key = (string)row["subjectId"]; Dictionary<string, object> old;
                if (objects.TryGetValue(key, out old))
                {
                    if ((bool)old["relationsComplete"] || !(bool)row["relationsComplete"]) continue;
                    replaced.Add(row); ob -= sizes[key];
                }
                else added.Add(row);
                measured[key] = Measure(unit, row); ob += measured[key];
            }
            var links = new List<Dictionary<string, object>>();
            foreach (var row in unit.relations) if (!relations.Contains(RelationKey(row))) { links.Add(row); rb += Measure(unit, row); }
            foreach (var row in unit.tenancy) tb += Measure(unit, row);
            var meta = Envelope.Metadata(); meta.frameEnd = unit.frameEnd; meta.quality = new Dictionary<string, object>(unit.quality);
            if (empty) { meta.gameDate = unit.gameDate; meta.gameTime = unit.gameTime; meta.paused = unit.paused; meta.selectedSpeed = unit.selectedSpeed; meta.collectedAtUtc = unit.collectedAtUtc; }
            // hello IDs may not yet exist. Reserve their maximum legal UTF-8 size;
            // after binding the actual envelope can only be smaller.
            meta.cityKey = meta.cityKey ?? new string('c', 180); meta.timelineId = meta.timelineId ?? new string('t', 180);
            long bytes = JsonSize.Estimate(meta) + ArrayBytes(ob, objects.Count + added.Count) + ArrayBytes(rb, relations.Count + links.Count) + ArrayBytes(tb, Envelope.tenancy.Count + unit.tenancy.Count);
            bool oversize = bytes > target || objects.Count + added.Count > 256 || Envelope.tenancy.Count + unit.tenancy.Count > 1024;
            if (oversize && !Empty) return false;
            if (oversize) { meta.quality["oversizedUnit"] = true; bytes += 64; }
            foreach (var row in replaced) { var key = (string)row["subjectId"]; var old = objects[key]; old.Clear(); foreach (var pair in row) old[pair.Key] = pair.Value; sizes[key] = measured[key]; }
            foreach (var row in added) { var key = (string)row["subjectId"]; objects[key] = row; sizes[key] = measured[key]; Envelope.objects.Add(row); }
            foreach (var row in links) { relations.Add(RelationKey(row)); Envelope.relations.Add(row); }
            Envelope.tenancy.AddRange(unit.tenancy); objectBytes = ob; relationBytes = rb; tenancyBytes = tb;
            Envelope.frameEnd = unit.frameEnd; Envelope.quality = meta.quality; Envelope.ScanOwner = unit.ScanOwner; Envelope.WireBytes = bytes;
            Envelope.gameDate = meta.gameDate; Envelope.gameTime = meta.gameTime; Envelope.paused = meta.paused; Envelope.selectedSpeed = meta.selectedSpeed; Envelope.collectedAtUtc = meta.collectedAtUtc;
            return true;
        }
        public bool Full { get { return Envelope.WireBytes >= target || Envelope.objects.Count >= 256 || Envelope.tenancy.Count >= 1024; } }
        public void Finish(CaptureEnvelope metadata)
        {
            Envelope.frameEnd = metadata.frameEnd; Envelope.quality = new Dictionary<string, object>(metadata.quality);
            if (Empty) Envelope.quality["emptyDomain"] = true;
            var meta = Envelope.Metadata(); meta.cityKey = meta.cityKey ?? new string('c', 180); meta.timelineId = meta.timelineId ?? new string('t', 180);
            Envelope.WireBytes = JsonSize.Estimate(meta) + ArrayBytes(objectBytes, Envelope.objects.Count) + ArrayBytes(relationBytes, Envelope.relations.Count) + ArrayBytes(tenancyBytes, Envelope.tenancy.Count);
        }
    }
}
