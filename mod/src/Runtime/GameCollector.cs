using System;
using System.Collections.Generic;
using System.Diagnostics;
using Game.Simulation;
using SkylineDailyMod.Game;
using SkylineDailyMod.Infrastructure;
using SkylineDailyMod.Models;
using Unity.Collections;
using Unity.Entities;

namespace SkylineDailyMod.Runtime
{
    public sealed class GameCollector : IDisposable
    {
        private readonly World world;
        private readonly EntityManager em;
        private readonly CollectorClient client;
        private readonly ReadWorkQueue work = new ReadWorkQueue();
        private readonly GameTimeScheduler scheduler = new GameTimeScheduler();
        private readonly EntityReader entities;
        private readonly CityReader city;
        private readonly SpatialReader spatial;
        private readonly ChirpReader chirps;
        private readonly Dictionary<string, EntityQuery> queries = new Dictionary<string, EntityQuery>();
        private readonly ScanAdmission scans = new ScanAdmission();
        private readonly ChirpDiscovery discovery = new ChirpDiscovery();
        private readonly HouseholdPriorityCache householdPriorities = new HouseholdPriorityCache();
        private readonly RuntimeStats stats = new RuntimeStats();
        private readonly HashSet<string> refreshes = new HashSet<string>();
        private uint chirpWatermark;
        private bool wasEnabled = true;
        private int missingHours;
        private DateTime nextEvents;
        private readonly string session = Guid.NewGuid().ToString();
        public bool Rollback { get; private set; }
        private double queryWait;
        private int failedReads;
        private DateTime nextHeartbeat;
        private long rentalHour = -1, mapHour = -1;
        public GameCollector(World world)
        {
            this.world = world; em = world.EntityManager;
            var names = new NameResolver(world.GetExistingSystemManaged<global::Game.UI.NameSystem>());
            entities = new EntityReader(em, names, session); city = new CityReader(world); spatial = new SpatialReader(world); chirps = new ChirpReader(world, entities, names);
            AddQuery("household", ComponentType.ReadOnly<global::Game.Citizens.Household>());
            AddQuery("company", ComponentType.ReadOnly<global::Game.Companies.CompanyStatisticData>());
            AddQuery("building", ComponentType.ReadOnly<global::Game.Buildings.Building>());
            AddQuery("district", ComponentType.ReadOnly<global::Game.Areas.District>());
            AddQuery("road", ComponentType.ReadOnly<global::Game.Net.AggregateElement>());
            AddQuery("transport", ComponentType.ReadOnly<global::Game.Routes.TransportLine>());
            AddQuery("stops", ComponentType.ReadOnly<global::Game.Routes.WaitingPassengers>());
            AddQuery("chirp", ComponentType.ReadOnly<global::Game.Triggers.Chirp>());
            var config = world.GetExistingSystemManaged<global::Game.City.CityConfigurationSystem>();
            client = new CollectorClient(session, config?.cityName, typeof(global::Game.Modding.IMod).Assembly.GetName().Version.ToString(), Dto.Map("schema", 4, "tenancy", true, "geometry", "xz-flat-0.1", "roads", "aggregate_with_Road_segments", "citizens", true, "citizenSampling", "household-v1", "companies", true, "names", true, "chirps", "localized_with_resolution_status", "spatial", true, "saveIdentity", "unavailable_explicit_association_required", "readOnly", true), stats);
        }
        private void AddQuery(string name, ComponentType type) { queries[name] = em.CreateEntityQuery(new EntityQueryDesc { All = new[] { type }, None = new[] { ComponentType.ReadOnly<global::Game.Common.Deleted>(), ComponentType.ReadOnly<global::Game.Tools.Temp>() } }); }
        private CaptureEnvelope Envelope(string kind, string reason)
        {
            var time = world.GetExistingSystemManaged<TimeSystem>().GetCurrentDateTime(); var simulation = world.GetExistingSystemManaged<SimulationSystem>();
            var capture = new CaptureEnvelope { sessionId = session, gameBuild = typeof(global::Game.Modding.IMod).Assembly.GetName().Version.ToString(), kind = kind, reason = reason, gameDate = time.ToString("yyyy-MM-dd"), gameTime = time.ToString("HH:mm:ss"), frameStart = simulation.frameIndex, frameEnd = simulation.frameIndex, selectedSpeed = simulation.selectedSpeed, paused = simulation.selectedSpeed <= 0 };
            var clock = world.GetExistingSystemManaged<TimeSystem>();
            capture.quality["calendar"] = Dto.Map("year", clock.year, "month", Math.Min(12, 1 + (int)(clock.normalizedDate * 12)), "simulationDay", time.DayOfYear, "daysPerYear", clock.daysPerYear);
            return capture;
        }
        private bool ScheduleWork(string domain, Func<double, SliceResult> slice, int priority, Func<long> processed, bool household = false)
        {
            Func<double, SliceResult> observed = remaining =>
            {
                long before = processed(); var watch = Stopwatch.StartNew();
                try { return slice(remaining); }
                finally { stats.RecordDomain(domain, Math.Max(0, processed() - before), watch.Elapsed.TotalMilliseconds); }
            };
            return scans.Schedule(domain, () => household ? work.AddHousehold(observed) : work.Add(observed, priority), () => stats.Drop());
        }
        private SliceBudget Budget(double remaining) { return new SliceBudget(remaining, Math.Min(64, client.Option("maxEntitiesPerSlice", 64))); }
        private CapturePage NewPage(CaptureEnvelope unit)
        { return new CapturePage(unit.Metadata(), client.NumberOption("targetPartKiB", 128)); }
        private void ScanQuality(CaptureEnvelope p, string domain, string scanId, string startedAt, int processed, int total, bool complete, bool failed)
        {
            p.ScanOwner = domain;
            p.quality["domain"] = domain == "stops" ? "transport" : domain; p.quality["scanId"] = scanId; p.quality["incremental"] = true;
            p.quality["scanStartedAtUtc"] = startedAt; p.quality["scanObservedAtUtc"] = DateTime.UtcNow.ToString("o");
            p.quality["processed"] = processed; p.quality["total"] = total; p.quality["scanComplete"] = complete && !failed;
            if (failed) p.quality["availability"] = "partial";
        }
        private void Retry(string domain)
        {
            if (domain == "city") ScanCity();
            else if (domain == "household_sample") ScanHouseholdSample();
            else if (domain == "tenancy") ScanRentals();
            else if (domain == "chirps") DiscoverChirps();
            else if (domain == "grid") ScheduleGrid(CurrentHour());
            else Scan(domain, domain == "transport" || domain == "stops" ? "road" : domain);
        }
        private long CurrentHour()
        {
            var clock = world.GetExistingSystemManaged<TimeSystem>(); var time = clock.GetCurrentDateTime();
            return ((long)time.Year * clock.daysPerYear + time.DayOfYear - 1) * 24 + time.Hour;
        }
        private void ScanCity()
        {
            if (scans.Active("city")) return;
            CaptureEnvelope capture = null; long read = 0; IEnumerator<bool> steps = null; bool done = false;
            ScheduleWork("city", remaining => {
                if (capture == null) { capture = Envelope("city", "game_hour"); capture.quality["missingHours"] = missingHours; steps = city.ReadSteps(capture).GetEnumerator(); }
                var budget = Budget(remaining);
                while (!done && budget.Next()) { capture.frameEnd = world.GetExistingSystemManaged<SimulationSystem>().frameIndex; if (!steps.MoveNext()) { steps.Dispose(); done = true; } else read++; }
                if (!done) return SliceResult.Progress;
                if (!client.Enqueue(capture)) return SliceResult.Blocked; scans.Complete("city"); return SliceResult.Done;
            }, 0, () => read);
        }
        private void ScheduleGrid(long hour)
        {
            if (scans.Active("grid")) return;
            long previous = mapHour; mapHour = hour; CaptureEnvelope grid = null; long read = 0; IEnumerator<bool> steps = null; bool done = false;
            if (!ScheduleWork("grid", remaining => {
                if (client.Queued > 200) return SliceResult.Blocked;
                if (grid == null) { grid = Envelope("grid", "half_game_day"); steps = spatial.ReadSteps(grid).GetEnumerator(); }
                var budget = Budget(remaining);
                while (!done && budget.Next()) { grid.frameEnd = world.GetExistingSystemManaged<SimulationSystem>().frameIndex; if (!steps.MoveNext()) { steps.Dispose(); done = true; } else read++; }
                if (!done) return SliceResult.Progress;
                if (!client.Enqueue(grid)) return SliceResult.Blocked; scans.Complete("grid"); return SliceResult.Done;
            }, 4, () => read)) mapHour = previous;
        }
        private void Refresh(bool enabled)
        {
            Dictionary<string, object> request; int requests = 0;
            while (requests++ < 64 && client.Requests.TryDequeue(out request))
            {
                var current = request; var requestId = (string)current["id"];
                if (!enabled) { client.Ack(requestId, "unavailable", null, "collector_disabled"); continue; }
                var entity = new Entity { Index = Convert.ToInt32(current["entity_index"]), Version = Convert.ToInt32(current["entity_version"]) };
                if (!entities.Valid(entity)) { client.Ack(requestId, "unavailable", null, "entity_no_longer_valid"); continue; }
                CaptureEnvelope response = null;
                bool added = work.Add(remaining =>
                {
                    var watch = Stopwatch.StartNew(); int read = 0;
                    try
                    {
                        if (response == null) {
                            if (!entities.Valid(entity)) { refreshes.Remove(requestId); client.Ack(requestId, "unavailable", null, "entity_no_longer_valid"); return SliceResult.Done; }
                            entities.AdmitFamily(entity, "manual"); response = Envelope("read_response", "user_refresh"); response.requestId = requestId;
                            if (entities.Read(entity, response) == null) { refreshes.Remove(requestId); client.Ack(requestId, "unavailable", null, "entity_not_supported"); return SliceResult.Done; } read = 1;
                        }
                        if (!client.Enqueue(response)) return SliceResult.Blocked;
                        refreshes.Remove(requestId); return SliceResult.Done;
                    }
                    finally { stats.RecordDomain("refresh", read, watch.Elapsed.TotalMilliseconds); }
                }, 0);
                if (added) { refreshes.Add(requestId); client.Ack(requestId, "running"); }
                else { stats.Drop(); client.Ack(requestId, "unavailable", null, "read_queue_full"); }
            }
        }
        private void Interrupt(string reason)
        {
            stats.Drop(work.Count); work.Clear(); scans.Interrupt();
            foreach (var request in refreshes) client.Ack(request, "unavailable", null, reason);
            refreshes.Clear();
        }
        public void Tick(double frameMs)
        {
            var watch = Stopwatch.StartNew(); bool enabled = client.Option("enabled", 1) != 0;
            var time = world.GetExistingSystemManaged<TimeSystem>().GetCurrentDateTime(); var simulation = world.GetExistingSystemManaged<SimulationSystem>();
            try
            {
            if (!enabled) { if (wasEnabled) Interrupt("collector_disabled"); wasEnabled = false; Refresh(false); return; }
            wasEnabled = true;
            scans.Retry(Retry);
            int daysPerYear = world.GetExistingSystemManaged<TimeSystem>().daysPerYear;
            var decision = scheduler.Observe(time, simulation.frameIndex, client.Option("cityIntervalGameHours", 1), client.Option("companyIntervalGameHours", 12), client.Option("directoryIntervalGameDays", 1), daysPerYear);
            if (decision.Rollback) { Rollback = true; return; }
            if (decision.City) { missingHours = decision.MissingHours; ScanCity(); }
            if (decision.Directory) ScanHouseholdSample();
            if (decision.HalfDay)
            {
                foreach (var domain in new[] { "company", "building", "district", "road", "transport", "stops" }) Scan(domain, domain == "transport" || domain == "stops" ? "road" : domain);
            }
            long currentHour = ((long)time.Year * daysPerYear + time.DayOfYear - 1) * 24 + time.Hour;
            if (rentalHour < 0 || currentHour / client.Option("tenantIntervalGameHours", 12) > rentalHour / client.Option("tenantIntervalGameHours", 12)) { rentalHour = currentHour; ScanRentals(); }
            if (mapHour < 0 || currentHour / client.Option("mapIntervalGameHours", 24) > mapHour / client.Option("mapIntervalGameHours", 24)) ScheduleGrid(currentHour);
            Refresh(true);
            if (DateTime.UtcNow >= nextEvents)
            {
                nextEvents = DateTime.UtcNow.AddSeconds(1);
                DiscoverChirps();
            }
            work.Tick(Math.Max(0, client.NumberOption("maxReadMsPerUpdate", 2) - watch.Elapsed.TotalMilliseconds));
            }
            catch { FailedRead(); Interrupt("read_failed"); throw; }
            finally
            {
                stats.RecordFrame(frameMs, watch.Elapsed.TotalMilliseconds, simulation.frameIndex, enabled);
                if (DateTime.UtcNow >= nextHeartbeat)
                {
                    nextHeartbeat = DateTime.UtcNow.AddSeconds(1);
                    client.Heartbeat(Dto.Map("sessionId", session, "worldLoaded", true, "frameIndex", simulation.frameIndex, "gameTime", time.ToString("s"), "paused", simulation.selectedSpeed <= 0,
                        "queueMetrics", Dto.Map("jobWaitMs", city.JobWaitMs + spatial.JobWaitMs + queryWait, "pendingScans", work.Count, "readFailuresTotal", failedReads, "simulationFrame", simulation.frameIndex, "frameTimeRaw", simulation.frameTime)));
                }
            }
        }
        private void FailedRead() { failedReads++; stats.ReadFailed(); }
        private void Scan(string domain, string kind)
        {
            if (scans.Active(domain)) return;
            Entity[] index = null; int offset = 0, skipped = 0; var probe = new RoadScanProbe(); CaptureEnvelope unit = null; CapturePage page = null; bool ready = false, scanFailed = false;
            IEnumerator<bool> roadSteps = null;
            var scanId = Guid.NewGuid().ToString(); long start = 0; string startedAt = null;
            ScheduleWork(domain, remaining =>
            {
                if (client.Queued > 160) return SliceResult.Blocked;
                if (index == null)
                {
                    var watch = Stopwatch.StartNew();
                    using (var native = queries[domain].ToEntityArray(Allocator.Temp)) index = native.ToArray();
                    queryWait = watch.Elapsed.TotalMilliseconds;
                    start = Envelope(kind, "scheduled_scan").frameStart;
                    startedAt = DateTime.UtcNow.ToString("o");
                    return SliceResult.Progress;
                }
                if (ready)
                {
                    if (!client.Enqueue(page.Envelope)) return SliceResult.Blocked;
                    page = null; ready = false;
                    if (offset >= index.Length && unit == null) { scans.Complete(domain); return SliceResult.Done; }
                }
                var budget = Budget(remaining);
                while (budget.Next())
                {
                    if (roadSteps != null)
                    {
                        unit.frameEnd = world.GetExistingSystemManaged<SimulationSystem>().frameIndex;
                        try { if (roadSteps.MoveNext()) continue; }
                        catch (Exception ex) { FailedRead(); scanFailed = true; unit.quality["lastReadError"] = ex.GetType().Name; unit.quality["streetChangedDuringRead"] = true; }
                        var clock = world.GetExistingSystemManaged<TimeSystem>(); var observedTime = clock.GetCurrentDateTime();
                        unit.gameDate = observedTime.ToString("yyyy-MM-dd"); unit.gameTime = observedTime.ToString("HH:mm:ss");
                        unit.paused = world.GetExistingSystemManaged<SimulationSystem>().selectedSpeed <= 0; unit.selectedSpeed = world.GetExistingSystemManaged<SimulationSystem>().selectedSpeed;
                        unit.quality["calendar"] = Dto.Map("year", clock.year, "month", Math.Min(12, 1 + (int)(clock.normalizedDate * 12)), "simulationDay", observedTime.DayOfYear, "daysPerYear", clock.daysPerYear);
                        if (unit.objects.Count > 0) unit.objects[0]["observedGameTime"] = unit.gameTime;
                        roadSteps.Dispose(); roadSteps = null; offset++; probe.Reset();
                        if (unit.quality.ContainsKey("streetChangedDuringRead")) { scanFailed = true; skipped++; unit.objects.Clear(); unit.relations.Clear(); unit.ObjectIndex.Clear(); }
                        ScanQuality(unit, domain, scanId, startedAt, offset, index.Length, offset >= index.Length, scanFailed); unit.quality["skipped"] = skipped;
                    }
                    else if (unit == null)
                    {
                        if (domain == "road" && offset < index.Length)
                        {
                            var e = index[offset]; int count = entities.RoadMemberCount(e);
                            if (!probe.Complete(count)) { probe.Observe(entities.StreetMember(e, probe.Offset)); if (!probe.Complete(count)) continue; }
                        }
                        unit = Envelope(kind, "scheduled_scan"); unit.frameStart = start;
                        if (offset < index.Length)
                        {
                            if (domain == "road" && probe.Street) { roadSteps = entities.ReadStreetSteps(index[offset], unit).GetEnumerator(); continue; }
                            try { if (domain == "road") skipped++; else if (entities.Read(index[offset], unit, 1) == null) { skipped++; } }
                            catch (Exception ex) { FailedRead(); scanFailed = true; unit.quality["lastReadError"] = ex.GetType().Name; }
                            offset++; probe.Reset();
                        }
                        ScanQuality(unit, domain, scanId, startedAt, offset, index.Length, offset >= index.Length, scanFailed);
                        unit.quality["skipped"] = skipped;
                    }
                    if (page == null) page = NewPage(unit);
                    if (!page.TryAppend(unit)) { ready = true; break; }
                    unit = null;
                    if (page.Full || offset >= index.Length) { page.Finish(page.Envelope); ready = true; break; }
                }
                return SliceResult.Progress;
            }, 2, () => offset);
        }
        private void ScanHouseholdSample()
        {
            if (scans.Active("household_sample")) return;
            Entity[] index = null; int offset = 0, processed = 0, selected = 0, pageSlices = 0;
            var candidates = new List<HouseholdCandidate>(); var lookup = new Dictionary<string, Entity>();
            IEnumerator<HouseholdSample> plan = null; var reads = new Queue<Entity>();
            CaptureEnvelope unit = null; CapturePage page = null; bool finished = false, failed = false, ready = false; long start = 0;
            string scanId = Guid.NewGuid().ToString(), startedAt = null;
            ScheduleWork("household_sample", remaining =>
            {
                if (client.Queued > 160) return SliceResult.Blocked;
                if (index == null) { using (var native = queries["household"].ToEntityArray(Allocator.Temp)) index = native.ToArray(); start = Envelope("entity_directory", "household_sample").frameStart; startedAt = DateTime.UtcNow.ToString("o"); return SliceResult.Progress; }
                if (ready) {
                    if (!client.Enqueue(page.Envelope)) return SliceResult.Blocked;
                    page = null; ready = false; pageSlices = 0;
                    if (finished && reads.Count == 0 && unit == null) { plan.Dispose(); scans.Complete("household_sample"); return SliceResult.Done; }
                }
                var budget = Budget(remaining);
                if (plan == null)
                {
                    while (offset < index.Length && budget.Next())
                    {
                        var h = index[offset++];
                        if (!entities.EligibleHousehold(h)) continue;
                        var key = entities.Id(h); lookup[key] = h;
                        candidates.Add(new HouseholdCandidate { Id = key, BuildingId = entities.Id(entities.Home(h)), DistrictId = entities.Id(entities.HomeDistrict(h)) });
                    }
                    if (offset < index.Length) return SliceResult.Progress;
                    entities.BeginSample();
                    plan = HouseholdSampling.Plan(session, candidates, client.Option("buildingSamplePercent", 2), client.Option("singleHomeSamplePercent", 10), client.Option("homelessSamplePercent", 2), householdPriorities).GetEnumerator();
                }
                while (budget.Next())
                {
                    if (unit == null && reads.Count > 0)
                    {
                        unit = Envelope("entity_directory", "household_sample"); unit.frameStart = start;
                        try { if (entities.Read(reads.Dequeue(), unit, 1) == null) failed = true; processed++; }
                        catch (Exception ex) { failed = true; FailedRead(); unit.quality["lastReadError"] = ex.GetType().Name; }
                    }
                    else if (unit == null && !finished)
                    {
                        if (plan.MoveNext())
                        {
                            var chosen = plan.Current; if (chosen == null) continue;
                            var household = lookup[chosen.Household.Id]; selected++;
                            if (!entities.EligibleHousehold(household) || entities.Id(entities.Home(household)) != chosen.Household.BuildingId || entities.Id(entities.HomeDistrict(household)) != chosen.Household.DistrictId) { failed = true; continue; }
                            var metadata = Dto.Map("policy", "household-v1", "selected", true, "reason", "random_household", "groupId", chosen.GroupId, "groupKind", chosen.GroupKind, "population", chosen.Population, "target", chosen.Selected, "probability", chosen.Probability, "householdId", chosen.Household.Id, "scanId", scanId);
                            entities.Select(household, metadata); reads.Enqueue(household);
                            foreach (var member in entities.Members(household)) { entities.Select(member, metadata); reads.Enqueue(member); }
                            continue;
                        }
                        finished = true;
                        foreach (var w in client.Watched) { var e = new Entity { Index = w[0], Version = w[1] }; if (entities.Valid(e)) { entities.AdmitFamily(e, "watched"); reads.Enqueue(e); } }
                        continue;
                    }
                    if (unit == null) { unit = Envelope("entity_directory", "household_sample"); unit.frameStart = start; }
                    ScanQuality(unit, "household_sample", scanId, startedAt, processed, processed + reads.Count, finished && reads.Count == 0, failed);
                    unit.quality["samplingPolicy"] = "household-v1"; unit.quality["populationHouseholds"] = candidates.Count; unit.quality["selectedHouseholds"] = selected;
                    if (page == null) page = NewPage(unit);
                    if (!page.TryAppend(unit)) { ready = true; break; }
                    unit = null;
                    if (page.Full || (finished && reads.Count == 0)) { page.Finish(page.Envelope); ready = true; break; }
                }
                if (!ready && page != null && !page.Empty && ++pageSlices >= 12) ready = true;
                return SliceResult.Progress;
            }, 2, () => offset + processed, true);
        }
        private void ScanRentals()
        {
            if (scans.Active("tenancy")) return;
            Entity[] buildings = null; int buildingIndex = 0, tenantIndex = 0, expected = 0, validCount = 0, households = 0;
            decimal rent = 0; long observedStart = 0, scanStart = 0; var seen = new HashSet<Entity>();
            CaptureEnvelope unit = null; CapturePage page = null; bool buildingStarted = false, ready = false, failed = false;
            string scanId = Guid.NewGuid().ToString(), startedAt = null;
            Action advance = () => { buildingIndex++; tenantIndex = 0; validCount = 0; households = 0; rent = 0; buildingStarted = false; seen.Clear(); };
            ScheduleWork("tenancy", remaining =>
            {
                if (client.Queued > 160) return SliceResult.Blocked;
                var simulation = world.GetExistingSystemManaged<SimulationSystem>();
                if (buildings == null) { using (var native = queries["building"].ToEntityArray(Allocator.Temp)) buildings = native.ToArray(); scanStart = simulation.frameIndex; startedAt = DateTime.UtcNow.ToString("o"); return SliceResult.Progress; }
                if (ready)
                {
                    if (!client.Enqueue(page.Envelope)) return SliceResult.Blocked;
                    page = null; ready = false;
                    if (buildingIndex >= buildings.Length && unit == null) { scans.Complete("tenancy"); return SliceResult.Done; }
                }
                var budget = Budget(remaining);
                while (budget.Next())
                {
                    if (unit == null && buildingIndex < buildings.Length)
                    {
                        var building = buildings[buildingIndex];
                        if (!entities.Valid(building)) { failed = true; advance(); continue; }
                        if (!buildingStarted) { buildingStarted = true; observedStart = simulation.frameIndex; expected = entities.RenterCount(building); }
                        if (tenantIndex < expected)
                        {
                            Entity tenant = entities.RenterAt(building, tenantIndex++);
                            if (entities.Rents(tenant, building) && seen.Add(tenant)) { rent += entities.Rent(tenant, building); validCount++; if (entities.EligibleHousehold(tenant)) households++; }
                            continue;
                        }
                        unit = Envelope("building", "tenancy_scan"); unit.frameStart = scanStart;
                        try
                        {
                            bool full = validCount == expected && entities.RenterCount(building) == expected;
                            unit.tenancy.Add(entities.Tenancy(building, unit.frameEnd, observedStart, expected, validCount, households, rent, full));
                            if (!full) failed = true;
                        }
                        catch (Exception ex) { failed = true; FailedRead(); unit.quality["lastReadError"] = ex.GetType().Name; }
                        advance();
                    }
                    if (unit == null) { unit = Envelope("building", "tenancy_scan"); unit.frameStart = scanStart; }
                    unit.quality["aggregateOnly"] = true;
                    ScanQuality(unit, "tenancy", scanId, startedAt, buildingIndex, buildings.Length, buildingIndex >= buildings.Length, failed);
                    if (page == null) page = NewPage(unit);
                    if (!page.TryAppend(unit)) { ready = true; break; }
                    unit = null;
                    if (page.Full || buildingIndex >= buildings.Length) { page.Finish(page.Envelope); ready = true; break; }
                }
                return SliceResult.Progress;
            }, 3, () => buildingIndex);
        }
        private void DiscoverChirps()
        {
            if (scans.Active("chirps")) return;
            // The query's combined version includes the global Entity order version
            // (verified in Unity.Entities IL), which changes for unrelated spawns.
            int order = em.GetComponentOrderVersion<global::Game.Triggers.Chirp>(); double seconds = (double)Stopwatch.GetTimestamp() / Stopwatch.Frequency; bool full;
            if (!discovery.ShouldScan(order, seconds, out full)) { stats.Count("chirpIdleSkips"); scans.Complete("chirps"); return; }
            Entity[] index = null; int offset = 0; long discovered = 0; CaptureEnvelope pending = null; long eventKey = 0; uint watermark = 0;
            ScheduleWork("chirps", remaining =>
            {
                if (client.Queued > 240) return SliceResult.Blocked;
                if (index == null)
                {
                    // Capture the watermark BEFORE enumeration. Changes during a
                    // multi-frame sweep remain visible to the following sweep.
                    order = em.GetComponentOrderVersion<global::Game.Triggers.Chirp>(); watermark = em.GlobalSystemVersion;
                    var candidates = new List<Entity>(); var entityType = em.GetEntityTypeHandle(); stats.Count(full ? "chirpReconciliations" : "chirpIncrementalSweeps");
                    using (var chunks = queries["chirp"].ToArchetypeChunkArray(Allocator.Temp))
                    {
                        for (int i = 0; i < chunks.Length; i++)
                        {
                            var chunk = chunks[i];
                            if (!full && !chunk.DidOrderChange(chirpWatermark) && chunk.GetOrderVersion() != chirpWatermark) continue;
                            stats.Count("chirpChunks"); var values = chunk.GetNativeArray(entityType);
                            for (int j = 0; j < values.Length; j++) candidates.Add(values[j]);
                        }
                    }
                    index = candidates.ToArray(); stats.Count("chirpCandidates", index.Length);
                    return SliceResult.Progress;
                }
                var budget = Budget(remaining);
                while (offset < index.Length && budget.Next())
                {
                    var e = index[offset];
                    if (pending == null)
                    {
                        if (!entities.Valid(e) || !em.HasComponent<global::Game.Triggers.Chirp>(e)) { offset++; continue; }
                        eventKey = ChirpDiscovery.Identity(e.Index, e.Version);
                        if (discovery.Seen(eventKey)) { offset++; continue; }
                        pending = Envelope("events", "chirp");
                        chirps.Read(e, pending); discovered++; stats.Count("chirpNewReads");
                    }
                    if (!client.Enqueue(pending)) return SliceResult.Blocked;
                    discovery.Accepted(eventKey); pending = null; offset++;
                }
                if (offset >= index.Length) { chirpWatermark = watermark; discovery.Complete(order, seconds, full); scans.Complete("chirps"); return SliceResult.Done; }
                return SliceResult.Progress;
            }, 1, () => discovered);
        }
        public void Dispose()
        {
            client.Dispose(); work.Clear(); city.Dispose(); foreach (var query in queries.Values) query.Dispose();
        }
    }
}
