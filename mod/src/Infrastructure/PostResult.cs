using System;
using System.Collections.Generic;

namespace SkylineDailyMod.Infrastructure
{
    public enum SendDisposition { Accepted, Rejected, Busy, Backoff, Rehandshake }
    public sealed class PostResult
    {
        public int Status;
        public string Code, Message;
        public Dictionary<string, object> Body;
        public SendDisposition Classify(bool heartbeat = false)
        {
            if (Status >= 200 && Status < 300) return SendDisposition.Accepted;
            if (heartbeat && Status == 409 && Code == "unknown_session") return SendDisposition.Rehandshake;
            if (Status == 503 && Code == "ingestion_busy") return SendDisposition.Busy;
            // All permanent client errors leave the queue, including an expired ack (404).
            if (Status >= 400 && Status < 500 && Status != 408 && Status != 429) return SendDisposition.Rejected;
            return SendDisposition.Backoff;
        }
        public int RetryDelay(int failures) { return Classify() == SendDisposition.Busy ? 100 : Math.Min(30000, 1000 * (1 << Math.Min(5, Math.Max(0, failures)))); }
    }
}
