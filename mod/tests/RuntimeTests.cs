using System;
using System.Collections.Generic;
using SkylineDailyMod.Runtime;

public static class RuntimeTests
{
    private static int count;
    private static void Check(bool value, string message) { if (!value) throw new Exception(message); count++; }
    public static int Main()
    {
        var scheduler = new GameTimeScheduler(); var time = new DateTime(2037, 1, 1, 8, 0, 0);
        var first = scheduler.Observe(time, 100); Check(first.City && first.HalfDay && first.Directory, "load baselines");
        Check(!scheduler.Observe(time, 100).City, "pause must not create another city sample");
        var next = scheduler.Observe(time.AddHours(4), 200); Check(next.City && next.HalfDay && next.MissingHours == 3, "fast-forward records missing hours");
        var rollback = scheduler.Observe(time.AddHours(-1), 50); Check(rollback.Rollback && rollback.City, "rollback resets cursors");
        var midnight = scheduler.Observe(time.AddDays(1), 1000); Check(midnight.Directory, "daily directory");
        var yearScheduler = new GameTimeScheduler(); yearScheduler.Observe(new DateTime(2000,1,12,23,0,0),100,1,12,1,12);
        var newYear = yearScheduler.Observe(new DateTime(2001,1,1,0,0,0),200,1,12,1,12); Check(newYear.City && newYear.Directory && newYear.MissingHours==0 && !newYear.Rollback,"simulated year has no Gregorian gap");
        var queue = new ReadWorkQueue(); var order = new List<int>(); int slices = 0;
        queue.Add(() => { order.Add(2); return true; }, 2); queue.Add(() => { order.Add(0); return true; }, 0);
        queue.Tick(100); Check(order.Count == 2 && order[0] == 0, "priority");
        queue.Add(() => ++slices == 3, 1); queue.Tick(100); Check(queue.Count == 1, "slice remains pending"); queue.Tick(100); queue.Tick(100); Check(queue.Count == 0 && slices == 3, "cursor finishes exactly once");
        for (int i = 0; i < 64; i++) queue.Add(() => false, 1); Check(!queue.Add(() => true, 1), "bounded read queue"); queue.Clear(); Check(queue.Count == 0, "world cancellation");
        var fair = new ReadWorkQueue(); bool later=false;fair.Add(()=>false,2);fair.Add(()=>{later=true;return true;},2);fair.Tick(100);fair.Tick(100);Check(later,"unfinished scan must yield to another domain");
        var households=new List<HouseholdCandidate>();
        for(int i=0;i<432;i++)households.Add(new HouseholdCandidate{Id="tower:"+i,BuildingId="tower",DistrictId="d1"});
        for(int i=0;i<127;i++)households.Add(new HouseholdCandidate{Id="single:"+i,BuildingId="single:"+i,DistrictId="d1"});
        for(int i=0;i<2;i++)households.Add(new HouseholdCandidate{Id="duplex:"+i,BuildingId="duplex",DistrictId="d1"});
        for(int i=0;i<2875;i++)households.Add(new HouseholdCandidate{Id="huge:"+i,BuildingId="huge",DistrictId="d2"});
        households.Add(new HouseholdCandidate{Id="unassigned",BuildingId="out"});
        households.Add(new HouseholdCandidate{Id="homeless"});
        var samples=new List<HouseholdSample>();foreach(var s in HouseholdSampling.Plan("seed",households))if(s!=null)samples.Add(s);
        int tower=0,single=0,duplex=0,huge=0,unassigned=0,homeless=0;var sampleIds=new HashSet<string>();
        foreach(var s in samples){Check(sampleIds.Add(s.Household.Id),"no household sampled twice");if(s.GroupId=="building:tower")tower++;if(s.GroupId=="single:d1")single++;if(s.GroupId=="building:duplex")duplex++;if(s.GroupId=="building:huge")huge++;if(s.GroupId=="single:unassigned")unassigned++;if(s.GroupKind=="homeless")homeless++;Check(s.Probability>0&&s.Probability<=1,"actual inclusion probability");}
        Check(tower==9&&single==13&&duplex==1&&huge==58&&unassigned==1&&homeless==1,"ceiling, household strata and building priority");
        var repeat=new HashSet<string>();households.Reverse();foreach(var s in HouseholdSampling.Plan("seed",households))if(s!=null)repeat.Add(s.Household.Id);
        Check(sampleIds.SetEquals(repeat),"same seed and population remain stable despite input ordering");
        string removed=null;foreach(var s in samples)if(s.GroupId=="building:tower"){removed=s.Household.Id;break;}
        households.RemoveAll(h=>h.Id==removed);int replacements=0;foreach(var s in HouseholdSampling.Plan("seed",households))if(s!=null&&s.GroupId=="building:tower")replacements++;
        Check(replacements==9,"invalid household is replaced without losing quota");
        Check(new List<HouseholdSample>(HouseholdSampling.Plan("seed",new HouseholdCandidate[0])).Count==0,"empty buildings create no households");
        Console.WriteLine("PASS " + count + " existing runtime scheduler/queue/sampling assertions");
        RuntimeRobustnessTests.Run(); Phase5Tests.Run(); return 0;
    }
}
