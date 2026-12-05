using System;
using System.Threading;
using System.Threading.Tasks;
using SkylineDailyMod.Abstractions;
using SkylineDailyMod.Models;

namespace SkylineDailyMod.Runtime
{
    public sealed class SamplingCoordinator : IDisposable
    {
        private readonly IGameSnapshotSource source;
        private readonly IJsonHttpPusher pusher;
        private readonly ILog log;
        private readonly Timer timer;
        private readonly CancellationTokenSource stop = new CancellationTokenSource();
        private int due;
        private int retrySeconds = 2;
        private long nextAttemptUtcTicks;

        public SamplingCoordinator(IGameSnapshotSource source, IJsonHttpPusher pusher, ILog log)
        {
            this.source = source; this.pusher = pusher; this.log = log;
            timer = new Timer(delegate { Interlocked.Exchange(ref due, 1); }, null, TimeSpan.FromSeconds(10), TimeSpan.FromSeconds(10));
        }

        // Called from the game update path; never call ReadSnapshot from the timer callback.
        public void Tick()
        {
            if (Interlocked.Exchange(ref due, 0) == 0) return;
            if (DateTime.UtcNow.Ticks < Interlocked.Read(ref nextAttemptUtcTicks)) return;
            Snapshot snapshot;
            try { snapshot = source.ReadSnapshot(); }
            catch (Exception ex) { log.Error("Read-only snapshot failed; game update continues.", ex); return; }
            _ = SendAsync(snapshot);
        }

        private async Task SendAsync(Snapshot snapshot)
        {
            try { await pusher.PushAsync(snapshot, stop.Token).ConfigureAwait(false); retrySeconds = 2; }
            catch (Exception ex)
            {
                log.Warn("Backend unavailable; snapshot dropped and retry window is " + retrySeconds + "s.");
                log.Error("Push failed.", ex);
                Interlocked.Exchange(ref nextAttemptUtcTicks, DateTime.UtcNow.AddSeconds(retrySeconds).Ticks);
                retrySeconds = Math.Min(30, retrySeconds * 2);
            }
        }

        public void Dispose() { stop.Cancel(); timer.Dispose(); pusher.Dispose(); stop.Dispose(); }
    }
}
