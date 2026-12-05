using System;
using System.Collections.Generic;

namespace SkylineDailyMod.Runtime
{
    public sealed class HouseholdCandidate
    {
        public string Id, BuildingId, DistrictId;
    }
    public sealed class HouseholdSample
    {
        public HouseholdCandidate Household;
        public string GroupId, GroupKind;
        public int Population, Selected;
        public double Probability { get { return (double)Selected / Population; } }
    }
    public sealed class HouseholdPriorityCache
    {
        private sealed class Entry { public ulong Value; public int Generation; }
        private readonly Dictionary<string, Dictionary<string, Entry>> groups = new Dictionary<string, Dictionary<string, Entry>>(StringComparer.Ordinal);
        private string seed;
        private int generation;
        public long Computed { get; private set; }
        public int Count { get; private set; }
        public void Begin(string session)
        {
            if (seed != session) { groups.Clear(); Count = 0; seed = session; }
            generation++;
        }
        public ulong Get(string group, string household)
        {
            Dictionary<string, Entry> entries; Entry entry;
            if (!groups.TryGetValue(group, out entries)) groups[group] = entries = new Dictionary<string, Entry>(StringComparer.Ordinal);
            if (!entries.TryGetValue(household, out entry))
            {
                entries[household] = entry = new Entry { Value = StableHash(seed, group, household) }; Computed++; Count++;
            }
            entry.Generation = generation; return entry.Value;
        }
        public IEnumerable<bool> Prune()
        {
            foreach (var group in groups.Values)
            {
                var expired = new List<string>();
                foreach (var pair in group) { if (pair.Value.Generation != generation) expired.Add(pair.Key); yield return false; }
                foreach (var key in expired) { group.Remove(key); Count--; yield return false; }
            }
            var empty = new List<string>(); foreach (var group in groups) { if (group.Value.Count == 0) empty.Add(group.Key); yield return false; }
            foreach (var key in empty) { groups.Remove(key); yield return false; }
        }
        // FNV-1a over length-delimited UTF-16 code units, then Murmur's 64-bit
        // avalanche. No runtime-randomized string hash, crypto object or hex string.
        public static ulong StableHash(string seed, string group, string household)
        {
            unchecked
            {
                ulong value = 14695981039346656037UL;
                Mix(ref value, seed); Mix(ref value, group); Mix(ref value, household);
                value ^= value >> 33; value *= 0xff51afd7ed558ccdUL; value ^= value >> 33; value *= 0xc4ceb9fe1a85ec53UL; return value ^ (value >> 33);
            }
        }
        private static void Mix(ref ulong value, string text)
        {
            unchecked
            {
                uint length = (uint)(text == null ? 0 : text.Length);
                for (int i = 0; i < 4; i++) { value = (value ^ (byte)(length >> (i * 8))) * 1099511628211UL; }
                if (text != null) foreach (char c in text) { value = (value ^ (byte)c) * 1099511628211UL; value = (value ^ (byte)(c >> 8)) * 1099511628211UL; }
            }
        }
    }
    // Deterministic random priorities keep an unchanged population's panel fixed.
    // Each yielded null is a bounded planning step, allowing the game queue to yield.
    public static class HouseholdSampling
    {
        public static IEnumerable<HouseholdSample> Plan(string seed, IEnumerable<HouseholdCandidate> candidates, int buildingPercent = 2, int districtPercent = 10, int homelessPercent = 2, HouseholdPriorityCache priorities = null)
        {
            if (buildingPercent < 1 || buildingPercent > 100 || districtPercent < 1 || districtPercent > 100 || homelessPercent < 1 || homelessPercent > 100) throw new ArgumentOutOfRangeException("sample percent");
            priorities = priorities ?? new HouseholdPriorityCache(); priorities.Begin(seed);
            var buildings = new Dictionary<string, List<HouseholdCandidate>>();
            var districts = new Dictionary<string, List<HouseholdCandidate>>();
            var homeless = new List<HouseholdCandidate>();
            var seen = new HashSet<string>();
            foreach (var household in candidates)
            {
                if (seen.Add(household.Id))
                {
                    if (household.BuildingId == null) homeless.Add(household);
                    else { List<HouseholdCandidate> group; if (!buildings.TryGetValue(household.BuildingId, out group)) buildings[household.BuildingId] = group = new List<HouseholdCandidate>(); group.Add(household); }
                }
                yield return null;
            }
            foreach (var building in buildings)
            {
                if (building.Value.Count > 1)
                {
                    foreach (var sample in Choose(priorities, "building:" + building.Key, "building", building.Value, buildingPercent)) yield return sample;
                }
                else
                {
                    var h = building.Value[0]; var key = h.DistrictId ?? "unassigned";
                    List<HouseholdCandidate> group; if (!districts.TryGetValue(key, out group)) districts[key] = group = new List<HouseholdCandidate>(); group.Add(h);
                    yield return null;
                }
            }
            foreach (var district in districts)
                foreach (var sample in Choose(priorities, "single:" + district.Key, "district_single", district.Value, districtPercent)) yield return sample;
            foreach (var sample in Choose(priorities, "homeless", "homeless", homeless, homelessPercent)) yield return sample;
            foreach (var step in priorities.Prune()) yield return null;
        }
        private struct Priority : IComparable<Priority>
        {
            public ulong Hash; public string Id;
            public int CompareTo(Priority other) { int order = Hash.CompareTo(other.Hash); return order != 0 ? order : StringComparer.Ordinal.Compare(Id, other.Id); }
        }
        private static IEnumerable<HouseholdSample> Choose(HouseholdPriorityCache priorities, string key, string kind, List<HouseholdCandidate> group, int percent)
        {
            int count = (group.Count * percent + 99) / 100;
            var ranked = new SortedDictionary<Priority, HouseholdCandidate>();
            foreach (var h in group)
            {
                var priority = new Priority { Hash = priorities.Get(key, h.Id), Id = h.Id };
                ranked.Add(priority, h); yield return null;
            }
            int selected = 0;
            foreach (var entry in ranked)
            {
                if (selected++ >= count) break;
                yield return new HouseholdSample { Household = entry.Value, GroupId = key, GroupKind = kind, Population = group.Count, Selected = count };
            }
        }
    }
}
