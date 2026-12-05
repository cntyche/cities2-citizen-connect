using System;
using System.Threading;
using System.Threading.Tasks;
using SkylineDailyMod.Models;

namespace SkylineDailyMod.Abstractions
{
    public interface IJsonHttpPusher : IDisposable
    {
        Task PushAsync(Snapshot snapshot, CancellationToken cancellationToken);
    }
}
