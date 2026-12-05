using System;
using System.Net;
using System.Net.Http;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using SkylineDailyMod.Abstractions;
using SkylineDailyMod.Models;

namespace SkylineDailyMod.Infrastructure
{
    public sealed class LocalhostJsonPusher : IJsonHttpPusher
    {
        private readonly HttpClient client;
        private readonly JsonSnapshotSerializer serializer;
        private readonly ILog log;
        private readonly Uri endpoint;
        private bool disposed;

        public LocalhostJsonPusher(Uri endpoint, ILog log)
        {
            if (endpoint == null || endpoint.Host != "127.0.0.1" && endpoint.Host != "localhost")
                throw new ArgumentException("Endpoint must be localhost.", "endpoint");
            this.endpoint = endpoint;
            this.log = log;
            serializer = new JsonSnapshotSerializer();
            client = new HttpClient { Timeout = TimeSpan.FromSeconds(3) };
        }

        public async Task PushAsync(Snapshot snapshot, CancellationToken cancellationToken)
        {
            if (disposed) throw new ObjectDisposedException(GetType().Name);
            var body = new StringContent(serializer.Serialize(snapshot), Encoding.UTF8, "application/json");
            using (var response = await client.PostAsync(endpoint, body, cancellationToken).ConfigureAwait(false))
            {
                if (response.StatusCode != HttpStatusCode.OK && response.StatusCode != HttpStatusCode.Created && response.StatusCode != HttpStatusCode.NoContent)
                    throw new HttpRequestException("Backend returned " + (int)response.StatusCode + ".");
            }
        }

        public void Dispose() { disposed = true; client.Dispose(); }
    }
}
