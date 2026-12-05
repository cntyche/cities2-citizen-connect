using System;
using System.Collections.Generic;
using System.Diagnostics;
using Game.Simulation;
using SkylineDailyMod.Models;
using Unity.Collections;
using Unity.Entities;
using Unity.Jobs;

namespace SkylineDailyMod.Game
{
    public sealed class SpatialReader
    {
        private readonly World world;
        public double JobWaitMs { get; private set; }
        public SpatialReader(World world) { this.world = world; }
        public void Read(CaptureEnvelope capture) { foreach (var step in ReadSteps(capture)) { } }
        public IEnumerable<bool> ReadSteps(CaptureEnvelope capture)
        {
            JobWaitMs = 0;
            var land = world.GetExistingSystemManaged<LandValueSystem>();
            if (land != null) foreach (var step in ReadMap(capture, "land_value", land.GetMap, land.TextureSize.x, cell => cell.m_LandValue)) yield return step;
            var ground = world.GetExistingSystemManaged<GroundPollutionSystem>();
            if (ground != null) foreach (var step in ReadMap(capture, "ground_pollution", ground.GetMap, ground.TextureSize.x, cell => cell.m_Pollution)) yield return step;
            var air = world.GetExistingSystemManaged<AirPollutionSystem>();
            if (air != null) foreach (var step in ReadMap(capture, "air_pollution", air.GetMap, air.TextureSize.x, cell => cell.m_Pollution)) yield return step;
            var noise = world.GetExistingSystemManaged<NoisePollutionSystem>();
            if (noise != null) foreach (var step in ReadMap(capture, "noise_pollution", noise.GetMap, noise.TextureSize.x, cell => cell.m_Pollution)) yield return step;
            if (capture.layers.Count == 0) capture.quality = Dto.Map("availability", "unsupported", "emptyDomain", true, "reason", "map_system_unavailable");
        }
        private delegate NativeArray<T> MapGetter<T>(bool readOnly, out JobHandle dependencies) where T : struct;
        private IEnumerable<bool> ReadMap<T>(CaptureEnvelope capture, string kind, MapGetter<T> getMap, int width, Func<T, double> value) where T : struct
        {
            JobHandle dependency; var map = getMap(true, out dependency);
            var watch = Stopwatch.StartNew(); dependency.Complete(); JobWaitMs += watch.Elapsed.TotalMilliseconds;
            if (!map.IsCreated || width <= 0) yield break;
            // Fixed lattice: each coarse cell is a mean of the same source cells; missing is distinct from zero.
            var cells = new List<object>(); int stride = Math.Max(1, width / 32), height = map.Length / width;
            for (int z = 0; z < height; z += stride) for (int x = 0; x < width; x += stride)
            {
                // Game systems can replace map allocations between frames. Reacquire
                // and complete their readers before each bounded coarse-cell step.
                map = getMap(true, out dependency); watch.Restart(); dependency.Complete(); JobWaitMs += watch.Elapsed.TotalMilliseconds;
                double total = 0; int count = 0;
                for (int dz = 0; dz < stride && z + dz < height; dz++) for (int dx = 0; dx < stride && x + dx < width; dx++) { int offset = (z + dz) * width + x + dx; if (!map.IsCreated || offset >= map.Length) continue; double number = value(map[offset]); if (!double.IsNaN(number) && !double.IsInfinity(number)) { total += number; count++; } }
                var center = CellMapSystem<GroundPollution>.GetCellCenter(new Unity.Mathematics.int2(x + stride / 2, z + stride / 2), width);
                cells.Add(Dto.Map("x", center.x, "z", center.z, "value", count > 0 ? (object)(total / count) : null, "samples", count));
                map = default(NativeArray<T>); yield return true;
            }
            capture.layers.Add(Dto.Map("id", capture.captureId + ":" + kind, "kind", kind, "resolution", width, "stride", stride, "unit", "game_raw", "method", "fixed_cell_area_mean", "observedFrame", capture.frameEnd, "cells", cells));
            // map is borrowed from the game system; deliberately not disposed.
        }
    }
}
