using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Reflection;
using Game.City;
using Game.Prefabs;
using Game.Simulation;
using SkylineDailyMod.Models;
using Unity.Collections;
using Unity.Entities;

namespace SkylineDailyMod.Game
{
    public sealed class CityReader : IDisposable
    {
        private readonly World world;
        private readonly EntityManager em;
        private readonly EntityQuery definitions;
        public double JobWaitMs { get; private set; }
        public CityReader(World world)
        {
            this.world = world; em = world.EntityManager;
            definitions = em.CreateEntityQuery(ComponentType.ReadOnly<StatisticsData>());
        }
        public void Add(CaptureEnvelope capture, string key, object value, string unit, string semantic, string source, string parameter = "", string period = "current", string sampleKey = null)
        {
            object numeric = null, raw = value;
            if (value != null)
            {
                double number = Convert.ToDouble(value, System.Globalization.CultureInfo.InvariantCulture);
                if (!double.IsNaN(number) && !double.IsInfinity(number))
                {
                    if (number <= 9007199254740991d && number >= -9007199254740991d) numeric = number;
                    if (value is long) raw = Dto.Exact((long)value);
                }
                else raw = null;
            }
            capture.metrics.Add(Dto.Map("metricKey", key, "parameter", parameter, "rawValue", raw, "value", numeric, "unit", unit, "semantic", semantic, "period", period, "availability", raw == null ? "missing" : "available", "source", source, "sampleKey", sampleKey, "evidenceId", capture.captureId + ":" + key + ":" + parameter, "observedAt", Dto.Map("frame", capture.frameEnd, "gameDate", capture.gameDate, "gameTime", capture.gameTime)));
        }
        private void ReadValue(CaptureEnvelope capture, string key, Func<object> getter, string unit = "game_raw", string semantic = "point", string source = "system", string parameter = "", string period = "current")
        { try { Add(capture, key, getter(), unit, semantic, source, parameter, period); } catch (Exception) { Add(capture, key, null, unit, semantic, source, parameter, period); } }
        public void Read(CaptureEnvelope capture) { foreach (var step in ReadSteps(capture)) { } }
        public IEnumerable<bool> ReadSteps(CaptureEnvelope capture)
        {
            var city = world.GetExistingSystemManaged<CitySystem>();
            var budget = world.GetExistingSystemManaged<CityServiceBudgetSystem>();
            ReadValue(capture, "money", () => city == null ? null : (object)city.moneyAmount, "game_money", "point", "CitySystem.moneyAmount");
            yield return true;
            ReadValue(capture, "population", () => city != null && em.HasComponent<Population>(city.City) ? (object)em.GetComponentData<Population>(city.City).m_Population : null, "citizens", "point", "Population.m_Population");
            yield return true;
            ReadValue(capture, "income", () => budget == null ? null : (object)budget.GetTotalIncome(), "game_money", "rate", "CityServiceBudgetSystem.GetTotalIncome", "", "budget_window");
            yield return true;
            ReadValue(capture, "expense", () => budget == null ? null : (object)budget.GetTotalExpenses(), "game_money", "rate", "CityServiceBudgetSystem.GetTotalExpenses", "", "budget_window");
            yield return true;
            ReadValue(capture, "budgetBalance", () => budget == null ? null : (object)budget.GetBalance(), "game_money", "rate", "CityServiceBudgetSystem.GetBalance", "", "budget_window");
            yield return true;
            ReadValue(capture, "budgetTaxIncome", () => budget == null ? null : (object)budget.GetTotalTaxIncome(), "game_money", "rate", "CityServiceBudgetSystem.GetTotalTaxIncome", "", "budget_window");
            yield return true;
            foreach (IncomeSource source in Enum.GetValues(typeof(IncomeSource))) if (source != IncomeSource.Count) { var s = source; ReadValue(capture, "budget.income", () => budget == null ? null : (object)budget.GetIncome(s), "game_money", "rate", "CityServiceBudgetSystem.GetIncome", s.ToString(), "budget_window"); yield return true; }
            foreach (ExpenseSource source in Enum.GetValues(typeof(ExpenseSource))) if (source != ExpenseSource.Count) { var s = source; ReadValue(capture, "budget.expense", () => budget == null ? null : (object)budget.GetExpense(s), "game_money", "rate", "CityServiceBudgetSystem.GetExpense", s.ToString(), "budget_window"); yield return true; }
            ReadValue(capture, "residentialDemand", () => world.GetExistingSystemManaged<ResidentialDemandSystem>()?.householdDemand);
            yield return true;
            ReadValue(capture, "commercialDemand", () => world.GetExistingSystemManaged<CommercialDemandSystem>()?.companyDemand);
            yield return true;
            ReadValue(capture, "industrialDemand", () => world.GetExistingSystemManaged<IndustrialDemandSystem>()?.industrialCompanyDemand);
            yield return true;
            ReadValue(capture, "officeDemand", () => world.GetExistingSystemManaged<IndustrialDemandSystem>()?.officeCompanyDemand);
            yield return true;
            var population = world.GetExistingSystemManaged<CountHouseholdDataSystem>();
            if (population != null && !population.IsCountDataNotReady())
            {
                foreach (var property in population.GetType().GetProperties(BindingFlags.Public | BindingFlags.Instance | BindingFlags.DeclaredOnly))
                {
                    if (property.PropertyType != typeof(int) && property.PropertyType != typeof(float)) continue;
                    var p = property;
                    ReadValue(capture, "population." + p.Name, () => p.GetValue(population, null), p.Name.EndsWith("Rate") ? "unverified_ratio" : "game_raw", "point", "CountHouseholdDataSystem." + p.Name);
                    yield return true;
                }
            }
            foreach (var step in ReadSystem(capture, world.GetExistingSystemManaged<ElectricityStatisticsSystem>(), "electricity")) yield return step;
            foreach (var step in ReadSystem(capture, world.GetExistingSystemManaged<WaterStatisticsSystem>(), "water")) yield return step;
            foreach (var step in ReadSystem(capture, world.GetExistingSystemManaged<TrafficFlowSystem>(), "traffic")) yield return step;
            var housing = world.GetExistingSystemManaged<CountResidentialPropertySystem>();
            if (housing != null)
            {
                var free = housing.FreeProperties; var total = housing.TotalProperties;
                Add(capture, "housing.free", free.x + free.y + free.z, "properties", "point", "CountResidentialPropertySystem.FreeProperties sum");
                yield return true;
                Add(capture, "housing.total", total.x + total.y + total.z, "properties", "point", "CountResidentialPropertySystem.TotalProperties sum");
                yield return true;
                for (int i = 0; i < 3; i++) { Add(capture, "housing.freeByDimension", free[i], "unverified_dimension", "point", "FreeProperties", i.ToString()); yield return true; Add(capture, "housing.totalByDimension", total[i], "unverified_dimension", "point", "TotalProperties", i.ToString()); yield return true; }
                Add(capture, "housing.askingRent", housing.MinFreeAskingRent, "game_raw", "point", "MinFreeAskingRent");
                yield return true;
            }
            var climate = world.GetExistingSystemManaged<ClimateSystem>();
            if (climate != null) { Add(capture, "weather.temperature", climate.temperature.value, "game_temperature", "point", "ClimateSystem.temperature.value"); yield return true; Add(capture, "weather.precipitation", climate.precipitation.value, "game_raw", "point", "ClimateSystem.precipitation.value"); yield return true; }
            var tax = world.GetExistingSystemManaged<TaxSystem>();
            if (tax != null) for (int education = 0; education < 5; education++) { int level = education; ReadValue(capture, "tax.residential", () => tax.GetResidentialTaxRate(level), "game_percent", "point", "TaxSystem.GetResidentialTaxRate", level.ToString()); yield return true; }
            var loan = world.GetExistingSystemManaged<global::Game.Tools.LoanSystem>();
            if (loan != null)
            {
                ReadValue(capture, "loan.creditworthiness", () => loan.Creditworthiness);
                yield return true;
                object info = loan.CurrentLoan;
                foreach (var field in info.GetType().GetFields(BindingFlags.Public | BindingFlags.Instance))
                    if (field.FieldType == typeof(int) || field.FieldType == typeof(float)) { var f = field; ReadValue(capture, "loan." + f.Name, () => f.GetValue(info), "game_raw", "point", "LoanSystem.CurrentLoan." + f.Name); yield return true; }
            }
            foreach (var step in ReadStatistics(capture)) yield return step;
        }
        private IEnumerable<bool> ReadSystem(CaptureEnvelope capture, object system, string prefix)
        {
            if (system == null) yield break;
            foreach (var p in system.GetType().GetProperties(BindingFlags.Public | BindingFlags.Instance | BindingFlags.DeclaredOnly))
                if (p.PropertyType == typeof(int) || p.PropertyType == typeof(float)) { var property = p; ReadValue(capture, prefix + "." + p.Name, () => property.GetValue(system, null), "game_raw", "point", system.GetType().Name + "." + p.Name); yield return true; }
        }
        private IEnumerable<bool> ReadStatistics(CaptureEnvelope capture)
        {
            var stats = world.GetExistingSystemManaged<CityStatisticsSystem>();
            if (stats == null || stats.sampleCount <= 0) yield break;
            Entity[] defs; using (var native = definitions.ToEntityArray(Allocator.Temp)) defs = native.ToArray();
            {
                for (int i = 0; i < defs.Length; i++)
                {
                    if (!em.Exists(defs[i]) || !em.HasComponent<StatisticsData>(defs[i])) { yield return false; continue; }
                    var definition = em.GetComponentData<StatisticsData>(defs[i]);
                    if (definition.m_StatisticType == StatisticType.Invalid || definition.m_StatisticType == StatisticType.Count) continue;
                    if (!em.HasBuffer<StatisticParameterData>(defs[i])) continue;
                    for (int j = 0; em.Exists(defs[i]) && em.HasBuffer<StatisticParameterData>(defs[i]) && j < em.GetBuffer<StatisticParameterData>(defs[i], true).Length; j++)
                    {
                        // Never keep borrowed buffers/lookups across an iterator yield.
                        var parameter = em.GetBuffer<StatisticParameterData>(defs[i], true)[j].m_Value;
                        var watch = Stopwatch.StartNew(); stats.CompleteWriters(); JobWaitMs += watch.Elapsed.TotalMilliseconds;
                        var lookup = stats.GetLookup();
                        var key = new CityStatisticsSystem.StatisticsKey(definition.m_StatisticType, parameter);
                        Entity statistic;
                        object value = null;
                        if (lookup.TryGetValue(key, out statistic) && em.Exists(statistic) && em.HasBuffer<CityStatistic>(statistic) && em.GetBuffer<CityStatistic>(statistic, true).Length > 0)
                            value = stats.GetStatisticValueLong(definition.m_StatisticType, parameter);
                        var collection = definition.m_CollectionType.ToString().ToLowerInvariant();
                        var semantic = collection == "daily" || collection == "cumulative" || collection == "point" ? collection : "unknown";
                        Add(capture, "statistic." + definition.m_StatisticType, value, definition.m_UnitType.ToString(), semantic, "CityStatisticsSystem", parameter.ToString(), collection, stats.GetSampleFrameIndex(stats.sampleCount - 1).ToString());
                        yield return true;
                    }
                }
            }
        }
        public void Dispose() { definitions.Dispose(); }
    }
}
