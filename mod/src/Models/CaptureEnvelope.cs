using System;
using System.Collections.Generic;
using Newtonsoft.Json;

namespace SkylineDailyMod.Models
{
    // These DTOs contain only managed values. No Unity/native container crosses the sender boundary.
    public sealed class CaptureEnvelope
    {
        public int schemaVersion { get; set; } = 4;
        public string messageId { get; set; } = Guid.NewGuid().ToString();
        public string captureId { get; set; } = Guid.NewGuid().ToString();
        public string cityKey { get; set; }
        public string timelineId { get; set; }
        public string sessionId { get; set; }
        public string modVersion { get; set; } = ModInfo.Version;
        public string gameBuild { get; set; }
        public string kind { get; set; }
        public string reason { get; set; }
        public int partIndex { get; set; }
        public int partCount { get; set; } = 1;
        public string gameDate { get; set; }
        public string gameTime { get; set; }
        public long frameStart { get; set; }
        public long frameEnd { get; set; }
        public string collectedAtUtc { get; set; } = DateTime.UtcNow.ToString("o");
        public bool paused { get; set; }
        public float selectedSpeed { get; set; }
        public string sourceEventId { get; set; }
        public string requestId { get; set; }
        public List<Dictionary<string, object>> objects { get; set; } = new List<Dictionary<string, object>>();
        public List<Dictionary<string, object>> relations { get; set; } = new List<Dictionary<string, object>>();
        public List<Dictionary<string, object>> metrics { get; set; } = new List<Dictionary<string, object>>();
        public List<Dictionary<string, object>> events { get; set; } = new List<Dictionary<string, object>>();
        public List<Dictionary<string, object>> layers { get; set; } = new List<Dictionary<string, object>>();
        public List<Dictionary<string, object>> tenancy { get; set; } = new List<Dictionary<string, object>>();
        public Dictionary<string, object> quality { get; set; } = Dto.Map("availability", "available");
        [JsonIgnore]
        public Dictionary<long, Dictionary<string, object>> ObjectIndex = new Dictionary<long, Dictionary<string, object>>();
        [JsonIgnore]
        public long WireBytes;
        [JsonIgnore]
        public string ScanOwner;
        [JsonIgnore]
        public bool TerminalPage;
        [JsonIgnore]
        public Dictionary<object, long> RecordSizes = new Dictionary<object, long>();
        [JsonIgnore]
        public string LocalRejection;
        public CaptureEnvelope Metadata()
        {
            var copy = (CaptureEnvelope)MemberwiseClone();
            copy.objects = new List<Dictionary<string, object>>(); copy.relations = new List<Dictionary<string, object>>();
            copy.metrics = new List<Dictionary<string, object>>(); copy.events = new List<Dictionary<string, object>>();
            copy.layers = new List<Dictionary<string, object>>(); copy.tenancy = new List<Dictionary<string, object>>();
            copy.ObjectIndex = new Dictionary<long, Dictionary<string, object>>(); copy.RecordSizes = new Dictionary<object, long>();
            copy.quality = new Dictionary<string, object>(quality);
            return copy;
        }
    }

    public static class Dto
    {
        public static Dictionary<string, object> Map(params object[] pairs)
        {
            var result = new Dictionary<string, object>();
            for (int i = 0; i < pairs.Length; i += 2) result[(string)pairs[i]] = pairs[i + 1];
            return result;
        }
        public static object Exact(long value) { return Math.Abs((decimal)value) > 9007199254740991m ? (object)value.ToString(System.Globalization.CultureInfo.InvariantCulture) : value; }
        public static object Exact(decimal value) { return Math.Abs(value) > 9007199254740991m ? (object)value.ToString(System.Globalization.CultureInfo.InvariantCulture) : (double)value; }
    }
}
