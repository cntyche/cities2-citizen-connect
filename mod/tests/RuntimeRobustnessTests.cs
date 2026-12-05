using System;
using System.Collections.Generic;
using System.Diagnostics;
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
using SkylineDailyMod;
using SkylineDailyMod.Infrastructure;
using SkylineDailyMod.Models;
using SkylineDailyMod.Runtime;

public static class RuntimeRobustnessTests
{
    private static int cases, assertions;
    private static void Check(bool value, string message) { if (!value) throw new Exception(message); Interlocked.Increment(ref assertions); }
    private static double Number(Dictionary<string, object> values, string key) { return Convert.ToDouble(values[key]); }
    private static void Case(string name, Action test) { test(); cases++; Console.WriteLine("  PASS " + name); }
    private static JObject Inflate(byte[] bytes)
    { using (var input = new MemoryStream(bytes)) using (var gzip = new GZipStream(input, CompressionMode.Decompress)) using (var reader = new StreamReader(gzip)) return JObject.Parse(reader.ReadToEnd()); }
    private sealed class Handler : HttpMessageHandler
    {
        public readonly List<Tuple<string, JObject, byte[]>> Sent = new List<Tuple<string, JObject, byte[]>>();
        public Func<string, JObject, HttpResponseMessage> Reply;
        public static HttpResponseMessage Response(int status, object body)
        { return new HttpResponseMessage((HttpStatusCode)status) { Content = new StringContent(JsonConvert.SerializeObject(body)) }; }
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken token)
        {
            string path = request.RequestUri.AbsolutePath.Split(new[] { "/collector/" }, StringSplitOptions.None)[1];
            if (request.Method == HttpMethod.Get) return Response(200, new { items = new object[0], watched = new object[0] });
            Check(request.Content.Headers.ContentEncoding.Contains("gzip"), "all POSTs use gzip");
            byte[] bytes = await request.Content.ReadAsByteArrayAsync(); var body = Inflate(bytes); Sent.Add(Tuple.Create(path, body, bytes));
            var response = Reply == null ? null : Reply(path, body); if (response != null) return response;
            if (path == "hello") return Response(200, new { cityKey = "city", timelineId = "timeline", config = new { enabled = true } });
            return Response(200, new { accepted = true });
        }
    }
    private sealed class Fixture : IDisposable
    {
        public DateTime Now = new DateTime(2026, 12, 5, 0, 0, 0, DateTimeKind.Utc);
        public readonly Handler Handler = new Handler();
        public readonly RuntimeStats Stats;
        public readonly CollectorClient Client;
        public Fixture()
        {
            DateTime start = Now; Stats = new RuntimeStats(() => (Now - start).TotalSeconds);
            Client = new CollectorClient("session", "test", "game", Dto.Map(), Stats, new HttpClient(Handler), false, () => Now);
        }
        public void Pump() { Client.PumpOnce().GetAwaiter().GetResult(); }
        public List<Tuple<string, JObject, byte[]>> Posts(string path) { return Handler.Sent.Where(item => item.Item1 == path).ToList(); }
        public void Dispose() { Client.Dispose(); }
    }
    public static void Run()
    {
        Case("window quantiles, exact maximum, mean, simulation rate and domains", () => {
            double now = 0; var stats = new RuntimeStats(() => now);
            for (int i = 1; i <= 100; i++) stats.RecordFrame(i, i / 10.0, i * 2, true);
            stats.RecordDomain("road", 9, 2.5); stats.RecordDomain("road", 2, 1); stats.Drop(3); stats.Reject(422, "invalid", new string('x', 500)); stats.ReadFailed(); now = 5;
            var m = stats.TakeSnapshot().Metrics;
            Check(Number(m, "frames") == 100 && Number(m, "frameMsP50") == 50 && Number(m, "frameMsP95") == 95 && Number(m, "frameMsP99") == 99, "nearest-rank histogram quantiles");
            Check(Number(m, "readMsMax") == 10 && Number(m, "frameMsMean") == 50.5 && Number(m, "simFramesPerSecond") == 39.6, "window means/max/rate");
            var domain = (Dictionary<string, object>)((Dictionary<string, object>)m["domains"])["road"];
            Check(Number(domain, "slices") == 2 && Number(domain, "entities") == 11 && Number(domain, "ms") == 3.5, "domain totals");
            Check(Number(m, "dropped") == 3 && Number(m, "rejected") == 1 && Number(m, "readFailures") == 1, "window failures");
            Check(((string)((Dictionary<string, object>)m["lastRejection"])["message"]).Length == 300, "bounded rejection");
        });
        Case("failed heartbeat retains snapshot, confirmed snapshot clears only its own frames", () => {
            var stats = new RuntimeStats(); stats.RecordFrame(10, 1, 1, false); var a = stats.TakeSnapshot();
            stats.RecordFrame(20, 2, 2, true); Check(ReferenceEquals(a, stats.TakeSnapshot()), "failure retains exact pending snapshot");
            Check(stats.Confirm(a) && !stats.Confirm(a), "confirmation is idempotent"); var b = stats.TakeSnapshot();
            Check(Number(a.Metrics, "disabledFrames") == 1 && Number(b.Metrics, "frames") == 1 && Number(b.Metrics, "frameMsMax") == 20, "in-flight additions survive and disabled frame recorded");
            Check(!stats.Confirm(a) && ReferenceEquals(b, stats.TakeSnapshot()), "stale confirmation cannot clear newer window");
        });
        Case("cross-thread recording and confirmation conserve every frame/counter", () => {
            var stats = new RuntimeStats(); var gate = new ManualResetEventSlim(false); long observed = 0, dropped = 0;
            var writers = Enumerable.Range(0, 4).Select(worker => Task.Run(() => { gate.Wait(); for (int i = 0; i < 2000; i++) { stats.RecordFrame(16, .3, i, worker % 2 == 0); stats.Drop(); stats.RecordDomain("building", 1, .1); } })).ToArray();
            var sender = Task.Run(() => { gate.Wait(); for (int i = 0; i < 100; i++) { var s = stats.TakeSnapshot(); observed += Convert.ToInt64(s.Metrics["frames"]); dropped += Convert.ToInt64(s.Metrics["dropped"]); stats.Confirm(s); } });
            gate.Set(); Task.WaitAll(writers); sender.Wait(); var final = stats.TakeSnapshot(); observed += Convert.ToInt64(final.Metrics["frames"]); dropped += Convert.ToInt64(final.Metrics["dropped"]);
            Check(observed == 8000 && dropped == 8000 && stats.Dropped == 8000, "no sample or dropped counter lost across window swaps"); gate.Dispose();
        });
        Case("bounded outage histogram reports overflow maximum without losing frame counts", () => {
            var stats = new RuntimeStats(); for (int i = 0; i < 20000; i++) stats.RecordFrame(2500, 0, i, false);
            var m = stats.TakeSnapshot().Metrics; Check(Number(m, "frames") == 20000 && Number(m, "frameMsP99") == 2500 && Number(m, "frameMsMax") == 2500, "overflow is explicit and count conserved");
            var rounded = new RuntimeStats(); rounded.RecordFrame(10.06, .06, 1, true); var q = rounded.TakeSnapshot().Metrics;
            Check(Number(q, "frameMsP99") <= Number(q, "frameMsMax"), "rounding never reports percentile above exact maximum");
        });
        Case("rejection, busy, network, 5xx and rehandshake classification", () => {
            foreach (int status in new[] { 400, 409, 413, 415, 422, 404 }) Check(new PostResult { Status = status }.Classify() == SendDisposition.Rejected, "permanent " + status);
            Check(new PostResult { Status = 503, Code = "ingestion_busy" }.RetryDelay(4) == 100, "busy is 100ms independent of backoff");
            foreach (int status in new[] { 0, 408, 429, 500, 502, 503, 504 }) Check(new PostResult { Status = status }.Classify() == SendDisposition.Backoff, "transient " + status);
            Check(new PostResult { Status = 409, Code = "unknown_session" }.Classify(true) == SendDisposition.Rehandshake, "heartbeat session recovery");
        });
        Case("permanent capture rejections leave queue and next capture succeeds", () => {
            foreach (int status in new[] { 400, 409, 413, 415, 422 }) using (var f = new Fixture()) {
                int posts = 0; f.Handler.Reply = (path, body) => path == "captures" && posts++ == 0 ? Handler.Response(status, new { error = new { code = "invalid", message = new string('x', 500) } }) : null;
                f.Client.Enqueue(new CaptureEnvelope()); f.Client.Enqueue(new CaptureEnvelope()); f.Pump(); f.Pump();
                Check(f.Client.Queued == 0 && f.Stats.Rejected == 1 && f.Posts("captures").Count == 2 && f.Client.QueuedBytes == 0, "rejected head advances " + status);
            }
        });
        Case("busy capture retries after 100ms using identical gzip bytes", () => {
            using (var f = new Fixture()) {
                int posts = 0; f.Handler.Reply = (path, body) => { if (path != "captures" || posts++ != 0) return null; f.Now = f.Now.AddMilliseconds(250); return Handler.Response(503, new { error = new { code = "ingestion_busy" } }); };
                f.Client.Enqueue(new CaptureEnvelope()); f.Pump(); f.Now = f.Now.AddMilliseconds(99); f.Pump(); Check(f.Posts("captures").Count == 1 && f.Client.Queued == 1, "short retry does not send early");
                f.Now = f.Now.AddMilliseconds(1); f.Pump(); var captures = f.Posts("captures"); Check(f.Client.Queued == 0 && captures.Count == 2 && captures[0].Item3.SequenceEqual(captures[1].Item3), "retry keeps exact body and idempotency key");
            }
        });
        Case("network/5xx exponential retries retain head without blocking ack channel", () => {
            using (var f = new Fixture()) {
                int posts = 0; f.Handler.Reply = (path, body) => { if (path != "captures") return null; posts++; if (posts == 1) throw new HttpRequestException("offline"); return posts == 2 ? Handler.Response(500, new { error = "temporary" }) : null; };
                f.Client.Enqueue(new CaptureEnvelope()); f.Client.Ack("refresh", "unavailable"); f.Pump(); Check(f.Client.Queued == 1 && f.Handler.Sent.Any(p => p.Item1.EndsWith("/ack")), "network failure retains capture but allows ack");
                f.Now = f.Now.AddMilliseconds(999); f.Pump(); Check(posts == 1, "network retry waits 1s"); f.Now = f.Now.AddMilliseconds(1); f.Pump();
                f.Now = f.Now.AddMilliseconds(1999); f.Pump(); Check(posts == 2 && f.Client.Queued == 1, "second retry waits 2s"); f.Now = f.Now.AddMilliseconds(1); f.Pump(); Check(posts == 3 && f.Client.Queued == 0, "transient head recovers");
            }
        });
        Case("rejected and expired acknowledgements cannot block subsequent acknowledgements", () => {
            foreach (int status in new[] { 409, 404, 422 }) using (var f = new Fixture()) {
                f.Handler.Reply = (path, body) => path == "requests/bad/ack" ? Handler.Response(status, new { error = new { code = "expired" } }) : null;
                f.Client.Ack("bad", "running"); f.Client.Ack("good", "unavailable"); f.Pump(); f.Pump();
                Check(f.Handler.Sent.Any(p => p.Item1 == "requests/good/ack") && f.Stats.Rejected == 1, "ack rejection advances " + status);
            }
        });
        Case("failed heartbeat sends all pending frames on retry; next interval sends new frames", () => {
            using (var f = new Fixture()) {
                int beats = 0; f.Handler.Reply = (path, body) => path == "heartbeat" && beats++ == 0 ? Handler.Response(500, new { error = "temporary" }) : null;
                for (int i = 0; i < 120; i++) f.Stats.RecordFrame(16, .2, i, true);
                f.Client.Heartbeat(Dto.Map("sessionId", "session", "queueMetrics", Dto.Map())); f.Pump();
                for (int i = 120; i < 180; i++) f.Stats.RecordFrame(16, .2, i, true);
                f.Now = f.Now.AddSeconds(1); f.Pump(); f.Now = f.Now.AddSeconds(5); f.Pump();
                var sent = f.Posts("heartbeat"); Check(sent.Count == 3 && (int)sent[0].Item2["queueMetrics"]["frames"] == 120 && (int)sent[1].Item2["queueMetrics"]["frames"] == 120 && (int)sent[2].Item2["queueMetrics"]["frames"] == 60, "all 180 frames appear in successful windows exactly once");
            }
        });
        Case("unknown heartbeat session clears binding and renegotiates v4/0.5.0", () => {
            using (var f = new Fixture()) {
                int beats = 0; f.Handler.Reply = (path, body) => path == "heartbeat" && beats++ == 0 ? Handler.Response(409, new { error = new { code = "unknown_session" } }) : null;
                f.Stats.RecordFrame(16, 0, 1, false); f.Client.Heartbeat(Dto.Map("sessionId", "session")); f.Pump(); Check(f.Client.CityKey == null, "unknown_session resets identity"); f.Pump();
                var hello = f.Posts("hello"); Check(hello.Count == 2 && (string)hello[1].Item2["modVersion"] == "0.5.0" && hello[1].Item2["supportedSchemas"].ToString(Formatting.None) == "[4]", "handshake negotiates only schema 4");
                Check((int)f.Posts("heartbeat")[1].Item2["queueMetrics"]["frames"] == 1, "session retry preserves stats");
                Check(new CaptureEnvelope().schemaVersion == 4 && new CaptureEnvelope().modVersion == ModInfo.Version, "capture uses same version");
            }
        });
        Case("disabled collector rejects unsent refresh and still sends heartbeat", () => {
            using (var f = new Fixture()) {
                f.Handler.Reply = (path, body) => path == "heartbeat" ? Handler.Response(200, new { accepted = true, config = new { enabled = false } }) : null;
                f.Stats.RecordFrame(16, 0, 1, false); f.Client.Enqueue(new CaptureEnvelope { requestId = "refresh" }); f.Client.Heartbeat(Dto.Map("sessionId", "session")); f.Pump();
                Check(f.Client.Option("enabled", 1) == 0 && f.Posts("heartbeat").Count == 1 && f.Posts("captures").Count == 0 && f.Client.Queued == 0, "disabled switch reaches sender");
                Check((string)f.Posts("requests/refresh/ack")[0].Item2["status"] == "unavailable", "queued refresh marked unavailable");
            }
        });
        Case("streaming gzip Unicode roundtrip and page object index stays local", () => {
            var envelope = new CaptureEnvelope(); envelope.objects.Add(Dto.Map("text", "城市 🏙️ 家庭", "rent", "9223372036854775807")); envelope.ObjectIndex[1] = Dto.Map("not_wire", true);
            using (var body = GzipJson.Serialize(envelope)) { var decoded = Inflate(body.ToArray()); Check(JToken.DeepEquals(decoded, JToken.Parse(JsonConvert.SerializeObject(envelope))) && decoded["ObjectIndex"] == null, "JSON/gzip roundtrip including Unicode and precise integers"); }
        });
        Case("local limit measures compressed bytes; oversize body drops and next capture proceeds", () => {
            using (var f = new Fixture()) {
                var random = new byte[1600000]; new Random(123).NextBytes(random); var bad = new CaptureEnvelope(); bad.objects.Add(Dto.Map("blob", Convert.ToBase64String(random)));
                f.Client.Enqueue(bad); f.Client.Enqueue(new CaptureEnvelope()); f.Pump(); f.Pump();
                Check(f.Stats.Rejected == 1 && f.Client.Queued == 0 && f.Posts("captures").Count == 1, "local gzip >1MiB rejected before HTTP and queue advances");
                var large = Dto.Map("text", new string('x', 2 * 1048576)); using (var body = GzipJson.Serialize(large)) Check(body.Length < 1048576, "compressible raw >1MiB permitted locally for backend decompressed-limit classification");
            }
        });
        Case("unserializable capture is a permanent local rejection and cannot strand the head", () => {
            using (var f = new Fixture()) {
                var bad = new CaptureEnvelope(); bad.quality["cycle"] = bad.quality; f.Client.Enqueue(bad); f.Client.Enqueue(new CaptureEnvelope()); f.Pump(); f.Pump();
                Check(f.Stats.Rejected == 1 && f.Client.Queued == 0 && f.Posts("captures").Count == 1, "local serialization error advances queue");
            }
        });
        Case("full read queue restores scanning domain on next frame and reserves household admission", () => {
            var queue = new ReadWorkQueue(); var scans = new ScanAdmission(); int drops = 0, finished = 0;
            for (int i = 0; i < 63; i++) Check(queue.Add(() => true, 2), "normal slot available");
            Func<bool> add = () => queue.Add(() => { finished++; scans.Complete("road"); return true; }, 2);
            Check(!scans.Schedule("road", add, () => drops++) && !scans.Active("road") && scans.NeedsRetry("road") && drops == 1, "failed add never strands scanning");
            Check(queue.AddHousehold(budget => true) && queue.Count == 64 && !queue.Add(() => true, 0), "dedicated household slot and hard limit"); queue.Tick(100);
            scans.Retry(domain => scans.Schedule(domain, add, () => drops++)); Check(scans.Active("road") && !scans.NeedsRetry("road"), "retry re-admitted next frame");
            for (int i = 0; i < 64; i++) queue.Tick(100); Check(finished == 1 && !scans.Active("road"), "domain finishes once after recovery");
        });
        Case("disable/interrupt preserves retry domains and scheduler missing-hour recovery", () => {
            var scans = new ScanAdmission(); scans.Schedule("building", () => true, () => {}); scans.Interrupt(); Check(!scans.Active("building") && scans.NeedsRetry("building"), "cancelled domain ready to restart");
            scans.Retry(domain => scans.Schedule(domain, () => true, () => {})); scans.Complete("building"); Check(!scans.Active("building") && !scans.NeedsRetry("building"), "restart completes");
            var scheduler = new GameTimeScheduler(); var time = new DateTime(2037, 1, 1, 8, 0, 0); scheduler.Observe(time, 100); var resumed = scheduler.Observe(time.AddHours(4), 200); Check(resumed.City && resumed.MissingHours == 3, "not observing disabled hours preserves backfill metadata");
        });
        Case("household plan emits first nonempty page under concurrent domain backlog and all domains progress", () => {
            double now = 0; var queue = new ReadWorkQueue(() => now); var progressed = new int[10]; var candidates = Enumerable.Range(0, 400).Select(i => new HouseholdCandidate { Id = "h" + i, BuildingId = "b" + (i / 20), DistrictId = "d" }).ToArray();
            var plan = HouseholdSampling.Plan("seed", candidates, 20).GetEnumerator(); int selected = 0, firstPage = -1, tick = 0;
            for (int i = 0; i < 10; i++) { int domain = i; queue.Add(() => { now += .5; progressed[domain]++; return false; }, 2); }
            queue.AddHousehold(budget => { Check(budget <= .5 && budget <= 2 * .25, "bounded household quota"); double end = now + budget; while (now < end && plan.MoveNext()) { now += .01; if (plan.Current != null && ++selected == 8) firstPage = tick; } return selected >= 8; });
            for (tick = 0; tick < 200 && (firstPage < 0 || tick < 30); tick++) queue.Tick(2);
            Check(firstPage >= 0 && firstPage < 100 && progressed.All(value => value > 0), "first household page and ordinary scan fairness"); plan.Dispose(); queue.Clear();
        });
        Case("stable 64-bit priorities cache across identical populations and invalidate on move/removal/session", () => {
            var candidates = Enumerable.Range(0, 1000).Select(i => new HouseholdCandidate { Id = "h" + i, BuildingId = "tower" }).ToList(); var cache = new HouseholdPriorityCache();
            var first = HouseholdSampling.Plan("sessionA", candidates, priorities: cache).Where(s => s != null).Select(s => s.Household.Id).ToArray(); long computed = cache.Computed;
            candidates.Reverse(); var repeat = HouseholdSampling.Plan("sessionA", candidates, priorities: cache).Where(s => s != null).Select(s => s.Household.Id).ToArray();
            Check(first.SequenceEqual(repeat) && cache.Computed == computed && cache.Count == 1000, "unchanged panel performs zero new hashes");
            candidates.RemoveAt(0); candidates[0].BuildingId = "new-home"; HouseholdSampling.Plan("sessionA", candidates, priorities: cache).ToList(); Check(cache.Count == 999 && cache.Computed == computed + 1, "moved and removed cache entries invalidated");
            HouseholdSampling.Plan("sessionB", candidates, priorities: cache).ToList(); Check(cache.Count == 999 && cache.Computed == computed + 1 + 999, "new session uses independent priorities");
            Check(HouseholdPriorityCache.StableHash("a", "b|c", "d") != HouseholdPriorityCache.StableHash("a|b", "c", "d"), "tuple boundaries cannot alias");
        });
        Case("64-bit hash has balanced deterministic priorities and session/stratum separation", () => {
            var buckets = new int[16]; for (int i = 0; i < 16000; i++) buckets[(int)(HouseholdPriorityCache.StableHash("seed", "building:tower", "h" + i) >> 60)]++;
            Check(buckets.All(n => n >= 850 && n <= 1150), "priority distribution across 16 buckets");
            Check(HouseholdPriorityCache.StableHash("seed", "group", "家庭") == 6309940238354449454UL, "Unicode hash matches independent fixed vector");
            Check(HouseholdPriorityCache.StableHash("seed", "group", "h") != HouseholdPriorityCache.StableHash("other", "group", "h") && HouseholdPriorityCache.StableHash("seed", "group", "h") != HouseholdPriorityCache.StableHash("seed", "other", "h"), "session and stratum separation");
        });
        Case("Chirp first reconciliation, idle gate, new identity, index reuse and periodic safety net", () => {
            var discovery = new ChirpDiscovery(); bool full;
            Check(discovery.ShouldScan(5, 0, out full) && full, "first load reconciles"); long old = ChirpDiscovery.Identity(7, 1), added = ChirpDiscovery.Identity(8, 1), reused = ChirpDiscovery.Identity(7, 2);
            discovery.Accepted(old); discovery.Complete(5, 0, true);
            for (int second = 1; second < 60; second++) Check(!discovery.ShouldScan(5, second, out full), "idle does not enumerate entities");
            Check(discovery.ShouldScan(6, 10, out full) && !full && discovery.Seen(old) && !discovery.Seen(added), "structural watermark exposes only unseen reads");
            discovery.Accepted(added); Check(!discovery.Seen(reused) && reused != old, "reused entity index remains a new event");
            Check(discovery.ShouldScan(6, 11, out full), "unconfirmed sweep never advances watermark"); discovery.Complete(6, 11, false);
            Check(discovery.ShouldScan(6, 60, out full) && full, "periodic reconciliation catches excluded-membership/wrap changes");
        });
        BenchmarkSerialization();
        Console.WriteLine("PASS " + cases + " new robustness scenarios / " + assertions + " assertions");
    }
    private static void BenchmarkSerialization()
    {
        var data = new CaptureEnvelope(); for (int i = 0; i < 256; i++) data.objects.Add(Dto.Map("subjectId", "session:" + i + ":1", "name", "测试城市建筑", "data", new string('x', 512), "value", i));
        using (var warm = GzipJson.Serialize(data)) { }
        JsonConvert.SerializeObject(data); var watch = Stopwatch.StartNew(); long rawBytes = 0, gzipBytes = 0;
        for (int i = 0; i < 30; i++) rawBytes = Encoding.UTF8.GetBytes(JsonConvert.SerializeObject(data)).Length;
        double legacy = watch.Elapsed.TotalMilliseconds / 30; watch.Restart();
        for (int i = 0; i < 30; i++) using (var compressed = GzipJson.Serialize(data)) gzipBytes = compressed.Length;
        Console.WriteLine("serialization fixture: UTF8=" + rawBytes + " gzip=" + gzipBytes + " bytes; legacy JSON+UTF8=" + legacy.ToString("F3") + "ms streaming JSON+gzip=" + (watch.Elapsed.TotalMilliseconds / 30).ToString("F3") + "ms (not a game benchmark)");
    }
}
