using System;
using System.Collections.Generic;
using Game.Areas;
using Game.Buildings;
using Game.City;
using Game.Companies;
using Game.Simulation;
using Game.UI;
using SkylineDailyMod.Abstractions;
using SkylineDailyMod.Models;
using Unity.Collections;
using Unity.Entities;

namespace SkylineDailyMod.Game
{
    // Read-only boundary around systems that are already owned by the game.
    // TODO(runtime): validate statistic parameter semantics in a live save.
    // This class deliberately contains no EntityManager mutation and no PlayerMoney API.
    public sealed class GameDllSnapshotSource : IGameSnapshotSource
    {
        private const int DistrictSampleEvery = 6; // 60 seconds at the 10 second cadence
        private const int MaxDistricts = 200;

        private readonly TimeSystem time;
        private readonly ISimulationSystem simulation;
        private readonly ICitySystem city;
        private readonly ICityStatisticsSystem statistics;
        private readonly CityConfigurationSystem configuration;
        private readonly ResidentialDemandSystem residential;
        private readonly CommercialDemandSystem commercial;
        private readonly IndustrialDemandSystem industrial;
        private readonly EntityManager entityManager;
        private readonly NameSystem nameSystem;
        private readonly ICityServiceBudgetSystem cityBudget;
        private readonly EntityQuery companyQuery;
        private readonly EntityQuery propertyQuery;
        private DistrictMetrics[] districtCache = new DistrictMetrics[0];
        private int districtTick;

        public GameDllSnapshotSource(TimeSystem time, ISimulationSystem simulation, ICitySystem city,
            ICityStatisticsSystem statistics, CityConfigurationSystem configuration,
            ResidentialDemandSystem residential, CommercialDemandSystem commercial,
            IndustrialDemandSystem industrial, EntityManager entityManager, NameSystem nameSystem,
            ICityServiceBudgetSystem cityBudget)
        {
            this.time = time;
            this.simulation = simulation;
            this.city = city;
            this.statistics = statistics;
            this.configuration = configuration;
            this.residential = residential;
            this.commercial = commercial;
            this.industrial = industrial;
            this.entityManager = entityManager;
            this.nameSystem = nameSystem;
            this.cityBudget = cityBudget;
            companyQuery = entityManager.CreateEntityQuery(ComponentType.ReadOnly<CompanyStatisticData>());
            propertyQuery = entityManager.CreateEntityQuery(
                ComponentType.ReadOnly<PropertyRenter>(), ComponentType.ReadOnly<CurrentDistrict>());
        }

        public Snapshot ReadSnapshot()
        {
            var dateTime = time.GetCurrentDateTime();
            var stats = new Metrics(
                Read(StatisticType.Population),
                Read(StatisticType.Money),
                Read(StatisticType.Income),
                Read(StatisticType.Expense),
                Read(StatisticType.WorkerCount),
                Read(StatisticType.Unemployed),
                residential.householdDemand,
                commercial.companyDemand,
                industrial.industrialCompanyDemand,
                industrial.officeCompanyDemand);

            // SaveInfo is not exposed by a confirmed read-only system property in this DLL.
            // Use an explicit city-name fallback so the read-only pipeline remains usable;
            // replace this with SaveInfo.id/sessionGuid after a live probe.
            var cityName = configuration == null ? null : configuration.cityName;
            var fallbackSaveId = string.IsNullOrWhiteSpace(cityName) ? "unknown-city" : "city-name:" + cityName;
            var cityIdentity = new CityIdentity(cityName, fallbackSaveId);
            var paused = simulation.selectedSpeed <= 0f;

            districtTick++;
            if (districtTick >= DistrictSampleEvery)
            {
                districtTick = 0;
                districtCache = SampleDistricts();
            }

            return new Snapshot(DateTime.UtcNow, dateTime.ToString("yyyy-MM-dd"),
                dateTime.ToString("HH:mm:ss"), simulation.frameIndex, simulation.selectedSpeed,
                paused, cityIdentity, stats, SampleEconomy(), districtCache);
        }

        private long Read(StatisticType type)
        {
            // Parameter 0 is the only aggregate shape available from the confirmed API.
            // TODO(runtime): verify this parameter for every StatisticType in a live save.
            return statistics.GetStatisticValueLong(type, 0);
        }

        private EconomyMetrics SampleEconomy()
        {
            long profit = 0, income = 0, rent = 0, wages = 0, tax = 0, worth = 0, buying = 0;
            int count = 0;
            var companies = companyQuery.ToComponentDataArray<CompanyStatisticData>(Allocator.Temp);
            try
            {
                for (var i = 0; i < companies.Length; i++)
                {
                    var c = companies[i];
                    count++;
                    profit += c.m_Profit;
                    income += c.m_Income;
                    rent += c.m_RentPaid;
                    wages += c.m_WagePaid;
                    tax += c.m_TaxPaid;
                    worth += c.m_Worth;
                    buying += c.m_CostBuyResource;
                }
            }
            finally { companies.Dispose(); }

            long budgetIncome = 0, budgetExpense = 0, budgetTax = 0, budgetBalance = 0;
            if (cityBudget != null)
            {
                try
                {
                    budgetIncome = cityBudget.GetTotalIncome();
                    budgetExpense = cityBudget.GetTotalExpenses();
                    budgetTax = cityBudget.GetTotalTaxIncome();
                    budgetBalance = cityBudget.GetBalance();
                }
                catch (Exception)
                {
                    // A budget read failure must not stop the snapshot.
                }
            }

            return new EconomyMetrics(count, profit, income, rent, wages, tax, worth, buying,
                budgetIncome, budgetExpense, budgetTax, budgetBalance,
                Read(StatisticType.HouseholdWealth), Read(StatisticType.OfficeWealth),
                Read(StatisticType.ServiceWealth), Read(StatisticType.ProcessingWealth),
                Read(StatisticType.Trade),
                Read(StatisticType.ResidentialTaxableIncome), Read(StatisticType.CommercialTaxableIncome),
                Read(StatisticType.IndustrialTaxableIncome), Read(StatisticType.OfficeTaxableIncome),
                Read(StatisticType.TouristIncome), Read(StatisticType.LodgingUsed), Read(StatisticType.LodgingTotal));
        }

        private DistrictMetrics[] SampleDistricts()
        {
            var rents = new Dictionary<Entity, RentAccumulator>();
            var chunks = propertyQuery.ToArchetypeChunkArray(Allocator.Temp);
            try
            {
                var renterType = entityManager.GetComponentTypeHandle<PropertyRenter>(true);
                var districtType = entityManager.GetComponentTypeHandle<CurrentDistrict>(true);
                for (var c = 0; c < chunks.Length; c++)
                {
                    var renters = chunks[c].GetNativeArray(ref renterType);
                    var districts = chunks[c].GetNativeArray(ref districtType);
                    for (var i = 0; i < renters.Length; i++)
                    {
                        var district = districts[i].m_District;
                        if (district == Entity.Null) continue;
                        RentAccumulator acc;
                        rents.TryGetValue(district, out acc);
                        acc.Rent += renters[i].m_Rent;
                        acc.Properties++;
                        rents[district] = acc;
                    }
                }
            }
            finally { chunks.Dispose(); }

            var result = new List<DistrictMetrics>(rents.Count);
            foreach (var pair in rents)
            {
                result.Add(new DistrictMetrics(DistrictName(pair.Key), pair.Value.Rent, pair.Value.Properties));
            }
            result.Sort(delegate (DistrictMetrics a, DistrictMetrics b) { return b.Rent.CompareTo(a.Rent); });
            if (result.Count > MaxDistricts) result.RemoveRange(MaxDistricts, result.Count - MaxDistricts);
            return result.ToArray();
        }

        private string DistrictName(Entity district)
        {
            try
            {
                var name = nameSystem == null ? null : nameSystem.GetRenderedLabelName(district);
                if (!string.IsNullOrWhiteSpace(name)) return name;
            }
            catch (Exception)
            {
                // Fall through to a stable synthetic name.
            }
            return "district-" + district.Index;
        }

        private struct RentAccumulator
        {
            public long Rent;
            public int Properties;
        }
    }
}
