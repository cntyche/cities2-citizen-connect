using System;
using System.Runtime.Serialization;

namespace SkylineDailyMod.Models
{
    [DataContract]
    public sealed class Snapshot
    {
        [DataMember(Name = "schemaVersion", Order = 1)] public int SchemaVersion { get; private set; }
        [DataMember(Name = "modVersion", Order = 2)] public string ModVersion { get; private set; }
        [DataMember(Name = "collectedAtUtc", Order = 3)] public DateTime CollectedAtUtc { get; private set; }
        [DataMember(Name = "gameDate", Order = 4)] public string GameDate { get; private set; }
        [DataMember(Name = "gameTime", Order = 5)] public string GameTime { get; private set; }
        [DataMember(Name = "frameIndex", Order = 6)] public ulong FrameIndex { get; private set; }
        [DataMember(Name = "selectedSpeed", Order = 7)] public float SelectedSpeed { get; private set; }
        [DataMember(Name = "paused", Order = 8)] public bool Paused { get; private set; }
        [DataMember(Name = "city", Order = 9)] public CityIdentity City { get; private set; }
        [DataMember(Name = "metrics", Order = 10)] public Metrics Metrics { get; private set; }
        [DataMember(Name = "raw", Order = 11)] public string Raw { get; private set; }
        [DataMember(Name = "economy", Order = 12, EmitDefaultValue = false)] public EconomyMetrics Economy { get; private set; }
        [DataMember(Name = "districts", Order = 13, EmitDefaultValue = false)] public DistrictMetrics[] Districts { get; private set; }

        public Snapshot(DateTime collectedAtUtc, string gameDate, string gameTime, ulong frameIndex,
            float selectedSpeed, bool paused, CityIdentity city, Metrics metrics,
            EconomyMetrics economy = null, DistrictMetrics[] districts = null, string raw = null)
        {
            SchemaVersion = 2; ModVersion = ModInfo.Version; CollectedAtUtc = collectedAtUtc.ToUniversalTime();
            GameDate = gameDate; GameTime = gameTime; FrameIndex = frameIndex; SelectedSpeed = selectedSpeed;
            Paused = paused; City = city; Metrics = metrics; Raw = raw;
            Economy = economy; Districts = districts;
        }
    }

    [DataContract]
    public sealed class CityIdentity
    {
        [DataMember(Name = "name", Order = 1)] public string Name { get; private set; }
        [DataMember(Name = "saveId", Order = 2)] public string SaveId { get; private set; }
        public CityIdentity(string name, string saveId) { Name = name; SaveId = saveId; }
    }

    // City-wide economy read from CompanyStatisticData and the service budget system.
    [DataContract]
    public sealed class EconomyMetrics
    {
        [DataMember(Name = "companyCount", Order = 1)] public int CompanyCount { get; private set; }
        [DataMember(Name = "companyProfit", Order = 2)] public long CompanyProfit { get; private set; }
        [DataMember(Name = "companyIncome", Order = 3)] public long CompanyIncome { get; private set; }
        [DataMember(Name = "companyRentPaid", Order = 4)] public long CompanyRentPaid { get; private set; }
        [DataMember(Name = "companyWagePaid", Order = 5)] public long CompanyWagePaid { get; private set; }
        [DataMember(Name = "companyTaxPaid", Order = 6)] public long CompanyTaxPaid { get; private set; }
        [DataMember(Name = "companyWorth", Order = 7)] public long CompanyWorth { get; private set; }
        [DataMember(Name = "companyCostBuyResource", Order = 8)] public long CompanyCostBuyResource { get; private set; }
        [DataMember(Name = "budgetIncome", Order = 9)] public long BudgetIncome { get; private set; }
        [DataMember(Name = "budgetExpense", Order = 10)] public long BudgetExpense { get; private set; }
        [DataMember(Name = "budgetTaxIncome", Order = 11)] public long BudgetTaxIncome { get; private set; }
        [DataMember(Name = "budgetBalance", Order = 12)] public long BudgetBalance { get; private set; }
        [DataMember(Name = "householdWealth", Order = 13)] public long HouseholdWealth { get; private set; }
        [DataMember(Name = "officeWealth", Order = 14)] public long OfficeWealth { get; private set; }
        [DataMember(Name = "serviceWealth", Order = 15)] public long ServiceWealth { get; private set; }
        [DataMember(Name = "processingWealth", Order = 16)] public long ProcessingWealth { get; private set; }
        [DataMember(Name = "trade", Order = 17)] public long Trade { get; private set; }
        [DataMember(Name = "residentialTaxableIncome", Order = 18)] public long ResidentialTaxableIncome { get; private set; }
        [DataMember(Name = "commercialTaxableIncome", Order = 19)] public long CommercialTaxableIncome { get; private set; }
        [DataMember(Name = "industrialTaxableIncome", Order = 20)] public long IndustrialTaxableIncome { get; private set; }
        [DataMember(Name = "officeTaxableIncome", Order = 21)] public long OfficeTaxableIncome { get; private set; }
        [DataMember(Name = "touristIncome", Order = 22)] public long TouristIncome { get; private set; }
        [DataMember(Name = "lodgingUsed", Order = 23)] public long LodgingUsed { get; private set; }
        [DataMember(Name = "lodgingTotal", Order = 24)] public long LodgingTotal { get; private set; }

        public EconomyMetrics(int companyCount, long companyProfit, long companyIncome, long companyRentPaid,
            long companyWagePaid, long companyTaxPaid, long companyWorth, long companyCostBuyResource,
            long budgetIncome, long budgetExpense, long budgetTaxIncome, long budgetBalance,
            long householdWealth, long officeWealth, long serviceWealth, long processingWealth, long trade,
            long residentialTaxableIncome, long commercialTaxableIncome, long industrialTaxableIncome,
            long officeTaxableIncome, long touristIncome, long lodgingUsed, long lodgingTotal)
        {
            CompanyCount = companyCount; CompanyProfit = companyProfit; CompanyIncome = companyIncome;
            CompanyRentPaid = companyRentPaid; CompanyWagePaid = companyWagePaid; CompanyTaxPaid = companyTaxPaid;
            CompanyWorth = companyWorth; CompanyCostBuyResource = companyCostBuyResource;
            BudgetIncome = budgetIncome; BudgetExpense = budgetExpense; BudgetTaxIncome = budgetTaxIncome;
            BudgetBalance = budgetBalance; HouseholdWealth = householdWealth; OfficeWealth = officeWealth;
            ServiceWealth = serviceWealth; ProcessingWealth = processingWealth; Trade = trade;
            ResidentialTaxableIncome = residentialTaxableIncome; CommercialTaxableIncome = commercialTaxableIncome;
            IndustrialTaxableIncome = industrialTaxableIncome; OfficeTaxableIncome = officeTaxableIncome;
            TouristIncome = touristIncome; LodgingUsed = lodgingUsed; LodgingTotal = lodgingTotal;
        }
    }

    [DataContract]
    public sealed class DistrictMetrics
    {
        [DataMember(Name = "name", Order = 1)] public string Name { get; private set; }
        [DataMember(Name = "rent", Order = 2)] public long Rent { get; private set; }
        [DataMember(Name = "properties", Order = 3)] public int Properties { get; private set; }
        public DistrictMetrics(string name, long rent, int properties) { Name = name; Rent = rent; Properties = properties; }
    }

    [DataContract]
    public sealed class Metrics
    {
        [DataMember(Name = "population", Order = 1)] public long Population { get; private set; }
        [DataMember(Name = "money", Order = 2)] public long Money { get; private set; }
        [DataMember(Name = "income", Order = 3)] public long Income { get; private set; }
        [DataMember(Name = "expense", Order = 4)] public long Expense { get; private set; }
        [DataMember(Name = "workerCount", Order = 5)] public long WorkerCount { get; private set; }
        [DataMember(Name = "unemployed", Order = 6)] public long Unemployed { get; private set; }
        [DataMember(Name = "residentialDemand", Order = 7)] public int ResidentialDemand { get; private set; }
        [DataMember(Name = "commercialDemand", Order = 8)] public int CommercialDemand { get; private set; }
        [DataMember(Name = "industrialDemand", Order = 9)] public int IndustrialDemand { get; private set; }
        [DataMember(Name = "officeDemand", Order = 10)] public int OfficeDemand { get; private set; }

        public Metrics(long population, long money, long income, long expense, long workerCount, long unemployed,
            int residentialDemand, int commercialDemand, int industrialDemand, int officeDemand)
        {
            Population = population; Money = money; Income = income; Expense = expense; WorkerCount = workerCount;
            Unemployed = unemployed; ResidentialDemand = residentialDemand; CommercialDemand = commercialDemand;
            IndustrialDemand = industrialDemand; OfficeDemand = officeDemand;
        }
    }
}
