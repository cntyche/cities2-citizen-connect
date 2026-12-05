using SkylineDailyMod.Models;

namespace SkylineDailyMod.Abstractions
{
    // Implementations must only read game state and must run on the game update thread.
    public interface IGameSnapshotSource
    {
        Snapshot ReadSnapshot();
    }
}
