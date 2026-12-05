using System;
using System.Collections.Generic;
using Game.Areas;
using Game.Buildings;
using Game.Citizens;
using Game.Companies;
using Game.Net;
using Game.Objects;
using SkylineDailyMod.Models;
using SkylineDailyMod.Runtime;
using Unity.Entities;
using Unity.Mathematics;
using Citizen = Game.Citizens.Citizen;

namespace SkylineDailyMod.Game
{
    public sealed class EntityReader
    {
        private readonly EntityManager em;
        private readonly NameResolver names;
        private readonly string session;
        private readonly Dictionary<Entity, Dictionary<string, object>> sample = new Dictionary<Entity, Dictionary<string, object>>();
        private readonly Dictionary<Entity, string> supplemental = new Dictionary<Entity, string>();
        private static readonly Dictionary<HouseholdFlags, string> householdFlagText = new Dictionary<HouseholdFlags, string>();
        public void BeginSample() { sample.Clear(); }
        public void Select(Entity e, Dictionary<string, object> metadata) { if (Valid(e)) sample[e] = metadata; }
        public bool Admit(Entity e, string reason)
        {
            if (!Valid(e)) return false;
            if (Kind(e) != "citizen" && Kind(e) != "household") return true;
            if (supplemental.ContainsKey(e)) return true;
            if (reason != "watched" && reason != "manual" && supplemental.Count >= 256) return false;
            supplemental[e] = reason; return true;
        }
        public void AdmitFamily(Entity e, string reason)
        {
            Admit(e, reason);
            var h = Kind(e) == "household" ? e : HouseholdOf(e);
            if (h == Entity.Null || !Admit(h, reason)) return;
            foreach (var member in Members(h)) Admit(member, reason);
        }
        public bool EligibleHousehold(Entity e)
        {
            if (!Valid(e) || !em.HasComponent<Household>(e) || !em.HasBuffer<HouseholdCitizen>(e)) return false;
            var flags = em.GetComponentData<Household>(e).m_Flags;
            // Verified in Game.dll: Tourist, Commuter, MovedIn; no MovingAway flag.
            if ((flags & (HouseholdFlags.Tourist | HouseholdFlags.Commuter)) != 0) return false;
            var members = em.GetBuffer<HouseholdCitizen>(e, true);
            for (int i = 0; i < members.Length; i++) if (LivingMember(members[i].m_Citizen)) return true;
            return false;
        }
        private bool LivingMember(Entity e) { return Valid(e) && em.HasComponent<Citizen>(e) && (!em.HasComponent<HealthProblem>(e) || (em.GetComponentData<HealthProblem>(e).m_Flags & HealthProblemFlags.Dead) == 0); }
        public Entity Home(Entity household) { var home = Property(household); return Valid(home) && em.HasComponent<Building>(home) ? home : Entity.Null; }
        public Entity HomeDistrict(Entity household) { return DistrictOf(Home(household)); }
        public Entity HouseholdOf(Entity citizen) { return Valid(citizen) && em.HasComponent<HouseholdMember>(citizen) ? em.GetComponentData<HouseholdMember>(citizen).m_Household : Entity.Null; }
        public List<Entity> Members(Entity household)
        {
            var result = new List<Entity>();
            if (Valid(household) && em.HasBuffer<HouseholdCitizen>(household)) { var members = em.GetBuffer<HouseholdCitizen>(household, true); for (int i = 0; i < members.Length; i++) { var e = members[i].m_Citizen; if (LivingMember(e)) result.Add(e); } }
            return result;
        }
        public EntityReader(EntityManager em, NameResolver names, string session) { this.em = em; this.names = names; this.session = session; }
        public bool Valid(Entity entity) { return entity != Entity.Null && em.Exists(entity) && !em.HasComponent<global::Game.Common.Deleted>(entity) && !em.HasComponent<global::Game.Tools.Temp>(entity); }
        public string Id(Entity entity) { return Valid(entity) ? session + ":" + entity.Index + ":" + entity.Version : null; }
        public string Kind(Entity e)
        {
            if (!Valid(e)) return null;
            if (em.HasComponent<Citizen>(e)) return "citizen";
            if (em.HasComponent<Household>(e)) return "household";
            if (em.HasComponent<CompanyData>(e) || em.HasComponent<CompanyStatisticData>(e)) return "company";
            if (em.HasComponent<Building>(e)) return "building";
            if (em.HasComponent<District>(e)) return "district";
            if (em.HasBuffer<AggregateElement>(e) || em.HasComponent<Edge>(e)) return "road";
            if (em.HasComponent<global::Game.Routes.TransportLine>(e) || em.HasComponent<global::Game.Routes.WaitingPassengers>(e)) return "transport";
            return null;
        }
        private Entity Property(Entity e) { return Valid(e) && em.HasComponent<PropertyRenter>(e) ? em.GetComponentData<PropertyRenter>(e).m_Property : Entity.Null; }
        private Entity DistrictOf(Entity e) { return Valid(e) && em.HasComponent<CurrentDistrict>(e) ? em.GetComponentData<CurrentDistrict>(e).m_District : Entity.Null; }
        public static Dictionary<string, object> Position(float3 p) { return Dto.Map("x", p.x, "y", p.y, "z", p.z); }
        public int RoadMemberCount(Entity e) { return Valid(e) && em.HasBuffer<AggregateElement>(e) ? em.GetBuffer<AggregateElement>(e, true).Length : 1; }
        public bool StreetMember(Entity e, int offset)
        {
            if (!Valid(e)) return false;
            if (em.HasBuffer<AggregateElement>(e)) { var edges = em.GetBuffer<AggregateElement>(e, true); if (offset >= edges.Length) return false; e = edges[offset].m_Edge; }
            return Valid(e) && em.HasComponent<Road>(e);
        }
        public Dictionary<string, object> Tenancy(Entity building, long frame, long start, int expected, int renters, int households, decimal rent, bool complete)
        {
            var name = names.Resolve(building); Address(building, name);
            return TenancyRecord.Create(session, building.Index, building.Version, name, frame, start, expected, renters, households, rent, complete);
        }
        // Shared lightweight name/address path. Rental rows never call Link/Read
        // for the building or road, but retain the same structured name and ID.
        private Entity Address(Entity building, Dictionary<string, object> name)
        {
            Entity road; int number;
            if (!BuildingUtils.GetAddress(em, building, out road, out number) || !Valid(road)) return Entity.Null;
            var roadName = names.Resolve(road); name["roadSubjectId"] = Id(road); name["roadName"] = roadName["displayName"]; name["streetNumber"] = number;
            name["address"] = (string)roadName["availability"] == "missing" ? null : roadName["displayName"] + " " + number + " 号";
            return road;
        }
        private string Link(CaptureEnvelope capture, Entity from, Entity to, string type, int depth)
        {
            var kind = Kind(to); if (kind == null) return null;
            if (Read(to, capture, depth + 1, kind) == null) return null;
            capture.relations.Add(Dto.Map("fromSubjectId", Id(from), "toSubjectId", Id(to), "relationType", type, "observedFrame", capture.frameEnd));
            return Id(to);
        }
        public Dictionary<string, object> Read(Entity e, CaptureEnvelope capture, int depth = 0)
        { return Read(e, capture, depth, Kind(e)); }
        public Dictionary<string, object> ReadStreet(Entity e, CaptureEnvelope capture) { return Read(e, capture, 1, Kind(e), true); }
        public IEnumerable<bool> ReadStreetSteps(Entity e, CaptureEnvelope capture)
        {
            var record = Read(e, capture, 1, Kind(e), true, true); if (record == null) { capture.quality["streetChangedDuringRead"] = true; yield break; }
            var data = (Dictionary<string, object>)record["data"]; var geometry = new List<object>();
            double landSum = 0, landWeight = 0, traffic = 0; int included = 0, trafficSamples = 0;
            if (em.HasComponent<global::Game.Net.LandValue>(e)) data["landValue"] = em.GetComponentData<global::Game.Net.LandValue>(e).m_LandValue;
            // No DynamicBuffer survives a yield. Every member, including rejected
            // rail/path members, is one budgeted step of the same atomic wire unit.
            for (int i = 0; Valid(e) && i < RoadMemberCount(e); i++)
            {
                Entity edge = e;
                if (em.HasBuffer<AggregateElement>(e)) edge = em.GetBuffer<AggregateElement>(e, true)[i].m_Edge;
                if (Valid(edge) && em.HasComponent<Road>(edge))
                {
                    if (included++ < 128)
                    {
                        AddCurve(edge, geometry);
                        if (em.HasComponent<global::Game.Net.LandValue>(edge)) { var l = em.GetComponentData<global::Game.Net.LandValue>(edge); double weight = em.HasComponent<Curve>(edge) ? em.GetComponentData<Curve>(edge).m_Length : 1; landSum += l.m_LandValue * weight; landWeight += weight; }
                        var road = em.GetComponentData<Road>(edge); traffic += math.csum(road.m_TrafficFlowDuration0) + math.csum(road.m_TrafficFlowDuration1); trafficSamples++;
                    }
                }
                yield return true;
            }
            data["geometry"] = geometry; data["segmentCount"] = included; data["geometryPartial"] = included > 128;
            if (landWeight > 0) { data["landValue"] = landSum / landWeight; data["landValueMethod"] = "road_segment_length_weighted"; }
            if (trafficSamples > 0) { data["trafficRaw"] = traffic; data["trafficMethod"] = "observed_road_segments_flow_duration_raw_sum"; data["trafficSegmentCount"] = trafficSamples; }
            if (!Valid(e) || included == 0) capture.quality["streetChangedDuringRead"] = true;
            record["observedFrame"] = capture.frameEnd;
        }
        private Dictionary<string, object> Read(Entity e, CaptureEnvelope capture, int depth, string kind, bool streetOnly = false, bool deferRoad = false)
        {
            if (kind == null) return null;
            if ((kind == "citizen" || kind == "household") && !sample.ContainsKey(e) && !supplemental.ContainsKey(e)) return null;
            var subjectId = Id(e);
            long identity = ChirpDiscovery.Identity(e.Index, e.Version); Dictionary<string, object> existing;
            if (capture.ObjectIndex.TryGetValue(identity, out existing))
            {
                if (depth >= 2 || (bool)existing["relationsComplete"]) return existing;
            }
            var name = names.Resolve(e, depth < 2);
            var data = Dto.Map("period", "unknown", "unit", "game_raw");
            var record = Dto.Map("subjectId", subjectId, "kind", kind, "entityRef", Dto.Map("sessionId", session, "index", e.Index, "version", e.Version), "name", name, "observedFrame", capture.frameEnd, "observedGameTime", capture.gameTime, "status", "observed", "relationsComplete", depth < 2, "data", data);
            if (existing != null) { existing.Clear(); foreach (var pair in record) existing[pair.Key] = pair.Value; record = existing; }
            else { capture.objects.Add(record); capture.ObjectIndex[identity] = record; }
            Dictionary<string, object> selection;
            if (sample.TryGetValue(e, out selection)) record["sampling"] = selection;
            else if (supplemental.ContainsKey(e)) record["sampling"] = Dto.Map("policy", "household-v1", "selected", false, "reason", supplemental[e]);
            if (em.HasComponent<Transform>(e)) data["position"] = Position(em.GetComponentData<Transform>(e).m_Position);
            // A related skeleton is an explicitly partial snapshot, not a replacement for a detailed read.
            if (depth >= 2) { record["quality"] = Dto.Map("availability", "partial", "reason", "related_identity"); return record; }
            if (kind == "citizen")
            {
                var c = em.GetComponentData<Citizen>(e);
                data["ageGroup"] = c.GetAge().ToString(); data["educationLevel"] = c.GetEducationLevel(); data["health"] = c.m_Health; data["wellbeing"] = c.m_WellBeing; data["happiness"] = c.Happiness; data["flags"] = c.m_State.ToString();
                if (em.HasComponent<HealthProblem>(e)) { var health = em.GetComponentData<HealthProblem>(e); data["healthFlags"] = health.m_Flags.ToString(); data["dead"] = (health.m_Flags & HealthProblemFlags.Dead) != 0; if ((bool)data["dead"]) record["status"] = "dead"; }
                if (em.HasComponent<HouseholdMember>(e))
                {
                    var household = em.GetComponentData<HouseholdMember>(e).m_Household;
                    data["householdId"] = Link(capture, e, household, "household_member", depth);
                    var home = Property(household);
                    data["homeBuildingId"] = Link(capture, e, home, "lives_at", depth);
                    data["homeDistrictId"] = Link(capture, e, DistrictOf(home), "located_in", depth);
                }
                if (em.HasComponent<Worker>(e))
                {
                    var w = em.GetComponentData<Worker>(e);
                    data["workplaceId"] = Link(capture, e, w.m_Workplace, "works_for", depth);
                    var building = Valid(w.m_Workplace) && em.HasComponent<Building>(w.m_Workplace) ? w.m_Workplace : Property(w.m_Workplace);
                    data["workBuildingId"] = Link(capture, e, building, "works_at", depth); data["workDistrictId"] = Id(DistrictOf(building)); data["commuteRaw"] = w.m_LastCommuteTime; data["shift"] = w.m_Shift.ToString();
                }
                if (em.HasComponent<global::Game.Citizens.Student>(e)) { var student = em.GetComponentData<global::Game.Citizens.Student>(e); data["schoolId"] = Link(capture, e, student.m_School, "studies_at", depth); data["schoolLevel"] = student.m_Level; }
                if (em.HasComponent<CurrentBuilding>(e)) { var current = em.GetComponentData<CurrentBuilding>(e).m_CurrentBuilding; data["currentBuildingId"] = Id(current); if (Valid(current)) Read(current, capture, 2); }
            }
            if (kind == "household")
            {
                var h = em.GetComponentData<Household>(e); data["income"] = h.m_Income; data["resourcesRaw"] = h.m_Resources; data["consumptionPerDayRaw"] = h.m_ConsumptionPerDay;
                string flags; if (!householdFlagText.TryGetValue(h.m_Flags, out flags)) householdFlagText[h.m_Flags] = flags = h.m_Flags.ToString(); data["flags"] = flags;
                if (em.HasBuffer<HouseholdCitizen>(e)) { var members = em.GetBuffer<HouseholdCitizen>(e, true); var list = new List<string>(); for (int i = 0; i < members.Length; i++) { var member = members[i].m_Citizen; if (Read(member, capture, 2) != null) list.Add(Id(member)); } data["memberIds"] = list; data["memberCount"] = members.Length; }
            }
            if (kind == "company")
            {
                if (em.HasComponent<CompanyStatisticData>(e))
                {
                    var c = em.GetComponentData<CompanyStatisticData>(e);
                    data["income"] = c.m_Income; data["profit"] = c.m_Profit; data["worth"] = c.m_Worth; data["wagePaid"] = c.m_WagePaid; data["rentPaid"] = c.m_RentPaid; data["taxPaid"] = c.m_TaxPaid; data["customers"] = c.m_CurrentNumberOfCustomers; data["resourceCost"] = c.m_CostBuyResource;
                }
                data["employeeCount"] = em.HasBuffer<Employee>(e) ? (object)em.GetBuffer<Employee>(e, true).Length : null;
                if (em.HasComponent<CompanyData>(e)) data["brandName"] = names.Resolve(em.GetComponentData<CompanyData>(e).m_Brand);
                data["companyType"] = em.HasComponent<OfficeCompany>(e) ? "office" : em.HasComponent<CommercialCompany>(e) ? "commercial" : em.HasComponent<ProcessingCompany>(e) ? "processing" : em.HasComponent<ExtractorCompany>(e) ? "extractor" : "company";
            }
            if (em.HasComponent<PropertyRenter>(e))
            {
                var renter = em.GetComponentData<PropertyRenter>(e);
                data["propertyId"] = Link(capture, e, renter.m_Property, "rents", depth); data["rent"] = renter.m_Rent;
                data["districtId"] = Link(capture, e, DistrictOf(renter.m_Property), "located_in", depth);
            }
            if (kind == "building")
            {
                if (em.HasComponent<Transform>(e) && em.HasComponent<global::Game.Prefabs.PrefabRef>(e))
                {
                    var transform = em.GetComponentData<Transform>(e);
                    var prefab = em.GetComponentData<global::Game.Prefabs.PrefabRef>(e).m_Prefab;
                    if (em.Exists(prefab) && em.HasComponent<global::Game.Prefabs.ObjectGeometryData>(prefab))
                    {
                        var size = em.GetComponentData<global::Game.Prefabs.ObjectGeometryData>(prefab).m_Size;
                        var outline = new List<double>();
                        foreach (var corner in new[] { new float3(-size.x / 2, 0, -size.z / 2), new float3(size.x / 2, 0, -size.z / 2), new float3(size.x / 2, 0, size.z / 2), new float3(-size.x / 2, 0, size.z / 2) }) { var p = transform.m_Position + math.mul(transform.m_Rotation, corner); FlatGeometry.Add(outline, p.x, p.z); }
                        data["footprint"] = outline;
                    }
                }
                data["districtId"] = Link(capture, e, DistrictOf(e), "located_in", depth);
                var road = Address(e, name);
                if (road != Entity.Null) name["roadSubjectId"] = Link(capture, e, road, "address_on", depth);
                // Tenancy is a separate, low-frequency, bounded scan. A building profile
                // never walks thousands of renters in a single simulation update.
                data["tenantCount"] = em.HasBuffer<Renter>(e) ? em.GetBuffer<Renter>(e, true).Length : 0;
                data["propertyCount"] = 1; data["tenantListPartial"] = true; data["tenantDetailsScope"] = "sample_households";
                var uses = new List<string>();
                if (em.HasComponent<ResidentialProperty>(e)) uses.Add("residential");
                if (em.HasComponent<OfficeProperty>(e)) uses.Add("office");
                if (em.HasComponent<CommercialProperty>(e)) uses.Add("commercial");
                if (em.HasComponent<IndustrialProperty>(e)) uses.Add("industrial");
                data["useTypes"] = uses; data["useType"] = uses.Count > 1 ? "mixed" : uses.Count == 1 ? uses[0] : "service";
                var conditions = new List<string>();
                if (em.HasComponent<global::Game.Events.OnFire>(e)) conditions.Add("on_fire");
                if (em.HasComponent<global::Game.Events.Flooded>(e)) conditions.Add("flooded");
                if (em.HasComponent<Abandoned>(e)) conditions.Add("abandoned");
                data["conditions"] = conditions; data["issueCount"] = conditions.Count;
            }
            if (kind == "district")
            {
                if (em.HasComponent<global::Game.Areas.Geometry>(e)) { var g = em.GetComponentData<global::Game.Areas.Geometry>(e); data["position"] = Position(g.m_CenterPosition); data["areaRaw"] = g.m_SurfaceArea; }
                if (em.HasBuffer<global::Game.Areas.Node>(e)) { var nodes = em.GetBuffer<global::Game.Areas.Node>(e, true); var points = new List<double>(); for (int i = 0; i < nodes.Length && i < 512; i++) FlatGeometry.Add(points, nodes[i].m_Position.x, nodes[i].m_Position.z); data["geometry"] = points; }
            }
            if (kind == "road" && !deferRoad)
            {
                var geometry = new List<object>();
                var segments = new List<Entity>();
                if (em.HasComponent<Curve>(e)) AddCurve(e, geometry);
                if (em.HasBuffer<AggregateElement>(e)) { var edges = em.GetBuffer<AggregateElement>(e, true); int included = 0; for (int i = 0; i < edges.Length; i++) { var edge = edges[i].m_Edge; if (streetOnly && (!Valid(edge) || !em.HasComponent<Road>(edge))) continue; if (included++ < 128) { AddCurve(edge, geometry); segments.Add(edge); } } data["segmentCount"] = streetOnly ? included : edges.Length; data["geometryPartial"] = included > 128; }
                else segments.Add(e);
                data["geometry"] = geometry;
                if (em.HasComponent<global::Game.Net.LandValue>(e)) data["landValue"] = em.GetComponentData<global::Game.Net.LandValue>(e).m_LandValue;
                double landSum = 0, landWeight = 0, traffic = 0; int trafficSamples = 0;
                foreach (var edge in segments)
                {
                    if (!Valid(edge)) continue;
                    if (em.HasComponent<global::Game.Net.LandValue>(edge)) { var l = em.GetComponentData<global::Game.Net.LandValue>(edge); double weight = em.HasComponent<Curve>(edge) ? em.GetComponentData<Curve>(edge).m_Length : 1; landSum += l.m_LandValue * weight; landWeight += weight; }
                    if (em.HasComponent<Road>(edge)) { var roadData = em.GetComponentData<Road>(edge); traffic += math.csum(roadData.m_TrafficFlowDuration0) + math.csum(roadData.m_TrafficFlowDuration1); trafficSamples++; }
                }
                if (landWeight > 0) { data["landValue"] = landSum / landWeight; data["landValueMethod"] = "road_segment_length_weighted"; }
                if (trafficSamples > 0) { data["trafficRaw"] = traffic; data["trafficMethod"] = "observed_road_segments_flow_duration_raw_sum"; data["trafficSegmentCount"] = trafficSamples; }
            }
            if (kind == "transport")
            {
                if (em.HasComponent<global::Game.Routes.TransportLine>(e)) { var line = em.GetComponentData<global::Game.Routes.TransportLine>(e); data["ticketPriceRaw"] = line.m_TicketPrice; data["vehicleIntervalRaw"] = line.m_VehicleInterval; data["lineFlags"] = line.m_Flags.ToString(); }
                if (em.HasComponent<global::Game.Routes.WaitingPassengers>(e)) { var w = em.GetComponentData<global::Game.Routes.WaitingPassengers>(e); data["waitingPassengers"] = w.m_Count; data["waitingTimeRaw"] = w.m_AverageWaitingTime; }
                if (em.HasComponent<global::Game.Routes.RouteInfo>(e)) { var r = em.GetComponentData<global::Game.Routes.RouteInfo>(e); data["durationRaw"] = r.m_Duration; data["distanceRaw"] = r.m_Distance; }
                if (em.HasBuffer<global::Game.Routes.RouteVehicle>(e))
                {
                    var vehicles = em.GetBuffer<global::Game.Routes.RouteVehicle>(e, true); int passengers = 0, sampled = 0;
                    for (int i = 0; i < vehicles.Length && i < 256; i++) { var vehicle = vehicles[i].m_Vehicle; if (Valid(vehicle) && em.HasBuffer<global::Game.Vehicles.Passenger>(vehicle)) { passengers += em.GetBuffer<global::Game.Vehicles.Passenger>(vehicle, true).Length; sampled++; } }
                    data["passengers"] = passengers; data["passengerMethod"] = "currently_onboard_observed_route_vehicles"; data["sampledVehicleCount"] = sampled; data["routeVehicleCount"] = vehicles.Length;
                }
            }
            return record;
        }
        public int RenterCount(Entity building) { return Valid(building) && em.HasBuffer<Renter>(building) ? em.GetBuffer<Renter>(building, true).Length : 0; }
        public Entity RenterAt(Entity building, int offset) { return offset < RenterCount(building) ? em.GetBuffer<Renter>(building, true)[offset].m_Renter : Entity.Null; }
        public long Rent(Entity tenant, Entity building) { return Valid(tenant) && em.HasComponent<PropertyRenter>(tenant) && Property(tenant) == building ? em.GetComponentData<PropertyRenter>(tenant).m_Rent : 0; }
        public bool Rents(Entity tenant, Entity building) { return Valid(tenant) && Kind(tenant) != null && Property(tenant) == building; }
        private void AddCurve(Entity e, List<object> output)
        {
            if (!Valid(e) || !em.HasComponent<Curve>(e)) return;
            var b = em.GetComponentData<Curve>(e).m_Bezier;
            var points = new List<double>(8); foreach (var p in new[] { b.a, b.b, b.c, b.d }) FlatGeometry.Add(points, p.x, p.z); output.Add(points);
        }
    }
}
