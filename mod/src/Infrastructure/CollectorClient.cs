using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Threading;
using System.Threading.Tasks;
using Newtonsoft.Json.Linq;
using SkylineDailyMod.Models;
using SkylineDailyMod.Runtime;

namespace SkylineDailyMod.Infrastructure
{
    public sealed class CollectorClient : IDisposable
    {
        private readonly HttpClient http;
        private readonly ConcurrentQueue<CaptureEnvelope> outbound = new ConcurrentQueue<CaptureEnvelope>();
        public readonly ConcurrentQueue<Dictionary<string, object>> Requests = new ConcurrentQueue<Dictionary<string, object>>();
        private readonly ConcurrentQueue<Dictionary<string, object>> acknowledgements = new ConcurrentQueue<Dictionary<string, object>>();
        private readonly CancellationTokenSource stop = new CancellationTokenSource();
        private readonly object stateLock = new object();
        private Dictionary<string, object> heartbeat;
        private readonly Dictionary<string, object> hello;
        private readonly HashSet<string> requested = new HashSet<string>();
        private readonly RuntimeStats stats;
        private readonly Task runner;
        private readonly Func<DateTime> clock;
        private sealed class Retry
        {
            public DateTime Next;
            private int failures;
            public void Result(PostResult result, DateTime now)
            {
                var disposition = result.Classify();
                if (disposition == SendDisposition.Accepted || disposition == SendDisposition.Rejected) { failures = 0; Next = DateTime.MinValue; }
                else { Next = now.AddMilliseconds(result.RetryDelay(failures)); if (disposition != SendDisposition.Busy) failures = Math.Min(5, failures + 1); }
            }
        }
        private readonly Retry handshakeRetry = new Retry(), heartbeatRetry = new Retry(), captureRetry = new Retry(), ackRetry = new Retry(), pollRetry = new Retry();
        private readonly Dictionary<string, string> rejectedScans = new Dictionary<string, string>();
        private DateTime nextHeartbeat, nextPoll;
        private CaptureEnvelope serializedEnvelope;
        private MemoryStream serializedBody;
        private string serializedCity, serializedTimeline;
        public string SessionId { get; private set; }
        public string CityKey { get; private set; }
        public string TimelineId { get; private set; }
        public volatile Dictionary<string, object> Config = new Dictionary<string, object>();
        public volatile int[][] Watched = new int[0][];
        public int Queued { get { return outbound.Count; } }
        public double SerializeMs, NetworkMs;
        public long QueuedBytes;
        public string LastError;
        private const int MaxQueue = 256; // The independent DTO allocation budget is checked at admission too.
        public CollectorClient(string session, string cityName, string gameBuild, Dictionary<string, object> capabilities, RuntimeStats stats = null, HttpClient http = null, bool autoStart = true, Func<DateTime> clock = null)
        {
            SessionId = session; this.stats = stats ?? new RuntimeStats(); this.http = http ?? new HttpClient { Timeout = TimeSpan.FromSeconds(10) }; this.clock = clock ?? (() => DateTime.UtcNow);
            http = this.http;
            http.BaseAddress = new Uri("http://127.0.0.1:3210/api/v1/collector/");
            hello = Dto.Map("sessionId", session, "cityName", cityName, "saveIdentity", null, "supportedSchemas", new[] { 4 }, "modVersion", ModInfo.Version, "gameBuild", gameBuild, "worldLoaded", true, "capabilities", capabilities);
            if (autoStart) runner = Task.Run(Run);
        }
        public bool Enqueue(CaptureEnvelope envelope)
        {
            long bytes = MemoryBudget(envelope);
            long maximum = (long)(Math.Max(1, Math.Min(32, NumberOption("maxOutboundQueueMiB", 32))) * 1048576);
            if (bytes > maximum)
            {
                // A unit larger than the entire allocation budget cannot become
                // writable by waiting. Queue a small rejection receipt instead
                // of retaining the huge DTO forever or silently dropping it.
                var receipt = envelope.Metadata(); receipt.WireBytes = 0; receipt.LocalRejection = "local_dto_exceeds_queue_budget"; envelope = receipt; bytes = MemoryBudget(receipt);
            }
            if (outbound.Count >= MaxQueue || Interlocked.Read(ref QueuedBytes) + bytes > maximum) return false;
            envelope.TerminalPage = envelope.quality.ContainsKey("scanComplete") && Convert.ToBoolean(envelope.quality["scanComplete"]);
            Interlocked.Add(ref QueuedBytes, bytes);
            outbound.Enqueue(envelope); return true;
        }
        public void Heartbeat(Dictionary<string, object> value) { lock (stateLock) heartbeat = value; }
        public void Ack(string requestId, string status, string captureId = null, string error = null)
        { acknowledgements.Enqueue(Dto.Map("requestId", requestId, "sessionId", SessionId, "status", status, "responseCaptureId", captureId, "error", error)); }
        public int Option(string key, int fallback)
        { object value; return Config.TryGetValue(key, out value) ? Convert.ToInt32(value) : fallback; }
        public double NumberOption(string key, double fallback)
        { object value; return Config.TryGetValue(key, out value) ? Convert.ToDouble(value) : fallback; }
        private PostResult Result(int status, string body)
        {
            var result = new PostResult { Status = status, Message = body.Substring(0, Math.Min(300, body.Length)) };
            try
            {
                result.Body = Decode(body); object error;
                if (result.Body.TryGetValue("error", out error))
                {
                    var detail = error as Dictionary<string, object>; object code;
                    if (detail != null && detail.TryGetValue("code", out code)) result.Code = Convert.ToString(code);
                }
            }
            catch { if (status >= 200 && status < 300) { result.Status = 0; result.Code = "invalid_response"; } }
            return result;
        }
        private async Task<PostResult> Post(string path, object value, bool cache = false)
        {
            var watch = Stopwatch.StartNew(); MemoryStream buffer = null;
            try
            {
                if (cache && ReferenceEquals(value, serializedEnvelope) && serializedCity == CityKey && serializedTimeline == TimelineId) buffer = serializedBody;
                if (buffer == null)
                {
                    buffer = GzipJson.Serialize(value); SerializeMs = watch.Elapsed.TotalMilliseconds;
                    if (cache)
                    {
                        ClearSerialized(); serializedEnvelope = (CaptureEnvelope)value; serializedBody = buffer; serializedCity = CityKey; serializedTimeline = TimelineId;
                    }
                }
                watch.Restart();
                using (var content = new ByteArrayContent(buffer.GetBuffer(), 0, (int)buffer.Length))
                {
                    content.Headers.ContentType = new MediaTypeHeaderValue("application/json") { CharSet = "utf-8" }; content.Headers.ContentEncoding.Add("gzip");
                    using (var response = await http.PostAsync(path, content, stop.Token).ConfigureAwait(false))
                    {
                        NetworkMs = watch.Elapsed.TotalMilliseconds;
                        return Result((int)response.StatusCode, await response.Content.ReadAsStringAsync().ConfigureAwait(false));
                    }
                }
            }
            catch (OperationCanceledException) when (stop.IsCancellationRequested) { throw; }
            catch (Exception error)
            {
                for (Exception cause = error; cause != null; cause = cause.InnerException)
                    if (cause is BodyLimitException) return new PostResult { Status = 413, Code = "local_gzip_body_too_large", Message = cause.Message };
                if (error is Newtonsoft.Json.JsonException) return new PostResult { Status = 400, Code = "local_invalid_json", Message = error.Message };
                return new PostResult { Status = 0, Code = "network_or_serialization_error", Message = error.Message };
            }
            finally { if (!cache && buffer != null) buffer.Dispose(); }
        }
        private void Failure(PostResult result, bool queuedItem = false)
        {
            if (result.Classify() == SendDisposition.Accepted) return;
            LastError = "Collector HTTP " + result.Status + " " + result.Code + ": " + result.Message;
            if (queuedItem && result.Classify() == SendDisposition.Rejected) stats.Reject(result.Status, result.Code, result.Message);
        }
        private void ApplyConfig(PostResult result)
        { object config; if (result.Body != null && result.Body.TryGetValue("config", out config)) Config = (Dictionary<string, object>)config; }
        private void ClearSerialized()
        { if (serializedBody != null) serializedBody.Dispose(); serializedBody = null; serializedEnvelope = null; }
        private void Dequeue()
        {
            CaptureEnvelope envelope;
            if (outbound.TryDequeue(out envelope)) Interlocked.Add(ref QueuedBytes, -MemoryBudget(envelope));
            ClearSerialized();
        }
        // One sender owns this method. Independent retry clocks keep a busy capture
        // from suppressing heartbeats, refresh acknowledgements or config polling.
        public async Task PumpOnce()
        {
            DateTime now = clock();
            if (CityKey == null)
            {
                if (now < handshakeRetry.Next) return;
                var result = await Post("hello", hello).ConfigureAwait(false); handshakeRetry.Result(result, clock()); Failure(result);
                if (result.Classify() != SendDisposition.Accepted) return;
                CityKey = (string)result.Body["cityKey"]; TimelineId = (string)result.Body["timelineId"]; ApplyConfig(result);
            }
            if (now >= nextHeartbeat && now >= heartbeatRetry.Next)
            {
                Dictionary<string, object> value; lock (stateLock) value = heartbeat == null ? null : new Dictionary<string, object>(heartbeat);
                if (value != null)
                {
                    var snapshot = stats.TakeSnapshot(); var metrics = new Dictionary<string, object>(snapshot.Metrics);
                    object previous;
                    if (value.TryGetValue("queueMetrics", out previous)) foreach (var pair in (Dictionary<string, object>)previous) metrics[pair.Key] = pair.Value;
                    metrics["queueParts"] = Queued; metrics["queueBytesBudget"] = Interlocked.Read(ref QueuedBytes); metrics["serializeMs"] = SerializeMs; metrics["networkMs"] = NetworkMs; metrics["lastError"] = LastError;
                    value["queueMetrics"] = metrics;
                    var result = await Post("heartbeat", value).ConfigureAwait(false); heartbeatRetry.Result(result, clock()); Failure(result);
                    if (result.Classify(true) == SendDisposition.Rehandshake) { CityKey = null; TimelineId = null; return; }
                    if (result.Classify() == SendDisposition.Accepted) { stats.Confirm(snapshot); ApplyConfig(result); nextHeartbeat = clock().AddSeconds(Option("heartbeatRealSeconds", 5)); }
                }
            }
            CaptureEnvelope envelope;
            if (now >= captureRetry.Next && outbound.TryPeek(out envelope))
            {
                if (Option("enabled", 1) == 0 && envelope.requestId != null)
                { Dequeue(); stats.Drop(); Ack(envelope.requestId, "unavailable", null, "collector_disabled"); }
                else
                {
                    envelope.cityKey = CityKey; envelope.timelineId = TimelineId;
                    object scanValue; var scanId = envelope.quality.TryGetValue("scanId", out scanValue) ? scanValue as string : null;
                    var owner = envelope.ScanOwner ?? (envelope.quality.ContainsKey("domain") ? Convert.ToString(envelope.quality["domain"]) : envelope.kind ?? "scan"); string rejected;
                    if (!ReferenceEquals(envelope, serializedEnvelope) && scanId != null && rejectedScans.TryGetValue(owner, out rejected) && rejected == scanId)
                    { envelope.quality["scanComplete"] = false; envelope.quality["availability"] = "partial"; envelope.quality["priorPageRejected"] = true; }
                    // A single indivisible unit may exceed targetPartKiB. It is
                    // explicit, never silently truncated; the protocol hard limit
                    // is a counted permanent rejection, then the queue advances.
                    var result = envelope.LocalRejection != null ? new PostResult { Status = 413, Code = envelope.LocalRejection, Message = "indivisible DTO exceeds configured allocation budget" } : envelope.WireBytes > GzipJson.MaxBytes && JsonSize.Estimate(envelope) > GzipJson.MaxBytes ? new PostResult { Status = 413, Code = "local_raw_body_too_large", Message = "indivisible scan unit exceeds decompressed 1 MiB limit" } : await Post("captures", envelope, true).ConfigureAwait(false);
                    captureRetry.Result(result, clock()); Failure(result, true);
                    var disposition = result.Classify();
                    if (disposition == SendDisposition.Accepted || disposition == SendDisposition.Rejected)
                    {
                        if (scanId != null && disposition == SendDisposition.Rejected) rejectedScans[owner] = scanId;
                        if (envelope.TerminalPage && scanId != null) rejectedScans.Remove(owner);
                        Dequeue();
                        if (envelope.requestId != null) Ack(envelope.requestId, disposition == SendDisposition.Accepted ? "complete" : "unavailable", disposition == SendDisposition.Accepted ? envelope.captureId : null, disposition == SendDisposition.Accepted ? null : "capture_rejected:" + result.Code);
                    }
                }
            }
            Dictionary<string, object> ack;
            if (now >= ackRetry.Next && acknowledgements.TryPeek(out ack))
            {
                var result = await Post("requests/" + ack["requestId"] + "/ack", ack).ConfigureAwait(false); ackRetry.Result(result, clock()); Failure(result, true);
                if (result.Classify() == SendDisposition.Accepted || result.Classify() == SendDisposition.Rejected) acknowledgements.TryDequeue(out ack);
            }
            if (now >= nextPoll && now >= pollRetry.Next && Requests.Count < 64)
            {
                PostResult result;
                try
                {
                    using (var response = await http.GetAsync("requests?sessionId=" + SessionId, stop.Token).ConfigureAwait(false))
                        result = Result((int)response.StatusCode, await response.Content.ReadAsStringAsync().ConfigureAwait(false));
                }
                catch (OperationCanceledException) when (stop.IsCancellationRequested) { throw; }
                catch (Exception error) { result = new PostResult { Status = 0, Message = error.Message }; }
                pollRetry.Result(result, clock()); Failure(result);
                if (result.Classify() == SendDisposition.Accepted)
                {
                    var body = result.Body;
                    if (body.ContainsKey("watched")) { var watched = new List<int[]>(); foreach (Dictionary<string, object> item in (System.Collections.IEnumerable)body["watched"]) watched.Add(new[] { Convert.ToInt32(item["entity_index"]), Convert.ToInt32(item["entity_version"]) }); Watched = watched.ToArray(); }
                    foreach (var item in (System.Collections.IEnumerable)body["items"])
                    {
                        var request = (Dictionary<string, object>)item; var key = (string)request["id"];
                        if (requested.Add(key)) Requests.Enqueue(request);
                    }
                    nextPoll = clock().AddSeconds(Option("requestPollRealSeconds", 3));
                }
            }
        }
        private async Task Run()
        {
            while (!stop.IsCancellationRequested)
            {
                try
                {
                    await PumpOnce().ConfigureAwait(false);
                    await Task.Delay(outbound.IsEmpty ? 100 : 10, stop.Token).ConfigureAwait(false);
                }
                catch (OperationCanceledException) { break; }
                catch (Exception error)
                {
                    LastError = error.Message;
                    try { await Task.Delay(1000, stop.Token).ConfigureAwait(false); } catch (OperationCanceledException) { break; }
                }
            }
            ClearSerialized(); http.Dispose();
        }
        public void Dispose() { stop.Cancel(); if (runner == null) { ClearSerialized(); http.Dispose(); } }
        private static object Unwrap(JToken token)
        {
            if (token is JObject) { var map = new Dictionary<string, object>(); foreach (var p in (JObject)token) map[p.Key] = Unwrap(p.Value); return map; }
            if (token is JArray) { var list = new List<object>(); foreach (var item in (JArray)token) list.Add(Unwrap(item)); return list; }
            return token.Type == JTokenType.Null ? null : ((JValue)token).Value;
        }
        private static Dictionary<string, object> Decode(string text) { return (Dictionary<string, object>)Unwrap(JToken.Parse(text)); }
        private static long Estimate(object value)
        {
            if (value == null) return 8;
            var text = value as string; if (text != null) return 32 + text.Length * 4L;
            var dictionary = value as System.Collections.IDictionary;
            if (dictionary != null) { long total = 96; foreach (System.Collections.DictionaryEntry item in dictionary) total += 64 + Estimate(item.Key) + Estimate(item.Value); return total; }
            var list = value as System.Collections.IEnumerable;
            if (list != null) { long total = 64; foreach (var item in list) total += 16 + Estimate(item); return total; }
            return 32;
        }
        private static long MemoryBudget(CaptureEnvelope envelope)
        {
            // Premeasured pages avoid another whole-page walk on the game thread.
            // Managed DTOs need more RAM than UTF-8; this remains a conservative
            // allocation budget, independent of the exact wire byte measurement.
            return envelope.WireBytes > 0 ? envelope.WireBytes * 4 + 4096 : Estimate(envelope.objects) + Estimate(envelope.tenancy) + Estimate(envelope.relations) + Estimate(envelope.metrics) + Estimate(envelope.events) + Estimate(envelope.layers) + 4096;
        }
    }
}
