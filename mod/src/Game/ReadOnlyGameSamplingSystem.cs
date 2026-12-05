using global::Game;
using global::Game.City;
using global::Game.Simulation;
using SkylineDailyMod.Runtime;

namespace SkylineDailyMod.Game
{
    // Registered with the game's UpdateSystem; all game reads occur on its update thread.
    public sealed class ReadOnlyGameSamplingSystem : global::Game.GameSystemBase
    {
        private GameCollector sampling;
        private bool wasLoaded;
        private System.DateTime nextError;
        private int generation = -1;

        protected override void OnCreate()
        {
            base.OnCreate();
        }

        protected override void OnUpdate()
        {
            try
            {
                var manager = global::Game.SceneFlow.GameManager.instance;
                var city = World.GetExistingSystemManaged<CitySystem>();
                bool loaded = manager != null && !manager.isGameLoading && manager.gameMode == global::Game.GameMode.Game && city != null && city.City != Unity.Entities.Entity.Null && EntityManager.Exists(city.City) && World.GetExistingSystemManaged<TimeSystem>() != null;
                if (!loaded) { if (wasLoaded && sampling != null) { sampling.Dispose(); sampling = null; } wasLoaded = false; return; }
                if (generation != Mod.LoadGeneration) { if (sampling != null) sampling.Dispose(); sampling = null; generation = Mod.LoadGeneration; }
                if (sampling == null) sampling = new GameCollector(World);
                wasLoaded = true; sampling.Tick(UnityEngine.Time.unscaledDeltaTime * 1000.0);
                if (sampling.Rollback) { sampling.Dispose(); sampling = null; }
            }
            catch (System.Exception error)
            {
                if (System.DateTime.UtcNow >= nextError) { UnityEngine.Debug.LogError("[市民通] Read failed: " + error); nextError = System.DateTime.UtcNow.AddSeconds(30); }
            }
        }

        protected override void OnDestroy()
        {
            if (sampling != null) sampling.Dispose();
            base.OnDestroy();
        }
    }
}
