using Game.Modding;
using SkylineDailyMod.Abstractions;
using SkylineDailyMod.Infrastructure;
using SkylineDailyMod.Runtime;

namespace SkylineDailyMod
{
    public sealed class Mod : IMod
    {
        private ILog log;
        public static int LoadGeneration;
        private global::Game.SceneFlow.GameManager.EventGamePreload loaded;

        public void OnLoad(global::Game.UpdateSystem updateSystem)
        {
            log = new ConsoleModLogger();
            loaded = (purpose, mode) => System.Threading.Interlocked.Increment(ref LoadGeneration);
            if (global::Game.SceneFlow.GameManager.instance != null) global::Game.SceneFlow.GameManager.instance.onGameLoadingComplete += loaded;
            // LateUpdate keeps ticking while the simulation is paused, so paused samples
            // are observable. GameSimulation stops on pause and would hide pause periods.
            updateSystem.UpdateAt<SkylineDailyMod.Game.ReadOnlyGameSamplingSystem>(
                global::Game.SystemUpdatePhase.LateUpdate);
            log.Info("Citizen Connect " + ModInfo.Version + " loaded; registered v3 read-only collector.");
        }

        public void OnDispose()
        {
            if (loaded != null && global::Game.SceneFlow.GameManager.instance != null) global::Game.SceneFlow.GameManager.instance.onGameLoadingComplete -= loaded;
            if (log != null) log.Info("Disposed.");
        }

        // Real UpdateSystem registration should call this adapter from its update phase.
        public void OnGameUpdate() { }
    }
}
