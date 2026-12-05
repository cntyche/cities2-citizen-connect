using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using SkylineDailyMod.Infrastructure;
using SkylineDailyMod.Models;
using SkylineDailyMod.Runtime;

public static class Phase5Tests
{
    private static int assertions, cases;
    private static void Check(bool value, string message) { if (!value) throw new Exception(message); assertions++; }
    private static void Case(string name, Action test) { test(); cases++; Console.WriteLine("  PASS phase5 " + name); }
    private static CaptureEnvelope Envelope() { return new CaptureEnvelope { sessionId = "session", cityKey = "city", timelineId = "timeline", kind = "building", gameDate = "2037-01-01", gameTime = "08:00:00", frameStart = 0, frameEnd = 100 }; }
    private static CaptureEnvelope Unit(int id, int length = 50, int version = 1, bool detailed = true)
    {
        var e = Envelope(); e.objects.Add(Dto.Map("subjectId", "session:" + id + ":" + version, "entityRef", Dto.Map("sessionId", "session", "index", id, "version", version), "kind", "building", "observedFrame", 100, "relationsComplete", detailed, "name", Dto.Map("displayName", "城市🏙️"), "data", Dto.Map("blob", new string('中', length), "footprint", new[] { 0.1, 0.2, 1.1, 1.2, 2.1, 2.2, 3.1, 3.2 }))); return e;
    }
    private sealed class Handler : HttpMessageHandler
    {
        public readonly List<JObject> Captures = new List<JObject>(); public readonly List<byte[]> Bodies = new List<byte[]>();
        public int Calls; public Func<int, int> Status = n => 202;
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken token)
        {
            object response = new { accepted = true }; int status = 200;
            if (request.Method == HttpMethod.Get) response = new { items = new object[0], watched = new object[0] };
            else if (request.RequestUri.AbsolutePath.EndsWith("hello")) response = new { cityKey = "city", timelineId = "timeline", config = new { enabled = true } };
            else if (request.RequestUri.AbsolutePath.EndsWith("captures"))
            {
                byte[] bytes = await request.Content.ReadAsByteArrayAsync(); Bodies.Add(bytes);
                using (var stream = new GZipStream(new MemoryStream(bytes), CompressionMode.Decompress)) using (var reader = new StreamReader(stream)) Captures.Add(JObject.Parse(reader.ReadToEnd()));
                status = Status(++Calls); if (status == 503) response = new { error = new { code = "ingestion_busy" } }; if (status == 422) response = new { error = new { code = "invalid" } };
            }
            return new HttpResponseMessage((HttpStatusCode)status) { Content = new StringContent(JsonConvert.SerializeObject(response)) };
        }
    }
    public static void Run()
    {
        Case("multi-round priority order, FIFO rotation, budget and Blocked eligibility", () => {
            double now = 0; var q = new ReadWorkQueue(() => now); var order = new List<string>(); int a = 0, b = 0, blocked = 0;
            q.Add(remaining => { order.Add("0"); now += .1; return SliceResult.Done; }, 0);
            q.Add(remaining => { order.Add("a"); now += .1; return ++a == 3 ? SliceResult.Done : SliceResult.Progress; }, 2);
            q.Add(remaining => { order.Add("b"); now += .1; return ++b == 3 ? SliceResult.Done : SliceResult.Progress; }, 2);
            q.Add(remaining => { blocked++; return SliceResult.Blocked; }, 3);
            q.Tick(2); Check(order.SequenceEqual(new[] { "0", "a", "b", "a", "b", "a", "b" }) && q.Count == 1, "multiple rounds and fair same-priority FIFO");
            Check(blocked == 1, "blocked callback called once in a frame"); q.Tick(2); Check(blocked == 2, "blocked callback eligible next frame");
            q.Clear(); q.Add(remaining => { Check(remaining <= .3 + 1e-9, "remaining budget passed"); now += .3; return SliceResult.Progress; }, 0); double used = q.Tick(.3); Check(used < .301, "budget exhausted stops before next atomic read");
            q.Clear(); Check(q.Tick(0) == 0 && q.Count == 0, "zero budget and cancellation");
        });
        Case("all priorities and ten domains remain bounded while household emits first nonempty page", () => {
            double now = 0; var q = new ReadWorkQueue(() => now); int[] progress = new int[10]; int household = 0, first = -1, frame = 0;
            for (int i = 0; i < 10; i++) { int d = i; q.Add(remaining => { var budget = new SliceBudget(remaining, 64, () => now); while (budget.Next()) { progress[d]++; now += .04; } return SliceResult.Progress; }, i % 5); }
            var page = new CapturePage(Envelope(), 2);
            q.AddHousehold(remaining => { Check(remaining <= .5 + 1e-9, "household bounded quota"); now += Math.Min(.1, remaining); household++; page.TryAppend(Unit(household)); if (household == 4) { first = frame; return SliceResult.Done; } return SliceResult.Progress; });
            for (frame = 0; frame < 30; frame++) q.Tick(2);
            Check(first >= 0 && first < 5 && !page.Empty, "first household page under simultaneous backlog"); Check(progress.All(n => n > 0), "each ordinary priority/domain progresses");
            int low = progress.Min(), high = progress.Max(); Check(high < low * 3, "rotation prevents monopolization across ticks"); q.Clear();
        });
        Case("slice entity cap and fractional time are independently effective", () => {
            foreach (int cap in new[] { 1, 7, 64 }) { double now = 0; var budget = new SliceBudget(.5, cap, () => now); int read = 0; while (budget.Next()) { read++; now += .001; } Check(read == cap, "entity cap " + cap); }
            double time = 0; var deadline = new SliceBudget(.12, 64, () => time); int steps = 0; while (deadline.Next()) { steps++; time += .04; } Check(steps == 3, "fractional milliseconds do not round to zero or two");
        });
        Case("exact UTF8 counter includes escaping, surrogate pairs, values and envelope", () => {
            foreach (object value in new object[] { null, true, -1.25, "中文🏙️\n\"\\\u0000", Unit(1), TenancyRecord.Create("session", 5, 2, Dto.Map("displayName", "楼"), 100, 10, 3, 3, 2, 18446744073709551617m, true) }) Check(JsonSize.Estimate(value) == Encoding.UTF8.GetByteCount(JsonConvert.SerializeObject(value)), "exact UTF8 bytes");
        });
        Case("byte pages keep units and geometry intact, account envelope and avoid remeasuring rejected additions", () => {
            var pages = new List<CaptureEnvelope>(); var page = new CapturePage(Envelope(), 3); int expected = 30;
            for (int i = 0; i < expected; i++) {
                var unit = Unit(i, 120); unit.quality["processed"] = i + 1; unit.quality["total"] = expected; unit.quality["scanComplete"] = i + 1 == expected;
                if (!page.TryAppend(unit)) { Check(unit.RecordSizes.Count == 1, "record counted once before carry"); pages.Add(page.Envelope); page = new CapturePage(Envelope(), 3); Check(page.TryAppend(unit) && unit.RecordSizes.Count == 1, "carried unit reuses cached measurement"); }
                Check(page.Envelope.WireBytes == JsonSize.Estimate(page.Envelope), "exact page accounting including metadata and separators");
            }
            page.Finish(page.Envelope); pages.Add(page.Envelope);
            Check(pages.Count > 1 && pages.Sum(p => p.objects.Count) == expected, "no last page or root dropped");
            Check(pages.All(p => JsonSize.Estimate(p) <= 3072 && p.partIndex == 0 && p.partCount == 1), "byte threshold and independent capture identities");
            Check(pages.Select(p => p.captureId).Distinct().Count() == pages.Count && pages.SelectMany(p => p.objects).All(o => ((double[])((Dictionary<string, object>)o["data"])["footprint"]).Length == 8), "unique pages and unsplit geometry");
            Check(pages.Take(pages.Count - 1).All(p => !(bool)p.quality["scanComplete"]) && (bool)pages.Last().quality["scanComplete"], "only last page closes scan");
        });
        Case("object/tenancy caps, identity version, skeleton upgrade and relation dedup", () => {
            var page = new CapturePage(Envelope(), 512); for (int i = 0; i < 256; i++) Check(page.TryAppend(Unit(i, 0)), "256 object cap admits boundary"); Check(!page.TryAppend(Unit(256, 0)), "257th starts next page");
            page = new CapturePage(Envelope(), 512); var skeleton = Unit(9, 0, 1, false); page.TryAppend(skeleton); var old = page.Envelope.objects[0]; page.TryAppend(Unit(9, 5)); Check(ReferenceEquals(old, page.Envelope.objects[0]) && (bool)old["relationsComplete"] && page.Envelope.objects.Count == 1, "in-place detailed upgrade"); page.TryAppend(Unit(9, 5, 2)); Check(page.Envelope.objects.Count == 2, "Index+Version cannot alias");
            var links = Envelope(); links.relations.Add(Dto.Map("fromSubjectId", "session:9:1", "toSubjectId", "session:9:2", "relationType", "address_on")); page.TryAppend(links); page.TryAppend(links); Check(page.Envelope.relations.Count == 1, "relation dedup");
            page = new CapturePage(Envelope(), 512); for (int i = 0; i < 1024; i++) { var unit = Envelope(); unit.tenancy.Add(Dto.Map("subjectId", "session:" + i + ":1", "rent", 0)); Check(page.TryAppend(unit), "1024 tenancy boundary"); } var extra = Envelope(); extra.tenancy.Add(Dto.Map("subjectId", "extra")); Check(!page.TryAppend(extra), "1025th tenancy starts next page");
        });
        Case("buffered units retain observed game time/date and pause transitions seal a page", () => {
            var first = Unit(1); var page = new CapturePage(first.Metadata(), 128); Check(page.TryAppend(first), "first unit admitted");
            var next = Unit(2); next.gameTime = "09:00:00"; Check(!page.TryAppend(next), "different observation hour seals even a small page");
            var carry = new CapturePage(next.Metadata(), 128); Check(carry.TryAppend(next) && carry.Envelope.gameTime == "09:00:00" && carry.Envelope.captureId == next.captureId, "carried data uses its own metadata and unique identity");
            var midnight = Unit(3); midnight.gameDate = "2037-01-02"; Check(!carry.TryAppend(midnight), "date boundary never assigns yesterday to a new observation");
            var paused = Unit(4); paused.paused = true; Check(!page.TryAppend(paused), "pause transition seals original page");
            var empty = new CapturePage(Envelope(), 128); Check(empty.TryAppend(midnight) && empty.Envelope.gameDate == midnight.gameDate, "empty/skipped page adopts first data observation date");
        });
        Case("single oversized unit is explicit and never split or silently dropped", () => {
            var page = new CapturePage(Envelope(), 1); var large = Unit(1, 1000); Check(page.TryAppend(large) && page.Full && (bool)page.Envelope.quality["oversizedUnit"], "oversize unit explicit"); Check(page.Envelope.objects.Count == 1 && !page.TryAppend(Unit(2)), "oversize isolated");
            var handler = new Handler(); var stats = new RuntimeStats(); using (var client = new CollectorClient("session", "city", "game", Dto.Map(), stats, new HttpClient(handler), false)) {
                var huge = new CapturePage(Envelope(), 128); huge.TryAppend(Unit(1, 400000)); Check(client.Enqueue(huge.Envelope) && client.Enqueue(Envelope()), "hard-limit unit remains a counted queued item"); client.PumpOnce().GetAwaiter().GetResult(); client.PumpOnce().GetAwaiter().GetResult(); Check(stats.Rejected == 1 && handler.Calls == 1 && client.Queued == 0 && client.QueuedBytes == 0, "hard raw limit rejected locally and next capture progresses");
            }
            handler = new Handler(); stats = new RuntimeStats(); using (var client = new CollectorClient("session", "city", "game", Dto.Map(), stats, new HttpClient(handler), false)) {
                client.Config["maxOutboundQueueMiB"] = 1.0; var aboveAllocation = new CapturePage(Envelope(), 512); aboveAllocation.TryAppend(Unit(1, 300000));
                Check(client.Enqueue(aboveAllocation.Envelope) && client.QueuedBytes < 10000, "over-allocation unit becomes a small explicit receipt"); client.PumpOnce().GetAwaiter().GetResult(); Check(stats.Rejected == 1 && handler.Calls == 0 && client.Queued == 0 && client.QueuedBytes == 0, "unit exceeding entire configured queue never blocks forever");
            }
        });
        Case("rejected page suppresses terminal complete, busy retry remains byte-identical and next scan recovers", () => {
            var handler = new Handler { Status = n => n == 1 ? 422 : n == 2 ? 503 : 202 }; var stats = new RuntimeStats(); DateTime now = DateTime.UtcNow;
            using (var client = new CollectorClient("session", "city", "game", Dto.Map(), stats, new HttpClient(handler), false, () => now)) {
                for (int i = 0; i < 2; i++) { var p = Unit(i); p.quality = Dto.Map("domain", "building", "scanId", "old", "scanComplete", i == 1); client.Enqueue(p); }
                client.PumpOnce().GetAwaiter().GetResult(); client.PumpOnce().GetAwaiter().GetResult(); now = now.AddMilliseconds(100); client.PumpOnce().GetAwaiter().GetResult();
                Check(!(bool)handler.Captures[1]["quality"]["scanComplete"] && (bool)handler.Captures[1]["quality"]["priorPageRejected"], "lost page cannot claim complete"); Check(handler.Bodies[1].SequenceEqual(handler.Bodies[2]), "terminal retry retains digest/body");
                var fresh = Unit(3); fresh.quality = Dto.Map("domain", "building", "scanId", "fresh", "scanComplete", true); client.Enqueue(fresh); client.PumpOnce().GetAwaiter().GetResult(); Check((bool)handler.Captures.Last()["quality"]["scanComplete"] && client.Queued == 0, "new scan can complete after rejection");
            }
        });
        Case("tenancy exact fields, partial unknowns, no objects/relations and D2 tie rule", () => {
            var row = TenancyRecord.Create("session", 17, 3, Dto.Map("displayName", "住宅"), 150, 120, 4, 4, 3, 18446744073709551617m, true); Check((string)row["subjectId"] == "session:17:3" && (string)row["rent"] == "18446744073709551617", "precise total beyond int64"); Check((long)row["scanStartFrame"] == 120 && (int)row["households"] == 3 && (bool)row["complete"], "tenancy counters and frames");
            var partial = TenancyRecord.Create("session", 17, 3, Dto.Map(), 150, 120, 4, 3, 2, 100, false); Check(partial["rent"] == null && partial["renterCount"] == null && !(bool)partial["complete"], "partial total never masquerades as full rent"); var unit = Envelope(); unit.tenancy.Add(row); Check(unit.objects.Count == 0 && unit.relations.Count == 0, "narrow tenancy never reads building relations");
            var points = new List<double>(); FlatGeometry.Add(points, 1.25, -1.25); FlatGeometry.Add(points, 0.04, -0.06); Check(points.SequenceEqual(new[] { 1.3, -1.2, 0.0, -0.1 }), "D2 xz round ties match backend; no y");
        });
        Case("D3 checks later members, empty/no-road aggregates and preserves aggregate identity", () => {
            var probe = new RoadScanProbe(); foreach (bool road in new[] { false, false, true }) { Check(!probe.Complete(3), "not decided by first member"); probe.Observe(road); } Check(probe.Complete(3) && probe.Street, "later Road member includes aggregate");
            probe.Reset(); for (int i = 0; i < 4; i++) probe.Observe(false); Check(probe.Complete(4) && !probe.Street, "rail/path-only excluded"); probe.Reset(); Check(probe.Complete(0) && !probe.Street, "empty aggregate excluded");
            var scan = Unit(100, 0, 7); var address = Envelope(); address.relations.Add(Dto.Map("fromSubjectId", "session:5:1", "toSubjectId", scan.objects[0]["subjectId"], "relationType", "address_on")); Check((string)address.relations[0]["toSubjectId"] == "session:100:7", "aggregate identity aligns address and geometry including version");
        });
        Console.WriteLine("PASS " + cases + " phase5 scenarios / " + assertions + " assertions");
    }
}
