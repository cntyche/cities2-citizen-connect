using SkylineDailyMod.Abstractions;

namespace SkylineDailyMod.Runtime
{
    // Thin adapter for the real Game.UpdateSystem. Its Tick method is deliberately explicit:
    // ECS reads belong in the game's update phase, not in a worker/timer thread.
    public sealed class ReadOnlySamplingSystem : System.IDisposable
    {
        private readonly SamplingCoordinator coordinator;
        public ReadOnlySamplingSystem(SamplingCoordinator coordinator) { this.coordinator = coordinator; }
        public ReadOnlySamplingSystem(IGameSnapshotSource source)
        {
            coordinator = new SamplingCoordinator(source,
                new Infrastructure.LocalhostJsonPusher(new System.Uri("http://127.0.0.1:3210/api/snapshots"),
                    new Infrastructure.ConsoleModLogger()), new Infrastructure.ConsoleModLogger());
        }
        public void OnUpdate() { coordinator.Tick(); }
        public void Dispose() { coordinator.Dispose(); }
    }
}
